// La plomberie HTTP vers la couche API — pure, sans Vite ni Supabase.
//
// Tout ce qui dépend de l'environnement (l'adresse du serveur, le jeton de
// session) est INJECTÉ. C'est ce qui permet de tester ce fichier avec
// `node --test`, comme les modules du tableau de bord et des rapports, sans
// navigateur ni serveur.
//
// Jusqu'ici le navigateur parlait directement à Supabase : les erreurs
// arrivaient sous la forme d'un objet `{ error }` que chaque écran
// interprétait à sa façon. Ici il n'y a qu'une seule classe d'erreur, et elle
// porte le statut — ce qui compte, parce que la couche API s'est donné la
// peine de distinguer 400, 403, 404 et 409.

/** Une réponse qui n'est pas un succès. Porte le statut, pas seulement un texte. */
export class ApiError extends Error {
  constructor(message, { status = 0, details = null } = {}) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.details = details
  }

  /** Le serveur a refusé, par opposition à : il n'a pas répondu. */
  get isRefusal() {
    return this.status >= 400 && this.status < 500
  }
}

/**
 * Assemble l'adresse.
 *
 * La base peut finir par une barre ou non, le chemin commencer par une ou
 * non : les deux cas arrivent selon qui écrit la variable d'environnement, et
 * une double barre casse le routage d'Express.
 *
 * Les paramètres valant `undefined`, `null` ou la chaîne vide sont OMIS, pas
 * envoyés vides — `?fiscal_year=` serait lu comme une valeur et refusé par la
 * validation du serveur.
 */
export function buildUrl(base, chemin, params = {}) {
  const racine = String(base || '').replace(/\/+$/, '')
  const suite = String(chemin || '').replace(/^\/+/, '')
  let url = racine ? `${racine}/${suite}` : `/${suite}`

  const query = new URLSearchParams()
  for (const [cle, valeur] of Object.entries(params || {})) {
    if (valeur === undefined || valeur === null || valeur === '') continue
    query.append(cle, String(valeur))
  }
  const chaine = query.toString()
  if (chaine) url += (url.includes('?') ? '&' : '?') + chaine
  return url
}

/**
 * Transforme une réponse en erreur lisible.
 *
 * Le serveur répond `{ error: "..." }` ; un intermédiaire (nginx, un portail
 * d'authentification) peut répondre du HTML. On ne suppose donc jamais que le
 * corps est du JSON.
 */
async function erreurDepuis(response) {
  let details = null
  let message = `Erreur ${response.status}`
  try {
    const texte = await response.text()
    if (texte) {
      try {
        details = JSON.parse(texte)
        if (details && typeof details.error === 'string') message = details.error
      } catch {
        // Pas du JSON : on garde un extrait, qui vaut mieux que rien quand un
        // intermédiaire renvoie une page.
        details = { body: texte.slice(0, 300) }
      }
    }
  } catch {
    // Corps illisible : le statut suffit.
  }
  return new ApiError(message, { status: response.status, details })
}

/** 204, ou un corps vide : il n'y a rien à lire, et ce n'est pas une erreur. */
async function corpsDe(response) {
  if (response.status === 204) return null
  const texte = await response.text()
  if (!texte) return null
  try {
    return JSON.parse(texte)
  } catch {
    throw new ApiError('Réponse illisible du serveur', {
      status: response.status, details: { body: texte.slice(0, 300) },
    })
  }
}

/**
 * @param baseUrl    l'adresse du serveur (vide = même origine)
 * @param getToken   async () => jeton | null — le jeton de session
 * @param fetchImpl  injectable, pour les tests
 */
export function createHttpClient({ baseUrl = '', getToken = async () => null, fetchImpl } = {}) {
  const appeler = async (methode, chemin, { params, body, form } = {}) => {
    const url = buildUrl(baseUrl, chemin, params)
    const headers = {}

    const jeton = await getToken()
    if (jeton) headers.Authorization = `Bearer ${jeton}`

    let corps
    if (form) {
      // SURTOUT PAS de Content-Type ici : le navigateur doit poser lui-même
      // `multipart/form-data; boundary=…`. L'écrire à la main produit une
      // requête sans délimiteur, que le serveur rejette sans rien expliquer.
      corps = form
    } else if (body !== undefined) {
      headers['Content-Type'] = 'application/json'
      corps = JSON.stringify(body)
    }

    const faire = fetchImpl || (typeof fetch === 'function' ? fetch : null)
    if (!faire) throw new ApiError('Aucune implémentation de fetch disponible')

    let response
    try {
      response = await faire(url, { method: methode, headers, body: corps })
    } catch (e) {
      // Serveur injoignable, DNS mort, CORS refusé : le navigateur ne donne
      // qu'un « Failed to fetch ». Le dire autrement évite de croire à un bogue
      // de l'application.
      throw new ApiError(
        `Le serveur n'a pas répondu (${methode} ${url})`,
        { status: 0, details: { cause: String(e && e.message) } })
    }

    if (!response.ok) throw await erreurDepuis(response)
    return corpsDe(response)
  }

  return {
    get: (chemin, params) => appeler('GET', chemin, { params }),
    post: (chemin, body, params) => appeler('POST', chemin, { body, params }),
    postForm: (chemin, form, params) => appeler('POST', chemin, { form, params }),
    putForm: (chemin, form, params) => appeler('PUT', chemin, { form, params }),
    patch: (chemin, body, params) => appeler('PATCH', chemin, { body, params }),
    put: (chemin, body, params) => appeler('PUT', chemin, { body, params }),
    del: (chemin, params) => appeler('DELETE', chemin, { params }),
  }
}

/**
 * Quels écrans passent par la couche API.
 *
 * Opt-in EXPLICITE, et surtout pas « VITE_API_URL est défini » : cette
 * variable pointe aujourd'hui vers un déploiement Railway qui échoue à chaque
 * commit. S'en servir comme drapeau basculerait la production vers un serveur
 * mort.
 *
 * `VITE_API_AREAS` vaut une liste séparée par des virgules, ou `all`. Vide ou
 * absente : tout reste sur Supabase, donc rien ne change.
 */
export function parseAreas(valeur) {
  const brut = String(valeur || '').trim()
  if (!brut) return new Set()
  if (brut === 'all') return new Set(['all'])
  return new Set(brut.split(',').map(s => s.trim().toLowerCase()).filter(Boolean))
}

/**
 * Les zones que `all` ne couvre PAS.
 *
 * Toutes les autres ne demandent que la couche API : si elle repond, elles
 * marchent. Les PHOTOS, non — elles demandent que les fichiers soient
 * reellement sur le partage interne et que la VM le voie. Tant que ce n'est
 * pas fait, les lever ferait echouer chaque televersement, alors que l'ancien
 * chemin fonctionne.
 *
 * Les inclure dans `all` voudrait donc dire qu'un deploiement de routine,
 * fait pour tout autre chose, casse l'ajout de photos sans que personne l'ait
 * demande. D'ou le fait qu'il faille les NOMMER : `VITE_API_AREAS=all,photos`.
 */
export const ZONES_EXPLICITES = new Set(['photos'])

export function areaUsesApi(areas, nom) {
  const zone = String(nom || '').toLowerCase()
  if (areas.has(zone)) return true
  return areas.has('all') && !ZONES_EXPLICITES.has(zone)
}
