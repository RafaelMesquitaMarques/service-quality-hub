// Routes des lignes d'occurrence — imbriquées sous /api/occurrences/:id/lines.
//
// Imbriquées, et pas `/api/lines/:id`, pour deux raisons :
//   - une ligne n'existe jamais seule, elle appartient à une occurrence ;
//   - l'adresse porte alors les deux identifiants, donc le service peut
//     vérifier que la ligne visée appartient bien à cette occurrence. Le
//     navigateur, lui, modifie une ligne par son seul identifiant et ne
//     vérifie rien.
//
// `requireAuth` n'est PAS reposé ici : ce routeur est monté dans
// `routes/occurrences.js`, après le `router.use(requireAuth)` de celui-ci, et
// cette garde interroge Supabase à chaque passage — la reposer doublerait un
// aller-retour réseau par requête.

const router = require('express').Router({ mergeParams: true })
const { requireCan } = require('../middleware/authorize')
const { gardeUuidParam, exigerUuids } = require('../middleware/uuid')
const { getKnex } = require('../db/knex')
const { occurrenceRepository } = require('../occurrences/repository')
const { createLine, updateLine, deleteLine } = require('../occurrences/lines')

// `id` vient du chemin de MONTAGE du routeur parent, donc router.param ne s y
// declenche pas — mergeParams l a deja pose sur req.params, un middleware
// ordinaire suffit. `lineId`, lui, appartient a ce routeur.
router.use(exigerUuids('id'))
router.param('lineId', gardeUuidParam)

/**
 * L'occurrence existe-t-elle ? Une ligne demandée sous une occurrence inconnue
 * répond 404, plutôt qu'une liste vide qui laisserait croire à une occurrence
 * sans ligne.
 */
async function occurrenceExiste(db, id) {
  const row = await db('tickets').where({ id }).first('id')
  return Boolean(row)
}

/**
 * GET /api/occurrences/:id/lines
 *
 * Pas de pagination : une occurrence a quelques lignes, pas des milliers. Le
 * chargement en masse pour le tableau de bord est un autre besoin, qui aura son
 * endpoint et sa jointure côté serveur.
 */
router.get('/', requireCan('read', 'lines'), async (req, res) => {
  const db = getKnex()
  if (!await occurrenceExiste(db, req.params.id)) {
    return res.status(404).json({ error: 'Occurrence introuvable' })
  }
  // Le dépôt accepte l'instance Knex comme une transaction : `findLines` ne
  // pose aucun verrou, elle se lit donc très bien hors transaction.
  const lines = await occurrenceRepository(db).findLines(req.params.id)
  res.json({ lines, total: lines.length })
})

/**
 * POST /api/occurrences/:id/lines
 *
 * Insertion, entrée d'audit `line_added` et resynchronisation du titre dans une
 * seule transaction. Côté navigateur ce sont trois requêtes indépendantes : si
 * la deuxième échoue, la ligne existe sans trace ; si la troisième échoue, le
 * titre reste celui d'avant.
 */
router.post('/', requireCan('create', 'lines'), async (req, res) => {
  const resultat = await getKnex().transaction((trx) =>
    createLine({
      repo: occurrenceRepository(trx),
      occurrenceId: req.params.id,
      payload: req.body || {},
      user: req.user,
    }))

  res.status(201).json({
    line: resultat.line,
    rejectedFields: resultat.rejectedFields,
    historyCount: resultat.historyRows.length,
    title: resultat.title,
  })
})

/**
 * PATCH /api/occurrences/:id/lines/:lineId
 *
 * `requireCan` et non `requireCanOn` : la règle « lines.update » ne dépend que
 * du rôle (tout le monde sauf le viewer), pas du contenu de la ligne. Se
 * tromper de garde lèverait au démarrage du serveur — c'est voulu.
 *
 * À noter, et c'est repris tel quel de la RLS : un `cpm` qui ne peut pas
 * modifier l'EN-TÊTE d'une occurrence dont il n'est pas l'auteur peut en
 * modifier les LIGNES, donc les coûts. L'asymétrie existe depuis le début ;
 * la corriger est une décision de politique, pas de portage, et elle se prendra
 * dans `policy.js`.
 */
router.patch('/:lineId', requireCan('update', 'lines'), async (req, res) => {
  const resultat = await getKnex().transaction((trx) =>
    updateLine({
      repo: occurrenceRepository(trx),
      id: req.params.lineId,
      occurrenceId: req.params.id,
      patch: req.body || {},
      user: req.user,
    }))

  res.json({
    line: resultat.line,
    // Dire ce qui a été refusé plutôt que de l'ignorer : un client qui envoie
    // `cost_approx` doit apprendre qu'il est dérivé, pas le deviner en
    // constatant que sa valeur a changé.
    rejectedFields: resultat.rejectedFields,
    historyCount: resultat.historyRows.length,
    title: resultat.title,
  })
})

/** DELETE /api/occurrences/:id/lines/:lineId */
router.delete('/:lineId', requireCan('delete', 'lines'), async (req, res) => {
  const resultat = await getKnex().transaction((trx) =>
    deleteLine({
      repo: occurrenceRepository(trx),
      id: req.params.lineId,
      occurrenceId: req.params.id,
      user: req.user,
    }))

  res.json({
    deleted: resultat.line.id,
    historyCount: resultat.historyRows.length,
    title: resultat.title,
  })
})

module.exports = router
