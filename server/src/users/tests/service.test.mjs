// Tests des comptes utilisateurs — aucune base.
//
// Le cœur de ce fichier est la question WITH CHECK : quels CHAMPS ont le droit
// de changer. `policy.js` répond à l'autre — quelle LIGNE on peut toucher — et
// `selfOrAdmin` y dit « son propre profil, ou n'importe lequel si l'on est
// administrateur ». Prise seule, cette règle voudrait dire que chacun peut se
// nommer administrateur. Le déclencheur de base la complétait ; il ne survivra
// pas au changement de moteur, d'où ces tests.

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import service from '../service.js'
import errors from '../../errors.js'
import policy from '../../auth/policy.js'
import repository from '../repository.js'

const {
  listUsers, getUser, updateUser, deleteUser, projeter, valider,
} = service
const { NotFoundError, ValidationError } = errors
const { ForbiddenError } = policy
const { estViolationDeCleEtrangere } = repository

const HORLOGE = () => '2026-11-22T12:00:00.000Z'

const admin = { id: 'u-admin', role: 'admin', active: true }
const cpm = { id: 'u-cpm', role: 'cpm', active: true }

const profilCpm = {
  id: 'u-cpm', full_name: 'Marie Tremblay', email: 'marie@foliot.com',
  role: 'cpm', language: 'fr', active: true, plant_id: 'p-1', plant_name: 'Laval',
  perm_admin: false, perm_delete_occurrence: false, must_change_password: false,
}
const profilAutre = { ...profilCpm, id: 'u-autre', full_name: 'Jean Roy', email: 'jean@foliot.com' }

function fakeRepo({ row = profilCpm, updated, suppression, liste = [profilCpm] } = {}) {
  const calls = []
  return {
    calls,
    noms: () => calls.map(c => c[0]),
    trouver: (n) => calls.find(c => c[0] === n),
    async findAll() { calls.push(['findAll']); return liste },
    async findForRead(id) { calls.push(['findForRead', id]); return row },
    async findById(id) { calls.push(['findById', id]); return row },
    async update(id, p) {
      calls.push(['update', id, p])
      return updated === undefined ? { ...row, ...p } : updated
    },
    async tryDeleteProfile(id) {
      calls.push(['tryDeleteProfile', id])
      return suppression === undefined
        ? { outcome: 'deleted', row: { id, full_name: row && row.full_name } }
        : suppression
    },
  }
}

// ─────────────────────────────────────────────────────────────────────────────

describe('ce que chacun voit', () => {
  test('un administrateur voit tout', () => {
    const vu = projeter(profilAutre, admin)
    assert.equal(vu.email, 'jean@foliot.com')
    assert.equal('perm_admin' in vu, true)
  })

  test('chacun voit SON profil en entier', () => {
    // On ne cache pas a quelqu un ce que l application sait de lui.
    const vu = projeter(profilCpm, cpm)
    assert.equal(vu.email, 'marie@foliot.com')
  })

  test('le profil d un AUTRE est reduit : ni courriel ni permissions', async () => {
    // Ecart assume : la RLS laisse tout compte connecte lire la table entiere.
    // L application a besoin des NOMS partout ; les courriels n ont aucune
    // raison d etre servis a qui ne les administre pas.
    const vu = projeter(profilAutre, cpm)
    assert.equal('email' in vu, false)
    assert.equal('perm_admin' in vu, false)
    assert.equal(vu.full_name, 'Jean Roy')
    assert.equal(vu.role, 'cpm')
    assert.equal(vu.plant_name, 'Laval')
  })

  test('un admin DESACTIVE n est pas un admin', () => {
    const vu = projeter(profilAutre, { id: 'u-x', role: 'admin', active: false })
    assert.equal('email' in vu, false)
  })

  test('la liste applique la meme projection a chaque ligne', async () => {
    const repo = fakeRepo({ liste: [profilAutre, profilCpm] })
    const rendus = await listUsers({ repo, user: cpm })
    assert.equal('email' in rendus[0], false)   // celui d un autre
    assert.equal('email' in rendus[1], true)    // le sien
  })
})

describe('validation', () => {
  test('le nom est obligatoire et rogne ses bords', () => {
    assert.equal(valider({ full_name: '  Marie ' }).full_name, 'Marie')
    assert.throws(() => valider({ full_name: '   ' }), ValidationError)
    assert.throws(() => valider({ full_name: 'x'.repeat(101) }), ValidationError)
  })

  test('la langue tient dans la contrainte CHECK', () => {
    assert.deepEqual(valider({ language: 'en' }), { language: 'en' })
    assert.throws(() => valider({ language: 'es' }), ValidationError)
  })

  test('le role tient dans les cinq roles connus', () => {
    assert.deepEqual(valider({ role: 'manager' }), { role: 'manager' })
    assert.throws(() => valider({ role: 'superadmin' }), ValidationError)
  })

  test('une surcharge de permission doit etre booleenne', () => {
    assert.throws(() => valider({ perm_admin: 'oui' }), ValidationError)
    assert.deepEqual(valider({ perm_admin: true }), { perm_admin: true })
  })
})

