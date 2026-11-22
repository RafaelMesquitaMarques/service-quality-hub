// Tests du jeu de données des rapports — aucune base.
//
// Comme pour le tableau de bord, il n'y a presque rien à tester ici, et c'est
// le point : ce module ne calcule rien. Les filtres, les agrégations et les
// exports vivent dans `client/src/pages/Reports/engine/`, couverts par
// `npm run test:reports`. Ce qui se teste, c'est la FORME rendue — le moteur
// attend des noms précis — et le fait que rien ne soit inventé en chemin.

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import service from '../service.js'

const { loadReportDataset } = service
const HORLOGE = () => '2026-11-22T12:00:00.000Z'

function fakeRepo(donnees = {}) {
  const {
    occurrences = [{ id: 'occ-1' }],
    lines = [{ id: 'l-1', occurrence_id: 'occ-1' }],
    profiles = [{ id: 'u-1', full_name: 'Rafael' }],
    meetingLinks = [{ ticket_id: 'occ-1', meeting_date: '2026-11-20' }],
    costEditedIds = ['occ-1'],
    referentials = { departments: ['Logistique'], categories: ['Quincaillerie'], plants: ['Laval'] },
  } = donnees
  const calls = []
  return {
    calls,
    noms: () => calls.map(c => c[0]),
    async findOccurrences() { calls.push(['findOccurrences']); return occurrences },
    async findLines() { calls.push(['findLines']); return lines },
    async findProfiles() { calls.push(['findProfiles']); return profiles },
    async findMeetingLinks() { calls.push(['findMeetingLinks']); return meetingLinks },
    async findCostEditedIds() { calls.push(['findCostEditedIds']); return costEditedIds },
    async findReferentials() { calls.push(['findReferentials']); return referentials },
  }
}

describe('assemblage du jeu de donnees', () => {
  test('les six lectures partent', async () => {
    const repo = fakeRepo()
    await loadReportDataset({ repo, now: HORLOGE })
    assert.deepEqual(repo.noms().sort(), [
      'findCostEditedIds', 'findLines', 'findMeetingLinks',
      'findOccurrences', 'findProfiles', 'findReferentials',
    ])
  })

  test('les occurrences sortent sous le nom « tickets », celui qu attend le moteur', async () => {
    // Les renommer ici obligerait a toucher le moteur de rapports, qui est
    // teste — et le vocabulaire de la base est de toute facon reste « ticket ».
    const repo = fakeRepo()
    const r = await loadReportDataset({ repo, now: HORLOGE })
    assert.equal(r.tickets.length, 1)
    assert.equal(r.occurrences, undefined)
  })

  test('la forme rendue est celle que le moteur attend', async () => {
    const repo = fakeRepo()
    const r = await loadReportDataset({ repo, now: HORLOGE })
    assert.deepEqual(Object.keys(r).sort(), [
      'costEditedIds', 'counts', 'lines', 'loadedAt', 'meetingLinks',
      'profiles', 'referentials', 'tickets',
    ])
    assert.deepEqual(Object.keys(r.referentials).sort(), ['categories', 'departments', 'plants'])
  })

  test('l horodatage vient de l horloge injectee', async () => {
    const r = await loadReportDataset({ repo: fakeRepo(), now: HORLOGE })
    assert.equal(r.loadedAt, HORLOGE())
  })

  test('les comptes correspondent aux listes rendues', async () => {
    const repo = fakeRepo({
      occurrences: [{ id: 'a' }, { id: 'b' }],
      lines: [{ id: 'l1' }, { id: 'l2' }, { id: 'l3' }],
      costEditedIds: ['a'],
    })
    const r = await loadReportDataset({ repo, now: HORLOGE })
    assert.equal(r.counts.tickets, 2)
    assert.equal(r.counts.lines, 3)
    assert.equal(r.counts.costEdited, 1)
    assert.equal(r.counts.tickets, r.tickets.length)
    assert.equal(r.counts.lines, r.lines.length)
  })

  test('un referentiel absent devient une liste vide, pas undefined', async () => {
    // Le moteur boucle dessus pour signaler les valeurs hors referentiel : un
    // undefined y casserait, une liste vide ne signale simplement rien.
    const repo = fakeRepo({ referentials: { departments: ['Logistique'] } })
    const r = await loadReportDataset({ repo, now: HORLOGE })
    assert.deepEqual(r.referentials.categories, [])
    assert.deepEqual(r.referentials.plants, [])
    assert.deepEqual(r.referentials.departments, ['Logistique'])
  })

  test('un jeu vide reste un jeu, pas une erreur', async () => {
    const repo = fakeRepo({
      occurrences: [], lines: [], profiles: [], meetingLinks: [],
      costEditedIds: [], referentials: {},
    })
    const r = await loadReportDataset({ repo, now: HORLOGE })
    assert.deepEqual(r.tickets, [])
    assert.equal(r.counts.tickets, 0)
    assert.equal(r.loadedAt, HORLOGE())
  })
})
