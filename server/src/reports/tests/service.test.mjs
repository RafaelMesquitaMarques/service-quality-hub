// Tests des rapports enregistrés — aucune base : le dépôt est un double.
//
// Le cœur de ce fichier est la question WITH CHECK : « dans quel état la ligne
// a-t-elle le droit de finir ». La question USING — quelles lignes vous pouvez
// toucher — est posée par la route via `requireCanOn`, et testée dans
// policy.test.mjs. Les deux se combinent en deux cas qu'on oublie toujours :
// le propriétaire qui n'a pas le droit de partager, et l'admin qui peut
// corriger le rapport partagé d'autrui sans avoir le droit de se l'approprier.

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import service from '../service.js'
import errors from '../../errors.js'
import policy from '../../auth/policy.js'

const {
  listReports, createReport, updateReport, deleteReport,
  normaliserNom, validerConfig, validerVisibilite, CONFIG_MAX_OCTETS,
} = service
const { NotFoundError, ValidationError } = errors
const { ForbiddenError } = policy

const HORLOGE = () => '2026-11-22T12:00:00.000Z'

const admin = { id: 'u-admin', role: 'admin' }
const manager = { id: 'u-manager', role: 'manager' }
const cpm = { id: 'u-cpm', role: 'cpm' }

const rapportPrive = {
  id: 'r-1', name: 'Mes coûts', description: null, visibility: 'private',
  template_id: null, config: { filters: {} }, owner_id: 'u-cpm',
}
const rapportPartage = { ...rapportPrive, id: 'r-2', visibility: 'shared' }

function fakeRepo({ row = rapportPrive, updated, removed, inserted, liste = [] } = {}) {
  const calls = []
  return {
    calls,
    noms: () => calls.map(c => c[0]),
    trouver: (n) => calls.find(c => c[0] === n),
    async findReadableBy(uid) { calls.push(['findReadableBy', uid]); return liste },
    async findForRead(id) { calls.push(['findForRead', id]); return row },
    async findById(id) { calls.push(['findById', id]); return row },
    async insert(r) {
      calls.push(['insert', r])
      return inserted === undefined ? { id: 'r-neuf', ...r } : inserted
    },
    async update(id, p) {
      calls.push(['update', id, p])
      return updated === undefined ? { ...row, ...p } : updated
    },
    async remove(id) {
      calls.push(['remove', id])
      return removed === undefined ? { id, name: row && row.name } : removed
    },
  }
}

// ─────────────────────────────────────────────────────────────────────────────

describe('validation', () => {
  test('le nom est obligatoire et rogne ses bords', () => {
    // La base porte CHECK (length(btrim(name)) > 0) : un nom fait d espaces
    // serait refuse par elle de toute facon.
    assert.equal(normaliserNom('  Mes couts '), 'Mes couts')
    assert.throws(() => normaliserNom('   '), ValidationError)
    assert.throws(() => normaliserNom(null), ValidationError)
    assert.throws(() => normaliserNom('x'.repeat(151)), ValidationError)
  })

  test('la visibilite tient dans l ensemble de la contrainte CHECK', () => {
    assert.equal(validerVisibilite('private'), 'private')
    assert.equal(validerVisibilite('shared'), 'shared')
    for (const mauvaise of ['public', 'PRIVATE', '', null]) {
      assert.throws(() => validerVisibilite(mauvaise), ValidationError, String(mauvaise))
    }
  })

  test('config doit etre un OBJET, pas un tableau ni une chaine', () => {
    // La base verifie jsonb_typeof(config) = 'object'. Un tableau passerait le
    // typage JSON et casserait a la lecture : tout le moteur lit config.filters,
    // config.columns...
    assert.deepEqual(validerConfig({ a: 1 }), { a: 1 })
    for (const mauvaise of [[], 'texte', 42, null, undefined]) {
      assert.throws(() => validerConfig(mauvaise), ValidationError, JSON.stringify(mauvaise))
    }
  })

  test('une config demesuree est refusee avant la contrainte de base', () => {
    const enorme = { x: 'a'.repeat(CONFIG_MAX_OCTETS) }
    assert.throws(() => validerConfig(enorme), ValidationError)
  })
})

