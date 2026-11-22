// Tests des cinq référentiels — aucune base : le dépôt est un double.
//
// Deux règles n'existent que dans ce module, parce que la base ne les porte
// pas : aucune des cinq tables n'a de contrainte d'unicité sur `name`, et
// aucune clé étrangère ne protège les noms recopiés dans les occurrences. Ce
// sont les deux choses que ces tests tiennent.

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import registries from '../registries.js'
import errors from '../../errors.js'

const {
  REGISTRES, CLES, registre,
  listEntries, createEntry, updateEntry, deleteEntry, normaliserNom,
} = registries
const { NotFoundError, ValidationError, ConflictError } = errors

const HORLOGE = () => '2026-11-22T12:00:00.000Z'

const entree = {
  id: 'r-1',
  name: 'Logistique',
  active: true,
}

function fakeRepo(opts = {}) {
  const { row = entree, byName = null, updated, removed, inserted, usages = {} } = opts
  const calls = []
  return {
    calls,
    noms: () => calls.map(c => c[0]),
    trouver: (n) => calls.find(c => c[0] === n),
    tous: (n) => calls.filter(c => c[0] === n),
    async findAll(table, o) { calls.push(['findAll', table, o]); return [row] },
    async findById(table, id) { calls.push(['findById', table, id]); return row },
    async findByName(table, nom, o) { calls.push(['findByName', table, nom, o]); return byName },
    async insert(table, r) {
      calls.push(['insert', table, r])
      return inserted === undefined ? { id: 'r-neuve', ...r } : inserted
    },
    async update(table, id, p) {
      calls.push(['update', table, id, p])
      return updated === undefined ? { ...row, ...p } : updated
    },
    async remove(table, id) {
      calls.push(['remove', table, id])
      return removed === undefined ? row : removed
    },
    async countUsage(table, colonne, valeur) {
      calls.push(['countUsage', table, colonne, valeur])
      return usages[`${table}.${colonne}`] || 0
    },
  }
}

// ─────────────────────────────────────────────────────────────────────────────

describe('descripteurs', () => {
  test('les cinq registres sont decrits', () => {
    assert.deepEqual(CLES.sort(), ['brands', 'categories', 'clients', 'departments', 'plants'])
  })

  test('une cle inconnue leve — donc au demarrage du serveur, pas au premier appel', () => {
    assert.throws(() => registre('fournisseurs'), /Registre inconnu/)
  })

  test('chaque registre declare sa table et sa ressource d autorisation', () => {
    for (const cle of CLES) {
      assert.equal(REGISTRES[cle].table, cle)
      assert.equal(REGISTRES[cle].resource, cle)
      assert.ok(REGISTRES[cle].colonnes.includes('name'))
    }
  })

  test('l usine est le seul registre reference par cle etrangere', () => {
    const parId = REGISTRES.plants.usages.filter(u => u.parIdentifiant)
    assert.equal(parId.length, 1)
    assert.equal(parId[0].table, 'user_profiles')
  })
})

describe('le nom', () => {
  test('les espaces de bord sont retires', () => {
    // « Logistique » et « Logistique  » sont le meme departement pour un
    // humain, et deux entrees differentes pour une base.
    assert.equal(normaliserNom('  Logistique  ', REGISTRES.departments), 'Logistique')
  })

  test('un nom vide est refuse', () => {
    assert.throws(() => normaliserNom('   ', REGISTRES.brands), ValidationError)
    assert.throws(() => normaliserNom(null, REGISTRES.brands), ValidationError)
  })

  test('la longueur de la colonne est respectee', () => {
    assert.throws(() => normaliserNom('x'.repeat(101), REGISTRES.brands), ValidationError)
    assert.equal(normaliserNom('x'.repeat(150), REGISTRES.clients).length, 150)
  })

  test('l usine n a pas de limite : sa colonne est un text', () => {
    assert.equal(normaliserNom('x'.repeat(500), REGISTRES.plants).length, 500)
  })
})

