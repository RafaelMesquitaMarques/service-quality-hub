// Tests du service des photos — ni base, ni disque : le dépôt et le stockage
// sont des doubles.
//
// Ce qui se joue ici est l'ORDRE des deux moitiés, parce qu'aucune transaction
// SQL ne couvre un système de fichiers. La règle est toujours la même :
// préférer un fichier orphelin, qui ne coûte que de l'espace, à une ligne qui
// pointe vers rien, qui casse un écran.

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import service from '../service.js'
import errors from '../../errors.js'

const { listPhotos, getPhoto, attachPhoto, replacePhotoContent, deletePhoto, urlPour } = service
const { NotFoundError, ValidationError } = errors

const user = { id: 'u-cpm', role: 'cpm' }
const OCC = 'occ-1'

const photo = {
  id: 'ph-1', ticket_id: OCC, line_id: null, path: 'tickets/occ-1/1.jpg',
  name: 'porte.jpg', mime_type: 'image/jpeg', size_bytes: 1000, media_type: 'image',
}

function fakeRepo({ row = photo, existe = true, inserted, updated, removed, liste = [photo] } = {}) {
  const calls = []
  return {
    calls,
    noms: () => calls.map(c => c[0]),
    trouver: (n) => calls.find(c => c[0] === n),
    async occurrenceExists(id) { calls.push(['occurrenceExists', id]); return existe },
    async findByOccurrence(id, o) { calls.push(['findByOccurrence', id, o]); return liste },
    async findById(id) { calls.push(['findById', id]); return row },
    async insert(r) {
      calls.push(['insert', r])
      if (inserted instanceof Error) throw inserted
      return inserted === undefined ? { id: 'ph-neuve', ...r } : inserted
    },
    async update(id, p) {
      calls.push(['update', id, p])
      return updated === undefined ? { ...row, id, ...p } : updated
    },
    async remove(id) {
      calls.push(['remove', id])
      return removed === undefined ? row : removed
    },
  }
}

function fakeStorage({ writeFails = false } = {}) {
  const calls = []
  return {
    calls,
    noms: () => calls.map(c => c[0]),
    trouver: (n) => calls.find(c => c[0] === n),
    async write(chemin) {
      calls.push(['write', chemin])
      if (writeFails) throw new Error('partage injoignable')
      return chemin
    },
    async remove(chemin) { calls.push(['remove', chemin]); return true },
  }
}

const fichier = { originalname: 'porte.jpg', mimetype: 'image/jpeg', size: 1000, buffer: Buffer.from('x') }

// ─────────────────────────────────────────────────────────────────────────────

describe('adresse de lecture', () => {
  test('elle est RELATIVE, et passe par l application', () => {
    // Les 1 546 lignes existantes portent une URL absolue vers supabase.co :
    // c est ce qui oblige a toutes les reecrire a la migration. Une adresse
    // relative survit a un changement de machine, de domaine et de port.
    const u = urlPour(OCC, 'ph-1')
    assert.equal(u, '/api/occurrences/occ-1/photos/ph-1/content')
    assert.equal(u.startsWith('http'), false)
  })
})

