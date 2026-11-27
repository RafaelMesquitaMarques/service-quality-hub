// Routes des photos d'occurrence — imbriquées sous
// /api/occurrences/:id/photos, comme les lignes.
//
// À NE PAS CONFONDRE avec `routes/photos.js`, l'ancien module monté sous
// /api/tickets/:ticketId/photos : celui-là dépose dans le seau Supabase, qui
// est PUBLIC. Ici les fichiers vivent sur le partage interne et ne sortent que
// par `/content`, derrière l'authentification. L'ancien reste en place le
// temps de la bascule ; personne ne l'appelle.

const express = require('express')
const multer = require('multer')

const router = express.Router({ mergeParams: true })
const { requireCan } = require('../middleware/authorize')
const { gardeUuidParam, exigerUuids, estUuid } = require('../middleware/uuid')
const { getKnex } = require('../db/knex')
const { photoRepository } = require('../photos/repository')
const { fileStorage, TAILLE_MAX, categorieMedia } = require('../photos/storage')
const { listPhotos, getPhoto, attachPhoto, replacePhotoContent, deletePhoto } = require('../photos/service')
const { ValidationError } = require('../errors')

// `requireAuth` vient du routeur parent. `id` vient de son chemin de montage,
// donc `router.param` ne s'y déclenche pas (voir middleware/uuid.js).
router.use(exigerUuids('id'))
router.param('photoId', gardeUuidParam)

// Le fichier transite par la mémoire : il part aussitôt sur le partage, et le
// garder en mémoire évite un fichier temporaire de plus à nettoyer. La borne
// de taille est la même que celle du service, posée ici pour que multer
// interrompe la lecture au lieu de tout avaler d'abord.
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: TAILLE_MAX, files: 1 },
})

/** Multer signale ses refus par des codes ; ce sont des 400, pas des pannes. */
function recevoirFichier(req, res, next) {
  upload.single('file')(req, res, (err) => {
    if (!err) return next()
    if (err.code === 'LIMIT_FILE_SIZE') {
      return next(new ValidationError(
        `Fichier trop volumineux (maximum ${TAILLE_MAX / 1024 / 1024} Mo)`))
    }
    if (err instanceof multer.MulterError) {
      return next(new ValidationError(`Envoi refusé : ${err.code}`))
    }
    next(err)
  })
}

/**
 * GET /api/occurrences/:id/photos
 *
 * `?line_id=<uuid>` pour les photos d'une ligne, `?line_id=none` pour celles
 * de l'en-tête — c'est la distinction que fait l'écran, qui a une galerie en
 * haut et une par ligne.
 */
router.get('/', requireCan('read', 'photos'), async (req, res) => {
  const brut = req.query.line_id
  let lineId
  if (brut === 'none' || brut === 'null') lineId = null
  else if (brut !== undefined && brut !== '') {
    if (!estUuid(brut)) throw new ValidationError('line_id doit être un identifiant')
    lineId = brut
  }

  const photos = await listPhotos({
    repo: photoRepository(getKnex()), occurrenceId: req.params.id, lineId,
  })
  res.json({ photos, total: photos.length })
})

/**
 * POST /api/occurrences/:id/photos — champ `file`, éventuellement `line_id`.
 *
 * Le fichier part sur le partage AVANT la ligne : si la ligne échoue, on
 * efface le fichier, et au pire il reste un orphelin qui ne coûte que de
 * l'espace. Dans l'autre ordre, une panne laisserait une vignette cassée.
 */
router.post('/', requireCan('create', 'photos'), recevoirFichier, async (req, res) => {
  if (!req.file) throw new ValidationError('Aucun fichier reçu (champ « file »)')

  const brut = (req.body && req.body.line_id) || null
  if (brut && !estUuid(brut)) throw new ValidationError('line_id doit être un identifiant')

  const resultat = await getKnex().transaction((trx) =>
    attachPhoto({
      repo: photoRepository(trx),
      storage: fileStorage(),
      occurrenceId: req.params.id,
      lineId: brut,
      file: req.file,
      user: req.user,
    }))

  res.status(201).json({ photo: resultat.photo })
})

/**
 * GET /api/occurrences/:id/photos/:photoId/content — le fichier lui-même.
 *
 * C'est tout l'intérêt de la tranche : aujourd'hui le seau est public et
 * l'URL suffit. Ici il faut une session, et la réponse est marquée privée pour
 * qu'aucun intermédiaire ne la mette en cache partagé.
 *
 * Sept lignes de `ticket_photos` pointent vers des fichiers absents du seau
 * (relevé du 2026-11-18). Un fichier manquant répond donc 404, pas 500 : la
 * ligne existe, le fichier non, et ce n'est pas une panne du serveur.
 */
