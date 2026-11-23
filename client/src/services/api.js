import { supabase } from './supabase'
// Deux lectures de cette page passent par la couche API quand le drapeau est
// levé (zones `dashboard` et `dataset`). Elles restent ici, et non dans un
// adaptateur à part comme les référentiels : elles s'appuient sur `ticketApi`
// et `fetchOccurrenceLines`, qui vivent dans ce fichier — les sortir créerait
// un cycle d'imports pour ne rien gagner.
import { api, usesApi } from './apiClient'
import { usersApi } from './usersApi'
import { registriesApi } from './registriesApi'
import { useAuthStore } from '../store/authStore'
import { getFiscalYear, getFiscalMonth, fiscalFieldsOf, currentFiscalYear } from '../utils/fiscal'

// ─── Fiscal Year helpers ────────────────────────────────────────────────────
// Implémentés dans utils/fiscal.js (module pur, testable sous Node) ; ré-exportés
// ici pour les imports existants.
export { getFiscalYear, getFiscalMonth, currentFiscalYear, FISCAL_MONTH_ORDER } from '../utils/fiscal'

// Année fiscale en cours, calculée au chargement de l'app à partir de la date du
// jour — n'est plus une constante à mettre à jour chaque année : codée en dur à
// 2026, elle aurait masqué toutes les occurrences FY2027 à partir du 2026-12-01.
export const CURRENT_FISCAL_YEAR = currentFiscalYear()

// ─── Ticket API ─────────────────────────────────────────────────────────────
//
// Zone `occurrences` : le cœur, et le dernier gros morceau de la bascule.
// Les LECTURES sont branchées ; les écritures (création, modification,
// suppression, lignes) suivront — elles déplacent aussi la piste d'audit, que
// le navigateur écrit encore aujourd'hui.
const ZONE_OCCURRENCES = 'occurrences'

// Nombre d'occurrences dont on demande les lignes en une fois. Même découpe
// que du côté Supabase, et pour la même raison : une adresse qui porte des
// centaines d'identifiants dépasse ce que les serveurs acceptent. Le serveur
// refuse d'ailleurs explicitement au-delà de 200, pour que la limite se voie.
const LOT_IDS = 150

