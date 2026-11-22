// Le seul endroit de la tranche « revenus » qui parle SQL.
//
// La table est une grille : une ligne par (année fiscale, mois fiscal, usine).
// `plant` à NULL est un montant « non ventilé », hérité des saisies globales
// d'avant la ventilation par usine — ce n'est pas une donnée manquante, c'est
// une catégorie à part entière, et l'index unique le dit :
//
//     UNIQUE (fiscal_year, fiscal_month, COALESCE(plant, ''))
//
// NULL et la chaîne vide y sont donc la MÊME clé. C'est pour ça que le service
// normalise `''` en NULL avant d'écrire : sans ça, deux saisies qui se croient
// différentes se heurtent à l'index.

const TABLE = 'monthly_revenue'

function revenueRepository(trx) {
  return {
    /** Tout, ou une seule année. Trié comme la grille l'affiche. */
    async findAll({ fiscalYear = null } = {}) {
      let q = trx(TABLE).select('fiscal_year', 'fiscal_month', 'plant', 'revenue', 'updated_at')
      if (fiscalYear != null) q = q.where({ fiscal_year: fiscalYear })
      return q.orderBy('fiscal_year', 'asc').orderBy('fiscal_month', 'asc').orderBy('plant', 'asc')
    },

    async countYear(fiscalYear) {
      const row = await trx(TABLE).where({ fiscal_year: fiscalYear }).count({ n: '*' }).first()
      return Number(row.n)
    },

    /** @returns le nombre de lignes supprimées — zéro est une réponse valable. */
    async deleteYear(fiscalYear) {
      return Number(await trx(TABLE).where({ fiscal_year: fiscalYear }).del())
    },

    async insertMany(rows) {
      if (!rows || rows.length === 0) return []
      return trx(TABLE).insert(rows).returning('*')
    },
  }
}

module.exports = { revenueRepository, TABLE }
