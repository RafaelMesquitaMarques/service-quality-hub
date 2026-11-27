// Le stockage des photos — des fichiers, sur le partage du serveur de
// fichiers interne.
//
// La destination a été tranchée le 2026-11-19 : pas de compte Blob Azure, mais
// `\\qsfile01.foliot.local\data\checkmate`, avec un compte de service dédié,
// l'héritage des permissions cassé, et un sous-dossier par environnement
// (`dev`, `qa`, `prod`). `PHOTO_STORAGE_ROOT` désigne ce sous-dossier.
//
// Ce que ce module change, au-delà du déménagement : aujourd'hui le seau
// Supabase est PUBLIC. N'importe qui ayant l'URL voit les photos de
// réclamation client, sans être connecté. Ici, un fichier ne sort que par une
// route derrière l'authentification — l'URL ne donne plus rien à elle seule.
//
// ─────────────────────────────────────────────────────────────────────────────
// LE POINT DUR DE CE FICHIER EST LE CONFINEMENT DES CHEMINS.
//
// `ticket_photos.path` vient de la base, mais il a été fabriqué à partir d'un
// nom de fichier fourni par l'utilisateur. Un chemin qui remonte
// (`../../../etc/passwd`), un chemin absolu, ou un nom qui se fait passer pour
// un chemin UNC, doivent être refusés AVANT de toucher au disque — sinon une
// lecture « de photo » sert n'importe quel fichier du serveur, et une
// suppression efface n'importe quoi.
// ─────────────────────────────────────────────────────────────────────────────

const fs = require('fs')
const fsp = require('fs/promises')
const path = require('path')

const { ValidationError } = require('../errors')

// 50 Mo : les photos font ~1 Mo en moyenne, mais l'application accepte aussi
// des vidéos depuis juin 2026.
const TAILLE_MAX = 50 * 1024 * 1024

// Ce que l'application accepte de recevoir.
//
// La règle était `^(image|video)/`, et elle avait deux défauts opposés.
//
// TROP ÉTROITE : la production porte 55 lignes qui ne sont ni l'un ni l'autre
// — 40 PDF, 8 xlsx, 2 courriels Outlook, 2 zip, 1 docx, 1 odt. Des devis
// signés et des courriels de fournisseur, déposés du temps où le navigateur
// écrivait dans le seau sans passer par ici. Basculer la zone photos avec
// cette règle RETIRERAIT une possibilité que les gens ont utilisée 55 fois,
// sans que rien ne le dise.
//
// TROP LARGE : `image/` couvre `image/svg+xml`. Un SVG porte du script, et la
// route de contenu le renvoyait `inline`, donc sur l'ORIGINE de
// l'application — là où le jeton de session vit dans `localStorage`. C'est un
// XSS stocké, et il existe depuis que cette zone existe.
//
// D'où une liste explicite plutôt qu'un préfixe, et `categorieMedia` qui dit
// en un seul endroit à quelle famille un type appartient : la route s'en sert
// pour décider `inline` ou `attachment`, l'insertion pour poser `media_type`.
const IMAGES_ACCEPTEES = new Set([
  'image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/bmp',
  'image/heic', 'image/heif', 'image/tiff',
])

// Les vidéos restent un préfixe : elles finissent dans un `<video>`, qui ne
// rend pas de document, et la liste des conteneurs est bien plus mouvante.
const VIDEOS_ACCEPTEES = /^video\//

// Les pièces jointes : ce que la production porte déjà, et les frères et
// sœurs évidents que quelqu'un essaiera le lendemain.
const PIECES_JOINTES_ACCEPTEES = new Set([
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.oasis.opendocument.text',
  'application/vnd.oasis.opendocument.spreadsheet',
  'application/vnd.ms-outlook',
  'message/rfc822',
  'application/zip',
  'text/csv',
  'text/plain',
])

// Le repli quand `mime_type` manque — c'est-à-dire sur les 1 584 lignes
// d'aujourd'hui, où il est NULL partout : le navigateur ne l'a jamais écrit,
// le seau public devinait le type lui-même. La migration des photos le
// remplit, mais les deux formes doivent coexister pendant la bascule, sinon
// toute photo d'avant se mettrait à se télécharger au lieu de s'afficher.
const EXT_IMAGE = /\.(jpe?g|png|gif|webp|bmp|heic|heif|tiff?)$/i
const EXT_VIDEO = /\.(mp4|mov|m4v|webm|avi|mkv|3gp)$/i

/**
 * À quelle famille appartient ce fichier ? `image`, `video` ou `file`.
 *
 * Une seule définition, pour les deux questions qui s'en servent : quelle
 * valeur poser dans `media_type`, et faut-il rendre le fichier `inline` ou le
 * faire télécharger. Un type connu mais hors des deux familles qui s'affichent
 * vaut `file` — la famille la plus prudente, puisque c'est celle qui ne rend
 * rien sur l'origine de l'application.
 *
 * @param chemin consulté SEULEMENT si le type manque.
 */
function categorieMedia(mimetype, chemin = '') {
  const type = String(mimetype || '').toLowerCase().split(';')[0].trim()
  if (type) {
    if (VIDEOS_ACCEPTEES.test(type)) return 'video'
    return IMAGES_ACCEPTEES.has(type) ? 'image' : 'file'
  }
  const nom = String(chemin || '').split('?')[0]
  if (EXT_VIDEO.test(nom)) return 'video'
  return EXT_IMAGE.test(nom) ? 'image' : 'file'
}

function typeAccepte(mimetype) {
  const type = String(mimetype || '').toLowerCase().split(';')[0].trim()
  return IMAGES_ACCEPTEES.has(type)
    || VIDEOS_ACCEPTEES.test(type)
    || PIECES_JOINTES_ACCEPTEES.has(type)
}