export const ticketApi = {
  list: async (params = {}) => {
    const fyDemandee = params.fiscal_year !== undefined ? params.fiscal_year : CURRENT_FISCAL_YEAR

    if (usesApi(ZONE_OCCURRENCES)) {
      // Le serveur pagine (1000 au plus) et ANNONCE le total : on boucle
      // jusqu'à l'avoir, exactement comme le navigateur bouclait sur
      // `.range()`. L'appelant veut tout — la liste affiche un exercice
      // entier et filtre en mémoire.
      const filtres = {}
      if (fyDemandee !== 'all' && fyDemandee !== null) filtres.fiscal_year = fyDemandee
      for (const champ of ['status', 'plant', 'brand', 'department', 'search', 'date_from', 'date_to']) {
        if (params[champ]) filtres[champ] = params[champ]
      }

      const PAGE_API = 1000
      const tickets = []
      for (;;) {
        const reponse = await api.get('/api/occurrences',
          { ...filtres, limit: PAGE_API, offset: tickets.length })
        const lot = reponse?.occurrences || []
        tickets.push(...lot)
        // `lot.length < PAGE_API` couvre aussi le lot vide : jamais de boucle
        // infinie, même si le total annoncé était faux.
        if (lot.length < PAGE_API) break
        if (tickets.length >= Number(reponse?.total ?? tickets.length)) break
      }
      return { data: { tickets, total: tickets.length } }
    }

    // PostgREST plafonne à 1000 lignes par requête : on pagine avec .range()
    // jusqu'à tout récupérer (sinon la liste s'arrête à 1000). Tri secondaire
    // sur id pour une pagination déterministe (issue_reception_date n'est pas unique).
    const buildQuery = () => {
      let query = supabase
        .from('tickets_with_cost')
        .select('*')
        .order('issue_reception_date', { ascending: false })
        .order('id', { ascending: true })

      if (fyDemandee !== 'all' && fyDemandee !== null) query = query.eq('fiscal_year', fyDemandee)

      if (params.status)     query = query.eq('status', params.status)
      if (params.plant)      query = query.eq('plant', params.plant)
      if (params.brand)      query = query.eq('brand', params.brand)
      if (params.department) query = query.eq('department', params.department)
      if (params.search)     query = query.ilike('quality_issue', '%' + params.search + '%')
      if (params.date_from)  query = query.gte('issue_reception_date', params.date_from)
      if (params.date_to)    query = query.lte('issue_reception_date', params.date_to)
      return query
    }

    const PAGE = 1000
    const tickets = []
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await buildQuery().range(from, from + PAGE - 1)
      if (error) throw error
      tickets.push(...(data || []))
      if (!data || data.length < PAGE) break
    }
    return { data: { tickets, total: tickets.length } }
  },

  get: async (id) => {
    if (usesApi(ZONE_OCCURRENCES)) {
      const reponse = await api.get(`/api/occurrences/${id}`)
      return { data: reponse?.occurrence }
    }
    const { data, error } = await supabase
      .from('tickets_with_cost')
      .select('*')
      .eq('id', id)
      .single()
    if (error) throw error
    return { data }
  },

  /**
   * Crée une occurrence, et ses lignes si on en passe.
   *
   * Sur le chemin de la couche API, l'en-tête ET les lignes tiennent dans une
   * seule transaction. Les trois écrans qui créent une occurrence (TicketModal,
   * MobileTicketForm, MobileNewOccurrence) enchaînent aujourd'hui des
   * insertions indépendantes : une panne entre les deux laisse une occurrence
   * vide en base.
   */
  create: async (payload, lines = null) => {
    if (usesApi(ZONE_OCCURRENCES)) {
      // Les champs fiscaux ne partent pas : la base les calcule (sur SQL Server
      // ce sont des colonnes CALCULÉES — les écrire est une erreur), et le
      // service les refuse de toute façon. `created_by` non plus : il vient de
      // la session, sinon une requête pourrait s'attribuer la paternité d'une
      // occurrence — et donc, par la règle « le créateur modifie la sienne »,
      // le droit de la modifier.
      const { fiscal_year, fiscal_month, date_yyyy_mm, created_by, ...entete } = payload
      const corps = Array.isArray(lines) ? { ...entete, lines } : entete
      const reponse = await api.post('/api/occurrences', corps)
      return { data: reponse?.occurrence, lines: reponse?.lines || [] }
    }

    const enriched = { ...payload }
    if (payload.date_yyyy_mm) {
      enriched.fiscal_year  = getFiscalYear(payload.date_yyyy_mm)
      enriched.fiscal_month = getFiscalMonth(payload.date_yyyy_mm)
    }
    const { data, error } = await supabase.from('tickets').insert(enriched).select().single()
    if (error) throw error

    // Les lignes, en une seconde requête : c'est précisément ce que la
    // transaction de la couche API remplace.
    let creees = []
    if (Array.isArray(lines) && lines.length > 0) {
      const { data: lignes, error: errLignes } = await supabase.from('occurrence_lines')
        .insert(lines.map((l, i) => ({ ...l, occurrence_id: data.id, sort_order: l.sort_order ?? i })))
        .select()
      if (errLignes) throw errLignes
      creees = lignes || []
    }
    return { data, lines: creees }
  },

  update: async (id, payload) => {
    if (usesApi(ZONE_OCCURRENCES)) {
      // Le serveur prend l'instantané, écrit, et journalise DANS LA MÊME
      // transaction. Surtout ne pas appeler `logTicketHistory` ici : ce serait
      // une deuxième entrée pour la même modification — et surtout l'audit
      // écrit par la partie auditée, ce que cette tranche existe pour corriger.
      //
      // Une écriture qui ne touche aucune ligne répond 404, elle ne répond
      // jamais 200 : c'est la règle qui manquait au navigateur, où un UPDATE
      // refusé ne levait rien.
      const reponse = await api.patch(`/api/occurrences/${id}`, payload)
      return { data: reponse?.occurrence }
    }

    // Snapshot avant écriture — pour tracer chaque champ modifié (piste d'audit).
    let before = null
    try {
      const { data } = await supabase.from('tickets').select('*').eq('id', id).single()
      before = data
    } catch { /* pas de snapshot → sauvegarde quand même, sans trace */ }

    // Date de réception modifiée → mois et année fiscaux recalculés. Sans ça,
    // une occurrence dont on corrigeait la date restait dans son ancien mois (voire
    // son ancienne année fiscale) au tableau de bord et dans la liste. Champs
    // dérivés : pas de ligne d'historique à part (la date elle-même est tracée).
    const derived = payload.issue_reception_date ? fiscalFieldsOf(payload.issue_reception_date) : null

    const { data, error } = await supabase
      .from('tickets')
      .update({ ...payload, ...(derived || {}), updated_at: new Date().toISOString() })
      .eq('id', id)
      .select()
      .single()
    if (error) throw error

    await logTicketHistory(id, before, payload)
    return { data }
  },

  /**
   * Parmi ces numéros SC, lesquels existent déjà ?
   *
   * Le contrôle de doublons de l'import. Découpé des DEUX côtés, et c'est une
   * correction au passage : le chemin Supabase passait la liste entière dans
   * un `.in()`, donc dans l'adresse — un fichier de quelques centaines de
   * lignes la faisait dépasser, et le contrôle de doublons échouait
   * silencieusement au moment précis où il servait le plus.
   */
  existingScNumbers: async (numeros) => {
    const liste = [...new Set((numeros || []).map(n => String(n || '').trim()).filter(Boolean))]
    const trouves = new Set()

    for (const lot of lotsDIdentifiants(liste)) {
      if (usesApi(ZONE_OCCURRENCES)) {
        const reponse = await api.get('/api/occurrences', {
          sc_numbers: lot.join(','), limit: 1000,
        })
        for (const o of reponse?.occurrences || []) if (o.sc_number) trouves.add(o.sc_number)
      } else {
        const { data, error } = await supabase
          .from('tickets').select('sc_number').in('sc_number', lot)
        if (error) throw error
        for (const o of data || []) if (o.sc_number) trouves.add(o.sc_number)
      }
    }
    return trouves
  },

  /**
   * Crée un LOT d'occurrences — l'import Excel, et lui seul.
   *
   * Côté couche API, le lot entier tient dans une transaction : il passe ou il
   * ne passe pas. Côté Supabase, c'est un INSERT multi-lignes, comme avant.
   * Dans les deux cas, l'appelant découpe : cent à la fois, pour que l'écran
   * puisse dire où il en est et qu'un échec ne reprenne pas tout.
   *
   * Les champs fiscaux ne partent pas sur le chemin de la couche API : la base
   * les calcule, et sur SQL Server ce sont des colonnes CALCULÉES, où les
   * écrire est une erreur.
   */
  createMany: async (rows) => {
    if (!rows || rows.length === 0) return { created: 0 }

    if (usesApi(ZONE_OCCURRENCES)) {
      const nettoyees = rows.map(({ fiscal_year, fiscal_month, date_yyyy_mm, created_by, ...reste }) => reste)
      const reponse = await api.post('/api/occurrences/bulk', { occurrences: nettoyees })
      return { created: Number(reponse?.created ?? nettoyees.length) }
    }

    const { error } = await supabase.from('tickets').insert(rows)
    if (error) throw error
    return { created: rows.length }
  },

  /**
   * Supprime une occurrence.
   *
   * Les deux chemins diffèrent sur l'ORDRE, et c'est voulu. Le navigateur
   * efface les fichiers d'abord, puis les enregistrements : si la suppression
   * échoue ensuite, l'occurrence reste avec des vignettes cassées. Le serveur
   * fait l'inverse — les enregistrements dans une transaction, les fichiers
   * APRÈS le commit : le pire cas y est un fichier orphelin, qui ne coûte que
   * de l'espace.
   *
   * Et la base cascade déjà (lignes, photos, historique, liens de réunion) :
   * côté couche API, supprimer l'en-tête suffit. Le chemin Supabase enchaîne
   * quand même, faute de garantie que la cascade soit permise au client par
   * les anciennes politiques RLS.
   */
  remove: async (id) => {
    if (usesApi(ZONE_OCCURRENCES)) {
      await api.del(`/api/occurrences/${id}`)
      return true
    }

    const { data: photos } = await supabase.from('ticket_photos').select('path').eq('ticket_id', id)
    const paths = (photos || []).map(p => p.path).filter(Boolean)
    if (paths.length) {
      const { error: stErr } = await supabase.storage.from('ticket-photos').remove(paths)
      if (stErr) console.warn('Storage cleanup failed:', stErr.message)
    }
    await supabase.from('ticket_photos').delete().eq('ticket_id', id)
    await supabase.from('occurrence_lines').delete().eq('occurrence_id', id)
    const { data, error } = await supabase.from('tickets').delete().eq('id', id).select('id')
    if (error) throw error
    // Sous RLS, un DELETE refusé ne lève rien : il touche zéro ligne. Sans ce
    // contrôle, l'écran annonçait « supprimé » alors que rien ne l'était.
    if (!data || data.length === 0) {
      const e = new Error('nothing_saved'); e.code = 'NOTHING_SAVED'; throw e
    }
    return true
  },

}

