// Tests du service des réunions — aucune base : le dépôt est un double.
//
// Le test qui compte dans ce fichier est « une écriture qui ne touche aucune
// ligne est un 404 ». C'est exactement ce qui est passé inaperçu six mois :
// `meetings` n'avait aucune politique RLS pour UPDATE, un UPDATE refusé par la
// RLS ne lève aucune erreur, et l'écran annonçait « enregistré ». Corrigé côté
// base le 2026-11-19 ; ici le contrôle devient structurel plutôt que confié à
// la vigilance de chaque appelant.

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import service from '../service.js'
import errors from '../../errors.js'

const {
  createMeeting, updateMeeting, deleteMeeting,
  addOccurrence, removeOccurrence,
  addAction, updateAction, deleteAction,
  validerDate, TYPE_DEFAUT,
} = service
const { NotFoundError, ValidationError, ConflictError } = errors

const user = { id: 'u-manager', role: 'manager' }
const HORLOGE = () => '2026-11-22T12:00:00.000Z'

const reunion = {
  id: 'm-1',
  meeting_date: '2026-11-20',
  type: 'quality_review',
  notes: 'Notes de la semaine',
  created_by: 'u-autre',
  created_at: '2026-11-20T09:00:00.000Z',
  updated_at: null,
}

const uneAction = {
  id: 'a-1',
  meeting_id: 'm-1',
  text: 'Rappeler le fournisseur',
  owner: 'Sylvain',
  due: '2026-11-28',
  status: 'todo',
}

function fakeRepo(opts = {}) {
  const {
    meeting = reunion,
    byDate = null,
    updated,
    removed,
    inserted,
    link = null,
    insertedLink,
    deletedLink,
    occurrenceExists = true,
    action = uneAction,
    updatedAction,
    deletedAction,
  } = opts
  const calls = []
  return {
    calls,
    noms: () => calls.map(c => c[0]),
    trouver: (nom) => calls.find(c => c[0] === nom),
    async findById(id) { calls.push(['findById', id]); return meeting },
    async findForRead(id) { calls.push(['findForRead', id]); return meeting },
    async findByDate(d, o) { calls.push(['findByDate', d, o]); return byDate },
    async insert(row) {
      calls.push(['insert', row])
      return inserted === undefined ? { id: 'm-neuve', ...row } : inserted
    },
    async update(id, patch) {
      calls.push(['update', id, patch])
      return updated === undefined ? { ...meeting, ...patch } : updated
    },
    async remove(id) {
      calls.push(['remove', id])
      return removed === undefined ? meeting : removed
    },
    async occurrenceExists(id) { calls.push(['occurrenceExists', id]); return occurrenceExists },
    async findLink(m, o) { calls.push(['findLink', m, o]); return link },
    async insertLink(row) {
      calls.push(['insertLink', row])
      return insertedLink === undefined ? { id: 'lk-1', ...row } : insertedLink
    },
    async deleteLink(m, o) {
      calls.push(['deleteLink', m, o])
      return deletedLink === undefined ? { id: 'lk-1', meeting_id: m, ticket_id: o } : deletedLink
    },
    async findActions(m) { calls.push(['findActions', m]); return [action] },
    async findActionById(id) { calls.push(['findActionById', id]); return action },
    async insertAction(row) { calls.push(['insertAction', row]); return { id: 'a-neuve', ...row } },
    async updateAction(id, patch) {
      calls.push(['updateAction', id, patch])
      return updatedAction === undefined ? { ...action, ...patch } : updatedAction
    },
    async deleteAction(id) {
      calls.push(['deleteAction', id])
      return deletedAction === undefined ? action : deletedAction
    },
  }
}

// ─────────────────────────────────────────────────────────────────────────────

describe('dates — colonnes DATE, jamais new Date', () => {
  test('une date bien formée passe telle quelle', () => {
    // Le piège des dates à J-1 : new Date('2026-11-22') est lu en UTC puis
    // réaffiché en heure locale, ce qui recule la date d un jour chez nous.
    assert.equal(validerDate('2026-11-22', 'd'), '2026-11-22')
  })

  test('une date horodatée est refusée, pas tronquée en silence', () => {
    assert.throws(() => validerDate('2026-11-22T00:00:00Z', 'd'), ValidationError)
  })

  test('une date fantaisiste est refusée', () => {
    assert.throws(() => validerDate('22/11/2026', 'd'), ValidationError)
    assert.throws(() => validerDate('', 'd'), ValidationError)
  })
})

