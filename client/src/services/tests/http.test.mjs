// Tests de la plomberie HTTP vers la couche API.
//
// Pas de navigateur, pas de serveur : `fetch` est injecté. C'est tout
// l'intérêt d'avoir séparé la plomberie du câblage — ce fichier se teste comme
// `metrics.js` ou le moteur de rapports.

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildUrl, createHttpClient, ApiError, parseAreas, areaUsesApi, ZONES_EXPLICITES,
} from '../http.js'

/** Double de fetch : retient l'appel, rend ce qu'on lui dit. */
function fakeFetch({ status = 200, body = '{}', contentType = 'application/json', throws = null } = {}) {
  const appels = []
  const f = async (url, options) => {
    appels.push({ url, options })
    if (throws) throw throws
    return {
      ok: status >= 200 && status < 300,
      status,
      async text() { return body },
      headers: { get: () => contentType },
    }
  }
  f.appels = appels
  return f
}

describe('assemblage des adresses', () => {
  test('les barres en trop ne font pas de double barre', () => {
    assert.equal(buildUrl('http://x/', '/api/users'), 'http://x/api/users')
    assert.equal(buildUrl('http://x', 'api/users'), 'http://x/api/users')
    assert.equal(buildUrl('http://x/', 'api/users'), 'http://x/api/users')
  })

  test('une base vide donne un chemin relatif — meme origine', () => {
    assert.equal(buildUrl('', '/api/users'), '/api/users')
  })

  test('les parametres vides sont OMIS, pas envoyes vides', () => {
    // « ?fiscal_year= » serait lu comme une valeur, et refuse par la
    // validation du serveur.
    assert.equal(
      buildUrl('', '/api/dashboard', { fiscal_year: 2026, status: '', plant: null, x: undefined }),
      '/api/dashboard?fiscal_year=2026')
  })

  test('les valeurs sont encodees', () => {
    assert.equal(buildUrl('', '/api/occurrences', { search: 'porte rayée' }),
      '/api/occurrences?search=porte+ray%C3%A9e')
  })

  test('zero et false sont des valeurs, pas des absences', () => {
    assert.equal(buildUrl('', '/x', { a: 0, b: false }), '/x?a=0&b=false')
  })
})

describe('jeton de session', () => {
  test('il part en en-tete quand il existe', async () => {
    const f = fakeFetch({ body: '{"ok":true}' })
    const api = createHttpClient({ baseUrl: 'http://x', getToken: async () => 'jeton-abc', fetchImpl: f })
    await api.get('/api/users')
    assert.equal(f.appels[0].options.headers.Authorization, 'Bearer jeton-abc')
  })

  test('aucun en-tete sans jeton', async () => {
    const f = fakeFetch()
    const api = createHttpClient({ baseUrl: 'http://x', getToken: async () => null, fetchImpl: f })
    await api.get('/api/users')
    assert.equal('Authorization' in f.appels[0].options.headers, false)
  })
})

describe('corps de requete', () => {
  test('un corps JSON porte son Content-Type', async () => {
    const f = fakeFetch()
    const api = createHttpClient({ fetchImpl: f })
    await api.post('/api/brands', { name: 'Foliot' })
    assert.equal(f.appels[0].options.headers['Content-Type'], 'application/json')
    assert.equal(f.appels[0].options.body, '{"name":"Foliot"}')
  })

  test('UN ENVOI DE FICHIER NE PORTE PAS DE CONTENT-TYPE', async () => {
    // Le navigateur doit poser lui-meme « multipart/form-data; boundary=… ».
    // L ecrire a la main produit une requete sans delimiteur, que le serveur
    // rejette sans rien expliquer.
    const f = fakeFetch({ status: 201 })
    const api = createHttpClient({ fetchImpl: f })
    const form = { fausse: 'FormData' }
    await api.postForm('/api/occurrences/o-1/photos', form)
    assert.equal('Content-Type' in f.appels[0].options.headers, false)
    assert.equal(f.appels[0].options.body, form)
  })

  test('une requete sans corps n en envoie pas', async () => {
    const f = fakeFetch()
    const api = createHttpClient({ fetchImpl: f })
    await api.del('/api/brands/b-1')
    assert.equal(f.appels[0].options.body, undefined)
    assert.equal(f.appels[0].options.method, 'DELETE')
  })
})

describe('reponses', () => {
  test('le JSON est rendu tel quel', async () => {
    const api = createHttpClient({ fetchImpl: fakeFetch({ body: '{"entries":[1,2]}' }) })
    assert.deepEqual(await api.get('/x'), { entries: [1, 2] })
  })

  test('un 204 ou un corps vide donne null, pas une erreur', async () => {
    const a = createHttpClient({ fetchImpl: fakeFetch({ status: 204, body: '' }) })
    assert.equal(await a.del('/x'), null)
    const b = createHttpClient({ fetchImpl: fakeFetch({ status: 200, body: '' }) })
    assert.equal(await b.get('/x'), null)
  })

  test('un corps illisible leve plutot que de rendre n importe quoi', async () => {
    const api = createHttpClient({ fetchImpl: fakeFetch({ body: '<html>portail</html>' }) })
    await assert.rejects(() => api.get('/x'), (e) => e instanceof ApiError)
  })
})

