// Chargement des données de PostgreSQL vers SQL Server.
//
//     DATABASE_URL=... MSSQL_HOST=... MSSQL_USER=... MSSQL_PASSWORD=... \
//     MSSQL_DATABASE=checkmate node server/scripts/load-sqlserver.js
//
//     --truncate      vide la cible d'abord (dans l'ordre inverse des dépendances)
//     --only a,b      ne charge que ces tables
//     --export <dir>  n'écrit RIEN dans la cible : exporte la source en fichiers
//     --from <dir>    charge depuis ces fichiers, SANS toucher à la source
//
// Le schéma doit déjà être en place (`schema:sqlserver --apply`), vues
// comprises si on veut relire ensuite.
//
// ─── Pourquoi l'export en fichiers existe ────────────────────────────────────
//
// La VM qui héberge l'application joint bien SQL Server, mais elle n'a AUCUNE
// sortie vers la base PostgreSQL hébergée : un chargement lancé depuis elle
// échoue sur « timeout acquiring a connection », côté source. Et ouvrir cette
// sortie, ou poser les identifiants de la base de production sur la VM, sont
// deux prix qu'on ne veut pas payer pour dix minutes de chargement.
//
// `--export` puis `--from` séparent donc la lecture de l'écriture : on exporte
// depuis un poste qui atteint la source, on copie des fichiers, et la VM
// charge sans connexion sortante ni identifiant. Les fichiers ne contiennent
// aucun secret — seulement les données.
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
const { configurerTypesPg, normaliserMssql } = require('../src/db/knex')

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

const MANIFESTE = 'manifeste.json'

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
    // Casse des uuid et colonnes DATE — voir normaliserMssql.
    postProcessResponse: normaliserMssql,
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

// ─── Les deux sources ────────────────────────────────────────────────────────
//
// Même forme des deux côtés, pour que le chargement ne sache pas d'où viennent
// les lignes. C'est la seule façon d'être sûr que le chemin « par fichiers »
// n'est pas un second chargeur à garder en phase avec le premier.

/** La base vive. */
function sourceBase() {
  configurerTypesPg()
  const pg = knexFactory({ client: 'pg', connection: chaineSource(), pool: { min: 0, max: 3 } })
  return {
    quoi: 'la base PostgreSQL',
    async json() {
      const rows = await pg('information_schema.columns')
        .where({ table_schema: 'public' })
        .whereIn('data_type', ['json', 'jsonb'])
        .select('table_name', 'column_name')
      const par = {}
      for (const r of rows) (par[r.table_name] = par[r.table_name] || []).push(r.column_name)
      return par
    },
    async horodatages() {
      const rows = await pg('information_schema.columns')
        .where({ table_schema: 'public' })
        .where('data_type', 'like', 'timestamp%')
        .select('table_name', 'column_name')
      const par = {}
      for (const r of rows) (par[r.table_name] = par[r.table_name] || []).push(r.column_name)
      return par
    },
    colonnes: (table) => pg('information_schema.columns')
      .where({ table_schema: 'public', table_name: table })
      .orderBy('ordinal_position').pluck('column_name'),
    // Tri sur la clé primaire : une lecture paginée sans ordre déterministe
    // répète ou saute des lignes.
    //
    // LES HORODATAGES SONT LUS EN TEXTE. Le pilote pg rend un `timestamptz`
    // sous forme de `Date`, qui ne porte que des millisecondes : les
    // microsecondes que PostgreSQL stocke sont perdues AVANT qu'on y touche.
    // Et le pilote SQL Server, lui, arrondit un `Date` au 1/300 de seconde,
    // l'héritage du vieux type `datetime` — si bien que `.026958` devenait
    // `.0266667`. En texte, la valeur traverse telle quelle.
    lignes: (table, colonnes, horodatages = []) => pg(table)
      .orderBy(colonnes.includes('id') ? 'id' : colonnes[0], 'asc')
      .select(colonnes.map(c => horodatages.includes(c) ? pg.raw('??::text as ??', [c, c]) : c)),
    compte: async (table) => Number((await pg(table).count({ n: '*' }).first()).n),
    fermer: () => pg.destroy(),
  }
}

