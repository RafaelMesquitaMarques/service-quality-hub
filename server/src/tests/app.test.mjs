// La garde de démarrage : ce qui décide si l'API accepte de se lancer.
//
// Elle n'était couverte par rien, et c'est précisément le genre de code dont
// on ne voit l'erreur qu'au déploiement — soit elle laisse démarrer une API
// qui ne joint rien et sert des 500, soit elle refuse de démarrer pour une
// variable devenue inutile.

import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { verifierEnvironnement } = require('../app.js')

const COMPLET = {
  DATABASE_URL: 'postgresql://u:p@h:5432/d',
  SUPABASE_URL: 'https://projet.supabase.co',
}

const nomme = (manquantes, texte) => manquantes.some((m) => m.includes(texte))

test('garde de démarrage', async (t) => {
  await t.test('environnement complet : rien à signaler', () => {
    assert.deepEqual(verifierEnvironnement(COMPLET), [])
  })

  await t.test('DATABASE_URL absente : nommée', () => {
    const { DATABASE_URL, ...sans } = COMPLET
    const m = verifierEnvironnement(sans)
    assert.equal(m.length, 1)
    assert.ok(nomme(m, 'DATABASE_URL'))
  })

  await t.test('une variable vide compte comme absente', () => {
    assert.ok(nomme(verifierEnvironnement({ ...COMPLET, DATABASE_URL: '   ' }), 'DATABASE_URL'))
  })

  await t.test('aucun moyen de lire les clés publiques : nommé, avec les deux options', () => {
    const { SUPABASE_URL, ...sans } = COMPLET
    const m = verifierEnvironnement(sans)
    assert.equal(m.length, 1)
    assert.ok(nomme(m, 'SUPABASE_URL'))
    assert.ok(nomme(m, 'AUTH_JWKS_URL'))
  })

  await t.test('AUTH_JWKS_URL seule suffit', () => {
    const { SUPABASE_URL, ...sans } = COMPLET
    assert.deepEqual(
      verifierEnvironnement({ ...sans, AUTH_JWKS_URL: 'https://x.test/jwks.json' }),
      [],
    )
  })

  await t.test('SUPABASE_URL seule suffit aussi', () => {
    assert.deepEqual(verifierEnvironnement(COMPLET), [])
  })

  await t.test('JWT_SECRET absente NE BLOQUE PLUS le démarrage', () => {
    // Le secret partagé ne vérifie plus rien : les jetons arrivent signés
    // d'une clé privée que Supabase garde. Exiger ce secret ferait refuser
    // un démarrage parfaitement valide — et le réclamer au TI pour rien.
    assert.deepEqual(verifierEnvironnement({ ...COMPLET, JWT_SECRET: undefined }), [])
  })

  await t.test('plusieurs manques sont tous nommés d\'un coup', () => {
    // Un aller-retour par variable manquante, c'est un aller-retour de trop.
    const m = verifierEnvironnement({})
    assert.equal(m.length, 2)
    assert.ok(nomme(m, 'DATABASE_URL'))
    assert.ok(nomme(m, 'SUPABASE_URL'))
  })
})
