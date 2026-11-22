// Chargement des données de PostgreSQL vers SQL Server.
//
//     DATABASE_URL=... MSSQL_HOST=... MSSQL_USER=... MSSQL_PASSWORD=... \
//     MSSQL_DATABASE=checkmate node server/scripts/load-sqlserver.js
//
//     --truncate   vide la cible d'abord (dans l'ordre inverse des dépendances)
//     --only a,b   ne charge que ces tables
//
// Le schéma doit déjà être en place (`schema:sqlserver --apply`), vues
// comprises si on veut relire ensuite.
//
// ─── Les quatre choses qui font échouer un chargement ────────────────────────
//
// 1. L'ORDRE. Les clés étrangères ne pardonnent pas : une occurrence avant son
//    compte créateur est refusée. L'ordre ci-dessous est celui des
//    dépendances, pas celui de l'alphabet.
//
// 2. LES COLONNES CALCULÉES. `tickets.fiscal_year` et ses deux voisines, et
//    `monthly_revenue.plant_key`, sont calculées par SQL Server : les écrire
//    est une ERREUR, pas une redondance. Elles sont lues dans le catalogue de
//    la CIBLE, pour que ce script reste en phase avec le schéma même s'il
//    change.
//
// 3. LA LIMITE DE 2100 PARAMÈTRES par requête. Avec 46 colonnes, cela fait 45
//    lignes par lot — pas 1000. Dépassée, l'erreur ne parle pas de taille.
//
// 4. LES TYPES QUI NE VOYAGENT PAS SEULS. `jsonb` revient en objet et doit
//    repartir en texte ; les booléens de PostgreSQL deviennent des bits.
//
// Ce script ne touche JAMAIS à la source : il ne fait que lire.

const fs = require('fs')
const path = require('path')
const knexFactory = require('knex')
const { configurerTypesPg, normaliserUuids } = require('../src/db/knex')

// L'ordre des dépendances. Les parents d'abord ; à l'effacement, l'inverse.
const ORDRE = [
  'plants', 'brands', 'departments', 'categories', 'clients',
  'user_profiles',
  'monthly_revenue',
  'tickets',
  'occurrence_lines',
  'meetings',
  'meeting_tickets', 'meeting_actions',
  'ticket_photos', 'ticket_history',
  'saved_reports',
]

// SQL Server refuse plus de 2100 paramètres par requête. On garde de la marge.
const PARAMETRES_MAX = 2000

function chaineSource() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL
  const repli = path.join(process.env.USERPROFILE || process.env.HOME || '', '.checkmate', 'supabase-db-url.txt')
  if (fs.existsSync(repli)) {
    const m = fs.readFileSync(repli, 'utf8').match(/postgres(?:ql)?:\/\/\S+/)
    if (m) return m[0]
  }
  console.error('Aucune chaîne de connexion source. Définir DATABASE_URL.')
  process.exit(2)
}

function cible() {
  const manquants = ['MSSQL_HOST', 'MSSQL_USER', 'MSSQL_PASSWORD', 'MSSQL_DATABASE']
    .filter(v => !process.env[v])
  if (manquants.length) {
    console.error('Il manque : ' + manquants.join(', '))
    process.exit(2)
  }
  return knexFactory({
    client: 'mssql',
    connection: {
      server: process.env.MSSQL_HOST,
      port: Number(process.env.MSSQL_PORT || 1433),
      user: process.env.MSSQL_USER,
      password: process.env.MSSQL_PASSWORD,
      database: process.env.MSSQL_DATABASE,
      options: {
        encrypt: process.env.MSSQL_ENCRYPT !== 'false',
        trustServerCertificate: process.env.MSSQL_TRUST !== 'false',
      },
    },
    pool: { min: 0, max: 3 },
    // SQL Server rend les uuid en majuscules — voir normaliserUuids.
    postProcessResponse: normaliserUuids,
  })
}

/** Les colonnes que SQL Server calcule lui-même : les écrire est une erreur. */
async function colonnesCalculees(ms) {
  const rows = await ms.raw(`
    SELECT OBJECT_NAME(object_id) AS [table], name AS colonne
    FROM sys.computed_columns`)
  const par = {}
  for (const r of rows) (par[r.table] = par[r.table] || []).push(r.colonne)
  return par
}

/** Les colonnes jsonb de la source : elles doivent repartir en texte. */
async function colonnesJson(pg) {
  const rows = await pg('information_schema.columns')
    .where({ table_schema: 'public' })
    .whereIn('data_type', ['json', 'jsonb'])
    .select('table_name', 'column_name')
  const par = {}
  for (const r of rows) (par[r.table_name] = par[r.table_name] || []).push(r.column_name)
  return par
}

