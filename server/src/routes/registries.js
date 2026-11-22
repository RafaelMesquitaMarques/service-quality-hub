// Routes des cinq référentiels : /api/plants, /api/brands, /api/departments,
// /api/categories, /api/clients.
//
// Une fabrique plutôt qu'un routeur unique sous /api/registries/:cle, pour deux
// raisons. L'adresse reste celle de la ressource, donc lisible. Et surtout,
// `requireCan` reçoit un nom de ressource FIGÉ, pris dans le code au montage :
// si la clé venait de l'URL, l'autorisation se déciderait sur une valeur
// fournie par l'appelant.

const express = require('express')
const { requireAuth } = require('../middleware/auth')
const { requireCan } = require('../middleware/authorize')
const { gardeUuidParam } = require('../middleware/uuid')
const { getKnex } = require('../db/knex')
const { registryRepository } = require('../registries/repository')
const {
  registre, CLES, listEntries, createEntry, updateEntry, deleteEntry,
} = require('../registries/registries')

/**
 * @param cle  une clé de REGISTRES — jamais une valeur venue d'une requête.
 *             Une clé inconnue lève ici, donc au démarrage du serveur.
 */
function routeurRegistre(cle) {
  const def = registre(cle)
  const router = express.Router()

  router.use(requireAuth)
  // Un identifiant mal forme devient 404, pas 500 (22P02 sur une colonne uuid).
  router.param('id', gardeUuidParam)

  /**
   * GET — la liste, par nom.
   * `?active=true` ne rend que les entrées actives : c'est ce dont ont besoin
   * les listes déroulantes des formulaires.
   */
  router.get('/', requireCan('read', def.resource), async (req, res) => {
    const entries = await listEntries({
      repo: registryRepository(getKnex()),
      cle,
      actifsSeulement: req.query.active === 'true',
    })
    res.json({ entries, total: entries.length })
  })

  /** POST — refuse un nom déjà pris, sans tenir compte de la casse (409). */
  router.post('/', requireCan('create', def.resource), async (req, res) => {
    const resultat = await getKnex().transaction((trx) =>
      createEntry({ repo: registryRepository(trx), cle, payload: req.body || {} }))

    res.status(201).json({ entry: resultat.entry, rejectedFields: resultat.rejectedFields })
  })

  /** PATCH — renommer, compléter, activer ou désactiver. */
  router.patch('/:id', requireCan('update', def.resource), async (req, res) => {
    const resultat = await getKnex().transaction((trx) =>
      updateEntry({ repo: registryRepository(trx), cle, id: req.params.id, patch: req.body || {} }))

    res.json({ entry: resultat.entry, rejectedFields: resultat.rejectedFields })
  })

  /**
   * DELETE — refusé (409) si l'entrée est encore utilisée.
   *
   * Les occurrences portent le NOM du département, de l'usine ou de la marque,
   * pas une clé étrangère : supprimer une entrée utilisée ne casse rien
   * visiblement, elle laisse des valeurs orphelines qu'aucun filtre ne
   * retrouvera plus. La réponse dit combien, et rappelle que désactiver fait ce
   * que l'utilisateur voulait.
   *
   * `?force=true` passe outre, pour le cas assumé — une entrée créée par erreur
   * et déjà utilisée une fois. Les valeurs orphelines restent alors en base, et
   * c'est une décision, pas un accident.
   */
  router.delete('/:id', requireCan('delete', def.resource), async (req, res) => {
    const resultat = await getKnex().transaction((trx) =>
      deleteEntry({
        repo: registryRepository(trx),
        cle,
        id: req.params.id,
        force: req.query.force === 'true',
      }))

    res.json({ deleted: resultat.entry.id, name: resultat.entry.name })
  })

  return router
}

/** Monte les cinq registres sur l'application. */
function monterRegistres(app) {
  for (const cle of CLES) app.use(`/api/${cle}`, routeurRegistre(cle))
  return CLES
}

module.exports = { routeurRegistre, monterRegistres }
