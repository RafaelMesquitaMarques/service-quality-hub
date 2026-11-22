// Le seul endroit de la tranche « jeu de données » qui parle SQL.
//
// Six lectures, aucune écriture. Le navigateur en fait aujourd'hui une
// quinzaine : deux comptages, puis une requête par page de 1000 pour les
// occurrences, autant pour les lignes, autant pour l'historique des coûts et
// pour les liens de réunion, plus les profils et les trois référentiels.

const VUE = 'tickets_with_cost'
const LIGNES = 'occurrence_lines'
const PROFILS = 'user_profiles'
const LIENS_REUNION = 'meeting_tickets'
const REUNIONS = 'meetings'
const HISTORIQUE = 'ticket_history'

// Colonnes reprises à l'identique de REPORT_TICKET_COLS / REPORT_LINE_COLS
// (client/src/services/api.js). Le moteur de rapports les attend telles
// quelles ; en ajouter ou en retirer ici changerait ce que les filtres et les
// exports savent faire.
const COLONNES_OCCURRENCES = [
  'id', 'occurrence_no', 'sc_number', 'status', 'urgency', 'issue_reception_date', 'delivery_date',
  'wish_delivery_date', 'meeting_date', 'quality_issue', 'comment', 'service_desk_notes', 'original_so',
  'created_by', 'installer_needed', 'ship_to', 'project_name', 'sold_to', 'brand', 'sd_completed_at',
  'updated_at', 'corrective_action_no', 'legacy_link', 'item', 'material_number', 'ref_so', 'categories',
  'department', 'plant', 'root_cause', 'corrective_action', 'affected_qty', 'total_qty', 'cost_approx',
  'supplier_credit', 'fiscal_year',
]

const COLONNES_LIGNES = [
  'id', 'occurrence_id', 'sort_order', 'quality_issue', 'description', 'line_item', 'foliot_id', 'ref_so',
  'plant', 'categories', 'department', 'root_cause', 'corrective_action', 'affected_qty', 'total_qty',
  'completion_type', 'cost_approx', 'cost_furniture', 'cost_freight', 'cost_install', 'supplier_credit',
  'created_at',
]

// Les champs d'historique qui signalent qu'un coût de ligne a été SAISI à la
// main. Le module Rapports s'en sert pour distinguer un coût édité d'un coût
// importé.
const CHAMPS_COUT = [
  'line:cost_furniture', 'line:cost_freight', 'line:cost_install',
  'line:cost_approx', 'line:supplier_credit',
]

const REFERENTIELS = ['departments', 'categories', 'plants']

function datasetRepository(trx) {
  return {
    /** Toutes les occurrences, par la vue (coût calculé). */
    async findOccurrences() {
      return trx(VUE).orderBy('id', 'asc').select(COLONNES_OCCURRENCES)
    },

    /** Toutes les lignes. */
    async findLines() {
      return trx(LIGNES).orderBy('id', 'asc').select(COLONNES_LIGNES)
    },

    async findProfiles() {
      return trx(PROFILS).orderBy('id', 'asc').select('id', 'full_name')
    },

    /**
     * Les occurrences inscrites à une réunion, avec la date de celle-ci.
     *
     * Jointure plutôt que l'imbrication de PostgREST, qui oblige ensuite le
     * client à aplatir `m.meetings?.meeting_date`.
     */
    async findMeetingLinks() {
      return trx(LIENS_REUNION)
        .join(REUNIONS, `${REUNIONS}.id`, `${LIENS_REUNION}.meeting_id`)
        .orderBy(`${LIENS_REUNION}.id`, 'asc')
        .select(
          `${LIENS_REUNION}.ticket_id as ticket_id`,
          `${REUNIONS}.meeting_date as meeting_date`)
    },

    /**
     * Les occurrences dont un coût de ligne a été saisi à la main.
     *
     * `distinct` en SQL : le client, lui, pagine les 12 640 lignes
     * d'historique — filtrées, mais toujours par pages de 1000 — pour n'en
     * tirer qu'un ensemble d'identifiants.
     */
    async findCostEditedIds() {
      const rows = await trx(HISTORIQUE)
        .whereIn('field', CHAMPS_COUT)
        .whereNotNull('ticket_id')
        .distinct('ticket_id')
        .orderBy('ticket_id', 'asc')
      return rows.map(r => r.ticket_id)
    },

    /**
     * Les noms actifs des trois référentiels, pour signaler les valeurs
     * « hors référentiel » dans les filtres.
     *
     * `active` peut être NULL sur `plants` (la colonne n'y est pas NOT NULL) :
     * le client filtre sur `active !== false`, donc NULL compte comme actif.
     * `whereNot('active', false)` laisserait les NULL de côté en SQL — d'où la
     * clause explicite.
     */
    async findReferentials() {
      const sortie = {}
      for (const table of REFERENTIELS) {
        const rows = await trx(table)
          .where(function () { this.where('active', true).orWhereNull('active') })
          .orderBy('name', 'asc')
          .pluck('name')
        sortie[table] = rows
      }
      return sortie
    },
  }
}

module.exports = {
  datasetRepository,
  COLONNES_OCCURRENCES, COLONNES_LIGNES, CHAMPS_COUT, REFERENTIELS,
}
