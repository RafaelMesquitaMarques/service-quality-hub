// Les référentiels — premier écran branché sur la couche API.
//
// Deux chemins, choisis par le drapeau `VITE_API_AREAS` : la couche API, ou
// Supabase en direct comme aujourd'hui. Les deux rendent exactement la même
// forme, pour que l'écran n'ait pas à savoir lequel il utilise.
//
// Pourquoi les référentiels en premier : c'est le plus petit écran qui exerce
// les quatre verbes, il est réservé aux administrateurs, et une panne y est
// contenue — personne ne saisit de réclamation depuis cette page.
//
// Une différence de comportement est VOULUE et visible quand le drapeau est
// levé : supprimer une entrée encore utilisée répond 409 au lieu de réussir en
// silence. C'est tout l'intérêt de la bascule — côté Supabase, la suppression
// passe et laisse des valeurs orphelines dans les occurrences.

import { supabase } from './supabase'
import { api, usesApi } from './apiClient'

const ZONE = 'registries'

/** Le nom de la table EST le nom de la ressource côté API (/api/brands…). */
export const registriesApi = {
  /**
   * @param {string} table
   * @param {{activeOnly?: boolean}} options  n'écoute QUE les entrées actives,
   *   pour les écrans qui proposent de choisir (les colonnes de la grille des
   *   revenus, par exemple). Le filtre est `active = true` des deux côtés :
   *   une entrée dont `active` est NULL reste exclue, comme avant.
   */
  async list(table, { activeOnly = false } = {}) {
    if (usesApi(ZONE)) {
      const reponse = await api.get(`/api/${table}`, activeOnly ? { active: 'true' } : undefined)
      return reponse?.entries || []
    }
    let requete = supabase.from(table).select('*').order('name')
    if (activeOnly) requete = requete.eq('active', true)
    const { data, error } = await requete
    if (error) throw error
    return data || []
  },

  async create(table, payload) {
    if (usesApi(ZONE)) {
      const reponse = await api.post(`/api/${table}`, payload)
      return reponse?.entry || null
    }
    const { error } = await supabase.from(table).insert(payload)
    if (error) throw error
    return null
  },

  async update(table, id, payload) {
    if (usesApi(ZONE)) {
      // `updated_at` n'est pas envoyé : le serveur le pose lui-même, et une
      // colonne inconnue reviendrait dans `rejectedFields`.
      const reponse = await api.patch(`/api/${table}/${id}`, payload)
      return reponse?.entry || null
    }
    const { error } = await supabase.from(table)
      .update({ ...payload, updated_at: new Date().toISOString() }).eq('id', id)
    if (error) throw error
    return null
  },

  async remove(table, id) {
    if (usesApi(ZONE)) return api.del(`/api/${table}/${id}`)
    const { error } = await supabase.from(table).delete().eq('id', id)
    if (error) throw error
    return null
  },
}

export default registriesApi
