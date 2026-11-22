// Routes des rapports enregistrés — /api/reports.
//
// C'est la tranche qui ramène `requireCanOn`, inutilisé depuis les occurrences.
// Les quatre règles de `savedReports` dépendent du CONTENU de la ligne — qui en
// est propriétaire, si elle est partagée — et pas seulement du rôle. Appeler
// `requireCan` ici lèverait au démarrage du serveur, et c'est exactement ce
// qu'on veut : se tromper de garde est une erreur silencieuse autrement.

const router = require('express').Router()
const { requireAuth } = require('../middleware/auth')
const { requireCanOn, readableBy } = require('../middleware/authorize')
const { gardeUuidParam } = require('../middleware/uuid')
const { getKnex } = require('../db/knex')
const { reportRepository, TABLE } = require('../reports/repository')
const {
  listReports, createReport, updateReport, deleteReport,
} = require('../reports/service')

router.use(requireAuth)
// Un identifiant mal forme n est pas une panne : PostgreSQL leve 22P02 sur une
// colonne uuid, ce qui deviendrait un 500. La garde en fait un 404.
router.param('id', gardeUuidParam)

/** Charge la ligne visée, pour les gardes qui en ont besoin. */
const charger = (req) => getKnex()(TABLE).where({ id: req.params.id }).first()

/**
 * GET /api/reports — les rapports visibles : les siens, et les partagés.
 *
 * Seule route de la tranche SANS garde d'autorisation, et ce n'est pas un
 * oubli : il n'y a pas de ligne unique sur laquelle décider. Le droit de
 * lecture EST le filtre, posé en SQL. `readableBy` repasse ensuite dessus avec
 * `policy.js` — le filet, au cas où la clause SQL et la règle divergeraient.
 */
router.get('/', async (req, res) => {
  const rapports = await listReports({
    repo: reportRepository(getKnex()),
    user: req.user,
  })
  const visibles = readableBy(req.user, 'savedReports', rapports)
  res.json({ reports: visibles, total: visibles.length })
})

/**
 * GET /api/reports/:id
 *
 * Un rapport privé qui n'est pas le vôtre répond 403, là où la RLS le rendait
 * simplement invisible (donc 404 côté client). La différence est assumée : le
 * corps ne révèle rien du rapport, et faire mentir la couche sur l'existence
 * d'une ligne la forcerait à dupliquer la règle en SQL.
 */
router.get('/:id', requireCanOn('read', 'savedReports', charger), async (req, res) => {
  // `requireCanOn` a déjà chargé la ligne et l'a posée sur `req.record`.
  res.json({ report: req.record })
})

/**
 * POST /api/reports
 *
 * Le « record » passé à la garde est synthétisé depuis la demande : il n'y a
 * pas encore de ligne à charger, et la règle de création porte justement sur ce
 * que la ligne VA être — son propriétaire et sa visibilité. Le service repose
 * la question après normalisation, sur la valeur réellement écrite.
 */
router.post('/',
  requireCanOn('create', 'savedReports', (req) => ({
    owner_id: req.user.id,
    visibility: (req.body && req.body.visibility) || 'private',
  })),
  async (req, res) => {
    const resultat = await getKnex().transaction((trx) =>
      createReport({ repo: reportRepository(trx), payload: req.body || {}, user: req.user }))

    res.status(201).json({ report: resultat.report, rejectedFields: resultat.rejectedFields })
  })

/**
 * PATCH /api/reports/:id
 *
 * La garde répond à la question USING — quelles lignes vous pouvez toucher. La
 * question WITH CHECK — dans quel état la ligne a le droit de finir — se pose
 * dans le service, parce qu'elle dépend de la visibilité demandée. D'où les
 * deux cas qu'on oublie : un cpm propriétaire d'un rapport partagé peut le
 * modifier sans pouvoir le laisser partagé, et un admin peut corriger le
 * rapport partagé d'autrui sans pouvoir le rendre privé.
 */
router.patch('/:id', requireCanOn('update', 'savedReports', charger), async (req, res) => {
  const resultat = await getKnex().transaction((trx) =>
    updateReport({
      repo: reportRepository(trx), id: req.params.id, patch: req.body || {}, user: req.user,
    }))

  res.json({ report: resultat.report, rejectedFields: resultat.rejectedFields })
})

/** DELETE /api/reports/:id — le propriétaire, ou un admin. */
router.delete('/:id', requireCanOn('delete', 'savedReports', charger), async (req, res) => {
  const resultat = await getKnex().transaction((trx) =>
    deleteReport({ repo: reportRepository(trx), id: req.params.id }))

  res.json({ deleted: resultat.report.id, name: resultat.report.name })
})

module.exports = router
