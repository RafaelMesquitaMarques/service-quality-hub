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
    connection: client === 'mssql' ? connexionMssql(connection) : connection,
    // Deux normalisations, une frontière : la casse des identifiants, et les
    // colonnes DATE rendues en chaîne. Voir `normaliserMssql`.
    ...(client === 'mssql' ? { postProcessResponse: normaliserMssql } : {}),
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

/**
 * Transforme une chaîne de connexion en configuration pour SQL Server.
 *
 * Nécessaire, et ce n'est pas qu'un détail : knex accepte bien une chaîne
 * `mssql://…`, mais il en rend le PORT sous forme de texte, et le pilote
 * tedious exige un nombre. L'erreur, « config.options.port must be of type
 * number », ne dit pas d'où elle vient.
 *
 * C'est la seule chose que le changement de moteur a demandé au-delà de
 * `DB_CLIENT` — la promesse du document 04 tenait presque.
 *
 * Forme attendue :
 *     mssql://utilisateur:motdepasse@hote:1433/base?encrypt=false&trust=true
 *
 * Un mot de passe contenant « @ », « / » ou « : » doit être encodé en
 * pourcentage, sinon l'adresse se coupe au mauvais endroit.
 */
function connexionMssql(url) {
  let u
  try {
    u = new URL(url)
  } catch {
    throw new Error(
      'DATABASE_URL n\'est pas une adresse valide. Forme attendue : ' +
      'mssql://utilisateur:motdepasse@hote:1433/base')
  }
  const lire = (v) => (v ? decodeURIComponent(v) : v)
  const vrai = (nom, defaut) => {
    const v = u.searchParams.get(nom)
    return v === null ? defaut : v !== 'false'
  }

  return {
    server: lire(u.hostname),
    port: Number(u.port || 1433),
    user: lire(u.username),
    password: lire(u.password),
    database: lire(u.pathname.replace(/^\//, '')),
    options: {
      // Chiffré par défaut : c'est ce qu'on veut sur le réseau de Foliot. Le
      // certificat auto-signé d'un serveur local demande `trust=true`.
      encrypt: vrai('encrypt', true),
      trustServerCertificate: vrai('trust', false),
    },
  }
}

/**
 * Les colonnes de type `date` du schéma.
 *
 * Le pilote tedious rend une colonne `date` en objet Date — à minuit UTC —
 * exactement comme le pilote pg rendait un `date` en Date à minuit LOCAL. Le
 * piège est le même, et la réponse aussi : une colonne DATE n'a ni heure ni
 * fuseau, sa seule représentation fidèle est la chaîne AAAA-MM-JJ. C'est aussi
 * ce que rend PostgREST, et ce que rend désormais le pilote pg : les trois
 * chemins donnent la même chose au navigateur.
 *
 * Pourquoi par NOM et non par type : `postProcessResponse` ne reçoit que des
 * lignes, sans leur provenance ni leur typage. Relevé sur la base convertie le
 * 2026-11-22 : aucun de ces cinq noms ne désigne ailleurs une colonne d'un
 * autre type, donc la règle ne peut pas se tromper de colonne.
 * `verify:schema-sqlserver` le revérifie, pour que l'ajout d'une colonne ne
 * la rende pas fausse en silence.
 */
/**
 * Les colonnes que PostgreSQL stocke en `jsonb` et SQL Server en
 * `nvarchar(max)`.
 *
 * Le pilote pg rend un `jsonb` DEJA ANALYSE : l'appelant recoit un objet.
 * SQL Server rend du texte, puisque c'est du texte. Sans cette normalisation,
 * `config` arrive au navigateur sous forme de chaine JSON — le moteur de
 * rapports attend un objet, et une recette de rapport devient illisible sans
 * qu'aucune requete n'echoue.
 *
 * Reconnues PAR NOM, comme les colonnes DATE et pour la meme raison : aucune
 * autre colonne de ce schema ne porte ce nom.
 */
const COLONNES_JSON = new Set(['config'])

/**
 * Une chaine qui n'est pas du JSON est RENDUE TELLE QUELLE, jamais remplacee
 * par `null` : perdre silencieusement la configuration d'un rapport serait
 * pire que de la rendre inutilisable visiblement.
 */
function analyserJson(texte) {
  try {
    return JSON.parse(texte)
  } catch {
    return texte
  }
}

const COLONNES_DATE = new Set([
  'delivery_date', 'due', 'issue_reception_date', 'meeting_date', 'wish_delivery_date',
])

/**
 * Le traitement des réponses de SQL Server : la casse des identifiants, et les
 * colonnes DATE. Les deux au même endroit, la frontière d'accès aux données.
 */
function normaliserMssql(valeur, cle = null) {
  if (typeof valeur === 'string') {
    if (cle && COLONNES_JSON.has(cle)) return analyserJson(valeur)
    return FORME_UUID.test(valeur) ? valeur.toLowerCase() : valeur
  }
  if (valeur instanceof Date) {
    // Minuit UTC : `toISOString` rend donc le bon jour, sans décalage.
    return cle && COLONNES_DATE.has(cle) ? valeur.toISOString().slice(0, 10) : valeur
  }
  if (Array.isArray(valeur)) return valeur.map(v => normaliserMssql(v, cle))
  if (valeur && typeof valeur === 'object') {
    const sortie = {}
    for (const [k, v] of Object.entries(valeur)) sortie[k] = normaliserMssql(v, k)
    return sortie
  }
  return valeur
}

/**
 * Compare un texte sans tenir compte de la casse, sur les deux moteurs.
 *
 * `ilike` n'existe QUE chez PostgreSQL. Knex ne le traduit pas : il l'envoie
 * tel quel, et SQL Server répond « An expression of non-boolean type specified
 * in a context where a condition is expected, near 'ilike' ».
 *
 * Un commentaire de `routes/occurrences.js` affirmait que knex produirait un
 * LIKE ordinaire sur la base cible. C'était faux, et seul un contrôle qui
 * CHERCHE vraiment du texte pouvait le dire — aucun autre ne le faisait.
 *
 * `lower()` des deux côtés fonctionne partout. Sur SQL Server la collation
 * est déjà insensible à la casse, donc l'appel est redondant ; il ne coûte
 * rien et garde une seule expression pour les deux moteurs.
 */
function whereInsensible(requete, colonne, motif) {
  return requete.whereRaw('lower(??) like lower(?)', [colonne, motif])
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
  normaliserMssql, connexionMssql, whereInsensible,
  COLONNES_DATE, COLONNES_JSON, DIALECTS, OID_DATE, FORME_UUID, analyserJson,
}
