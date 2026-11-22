// Routes des revenus mensuels — /api/revenue.
//
// Deux adresses seulement, parce que la grille ne se modifie pas case par
// case : elle s'enregistre d'un bloc, par année fiscale. D'où le PUT, qui dit
// ce qui se passe — l'année est REMPLACÉE, pas complétée.
//
// Cette tranche retire la dernière dépendance de la couche API à une fonction
// de base de données : `save_revenue_year` est écrite en plpgsql et ne
// survivrait pas au passage à SQL Server.

const router = require('express').Router()
const { requireAuth } = require('../middleware/auth')
const { requireCan } = require('../middleware/authorize')
const { getKnex } = require('../db/knex')
const { revenueRepository } = require('../revenue/repository')
const { listRevenue, saveYear } = require('../revenue/service')

router.use(requireAuth)

/**
 * GET /api/revenue — toutes les lignes, ou une seule année avec
 * `?fiscal_year=2026`.
 *
 * Pas de pagination : 120 lignes au total aujourd'hui, et le tableau de bord
 * les veut toutes pour calculer le SC % d'une année contre la précédente.
 *
 * Une erreur de lecture doit remonter, jamais devenir une liste vide : le
 * tableau de bord afficherait alors « pas de revenu » et un SC % absent, sans
 * qu'on puisse distinguer une panne d'une saisie manquante. C'est une leçon
 * déjà apprise côté client ; `express-async-errors` s'en charge ici.
 */
router.get('/', requireCan('read', 'revenue'), async (req, res) => {
  const entries = await listRevenue({
    repo: revenueRepository(getKnex()),
    fiscalYear: req.query.fiscal_year ?? null,
  })
  res.json({ entries, total: entries.length })
})

/**
 * PUT /api/revenue/:fiscalYear — remplace l'année entière.
 *
 * Corps : `{ entries: [{ fiscal_month, plant, revenue }], allowEmpty? }`
 *
 * L'année vient de l'ADRESSE, jamais des lignes : une ligne qui porte
 * `fiscal_year` se la voit refusée et signalée dans `rejectedFields`.
 *
 * Les montants nuls, négatifs ou vides ne sont pas écrits — c'est ainsi qu'on
 * efface une case, et c'est la règle d'origine (`WHERE revenue > 0`). La
 * réponse dit combien ont été ignorés, pour que ce ne soit pas une surprise.
 *
 * `allowEmpty` est exigé pour effacer une année qui contient des montants :
 * sans lui, une grille qui se soumettrait avant d'avoir chargé ses données
 * viderait l'année en silence.
 */
router.put('/:fiscalYear', requireCan('update', 'revenue'), async (req, res) => {
  const corps = req.body || {}

  const resultat = await getKnex().transaction((trx) =>
    saveYear({
      repo: revenueRepository(trx),
      fiscalYear: req.params.fiscalYear,
      entries: corps.entries,
      allowEmpty: corps.allowEmpty === true,
    }))

  res.json(resultat)
})

module.exports = router
