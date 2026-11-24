// Le seul endroit de la tranche « rapports enregistrés » qui parle SQL.
//
// Un rapport enregistré ne contient AUCUNE donnée : `config` est une recette —
// filtres, colonnes, regroupements. L'exécuter relit les occurrences avec les
// droits de la personne qui l'ouvre. C'est ce qui rend le partage inoffensif :
// partager un rapport partage une question, pas une réponse.

const TABLE = 'saved_reports'

// Les colonnes rendues au client, reprises de SAVED_REPORT_COLS côté front.
const COLONNES = [
  'id', 'name', 'description', 'visibility', 'template_id', 'config',
  'owner_id', 'created_at', 'updated_at',
]

/**
 * `config` est un OBJET cote appelant, toujours. Mais PostgreSQL le stocke en
 * `jsonb` — le pilote pg serialise l objet tout seul — tandis que SQL Server
 * le stocke en `nvarchar(max)`, et tedious REFUSE un objet : « Validation
 * failed for parameter 'p0'. Invalid string. », un message qui ne nomme ni la
 * colonne ni la table.
 *
 * La lecture est normalisee a l autre bout, dans `normaliserMssql`
 * (`COLONNES_JSON`). Il n y a pas de crochet symetrique a l ecriture dans
 * knex, d ou cette conversion ici — au seul endroit qui ecrit cette colonne.
 */
function pourEcriture(trx, donnees) {
  const dialecte = trx && trx.client && trx.client.config && trx.client.config.client
  if (dialecte !== 'mssql') return donnees
  if (!donnees || typeof donnees.config !== 'object' || donnees.config === null) return donnees
  return { ...donnees, config: JSON.stringify(donnees.config) }
}

function reportRepository(trx) {
  return {
    /**
     * Les rapports visibles par quelqu'un : les siens, et les partagés.
     *
     * Le filtre est posé en SQL plutôt que sur le résultat. `readableBy` reste
     * appliqué par-dessus dans la route — c'est le filet, pas la passoire
     * principale : si cette clause et `policy.js` divergeaient un jour, c'est
     * la plus restrictive des deux qui gagnerait.
     */
    async findReadableBy(userId) {
      return trx(TABLE)
        .where(function () {
          this.where({ owner_id: userId }).orWhere({ visibility: 'shared' })
        })
        .orderBy('updated_at', 'desc')
        .orderBy('id', 'asc')
        .select(COLONNES)
    },

    /** Lecture simple, sans verrou : c'est la route qui décide du droit. */
    async findForRead(id) {
      const row = await trx(TABLE).where({ id }).first(COLONNES)
      return row || null
    },

    /** Instantané avant modification, verrou compris. */
    async findById(id) {
      const row = await trx(TABLE).where({ id }).forUpdate().first()
      return row || null
    },

    async insert(row) {
      const rows = await trx(TABLE).insert(pourEcriture(trx, row)).returning(COLONNES)
      return rows && rows.length ? rows[0] : null
    },

    /** null si l'écriture n'a touché aucune ligne — le service en fait un 404. */
    async update(id, patch) {
      const rows = await trx(TABLE).where({ id })
        .update(pourEcriture(trx, patch)).returning(COLONNES)
      return rows && rows.length ? rows[0] : null
    },

    async remove(id) {
      const rows = await trx(TABLE).where({ id }).del().returning(['id', 'name'])
      return rows && rows.length ? rows[0] : null
    },
  }
}

module.exports = { reportRepository, TABLE, COLONNES }
