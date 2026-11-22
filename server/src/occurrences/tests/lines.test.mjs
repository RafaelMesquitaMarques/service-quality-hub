// Tests du service des lignes d'occurrence — aucune base : le dépôt est un
// double qui enregistre ce qu'on lui demande.
//
// Ce qui se joue ici est le cœur du chiffrage : `cost_approx` est la colonne
// que somment le tableau de bord et les rapports. Les cas qui comptent ne sont
// pas « est-ce que l'addition tombe juste » mais « quand le coût doit-il être
// recalculé, et quand doit-on surtout ne pas y toucher ».

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import lines from '../lines.js'
import service from '../service.js'

const {
  createLine, updateLine, deleteLine, syncOccurrenceTitle,
  deriveCost, normalizeLine, touchesCost, ValidationError,
} = lines
const { NotFoundError } = service

const user = { id: 'u-cpm', role: 'cpm' }
const HORLOGE = () => '2026-11-22T12:00:00.000Z'

const occurrence = {
  id: 'occ-1',
  created_by: 'u-autre',
  status: 'quality_meeting',
  quality_issue: 'Porte rayée',
}

const ligne = {
  id: 'l-1',
  occurrence_id: 'occ-1',
  quality_issue: 'Porte rayée',
  plant: 'Saint-Hyacinthe',
  cost_furniture: 100,
  cost_freight: 20,
  cost_install: 0,
  supplier_credit: null,
  cost_approx: 120,
  sort_order: 0,
}

/** Dépôt factice : enregistre les appels, renvoie ce qu'on lui a dit. */
function fakeRepo(opts = {}) {
  const {
    occurrence: entete = occurrence,
    lines: listeLignes = [],
    line = ligne,
    insertedLine,
    updatedLine,
    deletedLine,
    updatedOccurrence,
  } = opts
  const calls = []
  return {
    calls,
    noms: () => calls.map(c => c[0]),
    trouver: (nom) => calls.find(c => c[0] === nom),
    async findById(id) { calls.push(['findById', id]); return entete },
    async update(id, patch) {
      calls.push(['update', id, patch])
      return updatedOccurrence === undefined ? { ...entete, ...patch } : updatedOccurrence
    },
    async insertHistory(rows) { calls.push(['insertHistory', rows]); return rows.length },
    async findLines(occId) { calls.push(['findLines', occId]); return listeLignes },
    async findLineById(id) { calls.push(['findLineById', id]); return line },
    async insertLine(row) {
      calls.push(['insertLine', row])
      return insertedLine === undefined ? { id: 'l-neuve', ...row } : insertedLine
    },
    async updateLine(id, patch) {
      calls.push(['updateLine', id, patch])
      return updatedLine === undefined ? { ...line, ...patch } : updatedLine
    },
    async detachPhotosFromLine(id) { calls.push(['detachPhotosFromLine', id]); return opts.photosDetachees ?? 0 },
    async deleteLine(id) {
      calls.push(['deleteLine', id])
      return deletedLine === undefined ? line : deletedLine
    },
  }
}

// ─────────────────────────────────────────────────────────────────────────────