describe('WITH CHECK : quels champs ont le droit de changer', () => {
  test('un cpm change SA LANGUE sur son profil', async () => {
    const repo = fakeRepo({ row: profilCpm })
    const r = await updateUser({ repo, id: 'u-cpm', patch: { language: 'en' }, user: cpm, now: HORLOGE })
    assert.equal(r.user.language, 'en')
    assert.equal(repo.trouver('update')[2].updated_at, HORLOGE())
  })

  test('et son indicateur de changement de mot de passe', async () => {
    const repo = fakeRepo({ row: profilCpm })
    await updateUser({ repo, id: 'u-cpm', patch: { must_change_password: false }, user: cpm, now: HORLOGE })
    assert.ok(repo.trouver('update'))
  })

  test('UN CPM NE SE NOMME PAS ADMINISTRATEUR', async () => {
    // Le cas que selfOrAdmin seul ne peut pas exprimer : la ligne est bien la
    // sienne (USING passe), mais le champ ne lui appartient pas.
    const repo = fakeRepo({ row: profilCpm })
    await assert.rejects(
      () => updateUser({ repo, id: 'u-cpm', patch: { role: 'admin' }, user: cpm, now: HORLOGE }),
      (e) => e instanceof ForbiddenError && e.status === 403)
    assert.equal(repo.noms().includes('update'), false)
  })

  test('ni ne s accorde une surcharge de permission', async () => {
    const repo = fakeRepo({ row: profilCpm })
    await assert.rejects(
      () => updateUser({ repo, id: 'u-cpm', patch: { perm_admin: true }, user: cpm, now: HORLOGE }),
      (e) => e instanceof ForbiddenError && /perm_admin/.test(e.message))
  })

  test('le message cite TOUS les champs refuses', async () => {
    const repo = fakeRepo({ row: profilCpm })
    await assert.rejects(
      () => updateUser({
        repo, id: 'u-cpm', user: cpm, now: HORLOGE,
        patch: { language: 'en', role: 'admin', full_name: 'Autre' },
      }),
      (e) => /full_name/.test(e.message) && /role/.test(e.message) && !/language/.test(e.message))
  })

  test('un administrateur change le role de quelqu un d autre', async () => {
    const repo = fakeRepo({ row: profilAutre })
    const r = await updateUser({ repo, id: 'u-autre', patch: { role: 'manager' }, user: admin, now: HORLOGE })
    assert.equal(r.user.role, 'manager')
  })

  test('UN ADMIN NE CHANGE PAS SON PROPRE ROLE', async () => {
    // Un admin unique qui se retrograde verrouille l administration pour tout
    // le monde. C est le garde-fou deja porte par canChangeRole.
    const repo = fakeRepo({ row: { ...profilCpm, id: 'u-admin', role: 'admin' } })
    await assert.rejects(
      () => updateUser({ repo, id: 'u-admin', patch: { role: 'viewer' }, user: admin, now: HORLOGE }),
      (e) => e instanceof ForbiddenError)
    assert.equal(repo.noms().includes('update'), false)
  })

  test('mais reecrire son role a l identique ne change rien, donc passe', async () => {
    const repo = fakeRepo({ row: { ...profilCpm, id: 'u-admin', role: 'admin' } })
    await updateUser({ repo, id: 'u-admin', patch: { role: 'admin' }, user: admin, now: HORLOGE })
    assert.ok(repo.trouver('update'))
  })

  test('UN ADMIN NE SE DESACTIVE PAS LUI-MEME', async () => {
    // Meme consequence que se retrograder : la porte se ferme de l interieur.
    const repo = fakeRepo({ row: { ...profilCpm, id: 'u-admin', role: 'admin' } })
    await assert.rejects(
      () => updateUser({ repo, id: 'u-admin', patch: { active: false }, user: admin, now: HORLOGE }),
      (e) => e instanceof ForbiddenError)
  })

  test('il desactive quelqu un d autre sans difficulte', async () => {
    const repo = fakeRepo({ row: profilAutre })
    const r = await updateUser({ repo, id: 'u-autre', patch: { active: false }, user: admin, now: HORLOGE })
    assert.equal(r.user.active, false)
  })
})

describe('modification', () => {
  test('compte absent : 404', async () => {
    const repo = fakeRepo({ row: null })
    await assert.rejects(
      () => updateUser({ repo, id: 'u-fantome', patch: { language: 'en' }, user: admin, now: HORLOGE }),
      (e) => e instanceof NotFoundError)
  })

  test('une ecriture qui ne touche aucune ligne est un 404', async () => {
    const repo = fakeRepo({ row: profilAutre, updated: null })
    await assert.rejects(
      () => updateUser({ repo, id: 'u-autre', patch: { full_name: 'Neuf' }, user: admin, now: HORLOGE }),
      (e) => e instanceof NotFoundError)
  })

  test('demande vide : aucune ecriture', async () => {
    const repo = fakeRepo({ row: profilCpm })
    const r = await updateUser({ repo, id: 'u-cpm', patch: {}, user: cpm, now: HORLOGE })
    assert.equal(repo.noms().includes('update'), false)
    assert.equal(r.user.id, 'u-cpm')
  })

  test('les champs immuables sont refuses et signales', async () => {
    const repo = fakeRepo({ row: profilAutre })
    const r = await updateUser({
      repo, id: 'u-autre', user: admin, now: HORLOGE,
      patch: { id: 'autre-id', created_at: 'hier', full_name: 'Neuf' },
    })
    const patch = repo.trouver('update')[2]
    assert.equal('id' in patch, false)
    assert.deepEqual(r.rejectedFields, ['id', 'created_at'])
  })
})