class StorageError extends Error {
  constructor(message) {
    super(message)
    this.name = 'StorageError'
    this.status = 500
  }
}

/** Racine du stockage, lue à l'usage et non au chargement du module. */
function racine(env = process.env) {
  const r = env.PHOTO_STORAGE_ROOT
  if (!r || !String(r).trim()) {
    throw new StorageError(
      'PHOTO_STORAGE_ROOT est absent. C\'est le sous-dossier d\'environnement ' +
      'du partage de fichiers (…\\checkmate\\dev, \\qa ou \\prod).')
  }
  return path.resolve(String(r))
}

/**
 * Transforme un chemin relatif stocké en chemin absolu, en garantissant qu'il
 * reste SOUS la racine.
 *
 * Trois refus, et chacun a sa raison :
 *   - le chemin vide, qui résoudrait vers la racine elle-même ;
 *   - le chemin absolu ou de type UNC, que `path.resolve` suivrait ;
 *   - tout ce qui, une fois résolu, ne commence pas par la racine — ce qui
 *     attrape `..` sous toutes ses formes, y compris encodées en séparateurs
 *     de l'autre système.
 *
 * La vérification porte sur le résultat RÉSOLU, jamais sur la chaîne d'entrée :
 * filtrer « .. » à la main se contourne toujours, comparer le résultat non.
 */
function resoudre(relatif, env = process.env) {
  const base = racine(env)

  if (typeof relatif !== 'string' || relatif.trim() === '') {
    throw new ValidationError('Chemin de fichier vide')
  }
  // Un antislash dans un chemin « relatif » est soit un séparateur Windows,
  // soit le début d'un chemin UNC. On normalise d'abord, puis on refuse ce qui
  // est absolu — avant de résoudre, car `path.resolve` ignorerait la base.
  const normalise = relatif.split('\\').join('/')
  if (normalise.startsWith('/') || /^[a-z]:/i.test(normalise)) {
    throw new ValidationError('Chemin de fichier absolu refusé')
  }

  const absolu = path.resolve(base, normalise)

  // `base + separateur` et non `base` seul : sans le séparateur, un dossier
  // voisin nommé « checkmate-autre » passerait le test pour une racine
  // « checkmate ».
  if (absolu !== base && !absolu.startsWith(base + path.sep)) {
    throw new ValidationError('Chemin de fichier hors du stockage')
  }
  if (absolu === base) {
    throw new ValidationError('Chemin de fichier vide')
  }

  return absolu
}

/**
 * Fabrique le chemin d'une nouvelle photo.
 *
 * Le nom est produit ICI, jamais repris de la requête : seule l'extension
 * survit au passage, réduite à des lettres et des chiffres. La forme reprend
 * celle du seau Supabase (`tickets/<occurrence>/<horodatage>…`) pour que la
 * migration des 1 590 fichiers existants soit une copie, pas une réécriture.
 */
function cheminPour({ occurrenceId, lineId = null, filename = '', now = Date.now }) {
  // Sans point, il n'y a pas d'extension : un fichier nommé « README » ne doit
  // pas finir en « .readme ».
  const nom = String(filename || '')
  const brut = nom.includes('.') ? nom.split('.').pop() : ''
  const ext = brut.replace(/[^a-z0-9]/gi, '').slice(0, 8).toLowerCase() || 'jpg'
  const suffixe = lineId ? `_line${lineId}` : ''
  return `tickets/${occurrenceId}/${now()}${suffixe}.${ext}`
}

/** Le type est-il acceptable ? Images et vidéos, rien d'autre. */
function validerFichier({ mimetype, size }) {
  if (!typeAccepte(mimetype)) {
    throw new ValidationError(
      'Type de fichier refusé : images, vidéos, PDF, documents Office, '
      + 'courriels et archives zip seulement')
  }
  if (!Number.isFinite(size) || size <= 0) {
    throw new ValidationError('Fichier vide')
  }
  if (size > TAILLE_MAX) {
    throw new ValidationError(`Fichier trop volumineux (maximum ${TAILLE_MAX / 1024 / 1024} Mo)`)
  }
}

function fileStorage(env = process.env) {
  return {
    racine: () => racine(env),
    resoudre: (relatif) => resoudre(relatif, env),

    /** Écrit le fichier, en créant l'arborescence au besoin. */
    async write(relatif, buffer) {
      const absolu = resoudre(relatif, env)
      await fsp.mkdir(path.dirname(absolu), { recursive: true })
      await fsp.writeFile(absolu, buffer)
      return relatif
    },

    async exists(relatif) {
      try {
        await fsp.access(resoudre(relatif, env), fs.constants.R_OK)
        return true
      } catch {
        return false
      }
    },

    async size(relatif) {
      const s = await fsp.stat(resoudre(relatif, env))
      return s.size
    },

    /** Flux de lecture, pour servir le fichier sans le charger en mémoire. */
    createReadStream(relatif) {
      return fs.createReadStream(resoudre(relatif, env))
    },

    /**
     * Efface un fichier. Un fichier déjà absent n'est pas une erreur : la
     * suppression se fait APRÈS la validation en base, donc un échec ici ne
     * doit jamais faire échouer l'opération.
     *
     * @returns true si un fichier a bien été effacé.
     */
    async remove(relatif) {
      try {
        await fsp.unlink(resoudre(relatif, env))
        return true
      } catch (e) {
        if (e.code === 'ENOENT') return false
        throw e
      }
    },
  }
}

module.exports = {
  fileStorage, resoudre, cheminPour, validerFichier, racine,
  StorageError, TAILLE_MAX, categorieMedia, typeAccepte,
  IMAGES_ACCEPTEES, PIECES_JOINTES_ACCEPTEES,
}