describe('creation', () => {
  test('le nom est obligatoire', async () => {
    const repo = fakeRepo()
    await assert.rejects(
      () => createEntry({ repo, cle: 'brands', payload: {} }),
      (e) => e instanceof ValidationError && e.status === 400)
    assert.equal(repo.noms().includes('insert'), false)
  })

  test('un doublon est refuse SANS TENIR COMPTE DE LA CASSE', async () => {
    // Aucune des cinq tables n a de contrainte d unicite : ce controle est la
    // seule barriere. Deux marques « Foliot » apparaitraient deux fois dans
    // toutes les listes deroulantes, qui sont alimentees par la base.
    const repo = fakeRepo({ byName: { id: 'r-9', name: 'Foliot' } })
    await assert.rejects(
      () => createEntry({ repo, cle: 'brands', payload: { name: 'foliot' } }),
      (e) => e instanceof ConflictError && e.status === 409)
    assert.equal(repo.noms().includes('insert'), false)
  })

  test('le nom cherche est le nom normalise', async () => {
    const repo = fakeRepo()
    await createEntry({ repo, cle: 'departments', payload: { name: '  Logistique ' } })
    assert.equal(repo.trouver('findByName')[2], 'Logistique')
    assert.equal(repo.trouver('insert')[2].name, 'Logistique')
  })

  test('active vaut vrai par defaut : on cree une entree pour s en servir', async () => {
    const repo = fakeRepo()
    await createEntry({ repo, cle: 'categories', payload: { name: 'Quincaillerie' } })
    assert.equal(repo.trouver('insert')[2].active, true)
  })

  test('les colonnes inconnues sont refusees et signalees', async () => {
    const repo = fakeRepo()
    const r = await createEntry({
      repo, cle: 'brands',
      payload: { name: 'Neuve', id: 'impose', created_at: 'hier', couleur: 'rouge' },
    })
    const row = repo.trouver('insert')[2]
    assert.deepEqual(Object.keys(row).sort(), ['active', 'name'])
    assert.deepEqual(r.rejectedFields.sort(), ['couleur', 'created_at', 'id'])
  })

  test('un client accepte ses colonnes de contact', async () => {
    const repo = fakeRepo()
    await createEntry({
      repo, cle: 'clients',
      payload: { name: 'Acme', contact_email: 'a@b.c', city: 'Laval', notes: 'x' },
    })
    const row = repo.trouver('insert')[2]
    assert.equal(row.contact_email, 'a@b.c')
    assert.equal(row.city, 'Laval')
  })
})

describe('modification', () => {
  test('entree absente : 404', async () => {
    const repo = fakeRepo({ row: null })
    await assert.rejects(
      () => updateEntry({ repo, cle: 'brands', id: 'r-fantome', patch: { name: 'x' } }),
      (e) => e instanceof NotFoundError)
  })

  test('une ecriture qui ne touche aucune ligne est un 404', async () => {
    const repo = fakeRepo({ updated: null })
    await assert.rejects(
      () => updateEntry({ repo, cle: 'brands', id: 'r-1', patch: { name: 'Neuve' }, now: HORLOGE }),
      (e) => e instanceof NotFoundError)
  })

  test('demande vide : aucune ecriture', async () => {
    const repo = fakeRepo()
    const r = await updateEntry({ repo, cle: 'brands', id: 'r-1', patch: {}, now: HORLOGE })
    assert.equal(repo.noms().includes('update'), false)
    assert.equal(r.entry, entree)
  })

  test('renommer vers un nom deja pris : 409', async () => {
    const repo = fakeRepo({ byName: { id: 'r-9' } })
    await assert.rejects(
      () => updateEntry({ repo, cle: 'departments', id: 'r-1', patch: { name: 'Expedition' }, now: HORLOGE }),
      ConflictError)
  })

  test('l entree ne se fait pas concurrence a elle-meme', async () => {
    // Corriger la casse de son propre nom doit passer.
    const repo = fakeRepo({ byName: null })
    await updateEntry({ repo, cle: 'departments', id: 'r-1', patch: { name: 'LOGISTIQUE' }, now: HORLOGE })
    assert.deepEqual(repo.trouver('findByName')[3], { sauf: 'r-1' })
  })

  test('updated_at est pose', async () => {
    const repo = fakeRepo()
    await updateEntry({ repo, cle: 'brands', id: 'r-1', patch: { name: 'Neuve' }, now: HORLOGE })
    assert.equal(repo.trouver('update')[3].updated_at, HORLOGE())
  })

  test('desactiver ne touche pas au nom, donc ne cherche aucun doublon', async () => {
    const repo = fakeRepo()
    await updateEntry({ repo, cle: 'brands', id: 'r-1', patch: { active: false }, now: HORLOGE })
    assert.equal(repo.noms().includes('findByName'), false)
    assert.equal(repo.trouver('update')[3].active, false)
  })
})

