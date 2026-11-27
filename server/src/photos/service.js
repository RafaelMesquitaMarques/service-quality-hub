// Les photos et vidéos des occurrences.
//
// Deux moitiés qui ne participent pas à la même unité de travail : une ligne
// en base, et un fichier sur le partage. Aucune transaction SQL ne couvre un
// système de fichiers, donc tout ce module consiste à choisir dans quel ORDRE
// faire les deux — et ce choix se fait toujours de la même façon : préférer
// un fichier orphelin, qui ne coûte que de l'espace, à une ligne qui pointe
// vers rien, qui casse un écran.
//
//   AJOUT        le fichier d'abord, la ligne ensuite. Si la ligne échoue, on
//                efface le fichier ; si cet effacement échoue à son tour, il
//                reste un fichier que personne ne référence.
//
//   SUPPRESSION  la ligne d'abord, le fichier APRÈS le commit. Le client fait
//                l'inverse — il efface le fichier puis la ligne — si bien
//                qu'un échec ensuite laisse une vignette cassée.
//
// C'est la même règle que pour `deleteOccurrence`, qui relève les chemins
// avant de supprimer et les rend à l'appelant pour qu'il les efface après.

const { NotFoundError } = require('../errors')
const { cheminPour, validerFichier, categorieMedia } = require('./storage')

/**
 * L'adresse par laquelle une photo se lit.
 *
 * RELATIVE, volontairement. Les 1 546 lignes existantes portent une URL
 * ABSOLUE vers `…supabase.co` : c'est précisément ce qui oblige à toutes les
 * réécrire au moment de la migration. Une adresse relative survit à un
 * changement de machine, de nom de domaine et de port.
 *
 * Et elle passe par l'application, donc derrière l'authentification. Le seau
 * Supabase est public aujourd'hui : n'importe qui ayant l'URL voit les photos
 * de réclamation client sans être connecté. Cette route ferme ça.
 */
function urlPour(occurrenceId, photoId) {
  return `/api/occurrences/${occurrenceId}/photos/${photoId}/content`
}

async function listPhotos({ repo, occurrenceId, lineId = undefined }) {
  if (!await repo.occurrenceExists(occurrenceId)) {
    throw new NotFoundError('Occurrence introuvable')
  }
  return repo.findByOccurrence(occurrenceId, { lineId })
}

/**
 * Retrouve une photo d'une occurrence donnée.
 *
 * L'adresse est imbriquée : une photo rattachée à une autre occurrence est
 * introuvable ici, 404 — pas « interdite », ce qui révélerait son existence.
 */
async function getPhoto({ repo, occurrenceId, photoId }) {
  const photo = await repo.findById(photoId)
  if (!photo || photo.ticket_id !== occurrenceId) {
    throw new NotFoundError('Photo introuvable')
  }
  return photo
}

/**
 * Ajoute une photo : le fichier, puis la ligne.
 *
 * Le chemin est fabriqué ici, jamais repris de la requête — seule l'extension
 * du nom d'origine survit, réduite à des lettres et des chiffres. Le nom
 * d'origine, lui, est conservé dans `name`, pour l'affichage et le
 * téléchargement.
 *
 * @returns { photo }
 */
async function attachPhoto({
  repo, storage, occurrenceId, lineId = null, file, user,
  now = () => Date.now(),
}) {
  if (!await repo.occurrenceExists(occurrenceId)) {
    throw new NotFoundError('Occurrence introuvable')
  }
  validerFichier(file)

  const chemin = cheminPour({
    occurrenceId, lineId, filename: file.originalname, now,
  })

  await storage.write(chemin, file.buffer)

  try {
    const photo = await repo.insert({
      ticket_id: occurrenceId,
      line_id: lineId,
      path: chemin,
      name: file.originalname || null,
      mime_type: file.mimetype,
      size_bytes: file.size,
      // `image`, `video` ou `file` — la même règle que celle qui décide
      // `inline` ou `attachment` à la lecture. Avant, tout ce qui n'était pas
      // une vidéo était rangé en « image », y compris un PDF : c'est ainsi que
      // les 55 pièces jointes de la production portent toutes `image`.
      media_type: categorieMedia(file.mimetype),
      uploaded_by: user ? user.id : null,
    })
    if (!photo) throw new Error('La création de la photo n\'a renvoyé aucune ligne')

    // L'adresse de lecture a besoin de l'identifiant, qui n'existe qu'après
    // l'insertion : deux écritures, mais dans la même transaction.
    const avecUrl = await repo.update(photo.id, { url: urlPour(occurrenceId, photo.id) })
    return { photo: avecUrl || photo }
  } catch (e) {
    // La ligne n'a pas pu être écrite : le fichier qu'on vient de déposer ne
    // sert plus à personne. Au pire il reste, et ne coûte que de l'espace.
    await storage.remove(chemin).catch(() => {})
    throw e
  }
}

