// Tests du stockage des photos.
//
// Le confinement des chemins est le point dur de toute la tranche, et c'est
// l'essentiel de ce fichier. `ticket_photos.path` vient de la base, mais il a
// été fabriqué à partir d'un nom de fichier fourni par l'utilisateur. Un
// chemin qui remonte, un chemin absolu, un nom qui se fait passer pour un
// chemin UNC : s'ils passent, une « lecture de photo » sert n'importe quel
// fichier du serveur, et une suppression efface n'importe quoi.
//
// `resoudre` ne touche pas au disque : c'est du calcul de chemin, donc tout
// se teste sans partage de fichiers.

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import os from 'node:os'
import storage from '../storage.js'
import errors from '../../errors.js'

const { resoudre, cheminPour, validerFichier, racine, StorageError, TAILLE_MAX,
        categorieMedia } = storage
const { ValidationError } = errors

const RACINE = path.join(os.tmpdir(), 'checkmate-test', 'dev')
const ENV = { PHOTO_STORAGE_ROOT: RACINE }

describe('racine du stockage', () => {
  test('elle vient de l environnement', () => {
    assert.equal(racine(ENV), path.resolve(RACINE))
  })

  test('son absence leve, et le message dit quoi poser', () => {
    assert.throws(() => racine({}), (e) =>
      e instanceof StorageError && /PHOTO_STORAGE_ROOT/.test(e.message))
    assert.throws(() => racine({ PHOTO_STORAGE_ROOT: '   ' }), StorageError)
  })
})

describe('confinement des chemins', () => {
  test('un chemin ordinaire reste sous la racine', () => {
    const r = resoudre('tickets/occ-1/1764000000000.jpg', ENV)
    assert.ok(r.startsWith(path.resolve(RACINE) + path.sep), r)
  })

  test('REMONTER EST REFUSE, sous toutes ses formes', () => {
    for (const mauvais of [
      '../secret.txt',
      '../../etc/passwd',
      'tickets/../../secret.txt',
      'tickets/occ-1/../../../secret.txt',
      '..\\..\\secret.txt',          // separateurs Windows
      'tickets/./../../secret.txt',
    ]) {
      assert.throws(() => resoudre(mauvais, ENV), ValidationError, mauvais)
    }
  })

  test('un chemin ABSOLU est refuse', () => {
    for (const mauvais of ['/etc/passwd', 'C:\\Windows\\win.ini', 'c:/windows/win.ini']) {
      assert.throws(() => resoudre(mauvais, ENV), ValidationError, mauvais)
    }
  })

  test('un chemin UNC est refuse', () => {
    // Normalise, il commence par « / » : c est un chemin absolu.
    assert.throws(() => resoudre('\\\\autre-serveur\\partage\\x.jpg', ENV), ValidationError)
  })

  test('un dossier VOISIN de meme prefixe ne passe pas', () => {
    // Le piege que le separateur attrape : sans lui, « checkmate-autre »
    // passerait le test pour une racine « checkmate ».
    assert.throws(() => resoudre('../dev-autre/x.jpg', ENV), ValidationError)
  })

  test('un chemin vide ou qui designe la racine est refuse', () => {
    for (const mauvais of ['', '   ', '.', './', 'tickets/..']) {
      assert.throws(() => resoudre(mauvais, ENV), ValidationError, JSON.stringify(mauvais))
    }
  })

  test('ce qui n est pas une chaine est refuse', () => {
    for (const mauvais of [null, undefined, 42, {}, []]) {
      assert.throws(() => resoudre(mauvais, ENV), ValidationError, JSON.stringify(mauvais))
    }
  })
})

describe('fabrication du chemin', () => {
  test('la forme reprend celle du seau, pour que la migration soit une copie', () => {
    const c = cheminPour({ occurrenceId: 'occ-1', filename: 'photo.JPG', now: () => 1764000000000 })
    assert.equal(c, 'tickets/occ-1/1764000000000.jpg')
  })

  test('une ligne ajoute son suffixe', () => {
    const c = cheminPour({ occurrenceId: 'occ-1', lineId: 'l-9', filename: 'a.png', now: () => 1 })
    assert.equal(c, 'tickets/occ-1/1_linel-9.png')
  })

  test('SEULE l extension survit du nom fourni', () => {
    // Le nom d origine ne doit jamais fabriquer le chemin : il est garde a
    // part, dans la colonne `name`.
    const c = cheminPour({
      occurrenceId: 'occ-1', filename: '../../evil/x.jpg', now: () => 1,
    })
    assert.equal(c, 'tickets/occ-1/1.jpg')
    // Et le chemin produit reste confinable.
    assert.doesNotThrow(() => resoudre(c, ENV))
  })

  test('une extension absente ou fantaisiste retombe sur jpg', () => {
    // Sans point, il n y a pas d extension : « README » ne doit pas finir en
    // « .readme ».
    assert.ok(cheminPour({ occurrenceId: 'o', filename: 'sansextension', now: () => 1 }).endsWith('.jpg'))
    assert.ok(cheminPour({ occurrenceId: 'o', filename: 'README', now: () => 1 }).endsWith('.jpg'))
    assert.ok(cheminPour({ occurrenceId: 'o', filename: '', now: () => 1 }).endsWith('.jpg'))
    assert.ok(cheminPour({ occurrenceId: 'o', filename: 'x.', now: () => 1 }).endsWith('.jpg'))
    assert.ok(cheminPour({ occurrenceId: 'o', filename: 'x.../..', now: () => 1 }).endsWith('.jpg'))
  })

  test('une extension demesuree est tronquee', () => {
    const c = cheminPour({ occurrenceId: 'o', filename: 'x.' + 'a'.repeat(50), now: () => 1 })
    assert.equal(c, 'tickets/o/1.' + 'a'.repeat(8))
  })
})