describe('coût net d une ligne', () => {
  test('aucun des quatre champs renseigné : null, pas zéro', () => {
    // « Pas encore chiffré » et « chiffré à zéro » sont deux états distincts :
    // le premier laisse le coût de l en-tête faire foi, le second non.
    assert.equal(deriveCost({}), null)
    assert.equal(deriveCost({ cost_furniture: null, supplier_credit: null }), null)
  })

  test('somme des trois postes', () => {
    assert.equal(deriveCost({ cost_furniture: 100, cost_freight: 20, cost_install: 5 }), 125)
  })

  test('le crédit fournisseur se soustrait', () => {
    assert.equal(deriveCost({ cost_furniture: 100, supplier_credit: 30 }), 70)
  })

  test('un crédit seul suffit à chiffrer la ligne, et le net est négatif', () => {
    // Décision du 2026-09-11 : une ligne qui ne porte qu un crédit a bien un
    // coût net, il est simplement négatif.
    assert.equal(deriveCost({ supplier_credit: 250 }), -250)
  })

  test('un crédit supérieur aux coûts reste une valeur légitime', () => {
    assert.equal(deriveCost({ cost_furniture: 100, supplier_credit: 400 }), -300)
  })

  test('arrondi au cent : la virgule flottante ne déborde pas de numeric(10,2)', () => {
    assert.equal(deriveCost({ cost_furniture: 0.1, cost_freight: 0.2 }), 0.3)
    assert.equal(deriveCost({ cost_furniture: 1234.56, cost_freight: 78.9, supplier_credit: 12.34 }), 1301.12)
  })

  test('arrondi au cent côté négatif aussi', () => {
    assert.equal(deriveCost({ cost_furniture: 0.1, supplier_credit: 0.3 }), -0.2)
  })

  test('une case vidée vaut null, surtout pas Number("") === 0', () => {
    // Le piège : un formulaire renvoie '' quand l utilisateur efface. Traiter
    // ça comme 0 transformerait « j enlève le montant » en « le montant est nul ».
    const n = normalizeLine({ cost_furniture: '', supplier_credit: '  ' })
    assert.equal(n.cost_furniture, null)
    assert.equal(n.supplier_credit, null)
    assert.equal(deriveCost(n), null)
  })

  test('les montants arrivent souvent en texte depuis un formulaire', () => {
    const n = normalizeLine({ cost_furniture: '100.50', cost_freight: '20' })
    assert.equal(deriveCost(n), 120.5)
  })
})

describe('validation', () => {
  test('completion_type hors contrainte CHECK : 400, pas 500', () => {
    assert.throws(
      () => normalizeLine({ completion_type: 'presque' }),
      (e) => e instanceof ValidationError && e.status === 400)
  })

  test('completion_type accepté, et vide ramené à null', () => {
    assert.equal(normalizeLine({ completion_type: 'parts' }).completion_type, 'parts')
    assert.equal(normalizeLine({ completion_type: '' }).completion_type, null)
  })

  test('une quantité non entière est refusée', () => {
    assert.throws(() => normalizeLine({ affected_qty: 2.5 }), ValidationError)
    assert.throws(() => normalizeLine({ total_qty: 'beaucoup' }), ValidationError)
  })

  test('un montant non numérique est refusé', () => {
    assert.throws(() => normalizeLine({ cost_freight: 'cher' }), ValidationError)
  })

  test('touchesCost ne regarde que la présence du champ, pas sa valeur', () => {
    // Envoyer `supplier_credit: null` EST une demande de chiffrage : c est
    // ainsi qu on efface un crédit.
    assert.equal(touchesCost({ supplier_credit: null }), true)
    assert.equal(touchesCost({ plant: 'A' }), false)
  })
})

// ─────────────────────────────────────────────────────────────────────────────

