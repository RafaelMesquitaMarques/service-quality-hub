// Le seul endroit de la tranche « réunions » qui parle SQL.
//
// Même forme que le dépôt d'occurrence : construit AUTOUR d'une transaction,
// l'appelant l'ouvre et passe `trx`. Les lectures sans écriture acceptent aussi
// l'instance Knex, puisqu'elles ne posent aucun verrou.
//
// Trois tables, et la base fait déjà le travail qu'on serait tenté de refaire :
// `meeting_actions` et `meeting_tickets` portent toutes deux
// `ON DELETE CASCADE` vers `meetings`. Supprimer l'en-tête suffit — le client,
// lui, enchaîne trois suppressions à la main.

const MEETINGS = 'meetings'
const LINKS = 'meeting_tickets'
const ACTIONS = 'meeting_actions'

// Règle du projet : les lectures d'affichage passent par la vue, qui porte le
// coût calculé. Les écritures vont sur la table.
const OCCURRENCE_VIEW = 'tickets_with_cost'
const OCCURRENCE_TABLE = 'tickets'

function meetingRepository(trx) {
  return {
    // ─── Réunions ────────────────────────────────────────────────────────────

    /** Liste, la plus récente d'abord. */
    async findAll({ limit = 100, offset = 0 } = {}) {
      return trx(MEETINGS)
        .orderBy('meeting_date', 'desc')
        .orderBy('id', 'asc')
        .limit(limit)
        .offset(offset)
    },

    async countAll() {
      const row = await trx(MEETINGS).count({ n: '*' }).first()
      return Number(row.n)
    },

    /** Lecture simple, sans verrou. */
    async findForRead(id) {
      const row = await trx(MEETINGS).where({ id }).first()
      return row || null
    },

    /**
     * Instantané avant modification, verrou compris : sans lui, deux
     * enregistrements de notes concurrents se recouvrent sans que rien ne le
     * dise.
     */
    async findById(id) {
      const row = await trx(MEETINGS).where({ id }).forUpdate().first()
      return row || null
    },

    /**
     * `meetings.meeting_date` porte une contrainte d'unicité : une seule
     * réunion par date. Sert à répondre 409 plutôt que de laisser remonter une
     * violation de contrainte en 500.
     */
    async findByDate(date, { sauf = null } = {}) {
      let q = trx(MEETINGS).where({ meeting_date: date })
      if (sauf) q = q.whereNot({ id: sauf })
      const row = await q.first()
      return row || null
    },

    async insert(row) {
      const rows = await trx(MEETINGS).insert(row).returning('*')
      return rows && rows.length ? rows[0] : null
    },

    /** null si l'écriture n'a touché aucune ligne — le service en fait un 404. */
    async update(id, patch) {
      const rows = await trx(MEETINGS).where({ id }).update(patch).returning('*')
      return rows && rows.length ? rows[0] : null
    },

    /** La base cascade vers les liens et les actions. */
    async remove(id) {
      const rows = await trx(MEETINGS).where({ id }).del().returning('*')
      return rows && rows.length ? rows[0] : null
    },

    // ─── Occurrences inscrites à l'ordre du jour ─────────────────────────────

    /** Les occurrences de la réunion, par la vue (coût calculé). */
    async findOccurrences(meetingId) {
      return trx(LINKS)
        .join(OCCURRENCE_VIEW, `${OCCURRENCE_VIEW}.id`, `${LINKS}.ticket_id`)
        .where(`${LINKS}.meeting_id`, meetingId)
        .orderBy(`${OCCURRENCE_VIEW}.occurrence_no`, 'asc')
        .select(`${OCCURRENCE_VIEW}.*`)
    },

    /**
     * Tous les liens occurrence ↔ réunion, avec la date de la réunion.
     *
     * Le sélecteur d'occurrences signale « déjà passée en réunion le … », ce
     * qui demande les liens des AUTRES réunions : il les veut donc tous. Une
     * seule jointure, et les liens se comptent en centaines — pas de
     * pagination, pour la même raison que la grille des revenus.
     */
    async findAllLinks() {
      return trx(LINKS)
        .join(MEETINGS, `${MEETINGS}.id`, `${LINKS}.meeting_id`)
        .orderBy(`${MEETINGS}.meeting_date`, 'desc')
        .select(
          `${LINKS}.ticket_id`,
          `${LINKS}.meeting_id`,
          `${MEETINGS}.meeting_date`,
        )
    },

    async occurrenceExists(id) {
      const row = await trx(OCCURRENCE_TABLE).where({ id }).first('id')
      return Boolean(row)
    },

    async findLink(meetingId, occurrenceId) {
      const row = await trx(LINKS).where({ meeting_id: meetingId, ticket_id: occurrenceId }).first()
      return row || null
    },

    async insertLink(row) {
      const rows = await trx(LINKS).insert(row).returning('*')
      return rows && rows.length ? rows[0] : null
    },

    async deleteLink(meetingId, occurrenceId) {
      const rows = await trx(LINKS)
        .where({ meeting_id: meetingId, ticket_id: occurrenceId })
        .del().returning('*')
      return rows && rows.length ? rows[0] : null
    },

    // ─── Actions de suivi ────────────────────────────────────────────────────

    async findActions(meetingId) {
      return trx(ACTIONS).where({ meeting_id: meetingId }).orderBy('created_at', 'asc').orderBy('id', 'asc')
    },

    async findActionById(id) {
      const row = await trx(ACTIONS).where({ id }).forUpdate().first()
      return row || null
    },

    async insertAction(row) {
      const rows = await trx(ACTIONS).insert(row).returning('*')
      return rows && rows.length ? rows[0] : null
    },

    async updateAction(id, patch) {
      const rows = await trx(ACTIONS).where({ id }).update(patch).returning('*')
      return rows && rows.length ? rows[0] : null
    },

    async deleteAction(id) {
      const rows = await trx(ACTIONS).where({ id }).del().returning('*')
      return rows && rows.length ? rows[0] : null
    },
  }
}

module.exports = {
  meetingRepository,
  MEETINGS, LINKS, ACTIONS, OCCURRENCE_VIEW, OCCURRENCE_TABLE,
}
