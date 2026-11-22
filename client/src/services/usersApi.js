// Les COMPTES — la dernière tranche du front qui ne dépende de rien d'autre.
//
// Elle porte deux objets de base de données qui ne survivront pas au
// changement de moteur, et c'est ce qui la rend intéressante :
//
//   - le déclencheur `user_profiles_guard_privileges`, dont la vraie règle est
//     bien plus étroite que « chacun modifie son profil » : un compte NON
//     administrateur ne peut changer que sa LANGUE. Sans cette seconde
//     question, « chacun modifie son profil » voudrait dire « chacun se nomme
//     administrateur » ;
//   - `admin_remove_user`, qui supprime si possible et DÉSACTIVE sinon. Cinq
//     clés étrangères pointent vers `user_profiles` sans `ON DELETE` :
//     quiconque a créé une occurrence est indéboulonnable.
//
// Ce qui reste volontairement sur Supabase : l'INVITATION (une edge function),
// la réinitialisation de mot de passe et l'AVATAR (un seau de stockage). Les
// trois appartiennent à l'authentification et au stockage, deux chantiers
// encore ouverts — et `user_profiles.id` est une clé étrangère vers
// `auth.users(id)`, donc un profil ne peut pas exister sans compte d'auth.
//
// À noter sur la lecture : elle reste ouverte à tout compte actif (l'écran a
// besoin des noms partout pour afficher qui a créé quoi), mais ce qui est
// RENDU se resserre — un compte ordinaire ne reçoit plus ni les courriels ni
// les surcharges `perm_*` des autres.

import { supabase } from './supabase'
import { api, usesApi } from './apiClient'

const ZONE = 'users'

/**
 * Les refus que l'écran doit distinguer, ramenés au vocabulaire qu'il connaît.
 *
 * Côté Supabase, la fonction `admin_remove_user` lève des messages porteurs
 * (`cannot_delete_self`, `not_admin`…) et l'écran y cherche des sous-chaînes.
 * Côté couche API, le serveur répond 403 avec un `code` — c'est le même
 * besoin, sans la fragilité de chercher des morceaux de phrase française dans
 * un message qui, lui, est traduit.
 */
function enErreurConnue(e, parStatut = {}) {
  const code = e?.details?.code || parStatut[e?.status]
  if (code) {
    const connue = new Error(code)
    connue.code = code
    connue.status = e.status
    return connue
  }
  return e
}

export const usersApi = {
  /** Tous les comptes, le plus récent d'abord. `plant_name` est aplati des deux côtés. */
  users: async () => {
    if (usesApi(ZONE)) {
      const reponse = await api.get('/api/users')
      return { data: reponse?.users || [] }
    }
    const { data, error } = await supabase
      .from('user_profiles')
      .select('*, plants(name)')
      .order('created_at', { ascending: false })
    if (error) throw error
    return { data: (data || []).map(u => ({ ...u, plant_name: u.plants?.name || null })) }
  },

  /**
   * Un compte, par son identifiant.
   *
   * Sert surtout à nommer l'auteur d'une occurrence. Ce qui est rendu dépend
   * de qui demande : un compte ordinaire reçoit le nom, pas le courriel.
   */
  get: async (id) => {
    if (!id) return { data: null }
    if (usesApi(ZONE)) {
      const reponse = await api.get(`/api/users/${id}`)
      return { data: reponse?.user || null }
    }
    const { data, error } = await supabase
      .from('user_profiles').select('*').eq('id', id).single()
    if (error) throw error
    return { data }
  },

  /**
   * Modifie un compte.
   *
   * La règle du droit de TOUCHER la ligne (son profil, ou n'importe lequel si
   * l'on est administrateur) est posée par la route ; celle des CHAMPS qui ont
   * le droit de changer l'est par le service, et c'est elle qui portait le
   * déclencheur. Un champ refusé revient dans `rejectedFields` au lieu d'être
   * ignoré en silence.
   */
  updateUser: async (id, payload) => {
    if (usesApi(ZONE)) {
      try {
        const reponse = await api.patch(`/api/users/${id}`, payload)
        return { data: reponse?.user || null }
      } catch (e) { throw enErreurConnue(e) }
    }
    const { data, error } = await supabase
      .from('user_profiles')
      .update({ ...payload, updated_at: new Date().toISOString() })
      .eq('id', id)
      .select()
    if (error) throw error
    return { data: data?.[0] || null }
  },

  /**
   * Supprime un compte — ou le DÉSACTIVE s'il a laissé des traces.
   *
   * Les deux chemins rendent la même chose : `'deleted'` ou `'deactivated'`.
   * Ce n'est pas la même nouvelle pour la personne qui a cliqué, d'où le fait
   * de la dire.
   */
  removeUser: async (id) => {
    if (usesApi(ZONE)) {
      try {
        const reponse = await api.del(`/api/users/${id}`)
        return { data: reponse?.outcome || null }
      } catch (e) {
        // Sur CETTE adresse, les refus possibles se comptent sur les doigts :
        // un 403 est soit « se supprimer soi-même » (qui porte son code), soit
        // « pas administrateur » ; un 404 est un compte qui n'existe pas.
        // L'écran connaît déjà ces trois cas sous les noms que leur donnait la
        // fonction Supabase — autant les lui rendre tels quels que lui faire
        // apprendre une seconde façon de les nommer.
        throw enErreurConnue(e, { 403: 'not_admin', 404: 'user_not_found' })
      }
    }
    const { data, error } = await supabase.rpc('admin_remove_user', { target_id: id })
    if (error) throw error
    return { data }
  },

  /**
   * Les deux compteurs de la page d'administration.
   *
   * Pas d'adresse dédiée, et il n'en faut pas : les deux listes ANNONCENT déjà
   * leur total, et c'est exactement ce qu'on cherche. En demander une seule
   * ligne suffit — le total ne dépend pas de la pagination.
   */
  stats: async () => {
    if (usesApi(ZONE)) {
      const [occurrences, comptes] = await Promise.all([
        api.get('/api/occurrences', { limit: 1 }),
        api.get('/api/users'),
      ])
      return { data: { totalTickets: occurrences?.total ?? null, totalUsers: comptes?.total ?? null } }
    }
    const t = await supabase.from('tickets').select('*', { count: 'exact', head: true })
    const u = await supabase.from('user_profiles').select('*', { count: 'exact', head: true })
    return { data: { totalTickets: t.count, totalUsers: u.count } }
  },
}

export default usersApi