describe('ajout d une ligne', () => {
  test('occurrence inconnue : 404, et rien n est écrit', async () => {
    const repo = fakeRepo({ occurrence: null })
    await assert.rejects(
      () => createLine({ repo, occurrenceId: 'occ-fantome', payload: {}, user }),
      (e) => e instanceof NotFoundError && e.status === 404)
    assert.deepEqual(repo.noms(), ['findById'])
  })

  test('le rang est calculé dans la transaction, pas par le navigateur', async () => {
    // Le client lisait le maximum dans son état local : deux ajouts simultanés
    // produisaient deux lignes de même rang, donc un ordre indéterminé — et
    // c est cet ordre qui désigne le titre.
    const repo = fakeRepo({ lines: [{ sort_order: 0 }, { sort_order: 3 }] })
    await createLine({ repo, occurrenceId: 'occ-1', payload: { quality_issue: 'Tiroir' }, user, now: HORLOGE })
    const [, rowEcrite] = repo.trouver('insertLine')
    assert.equal(rowEcrite.sort_order, 4)
  })

  test('première ligne : rang 0', async () => {
    const repo = fakeRepo({ lines: [] })
    await createLine({ repo, occurrenceId: 'occ-1', payload: {}, user, now: HORLOGE })
    assert.equal(repo.trouver('insertLine')[1].sort_order, 0)
  })

  test('un rang explicite est respecté', async () => {
    const repo = fakeRepo({ lines: [{ sort_order: 7 }] })
    await createLine({ repo, occurrenceId: 'occ-1', payload: { sort_order: 2 }, user, now: HORLOGE })
    assert.equal(repo.trouver('insertLine')[1].sort_order, 2)
  })

  test('occurrence_id vient de l adresse, jamais de la charge utile', async () => {
    const repo = fakeRepo({ lines: [] })
    const r = await createLine({
      repo, occurrenceId: 'occ-1', user, now: HORLOGE,
      payload: { occurrence_id: 'occ-du-voisin', quality_issue: 'Tiroir' },
    })
    assert.equal(repo.trouver('insertLine')[1].occurrence_id, 'occ-1')
    assert.deepEqual(r.rejectedFields, ['occurrence_id'])
  })

  test('cost_approx est dérivé quand la demande chiffre', async () => {
    const repo = fakeRepo({ lines: [] })
    await createLine({
      repo, occurrenceId: 'occ-1', user, now: HORLOGE,
      payload: { cost_furniture: 100, supplier_credit: 25 },
    })
    assert.equal(repo.trouver('insertLine')[1].cost_approx, 75)
  })

  test('sans montant, cost_approx n est pas posé du tout', async () => {
    const repo = fakeRepo({ lines: [] })
    await createLine({ repo, occurrenceId: 'occ-1', payload: { quality_issue: 'Tiroir' }, user, now: HORLOGE })
    assert.equal('cost_approx' in repo.trouver('insertLine')[1], false)
  })

  test('cost_approx envoyé par le client est refusé : il est dérivé', async () => {
    const repo = fakeRepo({ lines: [] })
    const r = await createLine({
      repo, occurrenceId: 'occ-1', user, now: HORLOGE,
      payload: { cost_approx: 99999, cost_furniture: 10 },
    })
    assert.deepEqual(r.rejectedFields, ['cost_approx'])
    assert.equal(repo.trouver('insertLine')[1].cost_approx, 10)
  })

  test('entrée d audit line_added, avec l intitulé et l auteur de la session', async () => {
    const repo = fakeRepo({ lines: [] })
    const r = await createLine({
      repo, occurrenceId: 'occ-1', user, now: HORLOGE,
      payload: { quality_issue: 'Tiroir coincé' },
    })
    assert.equal(r.historyRows.length, 1)
    assert.deepEqual(r.historyRows[0], {
      ticket_id: 'occ-1',
      changed_by: 'u-cpm',
      field: 'line_added',
      old_value: null,
      new_value: 'Tiroir coincé',
    })
    assert.ok(repo.trouver('insertHistory'))
  })

  test('une ligne sans intitulé reste permise — c est une réclamation annulée', async () => {
    // Règle métier assumée : une ligne vidée de son intitulé ne compte pas
    // comme événement au tableau de bord, mais rien ne doit la bloquer.
    const repo = fakeRepo({ lines: [] })
    const r = await createLine({ repo, occurrenceId: 'occ-1', payload: {}, user, now: HORLOGE })
    assert.ok(r.line)
    assert.equal(r.historyRows[0].new_value, null)
  })
})

// ─────────────────────────────────────────────────────────────────────────────

