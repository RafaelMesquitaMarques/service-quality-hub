// Accès SQL de la couche API.
//
// Coexiste volontairement avec `client.js` (le client Supabase utilisé par les
// scripts d'import) : la bascule se fait zone par zone, pas d'un bloc.
//
// Le dialecte est une variable d'environnement. C'est tout l'intérêt du choix
// de Knex (voir docs/migration-azure/04-choix-query-builder.md) : passer à
// SQL Server, c'est `DB_CLIENT=mssql` et une autre chaîne de connexion. Ce que
// ça ne règle PAS — les types uuid, les timestamptz, les tableaux text[], les
// fonctions plpgsql — est listé dans ce même document.
//
// `buildConfig` est pur et testable ; l'instance, elle, est paresseuse : rien
// ne se connecte au simple chargement du module.

const knexFactory = require('knex')

const DIALECTS = {
  pg: { driver: 'pg', defaultPort: 5432 },
  mssql: { driver: 'tedious', defaultPort: 1433 },
}

// Identifiant du type `date` dans PostgreSQL.
const OID_DATE = 1082

/**
 * Fait revenir les colonnes DATE en CHAÎNE, jamais en objet Date.
 *
 * Par défaut le pilote `pg` convertit une colonne `date` en objet Date à
 * minuit LOCAL. Sérialisé en JSON, ce minuit local redevient un instant UTC :
 * selon le fuseau du serveur, la date envoyée au navigateur recule d'un jour.
 * C'est le bogue des dates à J-1, que le client a déjà payé une fois — d'où
 * `client/src/utils/date.js` et sa règle « une colonne DATE ne passe jamais
 * par new Date ». Le serveur n'avait aucune raison de le repayer.
 *
 * Constaté le 2026-11-22 contre la vraie base : `meeting_date` valant
 * 2099-12-31 revenait en « Thu Dec 31 2099 00:00:00 GMT-0500 ».
 *
 * Une colonne `date` n'a ni heure ni fuseau ; la chaîne AAAA-MM-JJ est sa
 * seule représentation fidèle. C'est aussi, exactement, ce que renvoie
 * PostgREST aujourd'hui : le navigateur ne verra donc aucune différence à la
 * bascule.
 *
 * Idempotent, et sans effet si le pilote `pg` n'est pas installé — ce qui
 * sera le cas le jour où DB_CLIENT vaudra mssql.
 */
function configurerTypesPg() {
  try {
    require('pg').types.setTypeParser(OID_DATE, (valeur) => valeur)
    return true
  } catch {
    return false
  }
}

/**
 * Construit la configuration Knex à partir de l'environnement.
 * Pur : ne lit rien d'autre, n'ouvre aucune connexion.
 * @throws si le dialecte est inconnu ou la chaîne de connexion absente.
 */
function buildConfig(env = process.env) {
  const client = env.DB_CLIENT || 'pg'

  if (!Object.prototype.hasOwnProperty.call(DIALECTS, client)) {
    throw new Error(
      `DB_CLIENT « ${client} » inconnu. Valeurs acceptées : ${Object.keys(DIALECTS).join(', ')}.`)
  }

  const connection = env.DATABASE_URL
  if (!connection) {
    throw new Error(
      'DATABASE_URL est absent. Avec l\'hébergeur actuel, prendre la chaîne du ' +
      '« Session pooler » : la connexion directe n\'a pas d\'enregistrement IPv4 ' +
      'et échoue par expiration de délai, ce qui se confond avec un mot de passe erroné.')
  }

  return {
    client,
    connection,
    // Voir `normaliserUuids` : SQL Server rend les uuid en majuscules, et tout
    // le code les compare comme des chaînes.
    ...(client === 'mssql' ? { postProcessResponse: normaliserUuids } : {}),
    pool: {
      min: Number(env.DB_POOL_MIN || 0),
      max: Number(env.DB_POOL_MAX || 10),
      // Un délai d'acquisition court évite qu'une base injoignable fasse
      // patienter les requêtes HTTP jusqu'à leur propre expiration.
      acquireTimeoutMillis: Number(env.DB_POOL_TIMEOUT || 10000),
    },
    // Ne jamais renvoyer la chaîne de connexion dans un message d'erreur :
    // elle contient le mot de passe.
    acquireConnectionTimeout: Number(env.DB_POOL_TIMEOUT || 10000),
  }
}

// Forme d'un uuid. Sert à repérer les valeurs à normaliser, pas à valider.
const FORME_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * SQL Server rend ses `uniqueidentifier` en MAJUSCULES ; PostgreSQL les rend
 * en minuscules. La valeur est la même, son écriture non — et tout le code
 * compare ces identifiants comme des CHAÎNES.
 *
 * Ce que ça casserait, sans cette normalisation, et en silence :
 *
 *   - `ownerOrEncadrant` : `record.created_by === user.id`. L'identifiant du
 *     compte vient du jeton (minuscules), celui de la ligne de la base
 *     (majuscules) : jamais égaux. Le créateur d'une occurrence ne pourrait
 *     plus la modifier, et personne ne saurait pourquoi.
 *   - `isOwner` des rapports enregistrés, `selfOrAdmin` des comptes : même
 *     chose.
 *   - côté navigateur, toutes les correspondances par identifiant — les
 *     lignes rattachées à leur occurrence, les photos à leur ligne.
 *
 * Le tri de cette normalisation est le MÊME endroit que celui des colonnes
 * DATE : la frontière d'accès aux données. Une règle, un endroit.
 */
function normaliserUuids(valeur) {
  if (typeof valeur === 'string') {
    return FORME_UUID.test(valeur) ? valeur.toLowerCase() : valeur
  }
  if (Array.isArray(valeur)) return valeur.map(normaliserUuids)
  if (valeur && typeof valeur === 'object' && !(valeur instanceof Date)) {
    const sortie = {}
    for (const [k, v] of Object.entries(valeur)) sortie[k] = normaliserUuids(v)
    return sortie
  }
  return valeur
}

let instance = null

/** Instance partagée, créée au premier appel seulement. */
function getKnex(env = process.env) {
  if (!instance) {
    const config = buildConfig(env)
    if (config.client === 'pg') configurerTypesPg()
    instance = knexFactory(config)
  }
  return instance
}

/** Ferme le pool. À appeler à l'arrêt du serveur et en fin de test. */
async function closeKnex() {
  if (instance) {
    await instance.destroy()
    instance = null
  }
}

module.exports = {
  buildConfig, getKnex, closeKnex, configurerTypesPg, normaliserUuids,
  DIALECTS, OID_DATE, FORME_UUID,
}
