// Le tri image / vidéo / pièce jointe d'une ligne de `ticket_photos`.
//
// Ce qui est éprouvé ici, c'est la COEXISTENCE de deux formes d'URL pendant la
// bascule des photos : l'ancienne, absolue vers le seau public et terminée par
// une extension, et la nouvelle, relative vers l'API et sans extension du tout.
// Le tri se faisait sur l'extension ; une photo servie par l'API serait donc
// devenue une pièce jointe générique, sans erreur nulle part.

import test from 'node:test'
import assert from 'node:assert/strict'

import { isVideoMedia, isImageMedia, isVideoUrl, isVideoFile, isHeic } from '../media.js'

const PAR_API = '/api/occurrences/11111111-1111-1111-1111-111111111111' +
  '/photos/22222222-2222-2222-2222-222222222222/content'
const PAR_SEAU = 'https://projet.supabase.co/storage/v1/object/public/ticket-photos/tickets/x/1763.jpg'

const piece = (p) => !isVideoMedia(p) && !isImageMedia(p)

test('tri des medias', async (t) => {
  await t.test('URL de l\'API : c\'est `mime_type` qui tranche', async (t) => {
    await t.test('une image', () => {
      const p = { mime_type: 'image/jpeg', url: PAR_API }
      assert.equal(isImageMedia(p), true)
      assert.equal(isVideoMedia(p), false)
    })

    await t.test('une vidéo', () => {
      const p = { mime_type: 'video/mp4', url: PAR_API }
      assert.equal(isVideoMedia(p), true)
      assert.equal(isImageMedia(p), false)
    })

    await t.test('un document reste une pièce jointe', () => {
      assert.equal(piece({ mime_type: 'application/pdf', url: PAR_API }), true)
    })

    await t.test('`media_type: file` suffit, même sans mime_type', () => {
      // La troisième famille, posée à l'enregistrement par `categorieMedia`.
      // Les 55 pièces jointes de la production portent « image » parce que le
      // code d'avant ne connaissait que deux familles ; la migration des
      // photos les remet à « file » dans la même passe que `mime_type`.
      assert.equal(piece({ media_type: 'file', url: PAR_API }), true)
      assert.equal(piece({ media_type: 'file', url: PAR_SEAU }), true)
    })

    await t.test('`media_type: image` ne force PAS une image', () => {
      // C'est ce qui rend les 55 lignes mal étiquetées inoffensives : le tri
      // lit `mime_type` puis l'extension, jamais `media_type` pour décider
      // « image ». Un PDF étiqueté « image » reste une pièce jointe.
      assert.equal(piece({ media_type: 'image', mime_type: 'application/pdf', url: PAR_API }), true)
      assert.equal(piece({ media_type: 'image', url: PAR_SEAU.replace('.jpg', '.pdf') }), true)
    })

    await t.test('SANS mime_type, une URL d\'API ne peut pas être devinée', () => {
      // Le cas qui justifie la migration : elle REMPLIT `mime_type`. Tant
      // qu'il est NULL, une adresse sans extension ne dit rien, et la photo
      // s'affiche en pièce jointe. C'est le comportement attendu, pas un
      // défaut — mais c'est pourquoi la réécriture des URL et le remplissage
      // de `mime_type` doivent aller ensemble.
      assert.equal(piece({ url: PAR_API }), true)
    })
  })

  await t.test('URL du seau public : l\'extension sert de repli', async (t) => {
    await t.test('une image', () => {
      assert.equal(isImageMedia({ url: PAR_SEAU }), true)
    })

    await t.test('une vidéo', () => {
      assert.equal(isVideoMedia({ url: PAR_SEAU.replace('.jpg', '.mp4') }), true)
    })

    await t.test('un document', () => {
      assert.equal(piece({ url: PAR_SEAU.replace('.jpg', '.pdf') }), true)
    })

    await t.test('une extension en majuscules compte quand même', () => {
      assert.equal(isImageMedia({ url: PAR_SEAU.replace('.jpg', '.PNG') }), true)
    })

    await t.test('un paramètre de requête ne masque pas l\'extension', () => {
      assert.equal(isImageMedia({ url: PAR_SEAU + '?width=200' }), true)
      assert.equal(isVideoMedia({ url: PAR_SEAU.replace('.jpg', '.mov') + '?t=1' }), true)
    })
  })

  await t.test('`media_type` l\'emporte sur tout le reste', () => {
    // Posé à l'enregistrement, il est plus sûr que ce qu'on déduit d'une URL.
    assert.equal(isVideoMedia({ media_type: 'video', url: PAR_API }), true)
    assert.equal(isVideoMedia({ media_type: 'video', url: PAR_SEAU }), true)
    assert.equal(isImageMedia({ media_type: 'video', url: PAR_SEAU }), false)
  })

  await t.test('`mime_type` passe avant l\'extension quand les deux se contredisent', () => {
    // Une vidéo normalisée garde parfois le nom du fichier d'origine.
    assert.equal(isVideoMedia({ mime_type: 'video/mp4', url: PAR_SEAU }), true)
    assert.equal(isImageMedia({ mime_type: 'video/mp4', url: PAR_SEAU }), false)
  })

  await t.test('rien, null, ou sans URL : aucune catégorie, et aucune exception', () => {
    for (const p of [null, undefined, {}, { url: null }, { url: '' }]) {
      assert.equal(isVideoMedia(p), false)
      assert.equal(isImageMedia(p), false)
    }
  })

  await t.test('les trois catégories sont EXCLUSIVES', () => {
    // L'écran range chaque photo dans exactement une liste. Deux prédicats
    // vrais à la fois afficheraient la même photo deux fois.
    const echantillons = [
      { mime_type: 'image/png', url: PAR_API },
      { mime_type: 'video/webm', url: PAR_API },
      { mime_type: 'application/pdf', url: PAR_API },
      { url: PAR_SEAU },
      { url: PAR_SEAU.replace('.jpg', '.mp4') },
      { url: PAR_SEAU.replace('.jpg', '.xlsx') },
      { media_type: 'video', url: PAR_API },
    ]
    for (const p of echantillons) {
      const n = [isImageMedia(p), isVideoMedia(p), piece(p)].filter(Boolean).length
      assert.equal(n, 1, `${JSON.stringify(p)} tombe dans ${n} catégorie(s)`)
    }
  })
})

test('les prédicats de fichier, inchangés', async (t) => {
  await t.test('isVideoFile regarde le type puis le nom', () => {
    assert.equal(isVideoFile({ type: 'video/quicktime', name: 'x' }), true)
    assert.equal(isVideoFile({ type: '', name: 'clip.MOV' }), true)
    assert.equal(isVideoFile({ type: 'image/jpeg', name: 'p.jpg' }), false)
  })

  await t.test('isHeic reconnaît les deux formes', () => {
    assert.equal(isHeic({ type: 'image/heic', name: '' }), true)
    assert.equal(isHeic({ type: '', name: 'IMG_1.HEIF' }), true)
    assert.equal(isHeic({ type: 'image/jpeg', name: 'p.jpg' }), false)
  })

  await t.test('isVideoUrl ignore la chaîne de requête', () => {
    assert.equal(isVideoUrl('a/b.mp4?token=1'), true)
    assert.equal(isVideoUrl('a/b.jpg'), false)
    assert.equal(isVideoUrl(''), false)
  })
})
