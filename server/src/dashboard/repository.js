// Le seul endroit de la tranche « tableau de bord » qui parle SQL.
//
// Deux requêtes, et c'est tout l'intérêt : le navigateur en fait aujourd'hui
// une par page de 1000 occurrences, puis une par lot de 150 identifiants pour
// les lignes, chacune repaginée. Pour une année fiscale ordinaire, cela fait
// une dizaine d'allers-retours là où deux suffisent.
//
// Et ce n'est pas qu'une question de vitesse. La pagination côté client a un
// défaut que la jointure n'a pas : une insertion pendant la lecture décale les
// pages, si bien qu'une ligne peut revenir deux fois — ou manquer. Le
// chargement du module Rapports s'en protège (dédoublonnage par identifiant et
// comparaison au nombre attendu) ; celui du tableau de bord, non.

const VUE = 'tickets_with_cost'
const TABLE = 'tickets'
const LIGNES = 'occurrence_lines'

// Les colonnes des lignes dont le tableau de bord a besoin : celles de
// `fetchOccurrenceLines(..., { withTitle: true })`, pas une de plus. L'intitulé
// sert à compter les événements — une ligne sans intitulé est une réclamation
// annulée, elle compte 0.
const COLONNES_LIGNES = [
  'id', 'occurrence_id', 'sort_order', 'quality_issue',
  'cost_approx', 'supplier_credit', 'department', 'plant', 'categories',
]

function dashboardRepository(trx) {
  return {
    /**
     * Les occurrences d'une année fiscale, TOUS STATUTS.
     *
     * Par la vue, qui porte le coût calculé, et dans l'ordre que le client
     * applique déjà — le tri secondaire sur l'identifiant n'est plus là pour
     * rendre la pagination déterministe (il n'y en a plus), mais pour que deux
     * appels rendent la même chose.
     */
    async findOccurrences(fiscalYear) {
      return trx(VUE)
        .where({ fiscal_year: fiscalYear })
        .orderBy('issue_reception_date', 'desc')
        .orderBy('id', 'asc')
        .select('*')
    },

    /**
     * Les lignes de ces occurrences, en une jointure.
     *
     * TOUTES les occurrences de l'année, pas seulement celles du périmètre du
     * tableau de bord : le périmètre est une règle d'affichage, elle vit dans
     * `metrics.js` et y est testée. La livrer ici en dupliquerait la
     * définition, et deux définitions d'une même règle finissent toujours par
     * diverger. Les lignes en trop ne coûtent rien : `buildUnits` saute les
     * occurrences hors périmètre, donc il ne les regarde jamais.
     */
    async findLines(fiscalYear) {
      return trx(LIGNES)
        .join(TABLE, `${TABLE}.id`, `${LIGNES}.occurrence_id`)
        .where(`${TABLE}.fiscal_year`, fiscalYear)
        .orderBy(`${LIGNES}.occurrence_id`, 'asc')
        .orderBy(`${LIGNES}.sort_order`, 'asc')
        .orderBy(`${LIGNES}.id`, 'asc')
        .select(COLONNES_LIGNES.map(c => `${LIGNES}.${c}`))
    },
  }
}

module.exports = { dashboardRepository, VUE, TABLE, LIGNES, COLONNES_LIGNES }
