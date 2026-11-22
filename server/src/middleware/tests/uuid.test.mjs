// Tests de la garde sur les identifiants d'URL.
//
// Le comportement corrigé : donné autre chose qu'un uuid, PostgreSQL lève
// `22P02 invalid input syntax for type uuid`, que le gestionnaire d'erreurs
// transforme en 500. Vérifié contre la vraie base le 2026-11-22 sur
// `saved_reports`, `tickets` et `meetings` — c'est le même 22P02 partout.
// Un identifiant mal formé n'est pas une panne du serveur : c'est une adresse
// qui ne désigne rien, donc 404.

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import uuid from '../uuid.js'

const { estUuid, gardeUuidParam, exigerUuids } = uuid

const VALIDE = '23e705d0-40a5-455f-ab10-3cbf98e21f37'

/** Double de réponse Express : retient le statut et le corps. */
function fakeRes() {
  const r = { statut: null, corps: null }
  r.status = (s) => { r.statut = s; return r }
  r.json = (c) => { r.corps = c; return r }
  return r
}

describe('reconnaissance d un uuid', () => {
  test('un identifiant de la base passe', () => {
    assert.equal(estUuid(VALIDE), true)
  })

  test('la casse n a pas d importance', () => {
    assert.equal(estUuid(VALIDE.toUpperCase()), true)
  })

  test('ce qui n en est pas est refuse', () => {
    for (const mauvais of [
      'dataset',              // le cas qui a declenche la correction
      '12',
      '',
      VALIDE.slice(0, -1),    // trop court
      VALIDE + 'a',           // trop long
      VALIDE.replace('a', 'z'), // caractere hors hexadecimal
      VALIDE.split('-').join(''), // sans tirets
      null, undefined, 42, {}, [],
    ]) {
      assert.equal(estUuid(mauvais), false, JSON.stringify(mauvais))
    }
  })
})

describe('garde de parametre (router.param)', () => {
  test('un uuid laisse passer', () => {
    let suivant = false
    gardeUuidParam({}, fakeRes(), () => { suivant = true }, VALIDE)
    assert.equal(suivant, true)
  })

  test('autre chose repond 404 et n appelle pas la suite', () => {
    const res = fakeRes()
    let suivant = false
    gardeUuidParam({}, res, () => { suivant = true }, 'dataset')
    assert.equal(res.statut, 404)
    assert.deepEqual(res.corps, { error: 'Ressource introuvable' })
    assert.equal(suivant, false)
  })
})

describe('garde de middleware (parametres de montage)', () => {
  test('tous valides : on continue', () => {
    let suivant = false
    exigerUuids('id', 'lineId')(
      { params: { id: VALIDE, lineId: VALIDE } }, fakeRes(), () => { suivant = true })
    assert.equal(suivant, true)
  })

  test('un seul mauvais suffit a repondre 404', () => {
    const res = fakeRes()
    let suivant = false
    exigerUuids('id', 'lineId')(
      { params: { id: VALIDE, lineId: 'abc' } }, res, () => { suivant = true })
    assert.equal(res.statut, 404)
    assert.equal(suivant, false)
  })

  test('un parametre absent n est pas une erreur', () => {
    // La route peut ne pas porter ce parametre : ce n est pas a la garde d en
    // decider.
    let suivant = false
    exigerUuids('id', 'lineId')({ params: { id: VALIDE } }, fakeRes(), () => { suivant = true })
    assert.equal(suivant, true)
  })

  test('sans params du tout, on continue', () => {
    let suivant = false
    exigerUuids('id')({}, fakeRes(), () => { suivant = true })
    assert.equal(suivant, true)
  })
})