router.get('/:photoId/content', requireCan('read', 'photos'), async (req, res, next) => {
  const photo = await getPhoto({
    repo: photoRepository(getKnex()),
    occurrenceId: req.params.id,
    photoId: req.params.photoId,
  })
  if (!photo.path) return res.status(404).json({ error: 'Fichier introuvable' })

  const storage = fileStorage()
  res.setHeader('Content-Type', photo.mime_type || 'application/octet-stream')
  res.setHeader('Cache-Control', 'private, max-age=3600')

  // `inline` SEULEMENT pour ce qui s'affiche vraiment. Servi `inline` sur
  // l'origine de l'application, un fichier déposé par un utilisateur s'exécute
  // là où le jeton de session vit, dans `localStorage` — un SVG suffit, et
  // `image/svg+xml` passait la validation d'avant. Tout le reste part en
  // téléchargement.
  //
  // L'en-tête est posé MÊME SANS NOM de fichier : sans en-tête du tout, le
  // navigateur affiche. C'était le cas de toute ligne dont `name` est NULL.
  const afficher = categorieMedia(photo.mime_type, photo.path) !== 'file'
  // Le nom d'origine vient de l'utilisateur : tout ce qui pourrait fermer la
  // chaîne entre guillemets est retiré.
  const sur = photo.name ? String(photo.name).replace(/[^\w.\- ]/g, '_') : ''
  res.setHeader('Content-Disposition',
    (afficher ? 'inline' : 'attachment') + (sur ? `; filename="${sur}"` : ''))

  const flux = storage.createReadStream(photo.path)
  flux.on('error', (err) => {
    if (res.headersSent) return res.destroy()
    if (err.code === 'ENOENT') return res.status(404).json({ error: 'Fichier introuvable' })
    next(err)
  })
  flux.pipe(res)
})

/**
 * DELETE /api/occurrences/:id/photos/:photoId
 *
 * La ligne part dans la transaction, le fichier APRÈS le commit. Un échec
 * d'effacement ne doit pas défaire une suppression déjà validée : il laisse un
 * fichier que plus rien ne référence.
 */
/**
 * PUT /api/occurrences/:id/photos/:photoId/content — remplace le fichier.
 *
 * L'annotation d'une photo : la ligne garde son identifiant, son rattachement
 * a sa ligne d'occurrence et sa place dans l'ecran ; seul le fichier change.
 *
 * Meme ordonnancement que partout ailleurs dans cette tranche : le nouveau
 * fichier est ecrit AVANT la ligne, puis l'ANCIEN est efface APRES le commit.
 * L'effacer avant rendrait une coupure irreparable — la ligne pointerait vers
 * un fichier qui n'existe plus, et l'original serait deja parti.
 */
router.put('/:photoId/content', requireCan('update', 'photos'), recevoirFichier,
  async (req, res) => {
    if (!req.file) throw new ValidationError('Aucun fichier recu (champ « file »)')

    const resultat = await getKnex().transaction((trx) =>
      replacePhotoContent({
        repo: photoRepository(trx),
        storage: fileStorage(),
        occurrenceId: req.params.id,
        photoId: req.params.photoId,
        file: req.file,
      }))

    let ancienEfface = false
    if (resultat.ancienChemin) {
      try {
        ancienEfface = await fileStorage().remove(resultat.ancienChemin)
      } catch (e) {
        // La ligne pointe deja vers le nouveau fichier : l'ancien ne gene
        // personne, il occupe seulement de la place. On le dit sans echouer.
        console.warn(`photo ${req.params.photoId} : ancien fichier non efface — ${e.message}`)
      }
    }

    res.json({ photo: resultat.photo, previousFileRemoved: ancienEfface })
  })

router.delete('/:photoId', requireCan('delete', 'photos'), async (req, res) => {
  const resultat = await getKnex().transaction((trx) =>
    deletePhoto({
      repo: photoRepository(trx),
      occurrenceId: req.params.id,
      photoId: req.params.photoId,
    }))

  let fichierEfface = false
  if (resultat.storagePath) {
    try {
      fichierEfface = await fileStorage().remove(resultat.storagePath)
    } catch (e) {
      // La ligne est supprimée, c'est acquis. On le dit sans faire échouer.
      console.warn(`photo ${resultat.photo.id} : fichier non efface — ${e.message}`)
    }
  }

  res.json({ deleted: resultat.photo.id, fileRemoved: fichierEfface })
})

module.exports = router