describe('creation', () => {
  test('owner_id vient de la session, jamais de la charge utile', async () => {
    const repo = fakeRepo()
    const r = await createReport({
      repo, user: cpm, now: HORLOGE,
      payload: { name: 'Test', config: {}, owner_id: 'u-usurpateur' },
    })
    assert.equal(repo.trouver('insert')[1].owner_id, 'u-cpm')
    assert.deepEqual(r.rejectedFields, ['owner_id'])
  })

  test('la visibilite par defaut est private', async () => {
    const repo = fakeRepo()
    await createReport({ repo, user: cpm, now: HORLOGE, payload: { name: 'Test', config: {} } })
    assert.equal(repo.trouver('insert')[1].visibility, 'private')
  })

  test('UN CPM NE PEUT PAS CREER UN RAPPORT PARTAGE', async () => {
    // Partager est reserve aux admins et aux managers.
    const repo = fakeRepo()
    await assert.rejects(
      () => createReport({
        repo, user: cpm, now: HORLOGE,
        payload: { name: 'Test', config: {}, visibility: 'shared' },
      }),
      (e) => e instanceof ForbiddenError && e.status === 403)
    assert.equal(repo.noms().includes('insert'), false)
  })

  test('un manager le peut', async () => {
    const repo = fakeRepo()
    await createReport({
      repo, user: manager, now: HORLOGE,
      payload: { name: 'Test', config: {}, visibility: 'shared' },
    })
    assert.equal(repo.trouver('insert')[1].visibility, 'shared')
  })

  test('une description vide devient null', async () => {
    const repo = fakeRepo()
    await createReport({
      repo, user: cpm, now: HORLOGE,
      payload: { name: 'Test', config: {}, description: '   ' },
    })
    assert.equal(repo.trouver('insert')[1].description, null)
  })
})

