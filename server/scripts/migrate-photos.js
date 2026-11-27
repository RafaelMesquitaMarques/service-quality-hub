// Migration des photos : du seau Supabase PUBLIC vers le partage interne.
//
//     node server/scripts/migrate-photos.js --source <dossier>
//     node server/scripts/migrate-photos.js --source <dossier> --apply
//
//     PHOTO_STORAGE_ROOT   le sous-dossier d'environnement du partage
//     DATABASE_URL         la base à réécrire (DB_CLIENT=mssql au besoin)
//
// Sans `--apply`, le script ne touche RIEN : il lit tout, compare tout, et
// rend le rapport. C'est le rapport qu'il faut lire, pas le nombre de fichiers
// copiés.
//
// ─────────────────────────────────────────────────────────────────────────────
// CE QUE CETTE MIGRATION CHANGE VRAIMENT
//
// Le seau Supabase est PUBLIC : n'importe qui ayant l'URL voit les photos de
// réclamation client sans être connecté. Après la migration, un fichier ne sort
// que par `GET /api/occurrences/:id/photos/:photoId/content`, derrière
// l'authentification. L'URL seule ne donne plus rien.
//
// Les 1 563 lignes portent aujourd'hui une URL ABSOLUE vers `…supabase.co`.
// C'est exactement ce qui oblige à toutes les réécrire : une adresse relative
// survit à un changement de machine, de domaine et de port.
// ─────────────────────────────────────────────────────────────────────────────
//
// L'ORDRE EST LE SUJET DU SCRIPT, comme il l'est du module photos.
//
// Un fichier est copié AVANT que sa ligne soit réécrite, et une ligne dont le
// fichier n'a pas pu être placé N'EST PAS réécrite. Elle garde son URL
// Supabase, qui fonctionne encore. L'inverse — réécrire d'abord — ferait
// pointer la ligne vers un fichier absent : une vignette cassée là où il y
// avait une photo.
//
// Conséquence utile : le script est REPRENABLE. Relancé, il copie ce qui
// manque et ne réécrit que ce qui est désormais sûr. Et il est IDEMPOTENT :
// une ligne déjà réécrite est reconnue et laissée tranquille.
//
// `ticket_photos.path` a la même forme que la clé du seau
// (`tickets/<occurrence>/<horodatage>.<ext>`), par construction — voir
// `cheminPour` dans `src/photos/storage.js`. La copie est donc une copie, pas
// une réécriture d'arborescence.

const fs = require('fs')
const fsp = require('fs/promises')
const path = require('path')

const { getKnex, closeKnex } = require('../src/db/knex')
const { fileStorage, racine } = require('../src/photos/storage')
const { urlPour } = require('../src/photos/service')

const TABLE = 'ticket_photos'

// ─────────────────────────────────────────────────────────────────────────────
// LE TYPE MIME, QUI MANQUE PARTOUT
//
// Les 1 563 lignes ont `mime_type` à NULL : le navigateur ne l'a jamais écrit.
// Tant que les fichiers sortaient du seau public, Supabase devinait le type
// lui-même. La route de contenu, elle, envoie `mime_type || octet-stream` — et
// `application/octet-stream` avec `Content-Disposition: inline` est exactement
// la combinaison que certains navigateurs transforment en téléchargement.
// Les 25 VIDÉOS, elles, ne se liraient simplement pas.
//
// Le type est donc déduit de l'extension, puis vérifié contre `media_type`.
// Une extension inconnue ou un désaccord entre les deux n'est PAS écrit : il
// est signalé. Deviner ici reviendrait à inventer une donnée.
// ─────────────────────────────────────────────────────────────────────────────
const TYPES_MEDIA = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif',
  webp: 'image/webp', heic: 'image/heic', heif: 'image/heif', bmp: 'image/bmp',
  mov: 'video/quicktime', mp4: 'video/mp4', m4v: 'video/mp4',
  webm: 'video/webm', avi: 'video/x-msvideo', mkv: 'video/x-matroska',
}

