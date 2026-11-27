// Les photos et vidéos d'une occurrence.
//
// Deux chemins, comme les autres adaptateurs — mais celui-ci est le seul dont
// la zone n'est PAS couverte par `all` : il faut écrire
// `VITE_API_AREAS=all,photos`. La raison est dans `ZONES_EXPLICITES`
// (`http.js`) : les photos sont la seule zone qui dépend de quelque chose en
// dehors de l'application, à savoir les fichiers réellement présents sur le
// partage interne. Les lever avant que ce soit fait ferait échouer chaque
// téléversement alors que l'ancien chemin marche.
//
// ─── Ce que la bascule change, et qui est tout l'intérêt ────────────────────
//
// Le seau Supabase est PUBLIC : l'URL d'une photo de réclamation suffit à la
// voir, sans être connecté. Par l'API, un fichier ne sort que derrière une
// session.
//
// Et l'ORDRE change aussi. Côté Supabase, l'écran téléverse le fichier, lit
// son URL publique, puis insère la ligne — trois allers-retours, dont deux
// peuvent échouer en laissant l'autre à moitié fait. Par l'API, c'est UNE
// requête : le serveur place le fichier, écrit la ligne dans la même unité de
// travail, et efface le fichier si la ligne échoue.
//
// Le CHEMIN du fichier est calculé par le serveur, pas ici. L'écran n'a donc
// plus à fabriquer `tickets/<occurrence>/<horodatage>.<ext>`, et ne peut plus
// se tromper de convention.

import { supabase } from './supabase'
import { api, usesApi } from './apiClient'
import { isVideoFile } from '../utils/media'

const ZONE = 'photos'
const TABLE = 'ticket_photos'
const SEAU = 'ticket-photos'

/** `none` demande les photos SANS ligne, que `undefined` ne distinguerait pas. */
function filtreLigne(lineId) {
  if (lineId === null) return 'none'
  return lineId || undefined
}