// ─── Piste d'audit (ticket_history) ──────────────────────────────────────────
// Journal append-only : une ligne par champ modifié. On garde la trace même
// si une valeur est ensuite annulée — chaque modification crée une ligne.
function sameHistoryValue(a, b) {
  const na = a === null || a === undefined ? '' : a
  const nb = b === null || b === undefined ? '' : b
  if (na === '' && nb === '') return true
  const fa = Number(na), fb = Number(nb)
  const bothNumeric = String(na).trim() !== '' && String(nb).trim() !== ''
    && !Number.isNaN(fa) && !Number.isNaN(fb)
  if (bothNumeric) return fa === fb           // 3000 === 3000.00 (le NUMERIC revient en texte)
  return String(na) === String(nb)
}

export async function logTicketHistory(ticketId, before, payload) {
  if (!before || !payload) return
  const userId = useAuthStore.getState().user?.id || null
  const rows = []
  for (const field of Object.keys(payload)) {
    if (field === 'updated_at') continue
    if (sameHistoryValue(before[field], payload[field])) continue
    rows.push({
      ticket_id:  ticketId,
      changed_by: userId,
      field:      String(field).slice(0, 50),
      old_value:  before[field] === null || before[field] === undefined ? null : String(before[field]),
      new_value:  payload[field] === null || payload[field] === undefined ? null : String(payload[field]),
    })
  }
  if (!rows.length) return
  try {
    await supabase.from('ticket_history').insert(rows)
  } catch (e) {
    console.warn('ticket_history insert failed:', e?.message)
  }
}