/** Des fichiers exportés. Aucune connexion, aucun identifiant. */
function sourceFichiers(dossier) {
  const chemin = path.join(dossier, MANIFESTE)
  if (!fs.existsSync(chemin)) {
    console.error(`Pas de ${MANIFESTE} dans ${dossier} — est-ce bien un export ?`)
    process.exit(2)
  }
  const manifeste = JSON.parse(fs.readFileSync(chemin, 'utf8'))
  const meta = (table) => manifeste.tables[table] || { colonnes: [], json: [], lignes: 0 }

  return {
    quoi: `l'export du ${String(manifeste.genere).slice(0, 19).replace('T', ' ')}`,
    async json() {
      const par = {}
      for (const [t, m] of Object.entries(manifeste.tables)) if (m.json.length) par[t] = m.json
      return par
    },
    // Dans un export, les horodatages sont deja du texte : la liste ne sert
    // qu'a garder la meme forme que l'autre source.
    async horodatages() {
      const par = {}
      for (const [t, m] of Object.entries(manifeste.tables)) {
        if ((m.horodatages || []).length) par[t] = m.horodatages
      }
      return par
    },
    colonnes: async (table) => meta(table).colonnes,
    async lignes(table, colonnes) {
      const f = path.join(dossier, `${table}.ndjson`)
      if (!fs.existsSync(f)) return []
      const lignes = fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l))
      // Le manifeste dit combien de lignes ont été écrites : un fichier
      // tronqué à la copie doit se voir ICI, pas en comparant les comptes
      // après avoir écrit la moitié.
      const attendu = meta(table).lignes
      if (lignes.length !== attendu) {
        throw new Error(
          `${table}.ndjson : ${lignes.length} ligne(s) lue(s), ${attendu} annoncée(s) par le manifeste — fichier incomplet`)
      }
      return lignes
    },
    compte: async (table) => meta(table).lignes,
    fermer: async () => {},
  }
}

/** Écrit la source en fichiers. N'ouvre jamais la cible. */
async function exporter(src, dossier, seulement) {
  fs.mkdirSync(dossier, { recursive: true })
  const json = await src.json()
  const horodatages = await src.horodatages()
  const manifeste = { genere: new Date().toISOString(), tables: {} }

  for (const table of ORDRE) {
    if (seulement && !seulement.includes(table)) continue
    const colonnes = await src.colonnes(table)
    const lignes = await src.lignes(table, colonnes, horodatages[table] || [])
    const f = path.join(dossier, `${table}.ndjson`)
    fs.writeFileSync(f, lignes.map(l => JSON.stringify(l)).join('\n') + (lignes.length ? '\n' : ''))
    manifeste.tables[table] = {
      colonnes,
      json: json[table] || [],
      horodatages: horodatages[table] || [],
      lignes: lignes.length,
    }
    console.log(`  ${table.padEnd(18)} ${String(lignes.length).padStart(6)} ligne(s), ${colonnes.length} colonnes`)
  }

  fs.writeFileSync(path.join(dossier, MANIFESTE), JSON.stringify(manifeste, null, 2) + '\n')
  const total = Object.values(manifeste.tables).reduce((n, m) => n + m.lignes, 0)
  console.log(`\n${total} lignes écrites dans ${dossier}`)
  console.log('Ces fichiers ne contiennent aucun secret : seulement les données.')
}

/**
 * Prépare une ligne pour SQL Server.
 *
 * Les valeurs `undefined` deviennent `null` : knex les ignorerait sinon, et
 * les lignes d'un même lot n'auraient plus les mêmes colonnes — ce que le
 * pilote refuse, avec un message qui ne dit pas pourquoi.
 */
function preparer(ligne, colonnes, json, horodatages = []) {
  const sortie = {}
  for (const c of colonnes) {
    let v = ligne[c]
    if (v === undefined) v = null
    if (v !== null && json.includes(c)) v = JSON.stringify(v)
    if (v !== null && horodatages.includes(c)) v = enIso(v)
    if (typeof v === 'boolean') v = v ? 1 : 0
    sortie[c] = v
  }
  return sortie
}