describe('modification d une ligne', () => {
  test('ligne inconnue : 404', async () => {
    const repo = fakeRepo({ line: null })
    await assert.rejects(
      () => updateLine({ repo, id: 'l-fantome', patch: { plant: 'A' }, user }),
      (e) => e instanceof NotFoundError)
    assert.deepEqual(repo.noms(), ['findLineById'])
  })

  test('ligne appartenant à une AUTRE occurrence : 404, rien n est touché', async () => {
    // L adresse est imbriquée : /occurrences/occ-2/lines/l-1 ne doit pas
    // pouvoir modifier une ligne de occ-1.
    const repo = fakeRepo()
    await assert.rejects(
      () => updateLine({ repo, id: 'l-1', occurrenceId: 'occ-2', patch: { plant: 'A' }, user }),
      (e) => e instanceof NotFoundError)
    assert.equal(repo.noms().includes('updateLine'), false)
  })

  test('écriture qui ne touche aucune ligne : 404, et rien n est journalisé', async () => {
    // La leçon des notes de réunion : sous RLS, un UPDATE refusé ne lève pas
    // d erreur, il modifie zéro ligne.
    const repo = fakeRepo({ updatedLine: null })
    await assert.rejects(
      () => updateLine({ repo, id: 'l-1', patch: { plant: 'A' }, user }),
      (e) => e instanceof NotFoundError)
    assert.equal(repo.noms().includes('insertHistory'), false)
  })

  test('demande vide : aucune écriture, aucune trace', async () => {
    const repo = fakeRepo()
    const r = await updateLine({ repo, id: 'l-1', patch: {}, user, now: HORLOGE })
    assert.deepEqual(repo.noms(), ['findLineById'])
    assert.deepEqual(r.historyRows, [])
    assert.equal(r.line, ligne)
  })

  test('demande ne contenant que des champs refusés : idem', async () => {
    const repo = fakeRepo()
    const r = await updateLine({ repo, id: 'l-1', patch: { id: 'autre', cost_approx: 1 }, user, now: HORLOGE })
    assert.equal(repo.noms().includes('updateLine'), false)
    assert.deepEqual(r.rejectedFields, ['id', 'cost_approx'])
  })

  test('le coût se recalcule sur l état FUSIONNÉ, pas sur la seule demande', async () => {
    // La demande ne porte que le crédit ; les trois postes doivent être repris
    // de la ligne en base, sinon saisir un crédit effacerait les coûts.
    const repo = fakeRepo()
    await updateLine({ repo, id: 'l-1', patch: { supplier_credit: 50 }, user, now: HORLOGE })
    assert.equal(repo.trouver('updateLine')[2].cost_approx, 70)   // 100 + 20 + 0 − 50
  })

  test('UNE LIGNE IMPORTÉE garde son coût quand on modifie un champ sans rapport', async () => {
    // Le cas qui justifie la condition `touchesCost`. Les coûts de l historique
    // Excel n ont jamais été ventilés : `cost_approx` est renseigné, les trois
    // postes sont vides. Recalculer à chaque sauvegarde remettrait ces coûts à
    // NULL — une perte de données à la première retouche d usine.
    const importee = {
      id: 'l-imp', occurrence_id: 'occ-1', quality_issue: 'Panneau fendu',
      cost_furniture: null, cost_freight: null, cost_install: null,
      supplier_credit: null, cost_approx: 1234.56, plant: 'Saint-Hyacinthe',
    }
    const repo = fakeRepo({ line: importee })
    await updateLine({ repo, id: 'l-imp', patch: { plant: 'Drummondville' }, user, now: HORLOGE })
    const patchEcrit = repo.trouver('updateLine')[2]
    assert.equal('cost_approx' in patchEcrit, false)
  })

  test('effacer tous les montants ramène le coût à null, pas à zéro', async () => {
    const repo = fakeRepo()
    await updateLine({
      repo, id: 'l-1', user, now: HORLOGE,
      patch: { cost_furniture: '', cost_freight: '', cost_install: '', supplier_credit: '' },
    })
    assert.equal(repo.trouver('updateLine')[2].cost_approx, null)
  })

  test('audit préfixé « line: », avec l intitulé de la ligne en note', async () => {
    const repo = fakeRepo()
    const r = await updateLine({ repo, id: 'l-1', patch: { plant: 'Drummondville' }, user, now: HORLOGE })
    assert.equal(r.historyRows.length, 1)
    assert.equal(r.historyRows[0].field, 'line:plant')
    assert.equal(r.historyRows[0].old_value, 'Saint-Hyacinthe')
    assert.equal(r.historyRows[0].new_value, 'Drummondville')
    assert.equal(r.historyRows[0].note, 'Porte rayée')
    assert.equal(r.historyRows[0].ticket_id, 'occ-1')
  })

  test('le coût dérivé entre dans l audit : c est lui que somment les totaux', async () => {
    const repo = fakeRepo()
    const r = await updateLine({ repo, id: 'l-1', patch: { supplier_credit: 50 }, user, now: HORLOGE })
    const champs = r.historyRows.map(h => h.field)
    assert.ok(champs.includes('line:supplier_credit'))
    assert.ok(champs.includes('line:cost_approx'))
    const cout = r.historyRows.find(h => h.field === 'line:cost_approx')
    assert.equal(cout.old_value, '120')
    assert.equal(cout.new_value, '70')
  })

  test('la note suit le NOUVEL intitulé quand il change', async () => {
    const repo = fakeRepo({ lines: [{ quality_issue: 'Porte voilée' }] })
    const r = await updateLine({ repo, id: 'l-1', patch: { quality_issue: 'Porte voilée' }, user, now: HORLOGE })
    assert.equal(r.historyRows[0].note, 'Porte voilée')
  })

  test('le titre n est resynchronisé que si l intitulé ou l ordre bouge', async () => {
    const repo = fakeRepo()
    await updateLine({ repo, id: 'l-1', patch: { cost_freight: 9 }, user, now: HORLOGE })
    assert.equal(repo.noms().includes('findLines'), false)
  })

  test('changer l intitulé resynchronise le titre de l occurrence', async () => {
    const repo = fakeRepo({ lines: [{ sort_order: 0, quality_issue: 'Porte voilée' }] })
    const r = await updateLine({ repo, id: 'l-1', patch: { quality_issue: 'Porte voilée' }, user, now: HORLOGE })
    assert.equal(r.title, 'Porte voilée')
    const [, , patchEntete] = repo.trouver('update')
    assert.equal(patchEntete.quality_issue, 'Porte voilée')
    assert.equal(patchEntete.updated_at, HORLOGE())
  })
})