describe('création d une réunion', () => {
  test('la date est obligatoire', async () => {
    const repo = fakeRepo()
    await assert.rejects(
      () => createMeeting({ repo, payload: {}, user }),
      (e) => e instanceof ValidationError && e.status === 400)
    assert.equal(repo.noms().includes('insert'), false)
  })

  test('une date déjà prise est un 409, pas une violation de contrainte', async () => {
    // meetings.meeting_date porte une contrainte UNIQUE. Le client laissait
    // remonter l erreur brute.
    const repo = fakeRepo({ byDate: reunion })
    await assert.rejects(
      () => createMeeting({ repo, payload: { meeting_date: '2026-11-20' }, user }),
      (e) => e instanceof ConflictError && e.status === 409)
    assert.equal(repo.noms().includes('insert'), false)
  })

  test('created_by vient de la session, jamais de la charge utile', async () => {
    const repo = fakeRepo({ byDate: null })
    const r = await createMeeting({
      repo, user,
      payload: { meeting_date: '2026-11-27', created_by: 'u-usurpateur' },
    })
    assert.equal(repo.trouver('insert')[1].created_by, 'u-manager')
    assert.deepEqual(r.rejectedFields, ['created_by'])
  })

  test('type et notes ont des valeurs par défaut', async () => {
    const repo = fakeRepo({ byDate: null })
    await createMeeting({ repo, payload: { meeting_date: '2026-11-27' }, user })
    const row = repo.trouver('insert')[1]
    assert.equal(row.type, TYPE_DEFAUT)
    assert.equal(row.notes, '')
  })

  test('un type trop long pour la colonne est refusé', async () => {
    const repo = fakeRepo({ byDate: null })
    await assert.rejects(
      () => createMeeting({ repo, payload: { meeting_date: '2026-11-27', type: 'x'.repeat(31) }, user }),
      ValidationError)
  })
})

describe('modification d une réunion', () => {
  test('réunion absente : 404', async () => {
    const repo = fakeRepo({ meeting: null })
    await assert.rejects(
      () => updateMeeting({ repo, id: 'm-fantome', patch: { notes: 'x' }, user }),
      (e) => e instanceof NotFoundError && e.status === 404)
  })

  test('une écriture qui ne touche aucune ligne est un 404', async () => {
    // Six mois durant, l écran annonçait « enregistré » : meetings n avait pas
    // de politique UPDATE, et un UPDATE refusé par la RLS ne lève pas d erreur,
    // il modifie zéro ligne. 24 réunions, 0 avec des notes.
    const repo = fakeRepo({ updated: null })
    await assert.rejects(
      () => updateMeeting({ repo, id: 'm-1', patch: { notes: 'Compte rendu' }, user, now: HORLOGE }),
      (e) => e instanceof NotFoundError && e.status === 404)
  })

  test('les notes sont écrites, avec updated_at', async () => {
    const repo = fakeRepo()
    const r = await updateMeeting({ repo, id: 'm-1', patch: { notes: 'Compte rendu' }, user, now: HORLOGE })
    const [, , patch] = repo.trouver('update')
    assert.equal(patch.notes, 'Compte rendu')
    assert.equal(patch.updated_at, HORLOGE())
    assert.equal(r.meeting.notes, 'Compte rendu')
  })

  test('demande vide : aucune écriture', async () => {
    const repo = fakeRepo()
    const r = await updateMeeting({ repo, id: 'm-1', patch: {}, user, now: HORLOGE })
    assert.equal(repo.noms().includes('update'), false)
    assert.equal(r.meeting, reunion)
  })

  test('les champs immuables sont refusés et signalés', async () => {
    const repo = fakeRepo()
    const r = await updateMeeting({
      repo, id: 'm-1', user, now: HORLOGE,
      patch: { created_by: 'u-usurpateur', created_at: 'hier', notes: 'ok' },
    })
    const [, , patch] = repo.trouver('update')
    assert.equal('created_by' in patch, false)
    assert.equal('created_at' in patch, false)
    assert.deepEqual(r.rejectedFields, ['created_by', 'created_at'])
  })

  test('déplacer la réunion sur une date déjà prise : 409', async () => {
    const repo = fakeRepo({ byDate: { id: 'm-2' } })
    await assert.rejects(
      () => updateMeeting({ repo, id: 'm-1', patch: { meeting_date: '2026-12-04' }, user, now: HORLOGE }),
      ConflictError)
  })

  test('la réunion elle-même ne compte pas comme conflit avec sa propre date', async () => {
    const repo = fakeRepo({ byDate: null })
    await updateMeeting({ repo, id: 'm-1', patch: { meeting_date: '2026-11-20' }, user, now: HORLOGE })
    const [, , options] = repo.trouver('findByDate')
    assert.deepEqual(options, { sauf: 'm-1' })
  })

  test('une date mal formée est refusée avant toute écriture', async () => {
    const repo = fakeRepo()
    await assert.rejects(
      () => updateMeeting({ repo, id: 'm-1', patch: { meeting_date: '04/12/2026' }, user, now: HORLOGE }),
      ValidationError)
    assert.equal(repo.noms().includes('update'), false)
  })
})