/**
 * Le texte de PostgreSQL vers l'ISO que SQL Server accepte.
 *
 *     2026-05-31 15:13:21.026958+00  ->  2026-05-31T15:13:21.026958+00:00
 *
 * Deux details, et chacun suffit a faire echouer l'insertion avec
 * « Conversion failed when converting date and/or time from character
 * string » — un message qui ne montre ni la valeur ni la colonne :
 *   - l'espace entre la date et l'heure doit devenir un T ;
 *   - le decalage « +00 » doit porter ses minutes, « +00:00 ».
 *
 * Un horodatage SANS fuseau n'a pas de decalage : on n'en invente pas.
 */
function enIso(valeur) {
  if (typeof valeur !== 'string') return valeur
  let v = valeur.replace(' ', 'T')
  // +00 / -05  ->  +00:00 / -05:00   et   +0530  ->  +05:30
  v = v.replace(/([+-])(\d{2})$/, '$1$2:00').replace(/([+-])(\d{2})(\d{2})$/, '$1$2:$3')
  return v
}

async function main() {
  const args = process.argv.slice(2)
  const valeur = (drapeau) => args.includes(drapeau) ? args[args.indexOf(drapeau) + 1] : null
  const seulement = args.includes('--only')
    ? args[args.indexOf('--only') + 1].split(',').map(s => s.trim())
    : null

  const dossierExport = valeur('--export')
  const dossierSource = valeur('--from')
  if (dossierExport && dossierSource) {
    console.error('--export et --from ne vont pas ensemble : l\'un lit la base, l\'autre les fichiers.')
    process.exit(2)
  }

  // En mode `--from`, AUCUNE connexion à la source n'est ouverte. C'est tout
  // l'intérêt : la VM n'y a pas accès.
  const src = dossierSource ? sourceFichiers(dossierSource) : sourceBase()

  if (dossierExport) {
    console.log(`Export de ${src.quoi} vers ${dossierExport} :`)
    try { await exporter(src, dossierExport, seulement) } finally { await src.fermer() }
    return
  }

  const ms = cible()
  console.log(`Source : ${src.quoi}\n`)

  try {
    const calculees = await colonnesCalculees(ms)
    const json = await src.json()
    const horodatages = await src.horodatages()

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
      const source = await src.colonnes(table)
      const arrivee = await ms('information_schema.columns')
        .where({ table_schema: 'dbo', table_name: table }).pluck('column_name')
      const exclues = calculees[table] || []
      const colonnes = source.filter(c => arrivee.includes(c) && !exclues.includes(c))

      const perdues = source.filter(c => !arrivee.includes(c))
      if (perdues.length) {
        console.error(`  ! ${table} : colonnes absentes de la cible — ${perdues.join(', ')}`)
      }

      const lignes = await src.lignes(table, colonnes, horodatages[table] || [])
      if (lignes.length === 0) { bilan.push([table, 0, 0]); continue }

      const parLot = Math.max(1, Math.floor(PARAMETRES_MAX / colonnes.length))
      let ecrites = 0
      for (let i = 0; i < lignes.length; i += parLot) {
        const lot = lignes.slice(i, i + parLot)
          .map(l => preparer(l, colonnes, json[table] || [], horodatages[table] || []))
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
      const a = await src.compte(table)
      const b = Number((await ms(table).count({ n: '*' }).first()).n)
      const ok = a === b
      if (!ok) echecs++
      total += b
      console.log(`  ${ok ? 'OK   ' : 'ECHEC'}  ${table.padEnd(18)} ${String(a).padStart(6)} → ${String(b).padStart(6)}`)
    }
    console.log(`\n${total} lignes dans la cible. ${echecs === 0 ? 'TOUT PASSE' : echecs + ' ECHEC(S)'}`)
    process.exitCode = echecs ? 1 : 0
  } finally {
    await src.fermer()
    await ms.destroy()
  }
}

main().catch((e) => {
  console.error('\nERREUR :', String(e.message).replace(/:\/\/[^@]*@/, '://*****@'))
  process.exitCode = 1
})