// ─────────────────────────────────────────────────────────────────────────────

describe('suppression d une ligne', () => {
  test('ligne inconnue : 404', async () => {
    const repo = fakeRepo({ line: null })
    await assert.rejects(
      () => deleteLine({ repo, id: 'l-fantome', user }),
      (e) => e instanceof NotFoundError)
  })

  test('ligne d une autre occurrence : 404, rien n est supprimé', async () => {
    const repo = fakeRepo()
    await assert.rejects(
      () => deleteLine({ repo, id: 'l-1', occurrenceId: 'occ-2', user }),
      (e) => e instanceof NotFoundError)
    assert.equal(repo.noms().includes('deleteLine'), false)
  })

  test('suppression refusée en silence : 404, pas un succès', async () => {
    const repo = fakeRepo({ deletedLine: null })
    await assert.rejects(
      () => deleteLine({ repo, id: 'l-1', user }),
      (e) => e instanceof NotFoundError)
    assert.equal(repo.noms().includes('insertHistory'), false)
  })

  test('LES PHOTOS SONT DETACHEES AVANT la suppression', async () => {
    // PostgreSQL le ferait seul (ON DELETE SET NULL), mais SQL Server refuse
    // les chemins de cascade multiples : la cle y est sans action, et sans ce
    // detachement la suppression echouerait sur la base cible.
    const repo = fakeRepo({ lines: [], photosDetachees: 3 })
    const r = await deleteLine({ repo, id: 'l-1', user, now: HORLOGE })
    const ordre = repo.noms()
    assert.ok(ordre.indexOf('detachPhotosFromLine') < ordre.indexOf('deleteLine'))
    assert.equal(r.photosDetached, 3)
  })

  test('audit line_removed : l intitulé part dans old_value', async () => {
    const repo = fakeRepo({ lines: [] })
    const r = await deleteLine({ repo, id: 'l-1', user, now: HORLOGE })
    assert.deepEqual(r.historyRows[0], {
      ticket_id: 'occ-1',
      changed_by: 'u-cpm',
      field: 'line_removed',
      old_value: 'Porte rayée',
      new_value: null,
    })
  })

  test('la ligne suivante reprend le titre', async () => {
    const repo = fakeRepo({ lines: [{ sort_order: 1, quality_issue: 'Tiroir coincé' }] })
    const r = await deleteLine({ repo, id: 'l-1', user, now: HORLOGE })
    assert.equal(r.title, 'Tiroir coincé')
  })
})