// Diff d'une ligne (occurrence_lines). Les champs sont préfixés « line: » et
// la ligne concernée est notée dans `note` (intitulé du problème).
export async function logLineHistory(ticketId, before, after, note = null) {
  if (!before || !after) return
  const userId = useAuthStore.getState().user?.id || null
  const rows = []
  for (const field of Object.keys(after)) {
    if (field === 'updated_at') continue
    if (sameHistoryValue(before[field], after[field])) continue
    rows.push({
      ticket_id:  ticketId,
      changed_by: userId,
      field:      ('line:' + field).slice(0, 50),
      old_value:  before[field] === null || before[field] === undefined ? null : String(before[field]),
      new_value:  after[field]  === null || after[field]  === undefined ? null : String(after[field]),
      note:       note || null,
    })
  }
  if (!rows.length) return
  try {
    await supabase.from('ticket_history').insert(rows)
  } catch (e) {
    console.warn('ticket_history (line) insert failed:', e?.message)
  }
}

// Événement de ligne : ajout / suppression (l'intitulé va dans old/new_value).
export async function logLineEvent(ticketId, kind, label = null) {
  const userId = useAuthStore.getState().user?.id || null
  const val = label === null || label === undefined ? null : String(label)
  try {
    await supabase.from('ticket_history').insert({
      ticket_id:  ticketId,
      changed_by: userId,
      field:      kind,   // 'line_added' | 'line_removed'
      old_value:  kind === 'line_removed' ? val : null,
      new_value:  kind === 'line_added'   ? val : null,
    })
  } catch (e) {
    console.warn('ticket_history (event) insert failed:', e?.message)
  }
}

// ─── Titre de l'occurrence ───────────────────────────────────────────────────
// `tickets.quality_issue` sert de titre : liste des occurrences, en-tête de la
// page détail, revue hebdo, export CSV, et c'est aussi la colonne interrogée par
// la recherche (`ticketApi.list`). Il est initialisé à la création avec
// l'intitulé de la 1re ligne (TicketModal) — mais rien ne le remettait à jour
// ensuite : modifier l'intitulé de la ligne 1 laissait l'ancien titre partout.
// À rappeler après tout ajout / modification / suppression de ligne.
export async function syncOccurrenceTitle(occurrenceId) {
  if (!occurrenceId) return
  const { data: rows, error } = await supabase
    .from('occurrence_lines')
    .select('quality_issue')
    .eq('occurrence_id', occurrenceId)
    .order('sort_order')
  if (error) { console.warn('sync titre occurrence:', error.message); return }

  // La 1re ligne *qui porte un intitulé* — pas strictement `sort_order` 0.
  // Vu en production (#2651) : les deux premières lignes avaient été vidées de
  // leur intitulé, donc s'en tenir à la ligne 0 figeait le titre pour toujours
  // et aucune édition des lignes suivantes ne le rafraîchissait.
  const first = (rows || []).find(r => (r.quality_issue || '').trim())
  const title = first ? first.quality_issue : null
  // Aucune ligne n'a d'intitulé : on conserve le dernier titre connu plutôt que
  // de vider la colonne de la liste.
  if (!title) return

  // Pas d'écriture si rien ne change — évite une ligne d'historique inutile.
  const { data: tk } = await supabase.from('tickets').select('quality_issue').eq('id', occurrenceId).single()
  if (!tk || tk.quality_issue === title) return

  // Écriture directe : la modification est déjà tracée côté ligne par
  // `logLineHistory` (« line:quality_issue »), inutile de la journaliser deux fois.
  const { error: upErr } = await supabase
    .from('tickets')
    .update({ quality_issue: title, updated_at: new Date().toISOString() })
    .eq('id', occurrenceId)
  if (upErr) console.warn('sync titre occurrence:', upErr.message)
}

