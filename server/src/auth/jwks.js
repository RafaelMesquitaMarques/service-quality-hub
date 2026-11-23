// Vérification des jetons de session contre les CLÉS PUBLIQUES du projet.
//
// POURQUOI CE MODULE EXISTE. L'API vérifiait les jetons avec `JWT_SECRET`,
// un secret PARTAGÉ (HS256). Supabase ne signe plus ainsi : les jetons
// arrivent en **ES256**, signés d'une clé privée que le projet garde, dont il
// publie la clé publique. Une vérification HS256 ne peut pas les lire — elle
// répondait 401 à CHAQUE requête réelle. Aucun test ne l'avait vu, parce que
// la suite fabriquait ses propres jetons HS256 : elle prouvait que l'API
// accepte ce qu'elle signe elle-même, jamais ce que Supabase signe.
//
// POURQUOI HS256 EST RETIRÉ, PAS GARDÉ EN PLUS. `server/.env` est suivi par
// git dans un dépôt PUBLIC. Tant que le secret partagé vérifie un jeton,
// quiconque lit le dépôt se forge un jeton d'administrateur. Accepter les deux
// algorithmes aurait donc laissé la porte grande ouverte derrière la
// correction — et la variante la plus connue de cette faille, la confusion
// d'algorithme, consiste précisément à présenter un jeton HS256 à un
// vérificateur qui attend une clé publique.
//
// La liste d'algorithmes est donc celle de la CLÉ, jamais celle de l'en-tête
// du jeton : c'est l'en-tête qui est contrôlé par l'appelant.

const crypto = require('crypto')
const jwt = require('jsonwebtoken')

// Un jeton dont le `kid` est inconnu fait relire le JWKS — une clé peut avoir
// tourné. Mais relire à chaque requête ferait d'un `kid` inventé un moyen de
// faire émettre autant de requêtes sortantes qu'on veut. D'où le plancher.
const PLANCHER_RELECTURE_MS = 60_000
const ALGOS_ASYMETRIQUES = new Set(['ES256', 'ES384', 'ES512', 'RS256', 'RS384', 'RS512', 'PS256'])

/** La base ne répond pas / le JWKS non plus : ce n'est PAS un refus d'authentification. */
class JwksIndisponibleError extends Error {
  constructor(message) {
    super(message)
    this.name = 'JwksIndisponibleError'
    this.status = 503
  }
}

function urlParDefaut(env = process.env) {
  if (env.AUTH_JWKS_URL) return env.AUTH_JWKS_URL
  const base = (env.SUPABASE_URL || '').replace(/\/+$/, '')
  return base ? `${base}/auth/v1/.well-known/jwks.json` : null
}

/**
 * `emetteurAttendu` : un jeton valide signé par un AUTRE projet Supabase
 * resterait une signature valide. L'émetteur est donc vérifié, pas supposé.
 */
function emetteurParDefaut(env = process.env) {
  if (env.AUTH_JWT_ISSUER) return env.AUTH_JWT_ISSUER
  const base = (env.SUPABASE_URL || '').replace(/\/+$/, '')
  return base ? `${base}/auth/v1` : null
}

/**
 * Fabrique un vérificateur. Tout est injectable pour que ce module — celui
 * qui décide si un jeton est authentique — se teste sans réseau.
 */
function creerVerificateurJwks({
  jwksUrl,
  emetteur,
  fetchImpl = globalThis.fetch,
  maintenant = () => Date.now(),
} = {}) {
  // L'adresse et l'emetteur sont resolus A LA PREMIERE VERIFICATION, pas au
  // `require`. Sinon l'ordre de chargement deciderait de la configuration :
  // `auth.js` construit ce verificateur en se chargeant, donc toute variable
  // posee apres — par un script de verification, par un test — serait ignoree
  // sans un mot. `emetteur: null` reste un choix explicite : pas de controle.
  let url = jwksUrl || null
  let iss = emetteur !== undefined ? emetteur : null
  let resolu = Boolean(jwksUrl) && emetteur !== undefined

  function resoudre() {
    if (resolu) return
    if (!url) url = urlParDefaut()
    if (emetteur === undefined) iss = emetteurParDefaut()
    resolu = true
  }

  let parKid = new Map()
  let derniereLecture = 0
  let enCours = null

  async function lireJwks() {
    // Une seule lecture à la fois : au démarrage, la première rafale de
    // requêtes ne doit pas en déclencher une par requête.
    if (enCours) return enCours
    enCours = (async () => {
      let reponse
      try {
        reponse = await fetchImpl(url, { headers: { accept: 'application/json' } })
      } catch (e) {
        throw new JwksIndisponibleError(`JWKS injoignable (${url}) : ${e.message}`)
      }
      if (!reponse.ok) {
        throw new JwksIndisponibleError(`JWKS : ${reponse.status} sur ${url}`)
      }
      const corps = await reponse.json()
      const cles = new Map()
      for (const jwk of corps?.keys || []) {
        if (!jwk.kid || (jwk.use && jwk.use !== 'sig')) continue
        if (!ALGOS_ASYMETRIQUES.has(jwk.alg)) continue
        try {
          cles.set(jwk.kid, {
            cle: crypto.createPublicKey({ key: jwk, format: 'jwk' }),
            algos: [jwk.alg],
          })
        } catch {
          // Une clé illisible n'invalide pas les autres.
        }
      }
      if (cles.size === 0) throw new JwksIndisponibleError(`JWKS sans clé de signature utilisable (${url})`)
      parKid = cles
      derniereLecture = maintenant()
      return cles
    })().finally(() => { enCours = null })
    return enCours
  }

  async function cleDe(kid) {
    if (parKid.has(kid)) return parKid.get(kid)
    if (maintenant() - derniereLecture < PLANCHER_RELECTURE_MS && parKid.size > 0) return null
    await lireJwks()
    return parKid.get(kid) || null
  }

  /** @returns la charge utile vérifiée. Lève pour tout le reste. */
  return async function verifier(jeton) {
    resoudre()
    if (!url) throw new JwksIndisponibleError('Ni AUTH_JWKS_URL ni SUPABASE_URL : impossible de vérifier un jeton.')

    const decode = jwt.decode(jeton, { complete: true })
    const kid = decode?.header?.kid
    if (!decode || !kid) {
      const e = new Error('Jeton sans identifiant de clé')
      e.code = 'JETON_INVALIDE'
      throw e
    }

    const trouvee = await cleDe(kid)
    if (!trouvee) {
      const e = new Error(`Clé de signature inconnue (kid ${kid})`)
      e.code = 'JETON_INVALIDE'
      throw e
    }

    // `algorithms` vient de la CLÉ. Passer l'algorithme de l'en-tête
    // reviendrait à laisser l'appelant choisir comment on le vérifie.
    return jwt.verify(jeton, trouvee.cle, {
      algorithms: trouvee.algos,
      ...(iss ? { issuer: iss } : {}),
    })
  }
}

module.exports = {
  creerVerificateurJwks,
  JwksIndisponibleError,
  urlParDefaut,
  emetteurParDefaut,
  PLANCHER_RELECTURE_MS,
}
