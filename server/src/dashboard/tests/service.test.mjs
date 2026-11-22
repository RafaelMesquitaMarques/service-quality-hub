// Tests du chargement du tableau de bord — aucune base.
//
// Il n'y a volontairement presque rien à tester ici, et c'est le point : ce
// module ne calcule RIEN. Tous les chiffres viennent de
// `client/src/pages/Dashboard/metrics.js`, couvert par `npm run test:dashboard`.
// Un test de moyenne, de somme ou de périmètre dans ce fichier serait le signe
// qu'une règle a été dupliquée côté serveur.

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import service from '../service.js'
import errors from '../../errors.js'

const { loadDashboardYear } = service
const { ValidationError } = errors

const occurrence = { id: 'occ-1', status: 'completed', fiscal_year: 2026 }
const ligne = { id: 'l-1', occurrence_id: 'occ-1', quality_issue: 'Porte rayée' }

function fakeRepo({ occurrences = [occurrence], lines = [ligne] } = {}) {
  const calls = []
  return {
    calls,
    noms: () => calls.map(c => c[0]),
    trouver: (n) => calls.find(c => c[0] === n),
    async findOccurrences(fy) { calls.push(['findOccurrences', fy]); return occurrences },
    async findLines(fy) { calls.push(['findLines', fy]); return lines },
  }
}

describe('chargement d une annee', () => {
  test('les deux lectures partent, pour la meme annee', async () => {
    const repo = fakeRepo()
    const r = await loadDashboardYear({ repo, fiscalYear: 2026 })
    assert.deepEqual(repo.noms().sort(), ['findLines', 'findOccurrences'])
    assert.equal(repo.trouver('findOccurrences')[1], 2026)
    assert.equal(repo.trouver('findLines')[1], 2026)
    assert.equal(r.fiscalYear, 2026)
  })

  test('l annee arrive en texte depuis l URL et ressort en nombre', async () => {
    const repo = fakeRepo()
    const r = await loadDashboardYear({ repo, fiscalYear: '2026' })
    assert.equal(r.fiscalYear, 2026)
    assert.equal(repo.trouver('findOccurrences')[1], 2026)
  })

  test('les comptes sont annonces, pas laisses a compter', async () => {
    // Un jeu tronque doit se voir. Ici rien ne peut tronquer — il n y a pas de
    // pagination — mais le dire rend la promesse verifiable.
    const repo = fakeRepo({
      occurrences: [occurrence, { ...occurrence, id: 'occ-2' }],
      lines: [ligne, { ...ligne, id: 'l-2' }, { ...ligne, id: 'l-3' }],
    })
    const r = await loadDashboardYear({ repo, fiscalYear: 2026 })
    assert.deepEqual(r.counts, { occurrences: 2, lines: 3 })
    assert.equal(r.occurrences.length, 2)
    assert.equal(r.lines.length, 3)
  })

  test('une annee sans donnees rend des listes vides, pas une erreur', async () => {
    const repo = fakeRepo({ occurrences: [], lines: [] })
    const r = await loadDashboardYear({ repo, fiscalYear: 2005 })
    assert.deepEqual(r.occurrences, [])
    assert.deepEqual(r.counts, { occurrences: 0, lines: 0 })
  })

  test('une annee invalide est refusee AVANT toute lecture', async () => {
    const repo = fakeRepo()
    await assert.rejects(
      () => loadDashboardYear({ repo, fiscalYear: 'bidon' }),
      (e) => e instanceof ValidationError && e.status === 400)
    assert.deepEqual(repo.noms(), [])
  })

  test('une annee absente est refusee aussi — pas de valeur par defaut devinee', async () => {
    // CURRENT_FISCAL_YEAR se calcule a partir de la date du jour et la regle de
    // Foliot (decembre ouvre l exercice suivant) vit cote client. Deviner ici
    // en poserait une seconde definition.
    const repo = fakeRepo()
    await assert.rejects(
      () => loadDashboardYear({ repo, fiscalYear: undefined }),
      ValidationError)
  })
})