describe('ajout', () => {
  test('occurrence inconnue : 404, et rien n est ecrit', async () => {
    const repo = fakeRepo({ existe: false })
    const st = fakeStorage()
    await assert.rejects(
      () => attachPhoto({ repo, storage: st, occurrenceId: 'occ-x', file: fichier, user }),
      (e) => e instanceof NotFoundError)
    assert.deepEqual(st.noms(), [])
  })

  test('un type refuse n atteint jamais le disque', async () => {
    // Le PDF servait d'exemple ici, jusqu'a ce qu'il devienne acceptable — la
    // production en porte 40. Le SVG prend sa place : il passait l'ancienne
    // regle `^(image|video)/` et s'executait sur l'origine de l'application.
    const repo = fakeRepo()
    const st = fakeStorage()
    await assert.rejects(
      () => attachPhoto({
        repo, storage: st, occurrenceId: OCC, user,
        file: { originalname: 'x.svg', mimetype: 'image/svg+xml', size: 10, buffer: Buffer.from('x') },
      }),
      ValidationError)
    assert.deepEqual(st.noms(), [])
  })

  test('un PDF est accepte, et range en `file`', async () => {
    // 40 PDF, 8 xlsx, 2 courriels, 2 zip, 1 docx, 1 odt en production : des
    // devis signes et des courriels de fournisseur. Les refuser au moment de
    // la bascule retirerait une possibilite utilisee 55 fois.
    const repo = fakeRepo()
    const st = fakeStorage()
    await attachPhoto({
      repo, storage: st, occurrenceId: OCC, user, now: () => 7,
      file: { originalname: 'devis.pdf', mimetype: 'application/pdf', size: 10, buffer: Buffer.from('x') },
    })
    // Ce qui a ete ECRIT, pas ce que le faux depot renvoie : son `update`
    // repart de la ligne temoin, donc la valeur de retour ne dit rien d'ici.
    const ecrit = repo.trouver('insert')[1]
    assert.equal(ecrit.media_type, 'file')
    assert.equal(ecrit.mime_type, 'application/pdf')
    assert.deepEqual(st.noms(), ['write'])
  })

  test('LE FICHIER D ABORD, LA LIGNE ENSUITE', async () => {
    const repo = fakeRepo()
    const st = fakeStorage()
    await attachPhoto({ repo, storage: st, occurrenceId: OCC, file: fichier, user, now: () => 7 })
    assert.equal(st.noms()[0], 'write')
    assert.equal(repo.noms()[1], 'insert')   // apres occurrenceExists
  })

  test('le chemin est fabrique cote serveur, le nom d origine est garde a part', async () => {
    const repo = fakeRepo()
    const st = fakeStorage()
    await attachPhoto({
      repo, storage: st, occurrenceId: OCC, user, now: () => 7,
      file: { ...fichier, originalname: '../../evil.jpg' },
    })
    assert.equal(st.trouver('write')[1], 'tickets/occ-1/7.jpg')
    assert.equal(repo.trouver('insert')[1].name, '../../evil.jpg')
    assert.equal(repo.trouver('insert')[1].path, 'tickets/occ-1/7.jpg')
  })

  test('l adresse de lecture est posee apres l insertion, avec l identifiant', async () => {
    const repo = fakeRepo()
    const st = fakeStorage()
    const r = await attachPhoto({ repo, storage: st, occurrenceId: OCC, file: fichier, user, now: () => 7 })
    const [, id, patch] = repo.trouver('update')
    assert.equal(id, 'ph-neuve')
    assert.equal(patch.url, '/api/occurrences/occ-1/photos/ph-neuve/content')
    assert.equal(r.photo.url, patch.url)
  })

  test('SI LA LIGNE ECHOUE, LE FICHIER EST EFFACE', async () => {
    // Au pire il reste un orphelin, qui ne coute que de l espace.
    const repo = fakeRepo({ inserted: new Error('base indisponible') })
    const st = fakeStorage()
    await assert.rejects(
      () => attachPhoto({ repo, storage: st, occurrenceId: OCC, file: fichier, user, now: () => 7 }),
      /base indisponible/)
    assert.deepEqual(st.trouver('remove'), ['remove', 'tickets/occ-1/7.jpg'])
  })

  test('si le partage est injoignable, aucune ligne n est creee', async () => {
    const repo = fakeRepo()
    const st = fakeStorage({ writeFails: true })
    await assert.rejects(
      () => attachPhoto({ repo, storage: st, occurrenceId: OCC, file: fichier, user }),
      /partage injoignable/)
    assert.equal(repo.noms().includes('insert'), false)
  })

  test('une video est reconnue comme telle', async () => {
    const repo = fakeRepo()
    const st = fakeStorage()
    await attachPhoto({
      repo, storage: st, occurrenceId: OCC, user, now: () => 7,
      file: { originalname: 'clip.mp4', mimetype: 'video/mp4', size: 2000, buffer: Buffer.from('x') },
    })
    assert.equal(repo.trouver('insert')[1].media_type, 'video')
  })

  test('l auteur vient de la session', async () => {
    const repo = fakeRepo()
    await attachPhoto({
      repo, storage: fakeStorage(), occurrenceId: OCC, user, now: () => 7,
      file: { ...fichier, uploaded_by: 'u-usurpateur' },
    })
    assert.equal(repo.trouver('insert')[1].uploaded_by, 'u-cpm')
  })
})