describe('suppression', () => {
  test('UN ADMIN NE SE SUPPRIME PAS LUI-MEME', async () => {
    // Repris de admin_remove_user : cannot_delete_self.
    const repo = fakeRepo()
    await assert.rejects(
      () => deleteUser({ repo, id: 'u-admin', user: admin, now: HORLOGE }),
      (e) => e instanceof ForbiddenError)
    assert.deepEqual(repo.noms(), [])
  })

  test('compte absent : 404', async () => {
    const repo = fakeRepo({ suppression: null })
    await assert.rejects(
      () => deleteUser({ repo, id: 'u-autre', user: admin, now: HORLOGE }),
      (e) => e instanceof NotFoundError)
  })

  test('un compte sans trace est reellement supprime', async () => {
    const repo = fakeRepo({ suppression: { outcome: 'deleted', row: { id: 'u-autre', full_name: 'Jean Roy' } } })
    const r = await deleteUser({ repo, id: 'u-autre', user: admin, now: HORLOGE })
    assert.equal(r.outcome, 'deleted')
    assert.equal(repo.noms().includes('update'), false)
  })

  test('UN COMPTE REFERENCE AILLEURS EST DESACTIVE, PAS EFFACE', async () => {
    // Cinq cles etrangeres pointent vers user_profiles sans ON DELETE :
    // l effacer emporterait la trace de ce qu il a fait.
    const repo = fakeRepo({ row: profilAutre, suppression: { outcome: 'referenced' } })
    const r = await deleteUser({ repo, id: 'u-autre', user: admin, now: HORLOGE })
    assert.equal(r.outcome, 'deactivated')
    const [, , patch] = repo.trouver('update')
    assert.equal(patch.active, false)
    assert.equal(patch.updated_at, HORLOGE())
  })

  test('si meme la desactivation ne touche rien : 404', async () => {
    const repo = fakeRepo({ suppression: { outcome: 'referenced' }, updated: null })
    await assert.rejects(
      () => deleteUser({ repo, id: 'u-autre', user: admin, now: HORLOGE }),
      (e) => e instanceof NotFoundError)
  })
})

describe('lecture par identifiant', () => {
  test('compte absent : 404', async () => {
    const repo = fakeRepo({ row: null })
    await assert.rejects(
      () => getUser({ repo, id: 'u-fantome', user: admin }),
      (e) => e instanceof NotFoundError)
  })

  test('la projection s applique aussi ici', async () => {
    const repo = fakeRepo({ row: profilAutre })
    const vu = await getUser({ repo, id: 'u-autre', user: cpm })
    assert.equal('email' in vu, false)
  })
})

describe('violation de cle etrangere, selon le moteur', () => {
  // `tryDeleteProfile` supprime si possible et DESACTIVE si le compte est
  // reference. Tout repose sur la reconnaissance de cette erreur : mal
  // reconnue, la suppression remonte une erreur SQL brute a l'ecran au lieu de
  // desactiver. Les deux moteurs ne nomment pas la meme chose, et c'est
  // exactement le genre d'ecart qu'un test de code attrape et qu'une lecture
  // laisse passer.

  test('PostgreSQL : le code 23503', () => {
    assert.equal(estViolationDeCleEtrangere({ code: '23503' }), true)
  })

  test('SQL Server : le numero 547, alors que `code` dit EREQUEST', () => {
    // Releve contre un vrai serveur : code = 'EREQUEST', number = 547.
    // Regarder le seul `code` laissait donc la violation s'echapper.
    assert.equal(estViolationDeCleEtrangere({ code: 'EREQUEST', number: 547 }), true)
  })

  test('une autre erreur du meme moteur n est PAS prise pour une violation', () => {
    // 2627 est une violation de cle PRIMAIRE : un doublon, pas une reference.
    // La confondre ferait desactiver un compte au lieu de dire ce qui cloche.
    assert.equal(estViolationDeCleEtrangere({ code: 'EREQUEST', number: 2627 }), false)
    assert.equal(estViolationDeCleEtrangere({ code: '23505' }), false)
  })

  test('ni une panne de reseau, ni rien du tout', () => {
    assert.equal(estViolationDeCleEtrangere({ code: 'ECONNREFUSED' }), false)
    assert.equal(estViolationDeCleEtrangere(null), false)
    assert.equal(estViolationDeCleEtrangere(undefined), false)
    assert.equal(estViolationDeCleEtrangere({}), false)
  })
})