// ─── Line costs ──────────────────────────────────────────────────────────────
// Somme des coûts (cost_approx) des lignes par occurrence.
// Par lots: un .in() avec des centaines d'UUID dépasse la limite d'URL de
// PostgREST et la requête échoue.
export async function fetchLineCostTotals(occurrenceIds) {
  const ids = [...new Set((occurrenceIds || []).filter(Boolean))]
  const totals = {}

  // Les lignes pas encore chiffrées ne créent pas d'entrée : l'absence de clé
  // signifie « aucun coût saisi sur les lignes », et l'appelant se replie
  // alors sur le coût d'en-tête. Un total nul ou négatif (crédit fournisseur
  // ≥ coûts) reste, lui, une valeur légitime. Cette règle vaut des deux côtés.
  const cumuler = (lignes) => {
    for (const l of lignes || []) {
      if (l.cost_approx == null) continue
      totals[l.occurrence_id] = (totals[l.occurrence_id] || 0) + Number(l.cost_approx)
    }
  }

  if (usesApi(ZONE_OCCURRENCES)) {
    for (const lot of lotsDIdentifiants(ids)) {
      cumuler(await lireLignesParApi(lot, ['occurrence_id', 'cost_approx']))
    }
    return totals
  }

  const CHUNK = 150, PAGE = 1000
  for (let i = 0; i < ids.length; i += CHUNK) {
    // Paginé dans le lot : PostgREST tronque sans erreur à 1000 lignes.
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await supabase
        .from('occurrence_lines')
        .select('occurrence_id, cost_approx')
        .in('occurrence_id', ids.slice(i, i + CHUNK))
        .order('id', { ascending: true })
        .range(from, from + PAGE - 1)
      if (error) throw error
      cumuler(data)
      if (!data || data.length < PAGE) break
    }
  }
  return totals
}

// Colonnes d'agrégation : coût, département, usine, catégorie — le strict
// nécessaire au tableau de bord, qui charge les lignes de milliers d'occurrences.
const LINE_AGG_COLS = 'occurrence_id, cost_approx, supplier_credit, department, plant, categories'
// Colonnes en plus pour la recherche « dans les lignes » de la liste des
// occurrences : tout ce qu'un utilisateur peut saisir sur une ligne. La liste
// charge déjà ces mêmes lignes pour les coûts — seule la largeur change.
const LINE_TEXT_COLS = 'line_item, foliot_id, quality_issue, description, root_cause, '
  + 'corrective_action, ref_so, completion_type, affected_qty, total_qty, '
  + 'cost_final, cost_furniture, cost_freight, cost_install'

// Lignes d'occurrence avec leurs attributs par ligne. Batché comme
// fetchLineCostTotals pour ne pas dépasser la limite d'URL de PostgREST.
// `withTextFields` ajoute les champs libres, pour la recherche de la liste.
// `withTitle` ajoute l'intitulé et l'ordre des lignes : le tableau de bord compte
// les événements par ligne et une ligne sans intitulé (réclamation annulée) ne
// compte pas.
// Chaque lot est lui-même paginé (ORDER BY id + .range) : PostgREST tronque
// SILENCIEUSEMENT à 1000 lignes par requête — 150 occurrences multi-lignes
// pourraient un jour dépasser ce plafond.
/** Les identifiants par lots, pour ne pas fabriquer une adresse démesurée. */
function lotsDIdentifiants(ids) {
  const lots = []
  for (let i = 0; i < ids.length; i += LOT_IDS) lots.push(ids.slice(i, i + LOT_IDS))
  return lots
}

/**
 * Un lot de lignes par la couche API.
 *
 * `GET /api/occurrences/lines` prend les identifiants ET les colonnes : la
 * largeur se paie à chaque ligne, et la liste des occurrences en charge des
 * milliers. Le serveur valide les colonnes contre celles de la table — une
 * faute de frappe répond 400 au lieu de rendre une colonne vide.
 */
async function lireLignesParApi(ids, colonnes) {
  if (!ids.length) return []
  const reponse = await api.get('/api/occurrences/lines', {
    occurrence_ids: ids.join(','),
    columns: colonnes.join(','),
  })
  return reponse?.lines || []
}

export async function fetchOccurrenceLines(occurrenceIds, { withTextFields = false, withTitle = false } = {}) {
  const ids = [...new Set((occurrenceIds || []).filter(Boolean))]
  let cols = withTextFields ? `${LINE_AGG_COLS}, ${LINE_TEXT_COLS}` : LINE_AGG_COLS
  if (withTitle && !withTextFields) cols += ', quality_issue'
  if (withTitle) cols += ', id, sort_order'

  if (usesApi(ZONE_OCCURRENCES)) {
    const colonnes = cols.split(',').map(c => c.trim()).filter(Boolean)
    const toutes = []
    for (const lot of lotsDIdentifiants(ids)) {
      toutes.push(...await lireLignesParApi(lot, colonnes))
    }
    return toutes
  }

  const rows = []
  const CHUNK = 150, PAGE = 1000
  for (let i = 0; i < ids.length; i += CHUNK) {
    const chunk = ids.slice(i, i + CHUNK)
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await supabase
        .from('occurrence_lines')
        .select(cols)
        .in('occurrence_id', chunk)
        .order('id', { ascending: true })
        .range(from, from + PAGE - 1)
      if (error) throw error
      rows.push(...(data || []))
      if (!data || data.length < PAGE) break
    }
  }
  return rows
}