export const photosApi = {
  /**
   * @param {string} occurrenceId
   * @param {{lineId?: string|null}} options  `null` = seulement celles de
   *        l'en-tête ; absent = toutes.
   */
  list: async (occurrenceId, { lineId } = {}) => {
    if (!occurrenceId) return []

    if (usesApi(ZONE)) {
      const reponse = await api.get(`/api/occurrences/${occurrenceId}/photos`, {
        line_id: filtreLigne(lineId),
      })
      return reponse?.photos || []
    }

    let q = supabase.from(TABLE).select('*').eq('ticket_id', occurrenceId)
    if (lineId === null) q = q.is('line_id', null)
    else if (lineId) q = q.eq('line_id', lineId)
    const { data, error } = await q.order('created_at')
    if (error) throw error
    return data || []
  },

  /**
   * Téléverse un fichier DÉJÀ normalisé (HEIC converti, vidéo vérifiée — voir
   * `normalizeMediaFile`, qui reste côté écran parce qu'il touche au DOM).
   *
   * @returns la ligne créée, des deux côtés.
   */
  upload: async (occurrenceId, file, { lineId = null } = {}) => {
    if (usesApi(ZONE)) {
      const form = new FormData()
      form.append('file', file, file.name || 'photo.jpg')
      if (lineId) form.append('line_id', lineId)
      const reponse = await api.postForm(`/api/occurrences/${occurrenceId}/photos`, form)
      return reponse?.photo || null
    }

    // Le chemin d'origine : trois étapes, et la convention de nommage ici.
    const ext = (file.name || 'photo.jpg').split('.').pop().replace(/[^a-z0-9]/gi, '') || 'jpg'
    const suffixe = lineId ? `_line${lineId}` : ''
    const chemin = `tickets/${occurrenceId}/${Date.now()}${suffixe}.${ext}`

    const { error: errFichier } = await supabase.storage.from(SEAU)
      .upload(chemin, file, { contentType: file.type || undefined })
    if (errFichier) throw errFichier

    const { data: url } = supabase.storage.from(SEAU).getPublicUrl(chemin)
    const ligne = {
      ticket_id: occurrenceId,
      url: url.publicUrl,
      name: file.name,
      path: chemin,
      line_id: lineId,
      // Trois familles, pas deux : un PDF n'est pas une image. La definition
      // qui fait autorite est `categorieMedia` dans server/src/photos/storage.js
      // — cette branche-ci ecrit dans le seau et disparait avec le drapeau.
      media_type: isVideoFile(file) ? 'video'
        : /^image\//i.test(file.type || '') ? 'image' : 'file',
    }
    // PAS de `.select().single()` ici, et c'est deliberé. L'ancien code ne
    // relisait pas la ligne, aucun des appelants ne lit la valeur de retour, et
    // sous RLS une relecture apres ecriture demande une politique de SELECT qui
    // reconnaisse la ligne neuve. Si elle manquait, le televersement
    // PARAITRAIT echouer alors que la ligne est bien ecrite — la panne la plus
    // trompeuse de ce projet, et une dependance que ce chemin n'avait pas.
    const { error } = await supabase.from(TABLE).insert(ligne)
    if (error) throw error
    return null
  },

  /**
   * Remplace le CONTENU d'une photo : l'annotation.
   *
   * La ligne garde son identifiant et son rattachement ; seul le fichier
   * change. C'est la seule operation des photos qui demandait une route a
   * elle : l'imiter avec « creer puis supprimer » aurait fait deux ecritures
   * sans transaction, dont l'echec de la seconde laisse la photo en double.
   *
   * Cote API, le serveur ecrit un NOUVEAU fichier et efface l'ancien apres la
   * validation. Cote Supabase, l'ecran ecrase en place (`upsert`), faute de
   * mieux — c'est precisement ce que la bascule corrige.
   *
   * @param {Blob|File} fichier  l'image annotee
   * @param {{path?: string}} options  `path` ne sert qu'au chemin Supabase
   */
  replaceContent: async (occurrenceId, photoId, fichier, { path } = {}) => {
    if (usesApi(ZONE)) {
      const form = new FormData()
      form.append('file', fichier, fichier.name || 'annotation.jpg')
      const reponse = await api.putForm(
        `/api/occurrences/${occurrenceId}/photos/${photoId}/content`, form)
      return reponse?.photo || null
    }

    if (!path) throw new Error('chemin manquant pour remplacer le fichier')
    // Toujours le meme chemin de base, pour ne pas empiler les « _annotated ».
    const racine = path.replace(/_annotated(\.jpg)?$/, '').replace(/\.[^.]+$/, '')
    const nouveau = `${racine}_annotated.jpg`

    const { error: errFichier } = await supabase.storage.from(SEAU)
      .upload(nouveau, fichier, { upsert: true, contentType: 'image/jpeg' })
    if (errFichier) throw errFichier

    const { data: url } = supabase.storage.from(SEAU).getPublicUrl(nouveau)
    // Meme raison que pour l'ajout : pas de relecture, donc pas de dependance
    // a une politique de SELECT. Mais un UPDATE refuse par RLS ne leve RIEN —
    // il touche zero ligne — d'ou le controle des lignes affectees, qui est la
    // seule facon de distinguer « modifie » de « silencieusement refuse ».
    const { data, error } = await supabase.from(TABLE)
      .update({ url: url.publicUrl, path: nouveau })
      .eq('id', photoId).select('id')
    if (error) throw error
    if (!data || data.length === 0) {
      const e = new Error('nothing_saved'); e.code = 'NOTHING_SAVED'; throw e
    }
    return null
  },

  /**
   * Supprime la ligne ET le fichier.
   *
   * Les deux chemins vont dans un ORDRE INVERSE, volontairement. Côté API, la
   * ligne part d'abord et le fichier après la validation : un fichier orphelin
   * ne coûte que de l'espace, une ligne qui pointe vers rien casse un écran.
   * Côté Supabase, l'écran n'a pas de transaction, donc il efface le fichier
   * d'abord — sinon un échec de suppression du fichier laisserait la ligne
   * supprimée et le fichier public, c'est-à-dire la photo toujours visible.
   */
  remove: async (occurrenceId, photoId, { path } = {}) => {
    if (usesApi(ZONE)) {
      const reponse = await api.del(`/api/occurrences/${occurrenceId}/photos/${photoId}`)
      return { deleted: reponse?.deleted || photoId, fileRemoved: !!reponse?.fileRemoved }
    }

    if (path) await supabase.storage.from(SEAU).remove([path])
    const { error } = await supabase.from(TABLE).delete().eq('id', photoId)
    if (error) throw error
    return { deleted: photoId, fileRemoved: !!path }
  },
}
