// Le module dont la panne silencieuse coûte le plus cher : il décide, pour
// CHAQUE requête, qui vous êtes. Il n'était couvert par rien, parce qu'il
// lisait le profil chez Supabase ; maintenant que la lecture est injectée, il
// se teste sans base ni réseau.

import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const jwt = require('jsonwebtoken')
const { creerRequireAuth, requireRole } = require('../auth.js')

const SECRET = 'secret-de-test'
process.env.JWT_SECRET = SECRET

const PROFIL = {
  id: 'u-1', role: 'manager', active: true, email: 'a@b.c',
  perm_admin: false, perm_edit_occurrence: true,
}

function fausseReponse() {
  const r = { code: null, corps: null }
  r.status = (c) => { r.code = c; return r }
  r.json = (b) => { r.corps = b; return r }
  return r
}

async function appeler(middleware, entetes = {}) {
  const req = { headers: entetes }
  const res = fausseReponse()
  let suivant = false
  let erreur = null
  await middleware(req, res, (e) => { if (e) erreur = e; else suivant = true })
  return { req, res, suivant, erreur }
}

const jeton = (sub, secret = SECRET) => jwt.sign({ sub }, secret, { expiresIn: '5m' })
const avec = (profil) => creerRequireAuth({ lireProfil: async () => profil })

test('requireAuth', async (t) => {
  await t.test('aucun en-tête : 401', async () => {
    const { res, suivant } = await appeler(avec(PROFIL))
    assert.equal(res.code, 401)
    assert.equal(suivant, false)
  })

  await t.test('en-tête sans « Bearer » : 401', async () => {
    const { res } = await appeler(avec(PROFIL), { authorization: jeton('u-1') })
    assert.equal(res.code, 401)
  })

  await t.test('jeton signé d\'un AUTRE secret : 401', async () => {
    // Le cas exact d'un JWT_SECRET qui n'est pas celui de l'émetteur. Le
    // message ne doit pas parler de compte : il n'y a pas de problème de
    // compte.
    const { res } = await appeler(avec(PROFIL), {
      authorization: 'Bearer ' + jeton('u-1', 'un-autre-secret'),
    })
    assert.equal(res.code, 401)
    assert.match(res.corps.error, /token/i)
  })

  await t.test('jeton valide mais profil disparu : 401, pas 200', async () => {
    const { res, suivant } = await appeler(avec(null), {
      authorization: 'Bearer ' + jeton('u-1'),
    })
    assert.equal(res.code, 401)
    assert.equal(suivant, false)
  })

  await t.test('compte désactivé : 403', async () => {
    const { res } = await appeler(avec({ ...PROFIL, active: false }), {
      authorization: 'Bearer ' + jeton('u-1'),
    })
    assert.equal(res.code, 403)
  })

  await t.test('`active` à NULL reste refusé — comportement inchangé', async () => {
    const { res } = await appeler(avec({ ...PROFIL, active: null }), {
      authorization: 'Bearer ' + jeton('u-1'),
    })
    assert.equal(res.code, 403)
  })

  await t.test('profil actif : passe, et req.user porte le rôle et les perm_*', async () => {
    const { req, res, suivant } = await appeler(avec(PROFIL), {
      authorization: 'Bearer ' + jeton('u-1'),
    })
    assert.equal(res.code, null)
    assert.equal(suivant, true)
    assert.equal(req.user.id, 'u-1')
    assert.equal(req.user.role, 'manager')
    assert.equal(req.user.perm_edit_occurrence, true)
  })

  await t.test('l\'id vient du JETON, pas du profil lu', async () => {
    // Si les deux divergeaient, c'est le jeton qui dit de qui il s'agit.
    const m = creerRequireAuth({ lireProfil: async () => ({ ...PROFIL, id: 'autre' }) })
    const { req } = await appeler(m, { authorization: 'Bearer ' + jeton('u-1') })
    assert.equal(req.user.id, 'u-1')
  })

  await t.test('base injoignable : passé au gestionnaire d\'erreurs, pas un 401', async () => {
    // Un 401 enverrait chercher un problème de compte là où il y a un
    // problème de connexion.
    const m = creerRequireAuth({ lireProfil: async () => { throw new Error('ECONNREFUSED') } })
    const { res, erreur, suivant } = await appeler(m, {
      authorization: 'Bearer ' + jeton('u-1'),
    })
    assert.equal(res.code, null)
    assert.equal(suivant, false)
    assert.match(erreur.message, /ECONNREFUSED/)
  })
})

test('requireRole', async (t) => {
  await t.test('sans utilisateur : 401', async () => {
    const res = fausseReponse()
    requireRole('admin')({ headers: {} }, res, () => {})
    assert.equal(res.code, 401)
  })

  await t.test('mauvais rôle : 403', async () => {
    const res = fausseReponse()
    requireRole('admin')({ user: { role: 'viewer' } }, res, () => {})
    assert.equal(res.code, 403)
  })

  await t.test('bon rôle : passe', async () => {
    const res = fausseReponse()
    let suivant = false
    requireRole('admin', 'manager')({ user: { role: 'manager' } }, res, () => { suivant = true })
    assert.equal(suivant, true)
  })
})