describe('lecture', () => {
  test('une photo d une AUTRE occurrence est introuvable, pas interdite', async () => {
    // 404 et non 403 : un 403 revelerait qu elle existe.
    const repo = fakeRepo({ row: { ...photo, ticket_id: 'occ-du-voisin' } })
    await assert.rejects(
      () => getPhoto({ repo, occurrenceId: OCC, photoId: 'ph-1' }),
      (e) => e instanceof NotFoundError)
  })

  test('photo absente : 404', async () => {
    const repo = fakeRepo({ row: null })
    await assert.rejects(
      () => getPhoto({ repo, occurrenceId: OCC, photoId: 'ph-x' }),
      (e) => e instanceof NotFoundError)
  })

  test('la liste distingue les photos d une ligne de celles de l en-tete', async () => {
    const repo = fakeRepo()
    await listPhotos({ repo, occurrenceId: OCC, lineId: null })
    assert.deepEqual(repo.trouver('findByOccurrence')[2], { lineId: null })

    const repo2 = fakeRepo()
    await listPhotos({ repo: repo2, occurrenceId: OCC })
    assert.deepEqual(repo2.trouver('findByOccurrence')[2], { lineId: undefined })
  })

  test('occurrence inconnue : 404', async () => {
    const repo = fakeRepo({ existe: false })
    await assert.rejects(
      () => listPhotos({ repo, occurrenceId: 'occ-x' }),
      (e) => e instanceof NotFoundError)
  })
})

describe('remplacement du contenu', () => {
  const neuf = { originalname: 'porte_annotee.jpg', mimetype: 'image/jpeg', size: 2048, buffer: Buffer.from('yy') }

  test('ecrit le fichier AVANT la ligne', async () => {
    const repo = fakeRepo()
    const storage = fakeStorage()
    await replacePhotoContent({ repo, storage, occurrenceId: OCC, photoId: 'ph-1', file: neuf })
    assert.deepEqual(storage.noms(), ['write'])
    assert.ok(repo.noms().includes('update'))
  })

  test('un NOUVEAU chemin, jamais celui d origine', async () => {
    // Ecraser en place detruirait l original avant de savoir si le nouveau
    // fichier s ecrit entierement.
    const repo = fakeRepo()
    const storage = fakeStorage()
    await replacePhotoContent({ repo, storage, occurrenceId: OCC, photoId: 'ph-1', file: neuf })
    const ecrit = storage.trouver('write')[1]
    assert.notEqual(ecrit, photo.path)
    const patch = repo.trouver('update')[2]
    assert.equal(patch.path, ecrit)
  })

  test('rend l ANCIEN chemin sans l effacer', async () => {
    const repo = fakeRepo()
    const storage = fakeStorage()
    const r = await replacePhotoContent({ repo, storage, occurrenceId: OCC, photoId: 'ph-1', file: neuf })
    assert.equal(r.ancienChemin, photo.path)
    // C est a l appelant d effacer, apres le commit.
    assert.deepEqual(storage.noms(), ['write'])
  })

  test('la ligne garde son identifiant et son rattachement', async () => {
    const avecLigne = { ...photo, line_id: 'l-9' }
    const repo = fakeRepo({ row: avecLigne })
    const storage = fakeStorage()
    const r = await replacePhotoContent({ repo, storage, occurrenceId: OCC, photoId: 'ph-1', file: neuf })
    assert.equal(r.photo.id, 'ph-1')
    assert.equal(r.photo.line_id, 'l-9')
    // Le chemin porte la ligne, comme a l ajout.
    assert.match(storage.trouver('write')[1], /l-9/)
  })

  test('le type et la taille suivent le NOUVEAU fichier', async () => {
    const repo = fakeRepo()
    await replacePhotoContent({
      repo, storage: fakeStorage(), occurrenceId: OCC, photoId: 'ph-1',
      file: { ...neuf, mimetype: 'image/png', size: 77 },
    })
    const patch = repo.trouver('update')[2]
    assert.equal(patch.mime_type, 'image/png')
    assert.equal(patch.size_bytes, 77)
    assert.equal(patch.media_type, 'image')
  })

  test('l adresse est recalculee — une ligne encore sur le seau PASSE au partage', async () => {
    const surLeSeau = { ...photo, url: 'https://projet.supabase.co/storage/v1/object/public/ticket-photos/x.jpg' }
    const repo = fakeRepo({ row: surLeSeau })
    await replacePhotoContent({
      repo, storage: fakeStorage(), occurrenceId: OCC, photoId: 'ph-1', file: neuf,
    })
    assert.equal(repo.trouver('update')[2].url, urlPour(OCC, 'ph-1'))
  })

  test('photo d une AUTRE occurrence : 404, et rien n est ecrit', async () => {
    const repo = fakeRepo({ row: { ...photo, ticket_id: 'occ-2' } })
    const storage = fakeStorage()
    await assert.rejects(
      () => replacePhotoContent({ repo, storage, occurrenceId: OCC, photoId: 'ph-1', file: neuf }),
      NotFoundError)
    assert.deepEqual(storage.noms(), [])
  })

  test('photo inexistante : 404', async () => {
    await assert.rejects(
      () => replacePhotoContent({
        repo: fakeRepo({ row: null }), storage: fakeStorage(),
        occurrenceId: OCC, photoId: 'ph-1', file: neuf,
      }),
      NotFoundError)
  })

  test('fichier refuse : rien n est ecrit', async () => {
    const storage = fakeStorage()
    await assert.rejects(
      () => replacePhotoContent({
        repo: fakeRepo(), storage, occurrenceId: OCC, photoId: 'ph-1',
        file: { ...neuf, mimetype: 'application/x-msdownload' },
      }),
      ValidationError)
    assert.deepEqual(storage.noms(), [])
  })

  test('si la ligne echoue, le fichier neuf est EFFACE', async () => {
    // Sinon il resterait un orphelin a chaque echec, et la ligne pointerait
    // toujours vers l ancien — ce qui est le bon etat, mais pas une raison de
    // laisser trainer.
    const repo = fakeRepo({ updated: null })
    const storage = fakeStorage()
    await assert.rejects(
      () => replacePhotoContent({ repo, storage, occurrenceId: OCC, photoId: 'ph-1', file: neuf }),
      NotFoundError)
    assert.deepEqual(storage.noms(), ['write', 'remove'])
    assert.equal(storage.calls[1][1], storage.calls[0][1])
  })

  test('partage injoignable : la ligne n est pas touchee', async () => {
    const repo = fakeRepo()
    await assert.rejects(() => replacePhotoContent({
      repo, storage: fakeStorage({ writeFails: true }),
      occurrenceId: OCC, photoId: 'ph-1', file: neuf,
    }))
    assert.equal(repo.noms().includes('update'), false)
  })
})

