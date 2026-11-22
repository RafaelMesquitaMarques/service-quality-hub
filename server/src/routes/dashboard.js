// Route du tableau de bord — /api/dashboard.
//
// Une seule adresse, qui remplace une dizaine d'allers-retours : aujourd'hui le
// navigateur pagine les occurrences par 1000, puis redemande les lignes par
// lots de 150 identifiants, chaque lot repaginé. Ici, deux requêtes SQL et une
// réponse.
//
// Elle ne calcule RIEN. Les chiffres restent ceux de `metrics.js`, module pur
// couvert par `npm run test:dashboard` — cette route livre les mêmes données,
// autrement.

const router = require('express').Router()
const { requireAuth } = require('../middleware/auth')
const { requireCan } = require('../middleware/authorize')
const { getKnex } = require('../db/knex')
const { dashboardRepository } = require('../dashboard/repository')
const { loadDashboardYear } = require('../dashboard/service')

router.use(requireAuth)

/**
 * GET /api/dashboard?fiscal_year=2026
 *
 * Deux gardes plutôt qu'une : la réponse sert DEUX ressources, les occurrences
 * et leurs lignes. Les deux règles sont identiques aujourd'hui — lecture
 * ouverte à tout compte actif — mais les écrire toutes les deux fait que le
 * jour où l'une se resserre, l'endpoint suit sans qu'on ait à y penser.
 *
 * Pas de valeur par défaut pour l'année : `CURRENT_FISCAL_YEAR` se calcule à
 * partir de la date du jour et la règle de Foliot (décembre ouvre l'exercice
 * suivant) vit côté client, qui la teste. Deviner ici reviendrait à en poser
 * une seconde définition.
 */
router.get('/',
  requireCan('read', 'occurrences'),
  requireCan('read', 'lines'),
  async (req, res) => {
    const resultat = await loadDashboardYear({
      repo: dashboardRepository(getKnex()),
      fiscalYear: req.query.fiscal_year,
    })
    res.json(resultat)
  })

module.exports = router