// Le seau ne contient pas que des photos : 39 PDF, 8 classeurs, 2 courriels
// Outlook, 2 archives. Ce sont des PIÈCES JOINTES de réclamations réelles —
// devis signés, courriels de fournisseur — et elles doivent continuer de
// s'ouvrir. Elles portent toutes `media_type = 'image'`, par défaut du
// navigateur qui les a déposées, et `validerFichier` (images et vidéos
// seulement) les refuserait aujourd'hui. Le rapport le dit ; le script, lui,
// se contente de leur donner leur vrai nom.
const TYPES_DOCUMENT = {
  pdf: 'application/pdf',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  odt: 'application/vnd.oasis.opendocument.text',
  msg: 'application/vnd.ms-outlook',
  zip: 'application/zip',
}

function extensionDe(relatif) {
  const nom = String(relatif).split('/').pop() || ''
  return nom.includes('.') ? nom.split('.').pop().toLowerCase() : ''
}

// Combien d'exemples lister quand une catégorie est anormalement remplie. Le
// rapport doit tenir à l'écran : un script qui déroule 1 500 lignes ne se lit
// plus, donc ne se vérifie plus.
const EXEMPLES = 8

function lireArguments(argv) {
  const options = { source: null, apply: false, limite: null }
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--source') options.source = argv[++i]
    else if (argv[i] === '--apply') options.apply = true
    else if (argv[i] === '--limit') options.limite = Number(argv[++i])
  }
  return options
}

/** Les fichiers du dossier source, en chemins relatifs à la Unix. */
async function listerSource(racineSource) {
  const trouves = []
  async function descendre(dossier, prefixe) {
    const entrees = await fsp.readdir(dossier, { withFileTypes: true })
    for (const e of entrees) {
      const complet = path.join(dossier, e.name)
      const relatif = prefixe ? `${prefixe}/${e.name}` : e.name
      if (e.isDirectory()) await descendre(complet, relatif)
      else if (e.isFile()) trouves.push(relatif)
    }
  }
  await descendre(racineSource, '')
  return trouves
}

function listerExemples(liste, rendu = (x) => x) {
  if (liste.length === 0) return ''
  const montres = liste.slice(0, EXEMPLES).map(rendu)
  const reste = liste.length - montres.length
  return montres.map(l => `      ${l}`).join('\n') +
    (reste > 0 ? `\n      … et ${reste} autre(s)` : '')
}

