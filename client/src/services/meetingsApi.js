// Les réunions qualité — troisième écran branché sur la couche API.
//
// C'est le premier écran où la bascule RETIRE des requêtes au lieu de les
// déplacer : `GET /api/meetings/:id` rend la réunion, son ordre du jour et ses
// actions d'un coup, là où le navigateur en fait deux (et faisait trois avant
// que la réunion ne vienne de la liste déjà chargée).
//
// Trois tables seulement — `meetings`, `meeting_tickets`, `meeting_actions`.
// Les occurrences et leurs lignes restent sur leur propre chemin : l'écran lit
// `ticketApi.list` et `fetchOccurrenceLines`, qui appartiennent à la zone des
// occurrences et basculeront avec elle.
//
// Deux règles que les deux chemins partagent, et qu'il faut écrire ici parce
// que le navigateur les portait seul :
//
//   - **Une écriture qui ne touche aucune ligne est une erreur.** Sous RLS, un
//     UPDATE refusé ne lève rien : il touche zéro ligne. L'écran annonçait
//     « enregistré » alors que rien ne l'était — les notes de réunion n'ont
//     rien enregistré pendant six mois. Côté Supabase on compte les lignes
//     rendues ; côté API le serveur répond 404, et c'est son message qui
//     s'affiche.
//   - **Supprimer une réunion suffit.** `meeting_actions` et `meeting_tickets`
//     portent `ON DELETE CASCADE` vers `meetings`. Le chemin Supabase enchaîne
//     malgré tout les trois suppressions : les anciennes politiques RLS ne
//     garantissent pas que la cascade soit permise au client. Le chemin API
//     laisse la base faire son travail.

import { supabase } from './supabase'
import { api, usesApi } from './apiClient'

const ZONE = 'meetings'

// Le serveur plafonne à 500 par page (LIMITE_MAX). La liste en compte quelques
// dizaines, donc une page suffit — la boucle est là pour que ça reste vrai.
const PAGE = 500

/**
 * L'écriture n'a touché aucune ligne. Porte un code plutôt qu'un texte : la
 * traduction appartient à l'écran, l'adaptateur ne connaît pas `t`.
 */
function rienEcrit() {
  const e = new Error('nothing_saved')
  e.code = 'NOTHING_SAVED'
  return e
}

