// La vérification des jetons contre les clés publiques du projet.
//
// Tout se joue hors réseau : une paire de clés est générée pour le test, et
// `fetch` est injecté. Ce qui est éprouvé ici, c'est le REFUS — un jeton
// accepté à tort ne se voit nulle part ailleurs.

import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import crypto from 'node:crypto'

const require = createRequire(import.meta.url)
const jwt = require('jsonwebtoken')
const { creerVerificateurJwks, PLANCHER_RELECTURE_MS } = require('../jwks.js')

const URL_JWKS = 'https://exemple.test/auth/v1/.well-known/jwks.json'
const EMETTEUR = 'https://exemple.test/auth/v1'

function paire(kid, courbe = 'P-256', alg = 'ES256') {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: courbe })
  return {
    kid, alg, publicKey, privateKey,
    jwk: { ...publicKey.export({ format: 'jwk' }), kid, alg, use: 'sig' },
  }
}

function serveur(jwks) {
  let appels = 0
  const impl = async () => {
    appels++
    return { ok: true, status: 200, json: async () => jwks() }
  }
  impl.appels = () => appels
  return impl
}

const signer = (p, charge = {}) => jwt.sign(
  { sub: 'u-1', iss: EMETTEUR, ...charge },
  p.privateKey,
  { algorithm: p.alg, keyid: p.kid, expiresIn: '5m' },
)

const creer = (fetchImpl, maintenant) => creerVerificateurJwks({
  jwksUrl: URL_JWKS, emetteur: EMETTEUR, fetchImpl,
  ...(maintenant ? { maintenant } : {}),
})

test('verification par JWKS', async (t) => {
  await t.test('un jeton ES256 signe de la cle publiee passe', async () => {
    const p = paire('k1')
    const verifier = creer(serveur(() => ({ keys: [p.jwk] })))
    const charge = await verifier(signer(p))
    assert.equal(charge.sub, 'u-1')
  })

  await t.test('UN JETON HS256 EST REFUSE — la confusion d algorithme', async () => {
    // L attaque classique : presenter un jeton symetrique a un verificateur
    // qui attend une cle publique, en esperant que la cle publique serve de
    // secret. `algorithms` vient de la CLE, donc non.
    const p = paire('k1')
    const verifier = creer(serveur(() => ({ keys: [p.jwk] })))
    const pem = p.publicKey.export({ type: 'spki', format: 'pem' })
    const faux = jwt.sign({ sub: 'u-1', iss: EMETTEUR }, pem, { algorithm: 'HS256', keyid: 'k1' })
    await assert.rejects(() => verifier(faux))
  })

  await t.test('un jeton signe d une AUTRE cle est refuse', async () => {
    const publiee = paire('k1')
    const autre = paire('k1')
    const verifier = creer(serveur(() => ({ keys: [publiee.jwk] })))
    await assert.rejects(() => verifier(signer(autre)))
  })

  await t.test('un emetteur different est refuse', async () => {
    // Un jeton d un AUTRE projet Supabase porte une signature parfaitement
    // valide — pour ce projet-la.
    const p = paire('k1')
    const verifier = creer(serveur(() => ({ keys: [p.jwk] })))
    await assert.rejects(() => verifier(signer(p, { iss: 'https://autre.test/auth/v1' })))
  })

  await t.test('un jeton expire est refuse', async () => {
    const p = paire('k1')
    const verifier = creer(serveur(() => ({ keys: [p.jwk] })))
    const expire = jwt.sign({ sub: 'u-1', iss: EMETTEUR }, p.privateKey,
      { algorithm: 'ES256', keyid: 'k1', expiresIn: -10 })
    await assert.rejects(() => verifier(expire))
  })

  await t.test('un jeton sans kid est refuse', async () => {
    const p = paire('k1')
    const verifier = creer(serveur(() => ({ keys: [p.jwk] })))
    const sansKid = jwt.sign({ sub: 'u-1', iss: EMETTEUR }, p.privateKey, { algorithm: 'ES256' })
    await assert.rejects(() => verifier(sansKid), /identifiant de cl/)
  })

  await t.test('le JWKS n est lu qu UNE fois pour plusieurs jetons', async () => {
    const p = paire('k1')
    const f = serveur(() => ({ keys: [p.jwk] }))
    const verifier = creer(f)
    await verifier(signer(p))
    await verifier(signer(p))
    await verifier(signer(p))
    assert.equal(f.appels(), 1)
  })

  await t.test('une rafale simultanee ne declenche qu une lecture', async () => {
    const p = paire('k1')
    const f = serveur(() => ({ keys: [p.jwk] }))
    const verifier = creer(f)
    await Promise.all([verifier(signer(p)), verifier(signer(p)), verifier(signer(p))])
    assert.equal(f.appels(), 1)
  })

  await t.test('une cle qui a tourne est relue', async () => {
    const ancienne = paire('k1')
    const nouvelle = paire('k2')
    let publiees = [ancienne.jwk]
    const f = serveur(() => ({ keys: publiees }))
    let t0 = 0
    const verifier = creer(f, () => t0)
    await verifier(signer(ancienne))
    publiees = [nouvelle.jwk]
    t0 += PLANCHER_RELECTURE_MS + 1
    const charge = await verifier(signer(nouvelle))
    assert.equal(charge.sub, 'u-1')
    assert.equal(f.appels(), 2)
  })

  await t.test('un kid invente ne fait pas relire a chaque fois', async () => {
    // Sinon un attaquant fait emettre autant de requetes sortantes qu il veut.
    const p = paire('k1')
    const f = serveur(() => ({ keys: [p.jwk] }))
    let t0 = 0
    const verifier = creer(f, () => t0)
    await verifier(signer(p))
    const invente = paire('inconnu')
    for (let i = 0; i < 5; i++) await assert.rejects(() => verifier(signer(invente)))
    assert.equal(f.appels(), 1, 'une seule lecture malgre cinq kid inconnus')
  })

  await t.test('JWKS injoignable : erreur 503, distincte d un jeton invalide', async () => {
    const p = paire('k1')
    const verifier = creer(async () => { throw new Error('ECONNREFUSED') })
    await assert.rejects(() => verifier(signer(p)), (e) => e.status === 503)
  })

  await t.test('JWKS en erreur HTTP : 503 aussi', async () => {
    const p = paire('k1')
    const verifier = creer(async () => ({ ok: false, status: 502, json: async () => ({}) }))
    await assert.rejects(() => verifier(signer(p)), (e) => e.status === 503)
  })

  await t.test('JWKS sans cle utilisable : 503, pas un refus de jeton', async () => {
    const p = paire('k1')
    const verifier = creer(async () => ({ ok: true, status: 200, json: async () => ({ keys: [] }) }))
    await assert.rejects(() => verifier(signer(p)), (e) => e.status === 503)
  })

  await t.test('une cle de chiffrement (use autre que sig) est ignoree', async () => {
    const p = paire('k1')
    const verifier = creer(async () => ({
      ok: true, status: 200, json: async () => ({ keys: [{ ...p.jwk, use: 'enc' }] }),
    }))
    await assert.rejects(() => verifier(signer(p)), (e) => e.status === 503)
  })

  await t.test('sans url : erreur explicite, pas un refus silencieux', async () => {
    const verifier = creerVerificateurJwks({
      jwksUrl: null, emetteur: EMETTEUR, fetchImpl: async () => ({}),
    })
    await assert.rejects(() => verifier('a.b.c'), /AUTH_JWKS_URL/)
  })
})