describe('suppression', () => {
  test('LA LIGNE MAINTENANT, LE FICHIER PLUS TARD', async () => {
    // Le service ne touche PAS au stockage : il rend le chemin, et c est
    // l appelant qui efface une fois la transaction validee.
    const repo = fakeRepo()
    const r = await deletePhoto({ repo, occurrenceId: OCC, photoId: 'ph-1' })
    assert.equal(r.storagePath, 'tickets/occ-1/1.jpg')
    assert.equal(r.photo.id, 'ph-1')
  })

  test('photo d une autre occurrence : 404, rien n est supprime', async () => {
    const repo = fakeRepo({ row: { ...photo, ticket_id: 'occ-du-voisin' } })
    await assert.rejects(
      () => deletePhoto({ repo, occurrenceId: OCC, photoId: 'ph-1' }),
      (e) => e instanceof NotFoundError)
    assert.equal(repo.noms().includes('remove'), false)
  })

  test('une suppression qui ne touche aucune ligne est un 404', async () => {
    const repo = fakeRepo({ removed: null })
    await assert.rejects(
      () => deletePhoto({ repo, occurrenceId: OCC, photoId: 'ph-1' }),
      (e) => e instanceof NotFoundError)
  })

  test('une ligne sans chemin ne rend aucun chemin a effacer', async () => {
    // Sept lignes pointent vers des fichiers absents du seau (releve du
    // 2026-11-18) : la suppression doit marcher quand meme.
    const sansChemin = { ...photo, path: null }
    const repo = fakeRepo({ row: sansChemin, removed: sansChemin })
    const r = await deletePhoto({ repo, occurrenceId: OCC, photoId: 'ph-1' })
    assert.equal(r.storagePath, null)
  })
})