export const meetingsApi = {
  // ─── Lectures ──────────────────────────────────────────────────────────────

  /** Toutes les réunions, la plus récente d'abord. */
  async list() {
    if (usesApi(ZONE)) {
      const premier = await api.get('/api/meetings', { limit: PAGE })
      let meetings = premier?.meetings || []
      const total = Number(premier?.total ?? meetings.length)
      while (meetings.length < total) {
        const suite = await api.get('/api/meetings', { limit: PAGE, offset: meetings.length })
        const lot = suite?.meetings || []
        if (!lot.length) break // garde-fou : jamais de boucle infinie
        meetings = meetings.concat(lot)
      }
      return meetings
    }
    const { data, error } = await supabase
      .from('meetings').select('*').order('meeting_date', { ascending: false })
    if (error) throw error
    return data || []
  },

  /**
   * L'ordre du jour et les actions d'une réunion, en un seul objet.
   *
   * L'en-tête de la réunion n'est pas rendu : l'écran l'a déjà par la liste.
   * Le serveur l'envoie quand même — c'est la même requête, ça ne coûte rien.
   *
   * Côté API les occurrences viennent de la vue `tickets_with_cost`, donc elles
   * portent `real_cost` en plus. Côté Supabase c'est la table `tickets` brute.
   * Les colonnes communes sont identiques, et l'écran chiffre sur
   * `cost_approx` : rien ne change à l'affichage.
   */
  async detail(meetingId) {
    if (!meetingId) return { occurrences: [], actions: [] }

    if (usesApi(ZONE)) {
      const reponse = await api.get(`/api/meetings/${meetingId}`)
      return {
        occurrences: reponse?.occurrences || [],
        actions: reponse?.actions || [],
      }
    }

    const [agenda, actions] = await Promise.all([
      supabase.from('meeting_tickets').select('ticket_id, tickets(*)').eq('meeting_id', meetingId),
      supabase.from('meeting_actions').select('*').eq('meeting_id', meetingId).order('created_at'),
    ])
    if (agenda.error) throw agenda.error
    if (actions.error) throw actions.error
    return {
      occurrences: (agenda.data || []).map(r => r.tickets).filter(Boolean),
      actions: actions.data || [],
    }
  },

  /** Les actions d'une réunion seule (celles de la réunion précédente). */
  async actionsOf(meetingId) {
    if (!meetingId) return []
    if (usesApi(ZONE)) {
      const reponse = await api.get(`/api/meetings/${meetingId}/actions`)
      return reponse?.actions || []
    }
    const { data, error } = await supabase
      .from('meeting_actions').select('*').eq('meeting_id', meetingId).order('created_at')
    if (error) throw error
    return data || []
  },

  /**
   * Tous les liens occurrence ↔ réunion, avec la date de la réunion.
   * Rendus À PLAT des deux côtés : `{ ticket_id, meeting_id, meeting_date }`.
   * Supabase les imbrique (`meetings: { meeting_date }`), pas la couche API.
   */
  async links() {
    if (usesApi(ZONE)) {
      const reponse = await api.get('/api/meetings/links')
      return reponse?.links || []
    }
    const { data, error } = await supabase
      .from('meeting_tickets').select('ticket_id, meeting_id, meetings(meeting_date)')
    if (error) throw error
    return (data || []).map(l => ({
      ticket_id: l.ticket_id,
      meeting_id: l.meeting_id,
      meeting_date: l.meetings?.meeting_date ?? null,
    }))
  },

  // ─── Réunions ──────────────────────────────────────────────────────────────

  /** Une réunion par date : un doublon répond 409 (contrainte UNIQUE). */
  async create(meetingDate) {
    if (usesApi(ZONE)) {
      const reponse = await api.post('/api/meetings', {
        meeting_date: meetingDate, type: 'quality_review', notes: '',
      })
      return reponse?.meeting || null
    }
    const { data, error } = await supabase.from('meetings')
      .insert({ meeting_date: meetingDate, type: 'quality_review', notes: '' })
      .select().single()
    if (error) throw error
    return data
  },

  async saveNotes(meetingId, notes) {
    if (usesApi(ZONE)) {
      await api.patch(`/api/meetings/${meetingId}`, { notes })
      return true
    }
    const { data, error } = await supabase.from('meetings')
      .update({ notes, updated_at: new Date().toISOString() })
      .eq('id', meetingId)
      .select('id')
    if (error) throw error
    if (!data || data.length === 0) throw rienEcrit()
    return true
  },

  async remove(meetingId) {
    if (usesApi(ZONE)) {
      // La base cascade : l'en-tête suffit.
      await api.del(`/api/meetings/${meetingId}`)
      return meetingId
    }
    const { error: e1 } = await supabase.from('meeting_actions').delete().eq('meeting_id', meetingId)
    if (e1) throw e1
    const { error: e2 } = await supabase.from('meeting_tickets').delete().eq('meeting_id', meetingId)
    if (e2) throw e2
    const { data, error: e3 } = await supabase.from('meetings').delete().eq('id', meetingId).select('id')
    if (e3) throw e3
    if (!data || data.length === 0) throw rienEcrit()
    return meetingId
  },

  // ─── Ordre du jour ─────────────────────────────────────────────────────────

  /** Idempotent des deux côtés : réinscrire une occurrence n'est pas une erreur. */
  async addOccurrence(meetingId, occurrenceId) {
    if (usesApi(ZONE)) {
      await api.post(`/api/meetings/${meetingId}/occurrences`, { occurrence_id: occurrenceId })
      return true
    }
    const { error } = await supabase.from('meeting_tickets')
      .upsert({ meeting_id: meetingId, ticket_id: occurrenceId })
    if (error) throw error
    return true
  },

  async removeOccurrence(meetingId, occurrenceId) {
    if (usesApi(ZONE)) {
      await api.del(`/api/meetings/${meetingId}/occurrences/${occurrenceId}`)
      return true
    }
    const { data, error } = await supabase.from('meeting_tickets')
      .delete().eq('meeting_id', meetingId).eq('ticket_id', occurrenceId)
      .select('ticket_id')
    if (error) throw error
    if (!data || data.length === 0) throw rienEcrit()
    return true
  },

  // ─── Actions de suivi ──────────────────────────────────────────────────────

  async addAction(meetingId, { text, owner, due }) {
    const charge = { text, owner: owner || null, due: due || null, status: 'todo' }
    if (usesApi(ZONE)) {
      const reponse = await api.post(`/api/meetings/${meetingId}/actions`, charge)
      return reponse?.action || null
    }
    const { error } = await supabase.from('meeting_actions')
      .insert({ meeting_id: meetingId, ...charge })
    if (error) throw error
    return null
  },

  /**
   * Le changement de statut. Côté API l'adresse est imbriquée — une action qui
   * appartient à une autre réunion répond 404 au lieu d'être modifiée.
   */
  async setActionStatus(meetingId, actionId, status) {
    if (usesApi(ZONE)) {
      await api.patch(`/api/meetings/${meetingId}/actions/${actionId}`, { status })
      return true
    }
    const { data, error } = await supabase.from('meeting_actions')
      .update({ status }).eq('id', actionId).select('id')
    if (error) throw error
    if (!data || data.length === 0) throw rienEcrit()
    return true
  },
}

export default meetingsApi
