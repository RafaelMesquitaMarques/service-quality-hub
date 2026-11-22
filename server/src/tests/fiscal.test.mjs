// Tests de l'année fiscale côté serveur.
//
// Ce module ne CALCULE pas l'année fiscale — ce calcul vit dans
// `client/src/utils/fiscal.js` et dans le déclencheur de la base. Il dit
// seulement si une année reçue dans une requête est plausible, pour qu'une
// faute de frappe soit refusée avant d'aller interroger ou écraser quoi que
// ce soit.

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import fiscal from '../fiscal.js'
import errors from '../errors.js'

const { validerAnneeFiscale, ANNEE_MIN, ANNEE_MAX } = fiscal
const { ValidationError } = errors

describe('annee fiscale', () => {
  test('un entier dans les bornes passe', () => {
    assert.equal(validerAnneeFiscale(2026), 2026)
    assert.equal(validerAnneeFiscale(ANNEE_MIN), ANNEE_MIN)
    assert.equal(validerAnneeFiscale(ANNEE_MAX), ANNEE_MAX)
  })

  test('le texte d une URL est converti', () => {
    assert.equal(validerAnneeFiscale('2026'), 2026)
    assert.equal(typeof validerAnneeFiscale('2026'), 'number')
  })

  test('une faute de frappe est refusee', () => {
    for (const mauvais of [202, 20260, 1999, 2101, 2026.5, 'deux mille', '', null, undefined, NaN]) {
      assert.throws(
        () => validerAnneeFiscale(mauvais),
        (e) => e instanceof ValidationError && e.status === 400,
        String(mauvais))
    }
  })

  test('le message cite le champ fautif', () => {
    // Les revenus parlent de fiscal_year, mais l appelant peut nommer autrement.
    assert.throws(() => validerAnneeFiscale(1, 'annee'), /annee doit être/)
    assert.throws(() => validerAnneeFiscale(1), /fiscal_year doit être/)
  })
})