describe('validation du fichier', () => {
  test('images et videos passent', () => {
    assert.doesNotThrow(() => validerFichier({ mimetype: 'image/jpeg', size: 1000 }))
    assert.doesNotThrow(() => validerFichier({ mimetype: 'video/mp4', size: 1000 }))
  })

  test('les pieces jointes que la production porte deja passent', () => {
    // 40 PDF, 8 xlsx, 2 courriels Outlook, 2 zip, 1 docx, 1 odt : des devis
    // signes et des courriels de fournisseur, deposes du temps ou le
    // navigateur ecrivait dans le seau sans passer par ici. Les refuser
    // RETIRERAIT une possibilite utilisee 55 fois, au moment meme ou la zone
    // photos bascule.
    for (const type of [
      'application/pdf',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/vnd.oasis.opendocument.text',
      'application/vnd.ms-outlook',
      'application/zip',
    ]) {
      assert.doesNotThrow(() => validerFichier({ mimetype: type, size: 10 }), String(type))
    }
  })

  test('le SVG est refuse, lui qui passait avant', () => {
    // `image/svg+xml` satisfaisait `^(image|video)/`. Un SVG porte du script,
    // et la route de contenu le rendait `inline` — donc sur l'ORIGINE de
    // l'application, la ou le jeton de session vit dans `localStorage`.
    assert.throws(() => validerFichier({ mimetype: 'image/svg+xml', size: 10 }), ValidationError)
  })

  test('un parametre de charset ne fait pas rater le type', () => {
    assert.doesNotThrow(() => validerFichier({ mimetype: 'text/csv; charset=utf-8', size: 10 }))
    assert.doesNotThrow(() => validerFichier({ mimetype: 'IMAGE/JPEG', size: 10 }))
  })

  test('le reste est refuse', () => {
    for (const type of ['text/html', 'application/x-msdownload',
                        'application/javascript', 'image/svg+xml', '', null]) {
      assert.throws(() => validerFichier({ mimetype: type, size: 10 }), ValidationError, String(type))
    }
  })

  test('un fichier vide est refuse', () => {
    assert.throws(() => validerFichier({ mimetype: 'image/png', size: 0 }), ValidationError)
  })

  test('la borne de taille est appliquee', () => {
    assert.doesNotThrow(() => validerFichier({ mimetype: 'image/png', size: TAILLE_MAX }))
    assert.throws(() => validerFichier({ mimetype: 'image/png', size: TAILLE_MAX + 1 }), ValidationError)
  })
})

describe('famille du media', () => {
  // Une seule definition pour deux questions : quelle valeur poser dans
  // `media_type`, et faut-il rendre le fichier `inline` ou le faire
  // telecharger.
  test('les trois familles', () => {
    assert.equal(categorieMedia('image/png'), 'image')
    assert.equal(categorieMedia('video/quicktime'), 'video')
    assert.equal(categorieMedia('application/pdf'), 'file')
  })

  test('un SVG ne compte pas comme image, et c est ce qui decide inline', () => {
    assert.equal(categorieMedia('image/svg+xml'), 'file')
  })

  test('sans type, l extension tranche — les 1 584 lignes d avant la migration', () => {
    // `mime_type` est NULL sur toutes : sans ce repli, chaque photo d'avant
    // se mettrait a se telecharger au lieu de s'afficher.
    assert.equal(categorieMedia(null, 'tickets/o/1790259664325_0_p7v.jpeg'), 'image')
    assert.equal(categorieMedia(null, 'tickets/o/1781792363042_line.MOV'), 'video')
    assert.equal(categorieMedia(null, 'tickets/o/devis.pdf'), 'file')
    assert.equal(categorieMedia(null, 'tickets/o/sans-extension'), 'file')
  })

  test('le chemin n est consulte QUE si le type manque', () => {
    // Un PDF nomme « .jpg » reste un PDF : le type connu l'emporte.
    assert.equal(categorieMedia('application/pdf', 'tickets/o/piege.jpg'), 'file')
  })

  test('un type inconnu vaut file, la famille qui ne s affiche pas', () => {
    assert.equal(categorieMedia('application/x-inconnu'), 'file')
  })
})
