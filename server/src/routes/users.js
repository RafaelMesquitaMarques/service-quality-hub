// Routes des comptes utilisateurs — /api/users.
//
// Ce que cette tranche NE fait pas, et pourquoi : l'invitation d'un compte
// (fonction edge `invite-user`), la réinitialisation de mot de passe et le
// dépôt d'avatar restent dehors. Les deux premières appartiennent à
// l'authentification, dont le sort n'est pas tranché — comptes locaux ou
// Entra ID, la question est toujours ouverte avec le TI ; la troisième attend
// la destination du stockage, comme les photos. Les porter maintenant
// reviendrait à écrire du code dont on sait qu'il est à jeter.
//
// Ce qui est ici, en revanche, ne dépend d'aucune de ces décisions : qui est
// dans l'application, avec quel rôle, quelles permissions, et dans quelle
// usine.

const router = require('express').Router()
const { requireAuth } = require('../middleware/auth')
const { requireCan, requireCanOn } = require('../middleware/authorize')
const { gardeUuidParam } = require('../middleware/uuid')
const { getKnex } = require('../db/knex')
const { userRepository, TABLE } = require('../users/repository')
const { listUsers, getUser, updateUser, deleteUser } = require('../users/service')

router.use(requireAuth)
router.param('id', gardeUuidParam)

/**
 * GET /api/users — tous les comptes.
 *
 * La lecture est ouverte à tout compte actif, comme aujourd'hui : l'application
 * a besoin des noms partout pour afficher qui a créé quoi. Ce qui est RENDU,
 * lui, se resserre — un compte ordinaire ne reçoit ni les courriels ni les
 * surcharges de permission des autres. Voir `projeter` dans le service.
 */
router.get('/', requireCan('read', 'users'), async (req, res) => {
  const users = await listUsers({ repo: userRepository(getKnex()), user: req.user })
  res.json({ users, total: users.length })
})

/** GET /api/users/:id */
router.get('/:id', requireCan('read', 'users'), async (req, res) => {
  const utilisateur = await getUser({
    repo: userRepository(getKnex()), id: req.params.id, user: req.user,
  })
  res.json({ user: utilisateur })
})

/**
 * PATCH /api/users/:id
 *
 * `requireCanOn` parce que la règle dépend de la ligne : « son propre profil,
 * ou n'importe lequel si l'on est administrateur ». Elle répond à la question
 * USING — quelle ligne on peut toucher.
 *
 * La question WITH CHECK — quels CHAMPS ont le droit de changer — se pose dans
 * le service, et c'est elle qui porte la vraie règle : un compte non
 * administrateur ne peut changer que sa LANGUE, même sur son propre profil.
 * Le reste (rôle, activation, `perm_*`, usine) est réservé aux
 * administrateurs. Sans cette seconde question, « chacun modifie son profil »
 * voudrait dire « chacun se nomme administrateur ».
 */
router.patch('/:id',
  requireCanOn('update', 'users', (req) => getKnex()(TABLE).where({ id: req.params.id }).first()),
  async (req, res) => {
    const resultat = await getKnex().transaction((trx) =>
      updateUser({
        repo: userRepository(trx), id: req.params.id, patch: req.body || {}, user: req.user,
      }))

    res.json({ user: resultat.user, rejectedFields: resultat.rejectedFields })
  })

/**
 * DELETE /api/users/:id — supprime, ou désactive si le compte a laissé des
 * traces.
 *
 * Cinq clés étrangères pointent vers `user_profiles` sans `ON DELETE` :
 * quiconque a créé une occurrence, écrit une ligne d'historique ou déposé une
 * photo ne peut pas être efface sans emporter cette trace. La réponse dit
 * laquelle des deux choses s'est produite, parce que ce n'est pas la même.
 */
router.delete('/:id', requireCan('delete', 'users'), async (req, res) => {
  const resultat = await getKnex().transaction((trx) =>
    deleteUser({ repo: userRepository(trx), id: req.params.id, user: req.user }))

  res.json({
    outcome: resultat.outcome,
    id: resultat.user.id,
    name: resultat.user.full_name,
  })
})

module.exports = router
