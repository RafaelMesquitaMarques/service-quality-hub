// Route du jeu de données des rapports — /api/reports/dataset.
//
// Montée AVANT `/api/reports` dans `app.js` : le montage le plus spécifique
// doit gagner, sans quoi `/:id` du routeur des rapports capterait « dataset ».
// Ce n'est plus la seule protection — la garde uuid de ce routeur-là répondrait
// 404 au lieu de 500 — mais c'est elle qui fait que l'adresse FONCTIONNE.

const router = require('express').Router()
const { requireAuth } = require('../middleware/auth')
const { requireCan } = require('../middleware/authorize')
const { getKnex } = require('../db/knex')
const { datasetRepository } = require('../dataset/repository')
const { loadReportDataset } = require('../dataset/service')

router.use(requireAuth)

/**
 * GET /api/reports/dataset — tout l'historique, en une réponse.
 *
 * Quatre gardes : la réponse rassemble les occurrences, leurs lignes, la piste
 * d'audit (de quoi savoir quels coûts ont été saisis à la main) et les noms des
 * comptes. Les liens de réunion et les référentiels relèvent de la même règle,
 * lecture ouverte à tout compte actif.
 *
 * Pas de pagination, et c'est volontaire : le moteur de rapports filtre et
 * agrège EN MÉMOIRE, sur le jeu complet. Lui en servir une partie ne ferait pas
 * un rapport plus rapide, il ferait un rapport faux.
 *
 * La transaction est en LECTURE RÉPÉTABLE pour que les six lectures voient la
 * même base. Sans elle, une occurrence créée en cours de route peut arriver
 * avec ses lignes et sans son en-tête.
 */
router.get('/',
  requireCan('read', 'occurrences'),
  requireCan('read', 'lines'),
  requireCan('read', 'history'),
  requireCan('read', 'users'),
  async (req, res) => {
    const resultat = await getKnex().transaction(
      (trx) => loadReportDataset({ repo: datasetRepository(trx) }),
      { isolationLevel: 'repeatable read' })

    res.json(resultat)
  })

module.exports = router