/**
 * Prépare une ligne pour SQL Server.
 *
 * Les valeurs `undefined` deviennent `null` : knex les ignorerait sinon, et
 * les lignes d'un même lot n'auraient plus les mêmes colonnes — ce que le
 * pilote refuse, avec un message qui ne dit pas pourquoi.
 */
function preparer(ligne, colonnes, json) {
  const sortie = {}
  for (const c of colonnes) {
    let v = ligne[c]
    if (v === undefined) v = null
    if (v !== null && json.includes(c)) v = JSON.stringify(v)
    if (typeof v === 'boolean') v = v ? 1 : 0
    sortie[c] = v
  }
  return sortie
}

async function main() {
  const args = process.argv.slice(2)
  const seulement = args.includes('--only')
    ? args[args.indexOf('--only') + 1].split(',').map(s => s.trim())
    : null

  configurerTypesPg()
  const pg = knexFactory({ client: 'pg', connection: chaineSource(), pool: { min: 0, max: 3 } })
  const ms = cible()

  try {
    const calculees = await colonnesCalculees(ms)
    const json = await colonnesJson(pg)

    if (args.includes('--truncate')) {
      console.log('Vidage de la cible, dans l\'ordre inverse des dépendances :')
      for (const table of [...ORDRE].reverse()) {
        if (seulement && !seulement.includes(table)) continue
        const n = await ms(table).del()
        if (n) console.log(`  ${table} : ${n} ligne(s) effacée(s)`)
      }
      console.log('')
    }

    const bilan = []
    for (const table of ORDRE) {
      if (seulement && !seulement.includes(table)) continue

      // Les colonnes réellement présentes des deux côtés, moins les calculées.
      const source = await pg('information_schema.columns')
        .where({ table_schema: 'public', table_name: table })
        .orderBy('ordinal_position').pluck('column_name')
      const arrivee = await ms('information_schema.columns')
        .where({ table_schema: 'dbo', table_name: table }).pluck('column_name')
      const exclues = calculees[table] || []
      const colonnes = source.filter(c => arrivee.includes(c) && !exclues.includes(c))

      const perdues = source.filter(c => !arrivee.includes(c))
      if (perdues.length) {
        console.error(`  ! ${table} : colonnes absentes de la cible — ${perdues.join(', ')}`)
      }

      // Tri sur la clé primaire : une lecture paginée sans ordre déterministe
      // répète ou saute des lignes.
      const lignes = await pg(table).orderBy(source.includes('id') ? 'id' : colonnes[0], 'asc').select(colonnes)
      if (lignes.length === 0) { bilan.push([table, 0, 0]); continue }

      const parLot = Math.max(1, Math.floor(PARAMETRES_MAX / colonnes.length))
      let ecrites = 0
      for (let i = 0; i < lignes.length; i += parLot) {
        const lot = lignes.slice(i, i + parLot).map(l => preparer(l, colonnes, json[table] || []))
        await ms(table).insert(lot)
        ecrites += lot.length
        process.stdout.write(`\r  ${table} : ${ecrites}/${lignes.length}   `)
      }
      process.stdout.write(`\r  ${table} : ${ecrites} ligne(s), ${colonnes.length} colonnes` +
        (exclues.length ? ` (${exclues.length} calculée(s) exclue(s))` : '') + '          \n')
      bilan.push([table, lignes.length, ecrites])
    }

    // ── Vérification : les comptes, des deux côtés ─────────────────────────
    console.log('\nComptes, source → cible :')
    let echecs = 0
    let total = 0
    for (const [table] of bilan) {
      const a = Number((await pg(table).count({ n: '*' }).first()).n)
      const b = Number((await ms(table).count({ n: '*' }).first()).n)
      const ok = a === b
      if (!ok) echecs++
      total += b
      console.log(`  ${ok ? 'OK   ' : 'ECHEC'}  ${table.padEnd(18)} ${String(a).padStart(6)} → ${String(b).padStart(6)}`)
    }
    console.log(`\n${total} lignes dans la cible. ${echecs === 0 ? 'TOUT PASSE' : echecs + ' ECHEC(S)'}`)
    process.exitCode = echecs ? 1 : 0
  } finally {
    await pg.destroy()
    await ms.destroy()
  }
}

main().catch((e) => {
  console.error('\nERREUR :', String(e.message).replace(/:\/\/[^@]*@/, '://*****@'))
  process.exitCode = 1
})
