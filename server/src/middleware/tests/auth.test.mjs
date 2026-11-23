// Le module dont la panne silencieuse coûte le plus cher : il décide, pour
// CHAQUE requête, qui vous êtes. Il n'était couvert par rien, parce qu'il
// lisait le profil chez Supabase et vérifiait les jetons avec un secret ;
// maintenant que les deux sont injectés, il se teste sans base ni réseau.

import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { creerRequireAuth, requireRole } = require('../auth.js')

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

const PORTEUR = { authorization: 'Bearer un.jeton.quelconque' }
const avec = (profil, verifierJeton = async () => ({ sub: 'u-1' })) =>
  creerRequireAuth({ lireProfil: async () => profil, verifierJeton })

const refuse = (message = 'invalide') => async () => { throw new Error(message) }
const indisponible = () => async () => {
  const e = new Error('JWKS injoignable')
  e.status = 503
  throw e
}

test('requireAuth', async (t) => {
  await t.test('aucun en-tête : 401', async () => {
    const { res, suivant } = await appeler(avec(PROFIL))
    assert.equal(res.code, 401)
    assert.equal(suivant, false)
  })

  await t.test('en-tête sans « Bearer » : 401', async () => {
    const { res } = await appeler(avec(PROFIL), { authorization: 'un.jeton.quelconque' })
    assert.equal(res.code, 401)
  })

  await t.test('jeton refusé par la vérification : 401', async () => {
    const { res, suivant } = await appeler(avec(PROFIL, refuse()), PORTEUR)
    assert.equal(res.code, 401)
    assert.equal(suivant, false)
    assert.match(res.corps.error, /token/i)
  })

  await t.test('le profil n\'est même pas lu si le jeton est refusé', async () => {
    let lu = false
    const m = creerRequireAuth({
      lireProfil: async () => { lu = true; return PROFIL },
      verifierJeton: refuse(),
    })
    await appeler(m, PORTEUR)
    assert.equal(lu, false)
  })

  await t.test('JWKS injoignable : passé au gestionnaire d\'erreurs, PAS un 401', async () => {
    // Un 401 ferait reconnecter tout le monde pour un problème de réseau.
    const { res, erreur, suivant } = await appeler(avec(PROFIL, indisponible()), PORTEUR)
    assert.equal(res.code, null)
    assert.equal(suivant, false)
    assert.equal(erreur.status, 503)
  })

  await t.test('jeton valide mais profil disparu : 401, pas 200', async () => {
    const { res, suivant } = await appeler(avec(null), PORTEUR)
    assert.equal(res.code, 401)
    assert.equal(suivant, false)
  })

  await t.test('compte désactivé : 403', async () => {
    const { res } = await appeler(avec({ ...PROFIL, active: false }), PORTEUR)
    assert.equal(res.code, 403)
  })

  await t.test('`active` à NULL reste refusé — comportement inchangé', async () => {
    const { res } = await appeler(avec({ ...PROFIL, active: null }), PORTEUR)
    assert.equal(res.code, 403)
  })

  await t.test('profil actif : passe, et req.user porte le rôle et les perm_*', async () => {
    const { req, res, suivant } = await appeler(avec(PROFIL), PORTEUR)
    assert.equal(res.code, null)
    assert.equal(suivant, true)
    assert.equal(req.user.id, 'u-1')
    assert.equal(req.user.role, 'manager')
    assert.equal(req.user.perm_edit_occurrence, true)
  })

  await t.test('l\'id vient du JETON vérifié, pas du profil lu', async () => {
    const m = creerRequireAuth({
      lireProfil: async () => ({ ...PROFIL, id: 'autre' }),
      verifierJeton: async () => ({ sub: 'u-1' }),
    })
    const { req } = await appeler(m, PORTEUR)
    assert.equal(req.user.id, 'u-1')
  })

  await t.test('base injoignable : passé au gestionnaire d\'erreurs', async () => {
    const m = creerRequireAuth({
      lireProfil: async () => { throw new Error('ECONNREFUSED') },
      verifierJeton: async () => ({ sub: 'u-1' }),
    })
    const { res, erreur } = await appeler(m, PORTEUR)
    assert.equal(res.code, null)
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