describe('suppression', () => {
  test('entree absente : 404', async () => {
    const repo = fakeRepo({ row: null })
    await assert.rejects(
      () => deleteEntry({ repo, cle: 'brands', id: 'r-fantome' }),
      (e) => e instanceof NotFoundError)
  })

  test('UNE ENTREE ENCORE UTILISEE N EST PAS SUPPRIMEE : 409', async () => {
    // Les occurrences portent le NOM du departement, pas une cle etrangere.
    // Supprimer ne casse donc rien visiblement : ca laisse des valeurs
    // orphelines qu aucun filtre ne retrouvera plus, puisque la liste
    // deroulante ne les propose plus.
    const repo = fakeRepo({ usages: { 'tickets.department': 245 } })
    await assert.rejects(
      () => deleteEntry({ repo, cle: 'departments', id: 'r-1' }),
      (e) => e instanceof ConflictError && e.status === 409 && /245 occurrence/.test(e.message))
    assert.equal(repo.noms().includes('remove'), false)
  })

  test('le message cumule tous les usages trouves', async () => {
    const repo = fakeRepo({
      usages: { 'tickets.department': 245, 'occurrence_lines.department': 1203 },
    })
    await assert.rejects(
      () => deleteEntry({ repo, cle: 'departments', id: 'r-1' }),
      (e) => /245 occurrence\(s\)/.test(e.message) && /1203 ligne\(s\)/.test(e.message))
  })

  test('le message propose la desactivation, qui est juste a cote dans l ecran', async () => {
    const repo = fakeRepo({ usages: { 'tickets.brand': 3 } })
    await assert.rejects(
      () => deleteEntry({ repo, cle: 'brands', id: 'r-1' }),
      (e) => /[Dd]ésactivez/.test(e.message))
  })

  test('l usage par cle etrangere se compte par IDENTIFIANT, pas par nom', async () => {
    // user_profiles.plant_id pointe vers plants(id). La suppression echouerait
    // en violation de contrainte : autant le dire avant.
    const repo = fakeRepo({ usages: { 'user_profiles.plant_id': 4 } })
    await assert.rejects(
      () => deleteEntry({ repo, cle: 'plants', id: 'r-1' }),
      (e) => e instanceof ConflictError && /4 compte/.test(e.message))
    const appel = repo.tous('countUsage').find(c => c[1] === 'user_profiles')
    assert.equal(appel[3], 'r-1')   // l identifiant
    const parNom = repo.tous('countUsage').find(c => c[1] === 'tickets')
    assert.equal(parNom[3], 'Logistique')   // le nom
  })

  test('une entree inutilisee se supprime', async () => {
    const repo = fakeRepo()
    const r = await deleteEntry({ repo, cle: 'brands', id: 'r-1' })
    assert.equal(r.entry.id, 'r-1')
    assert.ok(repo.trouver('remove'))
  })

  test('force passe outre, et c est alors une decision', async () => {
    const repo = fakeRepo({ usages: { 'tickets.brand': 3 } })
    const r = await deleteEntry({ repo, cle: 'brands', id: 'r-1', force: true })
    assert.equal(r.entry.id, 'r-1')
    assert.equal(repo.noms().includes('countUsage'), false)
  })

  test('les clients n ont aucun usage a verifier', async () => {
    // Le client d une occurrence est un texte libre (project_name / ship_to),
    // il ne vient pas de cette table.
    const repo = fakeRepo()
    await deleteEntry({ repo, cle: 'clients', id: 'r-1' })
    assert.equal(repo.noms().includes('countUsage'), false)
  })

  test('une suppression qui ne touche aucune ligne est un 404', async () => {
    const repo = fakeRepo({ removed: null })
    await assert.rejects(
      () => deleteEntry({ repo, cle: 'brands', id: 'r-1' }),
      (e) => e instanceof NotFoundError)
  })
})

describe('liste', () => {
  test('le filtre « actifs seulement » est transmis au depot', async () => {
    const repo = fakeRepo()
    await listEntries({ repo, cle: 'plants', actifsSeulement: true })
    assert.deepEqual(repo.trouver('findAll')[2], { actifsSeulement: true })
  })

  test('par defaut, tout est rendu — l ecran d administration montre les inactifs', async () => {
    const repo = fakeRepo()
    await listEntries({ repo, cle: 'plants' })
    assert.deepEqual(repo.trouver('findAll')[2], { actifsSeulement: false })
  })
})
