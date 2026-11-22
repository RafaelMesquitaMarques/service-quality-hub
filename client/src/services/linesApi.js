// Les LIGNES d'occurrence — la tranche où la bascule change le plus de choses.
//
// Une ligne porte le coût et la classification. Le tableau de bord agrège les
// lignes, pas les en-têtes (« 1 événement = 1 ligne »). Trois règles vivaient
// dans le navigateur, et chaque écriture les enchaînait à la main :
//
//   1. écrire la ligne ;
//   2. écrire l'entrée d'audit (`line:*`, `line_added`, `line_removed`) ;
//   3. resynchroniser le titre de l'occurrence sur sa première ligne.
//
// Trois requêtes indépendantes : si la deuxième échoue, la ligne existe sans
// trace ; si la troisième échoue, le titre reste celui d'avant. Côté couche
// API, les trois tiennent dans UNE transaction — et c'est le serveur qui écrit
// l'audit, au lieu de la partie auditée.
//
// Deux champs ne sont donc plus envoyés quand le drapeau est levé :
//
//   - `cost_approx`, **dérivé** des trois postes moins le crédit fournisseur.
//     Le navigateur le calculait et la base acceptait n'importe quelle valeur ;
//     le serveur le recalcule et le refuse en entrée. Une seule source de
//     vérité pour le chiffre que lit tout le tableau de bord.
//   - `sort_order`, calculé côté serveur DANS la transaction. Le navigateur
//     lisait le rang maximum puis insérait : deux ajouts simultanés pouvaient
//     se donner le même rang.

import { supabase } from './supabase'
import { api, usesApi } from './apiClient'
import { logLineHistory, logLineEvent, syncOccurrenceTitle } from './api'

const ZONE = 'occurrences'

/** Les champs que le serveur dérive ou calcule : les envoyer serait les lui disputer. */
const DERIVES = ['cost_approx', 'sort_order']

function sansDerives(payload) {
  const propre = { ...payload }
  for (const champ of DERIVES) delete propre[champ]
  return propre
}

export const occurrenceHistoryApi = {
  /**
   * La piste d'audit d'une occurrence.
   *
   * Les deux chemins rendent la même forme, `changed_by_profile: { full_name }`
   * incluse : c'est ce que PostgREST rend pour une jointure, et ce que l'écran
   * lit. Une entrée sans auteur (import historique) garde `null`.
   */
  async list(occurrenceId) {
    if (usesApi(ZONE)) {
      const reponse = await api.get(`/api/occurrences/${occurrenceId}/history`)
      return reponse?.history || []
    }
    const { data, error } = await supabase
      .from('ticket_history')
      .select('*, changed_by_profile:user_profiles(full_name)')
      .eq('ticket_id', occurrenceId)
      .order('changed_at', { ascending: false })
    if (error) throw error
    return data || []
  },
}

export const linesApi = {
  /** Les lignes d'une occurrence, dans leur ordre d'affichage. */
  async list(occurrenceId) {
    if (usesApi(ZONE)) {
      const reponse = await api.get(`/api/occurrences/${occurrenceId}/lines`)
      return reponse?.lines || []
    }
    const { data, error } = await supabase
      .from('occurrence_lines').select('*').eq('occurrence_id', occurrenceId).order('sort_order')
    if (error) throw error
    return data || []
  },

  /**
   * Ajoute une ligne.
   * @param {Array} lignesExistantes  sert au seul chemin Supabase, pour le rang.
   */
  async create(occurrenceId, payload, { lignesExistantes = [] } = {}) {
    if (usesApi(ZONE)) {
      const reponse = await api.post(`/api/occurrences/${occurrenceId}/lines`, sansDerives(payload))
      return reponse?.line || null
    }

    const rangMax = lignesExistantes.reduce((m, l) => Math.max(m, l.sort_order), -1)
    const { error } = await supabase.from('occurrence_lines')
      .insert({ ...payload, occurrence_id: occurrenceId, sort_order: rangMax + 1 })
    if (error) throw error
    await logLineEvent(occurrenceId, 'line_added', payload.quality_issue || null)
    await syncOccurrenceTitle(occurrenceId)
    return null
  },

  /**
   * Modifie une ligne.
   * @param {object} avant   l'état de la ligne, pour le diff du chemin Supabase.
   * @param {string} titre   l'intitulé à inscrire dans l'audit (chemin Supabase).
   */
  async update(occurrenceId, avant, payload, titre) {
    if (usesApi(ZONE)) {
      // L'adresse est imbriquée : une ligne qui appartient à une autre
      // occurrence répond 404 au lieu d'être modifiée.
      const reponse = await api.patch(
        `/api/occurrences/${occurrenceId}/lines/${avant.id}`, sansDerives(payload))
      return reponse?.line || null
    }

    const { error } = await supabase.from('occurrence_lines')
      .update({ ...payload, updated_at: new Date().toISOString() }).eq('id', avant.id)
    if (error) throw error
    await logLineHistory(occurrenceId, avant, payload, titre)
    return null
  },

  /**
   * Supprime une ligne.
   * @param {object} supprimee  la ligne, pour nommer l'audit (chemin Supabase).
   */
  async remove(occurrenceId, lineId, { supprimee = null } = {}) {
    if (usesApi(ZONE)) {
      await api.del(`/api/occurrences/${occurrenceId}/lines/${lineId}`)
      return true
    }
    const { error } = await supabase.from('occurrence_lines').delete().eq('id', lineId)
    if (error) throw error
    await logLineEvent(occurrenceId, 'line_removed', supprimee?.quality_issue || null)
    await syncOccurrenceTitle(occurrenceId)
    return true
  },

  /**
   * Resynchronise le titre de l'occurrence sur sa première ligne.
   *
   * Sur le chemin de la couche API, c'est un NO-OP : le serveur l'a déjà fait,
   * dans la même transaction que l'écriture. L'appeler quand même ferait une
   * requête de plus pour rien — et le faire côté client rouvrirait la fenêtre
   * que la transaction venait de fermer.
   */
  async syncTitle(occurrenceId) {
    if (usesApi(ZONE)) return null
    return syncOccurrenceTitle(occurrenceId)
  },
}

export default linesApi