describe('suppression d une réunion', () => {
  test('réunion absente : 404', async () => {
    const repo = fakeRepo({ removed: null })
    await assert.rejects(
      () => deleteMeeting({ repo, id: 'm-fantome' }),
      (e) => e instanceof NotFoundError)
  })

  test('une seule suppression : la base cascade vers liens et actions', async () => {
    // meeting_actions et meeting_tickets portent ON DELETE CASCADE vers
    // meetings. Le client enchaîne trois suppressions à la main.
    const repo = fakeRepo()
    await deleteMeeting({ repo, id: 'm-1' })
    assert.deepEqual(repo.noms(), ['remove'])
  })
})

describe('ordre du jour', () => {
  test('réunion absente : 404', async () => {
    const repo = fakeRepo({ meeting: null })
    await assert.rejects(
      () => addOccurrence({ repo, meetingId: 'm-fantome', occurrenceId: 'occ-1' }),
      (e) => e instanceof NotFoundError)
  })

  test('occurrence absente : 404, et rien n est inscrit', async () => {
    const repo = fakeRepo({ occurrenceExists: false })
    await assert.rejects(
      () => addOccurrence({ repo, meetingId: 'm-1', occurrenceId: 'occ-fantome' }),
      (e) => e instanceof NotFoundError)
    assert.equal(repo.noms().includes('insertLink'), false)
  })

  test('identifiant d occurrence manquant : 400', async () => {
    const repo = fakeRepo()
    await assert.rejects(
      () => addOccurrence({ repo, meetingId: 'm-1', occurrenceId: '' }),
      ValidationError)
  })

  test('inscription : le lien est créé', async () => {
    const repo = fakeRepo({ link: null })
    const r = await addOccurrence({ repo, meetingId: 'm-1', occurrenceId: 'occ-1' })
    assert.equal(r.created, true)
    assert.deepEqual(repo.trouver('insertLink')[1], { meeting_id: 'm-1', ticket_id: 'occ-1' })
  })

  test('déjà inscrite : idempotent, aucune insertion', async () => {
    // Contrainte UNIQUE (meeting_id, ticket_id). Un double clic n est pas une
    // erreur de l utilisateur.
    const repo = fakeRepo({ link: { id: 'lk-existant' } })
    const r = await addOccurrence({ repo, meetingId: 'm-1', occurrenceId: 'occ-1' })
    assert.equal(r.created, false)
    assert.equal(r.link.id, 'lk-existant')
    assert.equal(repo.noms().includes('insertLink'), false)
  })

  test('retrait d un lien absent : 404', async () => {
    const repo = fakeRepo({ deletedLink: null })
    await assert.rejects(
      () => removeOccurrence({ repo, meetingId: 'm-1', occurrenceId: 'occ-absente' }),
      (e) => e instanceof NotFoundError)
  })

  test('retrait : seul le lien disparaît', async () => {
    const repo = fakeRepo()
    const r = await removeOccurrence({ repo, meetingId: 'm-1', occurrenceId: 'occ-1' })
    assert.equal(r.link.ticket_id, 'occ-1')
    assert.deepEqual(repo.noms(), ['deleteLink'])
  })
})

