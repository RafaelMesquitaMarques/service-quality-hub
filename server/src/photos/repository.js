// Le seul endroit de la tranche « photos » qui parle SQL.
//
// Les fichiers, eux, vivent dans `storage.js` : aucune des deux moitiés ne
// connaît l'autre, et c'est le service qui les met dans le bon ordre.

const TABLE = 'ticket_photos'

const COLONNES = [
  'id', 'ticket_id', 'line_id', 'url', 'name', 'path',
  'mime_type', 'size_bytes', 'media_type', 'uploaded_by', 'uploaded_at', 'created_at',
]

function photoRepository(trx) {
  return {
    /**
     * Les photos d'une occurrence.
     *
     * `line_id` distingue trois demandes, et les trois servent :
     *   - non précisé : tout ce qui est rattaché à l'occurrence ;
     *   - un identifiant : les photos de cette ligne ;
     *   - `null` explicite : celles de l'en-tête, sans ligne. C'est ce que
     *     l'écran demande pour la galerie du haut (`.is('line_id', null)`).
     */
    async findByOccurrence(occurrenceId, { lineId = undefined } = {}) {
      let q = trx(TABLE).where({ ticket_id: occurrenceId })
      if (lineId === null) q = q.whereNull('line_id')
      else if (lineId !== undefined) q = q.where({ line_id: lineId })
      return q.orderBy('created_at', 'asc').orderBy('id', 'asc').select(COLONNES)
    },

    async findById(id) {
      const row = await trx(TABLE).where({ id }).first(COLONNES)
      return row || null
    },

    async insert(row) {
      const rows = await trx(TABLE).insert(row).returning(COLONNES)
      return rows && rows.length ? rows[0] : null
    },

    async update(id, patch) {
      const rows = await trx(TABLE).where({ id }).update(patch).returning(COLONNES)
      return rows && rows.length ? rows[0] : null
    },

    /** null si l'écriture n'a touché aucune ligne — le service en fait un 404. */
    async remove(id) {
      const rows = await trx(TABLE).where({ id }).del().returning(COLONNES)
      return rows && rows.length ? rows[0] : null
    },

    /** L'occurrence existe-t-elle ? Une photo ne flotte pas toute seule. */
    async occurrenceExists(id) {
      const row = await trx('tickets').where({ id }).first('id')
      return Boolean(row)
    },
  }
}

module.exports = { photoRepository, TABLE, COLONNES }