// Données du tableau de bord pour une année fiscale : les occurrences (vue
// tickets_with_cost, tous statuts) ET les lignes de celles du périmètre, lues
// ensemble dans une seule requête React Query. Avant, les lignes avaient leur
// propre requête, clé sur la liste des ids : à chaque changement de statut, tant
// qu'elles rechargeaient, tous les coûts retombaient sur l'en-tête (−41 % sur
// FY2026) — un total faux pouvait être lu ou capturé.
export async function fetchDashboardYear(fiscalYear, inScope) {
  // UNE requête : `GET /api/dashboard?fiscal_year=N` rend les occurrences de
  // l'année ET leurs lignes, par une jointure. Le chemin Supabase ci-dessous
  // pagine les occurrences par 1000, puis relit les lignes par paquets de 150
  // identifiants — une douzaine d'allers-retours pour FY2025, deux ici.
  //
  // La route NE CALCULE RIEN : tous les chiffres restent dans
  // `pages/Dashboard/metrics.js`, testé par `npm run test:dashboard`.
  //
  // `inScope` ne sert qu'au chemin Supabase, pour ne pas relire les lignes des
  // occurrences hors périmètre. La couche API rend les lignes de TOUTES les
  // occurrences de l'année, et c'est voulu : le périmètre du tableau de bord
  // est une règle du client — `buildUnits` saute les occurrences hors
  // périmètre, donc leurs lignes ne sont jamais regardées. La poser aussi côté
  // serveur en ferait une seconde définition, à tenir en double.
  if (usesApi('dashboard')) {
    const reponse = await api.get('/api/dashboard', { fiscal_year: fiscalYear })
    return { tickets: reponse?.occurrences || [], lines: reponse?.lines || [] }
  }

  const { data } = await ticketApi.list({ fiscal_year: fiscalYear })
  const ids = data.tickets.filter(inScope).map(t => t.id)
  const lines = ids.length ? await fetchOccurrenceLines(ids, { withTitle: true }) : []
  return { tickets: data.tickets, lines }
}

// ─── Rapports : jeu de données (lecture seule) ───────────────────────────────
// Tout est lu avec la session de l'utilisateur : la RLS appliquée à l'écran est
// exactement celle de l'export (qui réutilise ces données en mémoire). Aucune
// écriture sur les occurrences ni les référentiels.
// Pagination .range() avec un ORDER BY déterministe (sans lui, Postgres renvoie
// les pages dans un ordre arbitraire : doublons et lignes manquantes).
const REPORT_TICKET_COLS = [
  'id', 'occurrence_no', 'sc_number', 'status', 'urgency', 'issue_reception_date', 'delivery_date',
  'wish_delivery_date', 'meeting_date', 'quality_issue', 'comment', 'service_desk_notes', 'original_so',
  'created_by', 'installer_needed', 'ship_to', 'project_name', 'sold_to', 'brand', 'sd_completed_at',
  'updated_at', 'corrective_action_no', 'legacy_link', 'item', 'material_number', 'ref_so', 'categories',
  'department', 'plant', 'root_cause', 'corrective_action', 'affected_qty', 'total_qty', 'cost_approx',
  'supplier_credit', 'fiscal_year',
].join(', ')
const REPORT_LINE_COLS = [
  'id', 'occurrence_id', 'sort_order', 'quality_issue', 'description', 'line_item', 'foliot_id', 'ref_so',
  'plant', 'categories', 'department', 'root_cause', 'corrective_action', 'affected_qty', 'total_qty',
  'completion_type', 'cost_approx', 'cost_furniture', 'cost_freight', 'cost_install', 'supplier_credit', 'created_at',
].join(', ')
const LINE_COST_HISTORY_FIELDS = ['line:cost_furniture', 'line:cost_freight', 'line:cost_install', 'line:cost_approx', 'line:supplier_credit']

async function fetchAllPages(build, onPage) {
  const PAGE = 1000
  const out = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await build().range(from, from + PAGE - 1)
    if (error) throw error
    out.push(...(data || []))
    onPage?.(out.length)
    if (!data || data.length < PAGE) break
  }
  // Une insertion pendant la lecture décale les pages : une ligne peut revenir
  // deux fois. On dédoublonne par id ; une suppression, elle, peut en faire
  // manquer une — d'où la comparaison au nombre attendu par l'appelant.
  const seen = new Set()
  return out.filter(r => (r?.id === undefined ? true : seen.has(r.id) ? false : (seen.add(r.id), true)))
}