describe('erreurs', () => {
  test('le message du serveur est repris, avec son statut', async () => {
    const api = createHttpClient({
      fetchImpl: fakeFetch({ status: 409, body: '{"error":"« Foliot » existe déjà"}' }),
    })
    await assert.rejects(() => api.post('/x', {}), (e) =>
      e instanceof ApiError && e.status === 409 && /existe déjà/.test(e.message) && e.isRefusal)
  })

  test('un 500 n est pas un refus', async () => {
    const api = createHttpClient({ fetchImpl: fakeFetch({ status: 500, body: '{"error":"boom"}' }) })
    await assert.rejects(() => api.get('/x'), (e) => e.status === 500 && e.isRefusal === false)
  })

  test('une reponse non JSON garde un extrait', async () => {
    const api = createHttpClient({ fetchImpl: fakeFetch({ status: 502, body: '<html>nginx</html>' }) })
    await assert.rejects(() => api.get('/x'), (e) =>
      e.status === 502 && /nginx/.test(e.details.body))
  })

  test('SERVEUR INJOIGNABLE : un message qui le dit, pas « Failed to fetch »', async () => {
    // Le cas qui nous attend : VITE_API_URL pointe vers un deploiement mort.
    const api = createHttpClient({
      baseUrl: 'http://neant',
      fetchImpl: fakeFetch({ throws: new TypeError('Failed to fetch') }),
    })
    await assert.rejects(() => api.get('/api/users'), (e) =>
      e instanceof ApiError && e.status === 0 &&
      /n'a pas répondu/.test(e.message) && /Failed to fetch/.test(e.details.cause))
  })
})

describe('envoi de fichier', () => {
  const corps = { marque: 'formdata' }   // tient lieu de FormData

  test('postForm et putForm ne posent PAS de Content-Type', async () => {
    // Le navigateur doit poser lui-meme `multipart/form-data; boundary=…`.
    // L'ecrire a la main produit une requete sans delimiteur, que le serveur
    // rejette sans rien expliquer.
    for (const verbe of ['postForm', 'putForm']) {
      const f = fakeFetch()
      const client = createHttpClient({ baseUrl: 'http://x', fetchImpl: f })
      await client[verbe]('/api/x', corps)
      const envoye = f.appels[0].options
      assert.equal(envoye.headers['Content-Type'], undefined, verbe)
      assert.deepEqual(envoye.body, corps, verbe)
    }
  })

  test('putForm envoie bien un PUT, a la bonne adresse', async () => {
    const f = fakeFetch()
    const client = createHttpClient({ baseUrl: 'http://x', fetchImpl: f })
    await client.putForm('/api/occurrences/a/photos/b/content', corps)
    assert.equal(f.appels[0].options.method, 'PUT')
    assert.equal(f.appels[0].url, 'http://x/api/occurrences/a/photos/b/content')
  })
})

describe('drapeau de bascule', () => {
  test('vide ou absent : rien ne bascule', () => {
    for (const valeur of ['', '   ', null, undefined]) {
      const a = parseAreas(valeur)
      assert.equal(areaUsesApi(a, 'registries'), false, JSON.stringify(valeur))
    }
  })

  test('une liste bascule ce qu elle nomme, et rien d autre', () => {
    const a = parseAreas('registries, meetings')
    assert.equal(areaUsesApi(a, 'registries'), true)
    assert.equal(areaUsesApi(a, 'meetings'), true)
    assert.equal(areaUsesApi(a, 'dashboard'), false)
  })

  test('la casse n a pas d importance', () => {
    assert.equal(areaUsesApi(parseAreas('Registries'), 'registries'), true)
    assert.equal(areaUsesApi(parseAreas('registries'), 'REGISTRIES'), true)
  })

  test('« all » bascule tout, SAUF les zones explicites', () => {
    const a = parseAreas('all')
    assert.equal(areaUsesApi(a, 'nimporte-quoi'), true)
    assert.equal(areaUsesApi(a, 'occurrences'), true)
    // Les photos demandent les fichiers sur le partage : un deploiement de
    // routine ne doit pas les allumer sans qu'on l'ait demande.
    assert.equal(areaUsesApi(a, 'photos'), false)
  })

  test('une zone explicite se leve en la NOMMANT', () => {
    assert.equal(areaUsesApi(parseAreas('all,photos'), 'photos'), true)
    assert.equal(areaUsesApi(parseAreas('photos'), 'photos'), true)
    assert.equal(areaUsesApi(parseAreas('PHOTOS'), 'photos'), true)
    // et nommer les photos seules ne leve rien d'autre
    assert.equal(areaUsesApi(parseAreas('photos'), 'occurrences'), false)
  })

  test('la liste des zones explicites est declaree, pas devinee', () => {
    assert.ok(ZONES_EXPLICITES instanceof Set)
    assert.ok(ZONES_EXPLICITES.has('photos'))
  })
})
