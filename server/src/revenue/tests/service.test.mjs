// Tests des revenus mensuels — aucune base : le dépôt est un double.
//
// Cette tranche porte le seul code de la couche API qui remplace une FONCTION
// de base de données : `save_revenue_year`, écrite en plpgsql, qui ne
// survivrait pas au passage à SQL Server. Les tests tiennent donc d'abord les
// règles reprises de cette fonction — remplacement intégral de l'année,
// montants ≤ 0 non stockés, `NULLIF(btrim(plant), '')` — puis le garde-fou
// ajouté, qui n'y était pas.

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import service from '../service.js'
import errors from '../../errors.js'

const {
  listRevenue, saveYear, preparerLignes, validerAnnee, normaliserUsine, auCent,
} = service
const { ValidationError, ConflictError } = errors

const HORLOGE = () => '2026-11-22T12:00:00.000Z'
const FY = 2026

function fakeRepo({ rows = [], count = 0, deleted = 0 } = {}) {
  const calls = []
  return {
    calls,
    noms: () => calls.map(c => c[0]),
    trouver: (n) => calls.find(c => c[0] === n),
    async findAll(o) { calls.push(['findAll', o]); return rows },
    async countYear(fy) { calls.push(['countYear', fy]); return count },
    async deleteYear(fy) { calls.push(['deleteYear', fy]); return deleted },
    async insertMany(r) { calls.push(['insertMany', r]); return r },
  }
}

// ─────────────────────────────────────────────────────────────────────────────

describe('annee fiscale', () => {
  test('un entier dans les bornes passe', () => {
    assert.equal(validerAnnee(2026), 2026)
    assert.equal(validerAnnee('2026'), 2026)
  })

  test('une faute de frappe est refusee avant d ecraser une annee reelle', () => {
    for (const mauvais of [202, 20260, 1999, 2101, 'deux mille', 2026.5, null]) {
      assert.throws(() => validerAnnee(mauvais), ValidationError, String(mauvais))
    }
  })
})

describe('usine', () => {
  test('les espaces de bord sont retires', () => {
    assert.equal(normaliserUsine('  Saint-Hyacinthe '), 'Saint-Hyacinthe')
  })

  test('vide et absent valent NULL — le montant « non ventile »', () => {
    assert.equal(normaliserUsine(''), null)
    assert.equal(normaliserUsine('   '), null)
    assert.equal(normaliserUsine(null), null)
    assert.equal(normaliserUsine(undefined), null)
  })
})

describe('arrondi', () => {
  test('la colonne est un numeric(14,2)', () => {
    assert.equal(auCent(1234.567), 1234.57)
    assert.equal(auCent(0.1 + 0.2), 0.3)
  })
})

describe('preparation des lignes', () => {
  test('une liste est exigee', () => {
    assert.throws(() => preparerLignes(null, FY, HORLOGE), ValidationError)
    assert.throws(() => preparerLignes({ 1: 2 }, FY, HORLOGE), ValidationError)
  })

  test('le mois doit tenir dans la contrainte CHECK de la base', () => {
    // La base porte CHECK (fiscal_month BETWEEN 1 AND 12). Le verifier ici
    // donne un 400 qui dit QUELLE ligne, au lieu d une violation de contrainte
    // remontee en 500 pour toute la requete.
    for (const mois of [0, 13, -1, 1.5, 'janvier', null]) {
      assert.throws(
        () => preparerLignes([{ fiscal_month: mois, revenue: 10 }], FY, HORLOGE),
        (e) => e instanceof ValidationError && /entries\[0\]\.fiscal_month/.test(e.message),
        String(mois))
    }
  })

  test('l annee vient du parametre, jamais des lignes', () => {
    const { rows, rejectedFields } = preparerLignes(
      [{ fiscal_month: 3, revenue: 100, fiscal_year: 1999 }], FY, HORLOGE)
    assert.equal(rows[0].fiscal_year, FY)
    assert.deepEqual(rejectedFields, ['fiscal_year'])
  })

  test('un montant nul ou negatif n est PAS stocke — c est ainsi qu on efface', () => {
    // Regle reprise telle quelle de save_revenue_year : WHERE revenue > 0.
    // Un mois sans revenu ne doit pas apparaitre sur la courbe du SC %.
    const { rows, ignorees } = preparerLignes([
      { fiscal_month: 1, revenue: 0 },
      { fiscal_month: 2, revenue: -50 },
      { fiscal_month: 3, revenue: 100 },
    ], FY, HORLOGE)
    assert.equal(rows.length, 1)
    assert.equal(rows[0].fiscal_month, 3)
    assert.equal(ignorees, 2)
  })

  test('une case videe est ignoree, pas lue comme zero', () => {
    const { rows, ignorees } = preparerLignes([
      { fiscal_month: 1, revenue: '' },
      { fiscal_month: 2, revenue: null },
    ], FY, HORLOGE)
    assert.equal(rows.length, 0)
    assert.equal(ignorees, 2)
  })

  test('un montant non numerique est refuse', () => {
    assert.throws(
      () => preparerLignes([{ fiscal_month: 1, revenue: 'beaucoup' }], FY, HORLOGE),
      ValidationError)
  })

  test('les montants arrivent souvent en texte depuis la grille', () => {
    const { rows } = preparerLignes([{ fiscal_month: 1, revenue: '1234.567' }], FY, HORLOGE)
    assert.equal(rows[0].revenue, 1234.57)
  })

  test('deux montants pour la meme case sont refuses (409)', () => {
    assert.throws(
      () => preparerLignes([
        { fiscal_month: 5, plant: 'Laval', revenue: 10 },
        { fiscal_month: 5, plant: 'Laval', revenue: 20 },
      ], FY, HORLOGE),
      (e) => e instanceof ConflictError && e.status === 409)
  })

  test('NULL ET LA CHAINE VIDE SONT LA MEME CASE', () => {
    // L index unique porte sur (fiscal_year, fiscal_month, COALESCE(plant,'')).
    // Deux lignes qui se croient distinctes — l une a NULL, l autre a '' — se
    // heurteraient a l index, et l insertion entiere echouerait sur un message
    // de contrainte illisible.
    assert.throws(
      () => preparerLignes([
        { fiscal_month: 5, plant: null, revenue: 10 },
        { fiscal_month: 5, plant: '  ', revenue: 20 },
      ], FY, HORLOGE),
      (e) => e instanceof ConflictError && /non ventilé/.test(e.message))
  })

  test('la meme usine a des mois differents ne se heurte a rien', () => {
    const { rows } = preparerLignes([
      { fiscal_month: 5, plant: 'Laval', revenue: 10 },
      { fiscal_month: 6, plant: 'Laval', revenue: 20 },
    ], FY, HORLOGE)
    assert.equal(rows.length, 2)
  })

  test('updated_at est pose sur chaque ligne', () => {
    const { rows } = preparerLignes([{ fiscal_month: 1, revenue: 10 }], FY, HORLOGE)
    assert.equal(rows[0].updated_at, HORLOGE())
  })
})