/**
 * Remplace le CONTENU d'une photo existante — l'annotation.
 *
 * La ligne garde son identifiant et sa ligne d'occurrence ; seul le fichier
 * change. C'est ce qui manquait pour que l'annotation cesse d'écrire dans le
 * seau public : l'imiter avec « créer puis supprimer » aurait fait deux
 * écritures sans transaction, dont l'échec de la seconde laisse la photo en
 * double.
 *
 * UN NOUVEAU CHEMIN, JAMAIS UNE RÉÉCRITURE EN PLACE. Écraser le fichier
 * existant détruirait l'original avant de savoir si le nouveau s'écrit
 * entièrement : une coupure laisserait la ligne pointant vers un fichier
 * tronqué, c'est-à-dire une image cassée à la place de la photo d'origine.
 * Avec un nouveau chemin, le pire cas est un fichier de plus.
 *
 * L'ANCIEN CHEMIN EST RENDU, PAS EFFACÉ. Même discipline que `deletePhoto` :
 * c'est à l'appelant de l'effacer une fois la transaction validée.
 *
 * Effet de bord utile : l'adresse est recalculée. Pour une ligne déjà migrée
 * elle ne change pas — elle se déduit de l'occurrence et de l'identifiant, qui
 * ne bougent pas. Mais pour une ligne qui porte encore une URL absolue vers le
 * seau, annoter la fait PASSER sur le partage, ce qui est exactement ce qu'on
 * veut.
 *
 * @returns { photo, ancienChemin }
 */
async function replacePhotoContent({
  repo, storage, occurrenceId, photoId, file, now = () => Date.now(),
}) {
  // Lève 404 si la photo n'existe pas, ou appartient à une autre occurrence.
  const avant = await getPhoto({ repo, occurrenceId, photoId })
  validerFichier(file)

  const chemin = cheminPour({
    occurrenceId, lineId: avant.line_id || null, filename: file.originalname, now,
  })

  await storage.write(chemin, file.buffer)

  try {
    const photo = await repo.update(photoId, {
      path: chemin,
      name: file.originalname || avant.name || null,
      mime_type: file.mimetype,
      size_bytes: file.size,
      media_type: categorieMedia(file.mimetype),
      url: urlPour(occurrenceId, photoId),
    })
    if (!photo) throw new NotFoundError('Photo introuvable')

    // Rien à effacer si le nom tiré du nouveau fichier retombe sur le même
    // chemin : effacer vaudrait alors suppression de ce qu'on vient d'écrire.
    const ancienChemin = avant.path && avant.path !== chemin ? avant.path : null
    return { photo, ancienChemin }
  } catch (e) {
    // La ligne n'a pas bougé : le fichier qu'on vient de déposer ne sert plus.
    await storage.remove(chemin).catch(() => {})
    throw e
  }
}

/**
 * Supprime une photo : la ligne maintenant, le fichier après le commit.
 *
 * Le chemin est RENDU, pas effacé — c'est à l'appelant de le faire une fois la
 * transaction validée. Si le fichier survit, il ne coûte que de l'espace ; si
 * on l'effaçait d'abord et que la transaction échouait, l'écran afficherait
 * une vignette cassée pour toujours.
 *
 * @returns { photo, storagePath }
 */
async function deletePhoto({ repo, occurrenceId, photoId }) {
  const photo = await getPhoto({ repo, occurrenceId, photoId })

  const supprimee = await repo.remove(photoId)
  if (!supprimee) throw new NotFoundError('Photo introuvable')

  return { photo: supprimee, storagePath: photo.path || null }
}

module.exports = {
  listPhotos, getPhoto, attachPhoto, replacePhotoContent, deletePhoto, urlPour,
}