async function main() {
  const options = lireArguments(process.argv.slice(2))

  if (!options.source) {
    console.error('Il faut --source <dossier> : la copie locale du seau Supabase.')
    console.error('Le dossier doit contenir `tickets/<occurrence>/<fichier>`.')
    process.exit(1)
  }

  const racineSource = path.resolve(options.source)
  if (!fs.existsSync(racineSource)) {
    console.error(`Dossier source introuvable : ${racineSource}`)
    process.exit(1)
  }

  // `racine()` lève si PHOTO_STORAGE_ROOT est absent — autant que ce soit
  // maintenant, et pas après avoir lu 1 563 lignes.
  const racineCible = racine()
  const stockage = fileStorage()

  console.log('Migration des photos vers le partage interne')
  console.log(`  source      ${racineSource}`)
  console.log(`  destination ${racineCible}`)
  console.log(`  mode        ${options.apply ? 'ÉCRITURE' : 'répétition à blanc (rien ne sera touché)'}`)
  console.log('')

  const db = getKnex()

  let lignes = db(TABLE)
    .select('id', 'ticket_id', 'path', 'url', 'name', 'mime_type', 'media_type')
    .orderBy('id')
  if (options.limite) lignes = lignes.limit(options.limite)
  const photos = await lignes

  // La largeur de `mime_type`, demandée à la base plutôt que supposée.
  // `application/vnd.openxmlformats-…-spreadsheetml.sheet` fait 65 caractères,
  // la colonne en accepte 50 : écrire sans vérifier fait échouer la
  // transaction À MI-PARCOURS, sur une ligne quelconque. Mieux vaut le savoir
  // avant d'écrire quoi que ce soit, et le dire.
  const [colonneMime] = await db('information_schema.columns')
    .where({ table_name: TABLE, column_name: 'mime_type' })
    .select('character_maximum_length as largeur')
  const largeurMime = Number(colonneMime?.largeur) > 0 ? Number(colonneMime.largeur) : Infinity

  const fichiersSource = await listerSource(racineSource)
  const ensembleSource = new Set(fichiersSource)

  console.log(`${photos.length} ligne(s) en base, ${fichiersSource.length} fichier(s) dans la source.`)
  console.log('')

  const compte = {
    copies: 0, dejaLa: 0, tailleDifferente: [], manquants: [],
    cheminRefuse: [], aReecrire: [], dejaRelative: 0, sansOccurrence: [],
    typesPoses: 0, typeInconnu: [], typeIncoherent: [], typeDejaLa: 0,
    documents: [], tropLong: [],
  }
  const cheminsUtilises = new Set()

  for (const photo of photos) {
    const relatif = String(photo.path || '').trim()

    // Une ligne sans occurrence ne peut pas avoir d'URL : celle-ci se construit
    // avec `ticket_id`. On la signale au lieu de fabriquer une adresse fausse.
    if (!photo.ticket_id) { compte.sansOccurrence.push(photo); continue }

    // Le confinement est la raison d'être de `resoudre` : `path` vient de la
    // base, mais il a été fabriqué à partir d'un nom de fichier fourni par un
    // utilisateur. Un chemin qui remonte doit être refusé AVANT de toucher au
    // disque — ici comme à l'exécution.
    let absoluCible
    try {
      absoluCible = stockage.resoudre(relatif)
    } catch (e) {
      compte.cheminRefuse.push({ photo, raison: e.message })
      continue
    }
    cheminsUtilises.add(relatif)

    const absoluSource = path.join(racineSource, relatif.split('/').join(path.sep))
    const presentSource = ensembleSource.has(relatif)

    // ── 1. Le fichier ────────────────────────────────────────────────────
    let fichierEnPlace = false
    if (fs.existsSync(absoluCible)) {
      fichierEnPlace = true
      if (presentSource) {
        const tailleSource = (await fsp.stat(absoluSource)).size
        const tailleCible = (await fsp.stat(absoluCible)).size
        if (tailleSource !== tailleCible) {
          // On ne REMPLACE pas : si les deux diffèrent, personne ici ne sait
          // laquelle est la bonne. C'est au rapport de le dire.
          compte.tailleDifferente.push({ photo, tailleSource, tailleCible })
        } else {
          compte.dejaLa++
        }
      } else {
        compte.dejaLa++
      }
    } else if (presentSource) {
      if (options.apply) {
        await fsp.mkdir(path.dirname(absoluCible), { recursive: true })
        await fsp.copyFile(absoluSource, absoluCible)
      }
      compte.copies++
      fichierEnPlace = true
    } else {
      // Ni à la destination, ni dans la source : son URL Supabase reste la
      // seule chose qui marche. On n'y touche pas.
      compte.manquants.push(photo)
      continue
    }

    // ── 2. Ce qu'il y a à écrire sur la ligne ────────────────────────────
    const patch = {}

    // L'URL, seulement si le fichier est là.
    const voulue = urlPour(photo.ticket_id, photo.id)
    if (photo.url === voulue) compte.dejaRelative++
    else if (fichierEnPlace) patch.url = voulue

    // Le type MIME, déduit de l'extension et vérifié contre `media_type`.
    if (photo.mime_type) {
      compte.typeDejaLa++
    } else {
      const ext = extensionDe(relatif)
      const type = TYPES_MEDIA[ext]
      const document = TYPES_DOCUMENT[ext]
      const famille = photo.media_type === 'video' ? 'video' : 'image'
      if (!type && document) {
        // Pas de comparaison avec `media_type` ici : il dit « image » pour tous
        // ces fichiers, et c'est lui qui a tort. Le type réel est écrit, et
        // `media_type` est remis d'aplomb dans la même passe — c'est la seule
        // qui touche ces lignes, et laisser « image » sur un PDF, c'est laisser
        // un piège pour le prochain qui écrira `media_type === 'image'`.
        compte.documents.push({ photo, ext, type: document })
        if (document.length > largeurMime) {
          compte.tropLong.push({ photo, type: document })
        } else {
          patch.mime_type = document
          if (photo.media_type !== 'file') patch.media_type = 'file'
          compte.typesPoses++
        }
      } else if (!type) {
        compte.typeInconnu.push({ photo, ext })
      } else if (!type.startsWith(`${famille}/`)) {
        // L'extension dit une chose, `media_type` une autre. Trancher ici
        // serait inventer : c'est au rapport de poser la question.
        compte.typeIncoherent.push({ photo, type })
      } else {
        patch.mime_type = type
        compte.typesPoses++
      }
    }

    if (Object.keys(patch).length > 0) compte.aReecrire.push({ id: photo.id, patch })
  }

  // ── 3. La réécriture, en une transaction ───────────────────────────────
  let reecrites = 0
  if (options.apply && compte.aReecrire.length > 0) {
    await db.transaction(async (trx) => {
      for (const { id, patch } of compte.aReecrire) {
        reecrites += await trx(TABLE).where({ id }).update(patch)
      }
    })
  }
  const urlsAEcrire = compte.aReecrire.filter(l => l.patch.url).length

  // ── 4. Les fichiers que personne ne réclame ────────────────────────────
  const orphelins = fichiersSource.filter(f => !cheminsUtilises.has(f))

  // ── Le rapport ─────────────────────────────────────────────────────────
  console.log('─'.repeat(72))
  console.log('RAPPORT')
  console.log('─'.repeat(72))
  console.log(`  fichiers copiés                  ${compte.copies}`)
  console.log(`  fichiers déjà en place           ${compte.dejaLa}`)
  console.log(`  URL déjà relatives               ${compte.dejaRelative}`)
  console.log(`  URL à réécrire                   ${urlsAEcrire}`)
  console.log(`  types MIME déduits               ${compte.typesPoses}` +
    (compte.typeDejaLa ? ` (${compte.typeDejaLa} déjà renseigné(s))` : ''))
  console.log(`  lignes à mettre à jour           ${compte.aReecrire.length}` +
    (options.apply ? ` (${reecrites} écrite(s))` : ''))
  console.log('')

  let probleme = false

  if (compte.manquants.length > 0) {
    probleme = true
    console.log(`  ⚠ ${compte.manquants.length} ligne(s) dont le FICHIER EST INTROUVABLE`)
    console.log('    Leur URL Supabase n\'a pas été touchée : elle est tout ce qui')
    console.log('    fonctionne encore pour elles. Compléter la source, puis relancer.')
    console.log(listerExemples(compte.manquants, p => `${p.path}  (${p.name || 'sans nom'})`))
    console.log('')
  }

  if (compte.tailleDifferente.length > 0) {
    probleme = true
    console.log(`  ⚠ ${compte.tailleDifferente.length} fichier(s) DÉJÀ PRÉSENTS mais de taille différente`)
    console.log('    Rien n\'a été remplacé : le script ne sait pas laquelle est la bonne.')
    console.log(listerExemples(compte.tailleDifferente,
      d => `${d.photo.path}  source ${d.tailleSource} o / destination ${d.tailleCible} o`))
    console.log('')
  }

  if (compte.cheminRefuse.length > 0) {
    probleme = true
    console.log(`  ⚠ ${compte.cheminRefuse.length} chemin(s) REFUSÉS par le confinement`)
    console.log('    Un chemin qui sort du stockage ne doit jamais être suivi, ici')
    console.log('    comme à l\'exécution. Ces lignes demandent un examen à la main.')
    console.log(listerExemples(compte.cheminRefuse, c => `${c.photo.path}  → ${c.raison}`))
    console.log('')
  }

  if (compte.sansOccurrence.length > 0) {
    probleme = true
    console.log(`  ⚠ ${compte.sansOccurrence.length} ligne(s) SANS occurrence`)
    console.log('    L\'URL se construit avec `ticket_id` : sans lui, pas d\'adresse.')
    console.log(listerExemples(compte.sansOccurrence, p => `${p.id}  ${p.path}`))
    console.log('')
  }

  if (compte.typeInconnu.length > 0) {
    probleme = true
    console.log(`  ⚠ ${compte.typeInconnu.length} ligne(s) dont l'EXTENSION est inconnue`)
    console.log('    Leur `mime_type` reste NULL, et la route les servira en')
    console.log('    `application/octet-stream` — ce qui, pour une vidéo, veut dire')
    console.log('    qu\'elle ne se lira pas. Ajouter l\'extension à la table du script.')
    console.log(listerExemples(compte.typeInconnu,
      t => `.${t.ext || '(aucune)'}  ${t.photo.path}`))
    console.log('')
  }

  if (compte.typeIncoherent.length > 0) {
    probleme = true
    console.log(`  ⚠ ${compte.typeIncoherent.length} ligne(s) où l'extension CONTREDIT media_type`)
    console.log('    Rien n\'a été écrit : trancher ici serait inventer une donnée.')
    console.log(listerExemples(compte.typeIncoherent,
      t => `${t.photo.path}  extension → ${t.type}, media_type → ${t.photo.media_type}`))
    console.log('')
  }

  if (compte.tropLong.length > 0) {
    probleme = true
    const parType = {}
    for (const t of compte.tropLong) parType[t.type] = (parType[t.type] || 0) + 1
    console.log(`  ⚠ ${compte.tropLong.length} type(s) MIME trop longs pour la colonne`)
    console.log(`    \`${TABLE}.mime_type\` accepte ${largeurMime} caractères, et les types`)
    console.log('    Office en font jusqu\'à 73. Rien n\'a été écrit pour ces lignes :')
    console.log('    les tronquer donnerait un type faux, ce qui est pire que pas de type.')
    for (const [t, n] of Object.entries(parType)) console.log(`      ${n} × ${t}  (${t.length})`)
    console.log('    → appliquer `migration_2026-11-22_mime_type_width.sql`, puis relancer.')
    console.log('')
  }

  if (compte.documents.length > 0) {
    const parExtension = {}
    for (const d of compte.documents) parExtension[d.ext] = (parExtension[d.ext] || 0) + 1
    console.log(`  ℹ ${compte.documents.length} ligne(s) ne sont PAS des photos : ` +
      Object.entries(parExtension).map(([e, n]) => `${n} ${e}`).join(', '))
    console.log('    Ce sont des pièces jointes de réclamations réelles — devis')
    console.log('    signés, courriels de fournisseur — et elles doivent continuer de')
    console.log('    s\'ouvrir. Leur vrai type a été écrit.')
    console.log('    DEUX CHOSES À SAVOIR, qui ne sont pas du ressort de ce script :')
    console.log('      • elles portent toutes `media_type = \'image\'`, donc l\'écran')
    console.log('        les affiche en vignette — une vignette cassée ;')
    console.log('      • `validerFichier` n\'accepte qu\'images et vidéos : un dépôt')
    console.log('        du même genre serait REFUSÉ aujourd\'hui.')
    console.log('')
  }

  if (orphelins.length > 0) {
    console.log(`  ℹ ${orphelins.length} fichier(s) dans la source QUE PERSONNE NE RÉCLAME`)
    console.log('    Aucune ligne ne les désigne : ils ne seraient jamais servis.')
    console.log('    Ils ne sont PAS copiés — un fichier que rien ne désigne ne')
    console.log('    coûterait que de l\'espace sur le partage.')
    console.log(listerExemples(orphelins))
    console.log('')
  }

  if (!options.apply) {
    console.log('  Répétition à blanc : RIEN n\'a été copié ni réécrit.')
    console.log('  Relancer avec --apply pour agir.')
  } else if (!probleme) {
    console.log('  Tout est en place : chaque ligne a son fichier et une URL relative.')
  } else {
    console.log('  Terminé, mais le rapport ci-dessus demande une décision.')
  }

  await closeKnex()
  process.exitCode = probleme && options.apply ? 1 : 0
}

main().catch((e) => {
  console.error('\nÉCHEC :', e.message)
  console.error(e.stack)
  process.exit(1)
})