// ─────────────────────────────────────────────────────────────────────────────

describe('titre de l occurrence', () => {
  test('la PREMIÈRE ligne QUI PORTE un intitulé, pas celle de rang 0', async () => {
    // Vu en production (#2651) : les deux premières lignes avaient été vidées
    // de leur intitulé, ce qui figeait le titre pour toujours.
    const repo = fakeRepo({
      lines: [
        { sort_order: 0, quality_issue: '' },
        { sort_order: 1, quality_issue: '   ' },
        { sort_order: 2, quality_issue: 'Panneau fendu' },
      ],
    })
    const titre = await syncOccurrenceTitle({ repo, occurrenceId: 'occ-1', now: HORLOGE })
    assert.equal(titre, 'Panneau fendu')
  })

  test('aucune ligne intitulée : le dernier titre connu est conservé', async () => {
    // Vider la colonne priverait la liste, la recherche et l export de leur
    // seul libellé.
    const repo = fakeRepo({ lines: [{ sort_order: 0, quality_issue: null }] })
    const titre = await syncOccurrenceTitle({ repo, occurrenceId: 'occ-1', now: HORLOGE })
    assert.equal(titre, null)
    assert.equal(repo.noms().includes('update'), false)
  })

  test('titre déjà à jour : aucune écriture', async () => {
    const repo = fakeRepo({ lines: [{ sort_order: 0, quality_issue: 'Porte rayée' }] })
    const titre = await syncOccurrenceTitle({ repo, occurrenceId: 'occ-1', now: HORLOGE })
    assert.equal(titre, null)
    assert.equal(repo.noms().includes('update'), false)
  })

  test('occurrence disparue en cours de transaction : 404', async () => {
    const repo = fakeRepo({ occurrence: null, lines: [{ sort_order: 0, quality_issue: 'Panneau' }] })
    await assert.rejects(
      () => syncOccurrenceTitle({ repo, occurrenceId: 'occ-1', now: HORLOGE }),
      (e) => e instanceof NotFoundError)
  })

  test('mise à jour refusée en silence : 404, pas un titre faussement à jour', async () => {
    const repo = fakeRepo({
      lines: [{ sort_order: 0, quality_issue: 'Panneau' }],
      updatedOccurrence: null,
    })
    await assert.rejects(
      () => syncOccurrenceTitle({ repo, occurrenceId: 'occ-1', now: HORLOGE }),
      (e) => e instanceof NotFoundError)
  })

  test('aucune entrée d audit pour le titre : la ligne l a déjà tracée', async () => {
    const repo = fakeRepo({ lines: [{ sort_order: 0, quality_issue: 'Panneau fendu' }] })
    await syncOccurrenceTitle({ repo, occurrenceId: 'occ-1', now: HORLOGE })
    assert.equal(repo.noms().includes('insertHistory'), false)
  })
})