/**
 * Le jeu de données par la couche API : UNE requête, six lectures SQL faites
 * dans une transaction en LECTURE RÉPÉTABLE — les six voient donc la même
 * base. Le chemin Supabase, lui, lit les occurrences, puis les lignes, puis
 * l'historique à des moments différents : un rapport peut mélanger deux états.
 *
 * Aucune progression intermédiaire à annoncer, puisque c'est un seul
 * aller-retour : l'écran reste sur « occurrences … » jusqu'à la réponse, ce
 * qui est exactement la vérité.
 */
async function fetchReportDatasetParApi() {
  const d = await api.get('/api/reports/dataset')
  const tickets = d?.tickets || []
  const lines = d?.lines || []

  // Même promesse que l'autre chemin : ne jamais présenter — ni exporter — un
  // jeu tronqué sans le dire. Ici rien ne pagine, donc rien ne peut tronquer ;
  // mais le serveur annonce ses comptes, et les vérifier transforme une
  // intention en garantie.
  const annonces = d?.counts || {}
  const manque = (annonce, recu) => typeof annonce === 'number' && recu < annonce
  if (manque(annonces.tickets, tickets.length) || manque(annonces.lines, lines.length)) {
    const err = new Error(`incomplete:${tickets.length}/${annonces.tickets}`)
    err.code = 'REPORT_INCOMPLETE'
    throw err
  }

  return {
    tickets,
    lines,
    profiles: d?.profiles || [],
    meetingLinks: d?.meetingLinks || [],
    costEditedIds: d?.costEditedIds || [],
    referentials: {
      departments: d?.referentials?.departments || [],
      categories:  d?.referentials?.categories  || [],
      plants:      d?.referentials?.plants      || [],
    },
    loadedAt: d?.loadedAt || new Date().toISOString(),
  }
}

export async function fetchReportDataset({ onProgress } = {}) {
  if (usesApi('dataset')) return fetchReportDatasetParApi()

  const progress = (step, loaded, total = null) => onProgress?.({ step, loaded, total })

  // Nombre attendu d'occurrences : vérifié après chargement pour ne jamais
  // présenter (ni exporter) un jeu tronqué sans le dire.
  const { count: expectedTickets, error: countErr } = await supabase
    .from('tickets_with_cost').select('id', { count: 'exact', head: true })
  if (countErr) throw countErr

  progress('tickets', 0, expectedTickets)
  const tickets = await fetchAllPages(
    () => supabase.from('tickets_with_cost').select(REPORT_TICKET_COLS).order('id', { ascending: true }),
    n => progress('tickets', n, expectedTickets))
  if (typeof expectedTickets === 'number' && tickets.length < expectedTickets) {
    const err = new Error(`incomplete:${tickets.length}/${expectedTickets}`)
    err.code = 'REPORT_INCOMPLETE'
    throw err
  }

  const { count: expectedLines } = await supabase.from('occurrence_lines').select('id', { count: 'exact', head: true })
  progress('lines', 0, expectedLines)
  const lines = await fetchAllPages(
    () => supabase.from('occurrence_lines').select(REPORT_LINE_COLS).order('id', { ascending: true }),
    n => progress('lines', n, expectedLines))
  if (typeof expectedLines === 'number' && lines.length < expectedLines) {
    const err = new Error(`incomplete:${lines.length}/${expectedLines}`)
    err.code = 'REPORT_INCOMPLETE'
    throw err
  }

  progress('context', 0)
  const [profilesRes, meetingLinks, costHistory, depts, cats, plants] = await Promise.all([
    supabase.from('user_profiles').select('id, full_name'),
    fetchAllPages(() => supabase.from('meeting_tickets').select('id, ticket_id, meetings(meeting_date)').order('id', { ascending: true })),
    fetchAllPages(() => supabase.from('ticket_history').select('id, ticket_id').in('field', LINE_COST_HISTORY_FIELDS).order('id', { ascending: true })),
    supabase.from('departments').select('name, active'),
    supabase.from('categories').select('name, active'),
    supabase.from('plants').select('name, active'),
  ])
  if (profilesRes.error) throw profilesRes.error

  return {
    tickets,
    lines,
    profiles: profilesRes.data || [],
    meetingLinks: meetingLinks.map(m => ({ ticket_id: m.ticket_id, meeting_date: m.meetings?.meeting_date || null })),
    costEditedIds: [...new Set(costHistory.map(h => h.ticket_id))],
    // Référentiels : pour signaler les valeurs « hors référentiel » dans les filtres.
    referentials: {
      departments: (depts.data || []).filter(r => r.active !== false).map(r => r.name),
      categories:  (cats.data  || []).filter(r => r.active !== false).map(r => r.name),
      plants:      (plants.data || []).filter(r => r.active !== false).map(r => r.name),
    },
    loadedAt: new Date().toISOString(),
  }
}