describe('modification — la question WITH CHECK', () => {
  test('le proprietaire cpm modifie son rapport prive', async () => {
    const repo = fakeRepo({ row: rapportPrive })
    const r = await updateReport({ repo, id: 'r-1', user: cpm, now: HORLOGE, patch: { name: 'Neuf' } })
    assert.equal(r.report.name, 'Neuf')
    assert.equal(repo.trouver('update')[2].updated_at, HORLOGE())
  })

  test('UN CPM PROPRIETAIRE NE PEUT PAS PARTAGER SON RAPPORT', async () => {
    const repo = fakeRepo({ row: rapportPrive })
    await assert.rejects(
      () => updateReport({ repo, id: 'r-1', user: cpm, now: HORLOGE, patch: { visibility: 'shared' } }),
      (e) => e instanceof ForbiddenError && e.status === 403)
    assert.equal(repo.noms().includes('update'), false)
  })

  test('UN CPM PROPRIETAIRE D UN RAPPORT DEJA PARTAGE NE PEUT PAS L Y LAISSER', async () => {
    // Le cas que can() seul ne peut pas exprimer : USING passe (il en est
    // proprietaire), WITH CHECK echoue (il n a pas le droit de partager).
    // Toucher au nom sans parler de visibilite ne doit pas le faire passer.
    const repo = fakeRepo({ row: { ...rapportPartage, owner_id: 'u-cpm' } })
    await assert.rejects(
      () => updateReport({ repo, id: 'r-2', user: cpm, now: HORLOGE, patch: { name: 'Neuf' } }),
      (e) => e instanceof ForbiddenError)
  })

  test('mais il peut le repasser en prive', async () => {
    const repo = fakeRepo({ row: { ...rapportPartage, owner_id: 'u-cpm' } })
    const r = await updateReport({
      repo, id: 'r-2', user: cpm, now: HORLOGE, patch: { visibility: 'private' },
    })
    assert.equal(r.report.visibility, 'private')
  })

  test('un manager proprietaire partage sans difficulte', async () => {
    const repo = fakeRepo({ row: { ...rapportPrive, owner_id: 'u-manager' } })
    const r = await updateReport({
      repo, id: 'r-1', user: manager, now: HORLOGE, patch: { visibility: 'shared' },
    })
    assert.equal(r.report.visibility, 'shared')
  })

  test('un admin corrige le rapport PARTAGE de quelqu un d autre', async () => {
    const repo = fakeRepo({ row: rapportPartage })
    const r = await updateReport({ repo, id: 'r-2', user: admin, now: HORLOGE, patch: { name: 'Corrige' } })
    assert.equal(r.report.name, 'Corrige')
  })

  test('UN ADMIN NE PEUT PAS RENDRE PRIVE LE RAPPORT D AUTRUI', async () => {
    // Ce serait le confisquer : son auteur ne le verrait plus dans la liste
    // partagee, et l admin en deviendrait seul lecteur.
    const repo = fakeRepo({ row: rapportPartage })
    await assert.rejects(
      () => updateReport({ repo, id: 'r-2', user: admin, now: HORLOGE, patch: { visibility: 'private' } }),
      (e) => e instanceof ForbiddenError)
    assert.equal(repo.noms().includes('update'), false)
  })

  test('les champs immuables sont refuses et signales', async () => {
    const repo = fakeRepo({ row: rapportPrive })
    const r = await updateReport({
      repo, id: 'r-1', user: cpm, now: HORLOGE,
      patch: { owner_id: 'u-autre', created_at: 'hier', name: 'Neuf' },
    })
    const patch = repo.trouver('update')[2]
    assert.equal('owner_id' in patch, false)
    assert.equal('created_at' in patch, false)
    assert.deepEqual(r.rejectedFields, ['owner_id', 'created_at'])
  })

  test('rapport absent : 404', async () => {
    const repo = fakeRepo({ row: null })
    await assert.rejects(
      () => updateReport({ repo, id: 'r-fantome', user: cpm, now: HORLOGE, patch: { name: 'x' } }),
      (e) => e instanceof NotFoundError)
  })

  test('une ecriture qui ne touche aucune ligne est un 404', async () => {
    const repo = fakeRepo({ row: rapportPrive, updated: null })
    await assert.rejects(
      () => updateReport({ repo, id: 'r-1', user: cpm, now: HORLOGE, patch: { name: 'Neuf' } }),
      (e) => e instanceof NotFoundError)
  })

  test('demande vide : aucune ecriture', async () => {
    const repo = fakeRepo({ row: rapportPrive })
    const r = await updateReport({ repo, id: 'r-1', user: cpm, now: HORLOGE, patch: {} })
    assert.equal(repo.noms().includes('update'), false)
    assert.equal(r.report, rapportPrive)
  })

  test('une config invalide est refusee avant toute ecriture', async () => {
    const repo = fakeRepo({ row: rapportPrive })
    await assert.rejects(
      () => updateReport({ repo, id: 'r-1', user: cpm, now: HORLOGE, patch: { config: [] } }),
      ValidationError)
    assert.equal(repo.noms().includes('update'), false)
  })
})

describe('suppression', () => {
  test('une suppression qui ne touche aucune ligne est un 404', async () => {
    // Le client comptait deja les lignes ici — delete({ count: 'exact' }) —
    // parce que sous RLS une suppression refusee n est pas une erreur.
    const repo = fakeRepo({ removed: null })
    await assert.rejects(
      () => deleteReport({ repo, id: 'r-1' }),
      (e) => e instanceof NotFoundError)
  })

  test('la ligne supprimee est renvoyee', async () => {
    const repo = fakeRepo()
    const r = await deleteReport({ repo, id: 'r-1' })
    assert.equal(r.report.id, 'r-1')
  })
})

describe('liste', () => {
  test('le filtre est delegue au depot, avec l identifiant de l appelant', async () => {
    const repo = fakeRepo({ liste: [rapportPrive] })
    const r = await listReports({ repo, user: cpm })
    assert.equal(repo.trouver('findReadableBy')[1], 'u-cpm')
    assert.equal(r.length, 1)
  })
})