describe('actions de suivi', () => {
  test('réunion absente : 404', async () => {
    const repo = fakeRepo({ meeting: null })
    await assert.rejects(
      () => addAction({ repo, meetingId: 'm-fantome', payload: { text: 'x' } }),
      (e) => e instanceof NotFoundError)
  })

  test('le texte est obligatoire — la colonne est NOT NULL', async () => {
    const repo = fakeRepo()
    await assert.rejects(
      () => addAction({ repo, meetingId: 'm-1', payload: { text: '   ' } }),
      (e) => e instanceof ValidationError && e.status === 400)
    assert.equal(repo.noms().includes('insertAction'), false)
  })

  test('statut par défaut todo, meeting_id pris de l adresse', async () => {
    const repo = fakeRepo()
    await addAction({ repo, meetingId: 'm-1', payload: { text: 'Relancer', meeting_id: 'm-du-voisin' } })
    const row = repo.trouver('insertAction')[1]
    assert.equal(row.status, 'todo')
    assert.equal(row.meeting_id, 'm-1')
  })

  test('un statut inconnu est refusé', async () => {
    const repo = fakeRepo()
    await assert.rejects(
      () => addAction({ repo, meetingId: 'm-1', payload: { text: 'x', status: 'peut-etre' } }),
      ValidationError)
  })

  test('les trois statuts de l écran sont acceptés', async () => {
    for (const statut of ['todo', 'in_progress', 'done']) {
      const repo = fakeRepo()
      await addAction({ repo, meetingId: 'm-1', payload: { text: 'x', status: statut } })
      assert.equal(repo.trouver('insertAction')[1].status, statut)
    }
  })

  test('une échéance vide devient null, une échéance mal formée est refusée', async () => {
    const repo = fakeRepo()
    await addAction({ repo, meetingId: 'm-1', payload: { text: 'x', due: '' } })
    assert.equal(repo.trouver('insertAction')[1].due, null)

    await assert.rejects(
      () => addAction({ repo, meetingId: 'm-1', payload: { text: 'x', due: '28/11/2026' } }),
      ValidationError)
  })

  test('action absente : 404', async () => {
    const repo = fakeRepo({ action: null })
    await assert.rejects(
      () => updateAction({ repo, id: 'a-fantome', patch: { status: 'done' } }),
      (e) => e instanceof NotFoundError)
  })

  test('action d une AUTRE réunion : 404, rien n est touché', async () => {
    const repo = fakeRepo()
    await assert.rejects(
      () => updateAction({ repo, id: 'a-1', meetingId: 'm-2', patch: { status: 'done' } }),
      (e) => e instanceof NotFoundError)
    assert.equal(repo.noms().includes('updateAction'), false)
  })

  test('changement de statut à zéro ligne : 404, pas un sélecteur qui revient tout seul', async () => {
    const repo = fakeRepo({ updatedAction: null })
    await assert.rejects(
      () => updateAction({ repo, id: 'a-1', meetingId: 'm-1', patch: { status: 'done' } }),
      (e) => e instanceof NotFoundError)
  })

  test('le statut est écrit, sans updated_at — la table n en a pas', async () => {
    const repo = fakeRepo()
    await updateAction({ repo, id: 'a-1', meetingId: 'm-1', patch: { status: 'done' } })
    const [, , patch] = repo.trouver('updateAction')
    assert.deepEqual(patch, { status: 'done' })
  })

  test('demande vide : aucune écriture', async () => {
    const repo = fakeRepo()
    const r = await updateAction({ repo, id: 'a-1', meetingId: 'm-1', patch: {} })
    assert.equal(repo.noms().includes('updateAction'), false)
    assert.equal(r.action, uneAction)
  })

  test('suppression d une action d une autre réunion : 404', async () => {
    const repo = fakeRepo()
    await assert.rejects(
      () => deleteAction({ repo, id: 'a-1', meetingId: 'm-2' }),
      (e) => e instanceof NotFoundError)
    assert.equal(repo.noms().includes('deleteAction'), false)
  })

  test('suppression : la ligne supprimée est renvoyée', async () => {
    const repo = fakeRepo()
    const r = await deleteAction({ repo, id: 'a-1', meetingId: 'm-1' })
    assert.equal(r.action.id, 'a-1')
  })
})