describe('enregistrement d une annee', () => {
  test('l annee est remplacee : suppression PUIS insertion', async () => {
    const repo = fakeRepo({ deleted: 12 })
    const r = await saveYear({
      repo, fiscalYear: FY, now: HORLOGE,
      entries: [{ fiscal_month: 1, revenue: 100 }, { fiscal_month: 2, plant: 'Laval', revenue: 200 }],
    })
    assert.deepEqual(repo.noms(), ['deleteYear', 'insertMany'])
    assert.equal(r.deleted, 12)
    assert.equal(r.inserted, 2)
    assert.equal(r.fiscalYear, FY)
  })

  test('UNE LISTE VIDE N EFFACE PAS UNE ANNEE REMPLIE SANS LE DIRE', async () => {
    // Le garde-fou ajoute, que la fonction d origine n a pas : une grille qui
    // se soumettrait avant d avoir charge ses donnees viderait l annee en
    // silence.
    const repo = fakeRepo({ count: 48 })
    await assert.rejects(
      () => saveYear({ repo, fiscalYear: FY, entries: [], now: HORLOGE }),
      (e) => e instanceof ConflictError && e.status === 409 && /48 ligne/.test(e.message))
    assert.equal(repo.noms().includes('deleteYear'), false)
  })

  test('allowEmpty efface l annee, et c est alors une decision', async () => {
    const repo = fakeRepo({ count: 48, deleted: 48 })
    const r = await saveYear({ repo, fiscalYear: FY, entries: [], allowEmpty: true, now: HORLOGE })
    assert.equal(r.deleted, 48)
    assert.equal(r.inserted, 0)
  })

  test('une liste vide sur une annee deja vide ne demande rien', async () => {
    const repo = fakeRepo({ count: 0, deleted: 0 })
    const r = await saveYear({ repo, fiscalYear: FY, entries: [], now: HORLOGE })
    assert.equal(r.deleted, 0)
    assert.ok(repo.noms().includes('deleteYear'))
  })

  test('une liste qui ne contient que des zeros compte comme vide', async () => {
    // Trois cases mises a zero sur une annee remplie : c est un effacement, et
    // il doit se dire.
    const repo = fakeRepo({ count: 48 })
    await assert.rejects(
      () => saveYear({
        repo, fiscalYear: FY, now: HORLOGE,
        entries: [{ fiscal_month: 1, revenue: 0 }, { fiscal_month: 2, revenue: 0 }],
      }),
      ConflictError)
  })

  test('les ignores et les champs refuses sont rapportes', async () => {
    const repo = fakeRepo({ deleted: 1 })
    const r = await saveYear({
      repo, fiscalYear: FY, now: HORLOGE,
      entries: [
        { fiscal_month: 1, revenue: 100, fiscal_year: 1999 },
        { fiscal_month: 2, revenue: 0 },
      ],
    })
    assert.equal(r.inserted, 1)
    assert.equal(r.ignored, 1)
    assert.deepEqual(r.rejectedFields, ['fiscal_year'])
  })

  test('une annee invalide est refusee avant toute suppression', async () => {
    const repo = fakeRepo()
    await assert.rejects(
      () => saveYear({ repo, fiscalYear: 99, entries: [], now: HORLOGE }),
      ValidationError)
    assert.deepEqual(repo.noms(), [])
  })
})

describe('lecture', () => {
  test('sans annee, tout est rendu', async () => {
    const repo = fakeRepo()
    await listRevenue({ repo })
    assert.deepEqual(repo.trouver('findAll')[1], { fiscalYear: null })
  })

  test('avec une annee, elle est validee et transmise', async () => {
    const repo = fakeRepo()
    await listRevenue({ repo, fiscalYear: '2026' })
    assert.deepEqual(repo.trouver('findAll')[1], { fiscalYear: 2026 })
  })

  test('une annee invalide en lecture est refusee aussi', async () => {
    const repo = fakeRepo()
    await assert.rejects(() => listRevenue({ repo, fiscalYear: 'bidon' }), ValidationError)
  })
})