// ─── Rapports enregistrés (table saved_reports, migration 2026-09-15) ────────
// La RLS réserve la lecture aux rapports de l'utilisateur et aux rapports
// partagés ; le partage est réservé aux rôles admin / manager. Une configuration
// ne contient AUCUNE donnée : l'exécuter relit les occurrences avec les droits
// de la personne qui l'ouvre.
const SAVED_REPORT_COLS = 'id, name, description, visibility, template_id, config, owner_id, created_at, updated_at'

export const reportApi = {
  list: async () => {
    const { data, error } = await supabase.from('saved_reports').select(SAVED_REPORT_COLS).order('updated_at', { ascending: false })
    if (error) throw error
    return data || []
  },
  get: async (id) => {
    const { data, error } = await supabase.from('saved_reports').select(SAVED_REPORT_COLS).eq('id', id).single()
    if (error) throw error
    return data
  },
  create: async ({ name, description, visibility, template_id, config }) => {
    const owner_id = useAuthStore.getState().user?.id
    const { data, error } = await supabase.from('saved_reports')
      .insert({ name, description: description || null, visibility, template_id: template_id || null, config, owner_id })
      .select(SAVED_REPORT_COLS).single()
    if (error) throw error
    return data
  },
  update: async (id, { name, description, visibility, config }) => {
    const { data, error } = await supabase.from('saved_reports')
      .update({ name, description: description || null, visibility, config, updated_at: new Date().toISOString() })
      .eq('id', id).select(SAVED_REPORT_COLS).single()
    if (error) throw error
    return data
  },
  remove: async (id) => {
    const { error, count } = await supabase.from('saved_reports').delete({ count: 'exact' }).eq('id', id)
    if (error) throw error
    if (count === 0) { const e = new Error('not_allowed'); e.code = 'REPORT_NOT_ALLOWED'; throw e }
  },
}

// ─── Revenus mensuels (par année fiscale, ventilés par usine) ────────────
// Déménagés dans `services/revenueApi.js` : l'écran a deux chemins depuis le
// 2026-11-22 (couche API ou Supabase, selon `VITE_API_AREAS`). Réexportés ici
// pour que les appelants n'aient pas à changer d'adresse.
export { revenueApi } from './revenueApi'

// ─── Admin API ───────────────────────────────────────────────────────────────
// L'administration mélange trois mondes : les COMPTES (zone `users`, branchée
// sur la couche API), les USINES (zone `registries`, branchée aussi), et
// l'AUTHENTIFICATION — invitation, mot de passe, avatar — qui reste sur
// Supabase tant que la question Entra ID n'est pas tranchée. Les trois
// cohabitent ici, chacune sur son chemin.
export const adminApi = {
  users: () => usersApi.users(),

  // L'erreur reste avalée, comme avant : une liste d'usines vide gêne, elle ne
  // casse pas la page. Changer ça en même temps que la lecture cacherait une
  // régression dans l'autre.
  plants: async () => ({
    data: await registriesApi.list('plants', { activeOnly: true }).catch(() => []),
  }),

  inviteUser: async (payload) => {
    const { data: sessionData } = await supabase.auth.getSession()
    const token = sessionData?.session?.access_token
    const supabaseUrl = import.meta.env.VITE_SUPABASE_URL
    const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY
    const res = await fetch(
      supabaseUrl + '/functions/v1/invite-user',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer ' + token,
          'apikey': anonKey,
        },
        body: JSON.stringify(payload),
      }
    )
    const result = await res.json()
    if (!res.ok) throw new Error(result.error || 'Erreur invitation')
    return { data: result }
  },

  updateUser: (id, payload) => usersApi.updateUser(id, payload),

  uploadAvatar: async (userId, file) => {
    const ext  = file.name.split('.').pop()
    const path = 'avatars/' + (userId || 'new') + '-' + Date.now() + '.' + ext
    const { error } = await supabase.storage
      .from('user-avatars')
      .upload(path, file, { upsert: true })
    if (error) throw error
    const { data } = supabase.storage.from('user-avatars').getPublicUrl(path)
    return { data: { url: data.publicUrl } }
  },

  // Rend 'deleted', ou 'deactivated' si le compte a des enregistrements liés
  // (occurrences, photos, réunions…) — ce n'est pas la même nouvelle.
  removeUser: (id) => usersApi.removeUser(id),

  stats: () => usersApi.stats(),
}

