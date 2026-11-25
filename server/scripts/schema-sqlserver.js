// Conversion du schéma PostgreSQL vers SQL Server.
//
//     DATABASE_URL="postgresql://..." node server/scripts/schema-sqlserver.js
//     ... --out schema.sql          écrit dans un fichier
//     ... --apply                   exécute sur la cible (MSSQL_* ci-dessous)
//
// Le schéma est lu dans le CATALOGUE de la base, pas dans un dump texte : les
// types, les valeurs par défaut, les contraintes et les index y sont déjà
// analysés, là où relire du SQL à la main invite l'erreur silencieuse.
//
// PRINCIPE : ce qui ne peut pas être traduit fidèlement est SIGNALÉ, jamais
// laissé de côté en silence. Le rapport de fin liste tout ce qui demande une
// décision humaine — c'est la partie qu'il faut lire, pas le SQL.
//
// Ce que ce script ne fait PAS, et qui se traite ailleurs :
//   - les VUES (`tickets_with_cost`, `tickets_with_users`) : du SQL à
//     réécrire, pas à transposer ;
//   - les DONNÉES : c'est un autre script, et un autre problème ;
//   - les POLITIQUES RLS : elles n'ont plus lieu d'être, l'autorisation vit
//     dans `server/src/auth/policy.js` depuis novembre 2026 ;
//   - les DÉCLENCHEURS plpgsql : l'historique et le garde-fou des privilèges
//     sont portés dans la couche API ; les colonnes fiscales deviennent des
//     colonnes calculées (voir CALCULEES plus bas).

const fs = require('fs')
const path = require('path')
const knexFactory = require('knex')
const { configurerTypesPg, normaliserMssql } = require('../src/db/knex')

// ─── Connexions ──────────────────────────────────────────────────────────────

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

/** La cible : hôte et identifiants par l'environnement, jamais dans le dépôt. */
function cible() {
  const manquants = ['MSSQL_HOST', 'MSSQL_USER', 'MSSQL_PASSWORD', 'MSSQL_DATABASE']
    .filter(v => !process.env[v])
  if (manquants.length) {
    console.error('Pour --apply, il manque : ' + manquants.join(', '))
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

// ─── Correspondance des types ────────────────────────────────────────────────
//
// `nvarchar`, JAMAIS `varchar` : la collation de la base cible est
// `SQL_Latin1_General_CP1_CI_AS`, insensible à la casse mais en page de code
// 1252. Un `varchar` remplacerait silencieusement par « ? » tout caractère hors
// de ce jeu — et les occurrences sont saisies par copier-coller depuis Word et
// des courriels.
const DECIMAL_PAR_DEFAUT = 'decimal(18,2)'

function typeSqlServer(col, rapport) {
  const t = col.data_type
  switch (t) {
    case 'uuid': return 'uniqueidentifier'
    case 'text': return 'nvarchar(max)'
    case 'character varying':
      return col.character_maximum_length
        ? `nvarchar(${col.character_maximum_length})`
        : 'nvarchar(max)'
    case 'character':
      return `nchar(${col.character_maximum_length || 1})`
    case 'integer': return 'int'
    case 'smallint': return 'smallint'
    case 'bigint': return 'bigint'
    case 'boolean': return 'bit'
    case 'date': return 'date'
    case 'timestamp with time zone': return 'datetimeoffset'
    case 'timestamp without time zone': return 'datetime2'
    case 'numeric':
      if (col.numeric_precision != null && col.numeric_scale != null) {
        return `decimal(${col.numeric_precision},${col.numeric_scale})`
      }
      // `numeric` sans précision n'existe pas en SQL Server : il faut choisir.
      // Ces colonnes portent des montants ; decimal(18,2) les couvre très
      // largement. C'est une DÉCISION, donc elle est signalée.
      rapport.decisions.push(
        `${col.table_name}.${col.column_name} : numeric sans précision → ${DECIMAL_PAR_DEFAUT}`)
      return DECIMAL_PAR_DEFAUT
    case 'jsonb':
    case 'json':
      rapport.decisions.push(
        `${col.table_name}.${col.column_name} : ${t} → nvarchar(max) + CHECK ISJSON`)
      return 'nvarchar(max)'
    default:
      rapport.aTraiter.push(`${col.table_name}.${col.column_name} : type « ${t} » SANS correspondance`)
      // La colonne sera OMISE du CREATE TABLE. C'est pire qu'un défaut perdu :
      // la table existe, l'application écrit dedans, et la colonne n'est nulle
      // part. Jamais en silence.
      bloquer(rapport,
        `${col.table_name}.${col.column_name} : type « ${t} » sans correspondance, ` +
        'la colonne serait ABSENTE de la table')
      return null
  }
}

/**
 * Ce qui ne PEUT PAS être signalé puis laissé passer.
 *
 * « Signaler au lieu de laisser tomber en silence » est la bonne règle tant
 * que la conséquence est incertaine. Elle ne suffit plus quand elle est
 * certaine : une colonne NOT NULL privée de son défaut fera échouer TOUTE
 * insertion, et une colonne sans type ne sera pas dans la table du tout. Dans
 * ces deux cas le rapport arrive trop tard — il est lu après coup, s'il l'est.
 *
 * Payé le 2026-11-25 : les 63 contraintes DEFAULT manquaient sur le DEV et la
 * QA, et rien ne s'en est aperçu avant la première tentative de création
 * depuis l'application, un mois plus tard. Les lectures, le chargement de
 * 20 354 lignes et le tableau de bord étaient tous bons.
 */
function bloquer(rapport, message) {
  if (!rapport.bloquants) rapport.bloquants = []
  rapport.bloquants.push(message)
}

/** Valeurs par défaut : seules les formes connues sont transposées. */
function defautSqlServer(col, rapport) {
  const d = col.column_default
  if (d == null) return null

  if (/^gen_random_uuid\(\)$/.test(d) || /^uuid_generate_v4\(\)$/.test(d)) return 'NEWID()'
  if (/^now\(\)$/.test(d) || /^CURRENT_TIMESTAMP$/i.test(d)) return 'SYSDATETIMEOFFSET()'
  if (/^CURRENT_DATE$/i.test(d)) return 'CAST(SYSDATETIMEOFFSET() AS date)'
  if (/^true$/i.test(d)) return '1'
  if (/^false$/i.test(d)) return '0'

  // 'valeur'::type  →  'valeur'
  const litteral = d.match(/^'((?:[^']|'')*)'::[a-z ]+$/i)
  if (litteral) return `'${litteral[1]}'`
  if (/^'((?:[^']|'')*)'$/.test(d)) return d
  if (/^-?\d+(\.\d+)?$/.test(d)) return d

  // nextval('…_seq') : SQL Server a des SEQUENCE, mais elles doivent exister
  // AVANT la valeur par défaut qui les appelle. On note la demande ici, et
  // l'émission se fait après les tables.
  const sequence = d.match(/^nextval\('([a-z_]+)'/i)
  if (sequence) {
    rapport.sequences.push({
      table: col.table_name, colonne: col.column_name, nom: sequence[1],
    })
    return null
  }

  // auth.uid() : propre à Supabase. La couche API pose `owner_id` depuis la
  // session, donc la valeur par défaut n'a plus d'objet — mais on le dit.
  if (/auth\.uid\(\)/.test(d)) {
    rapport.decisions.push(
      `${col.table_name}.${col.column_name} : défaut auth.uid() ABANDONNÉ ` +
      '(la couche API pose la valeur depuis la session)')
    return null
  }

  rapport.aTraiter.push(`${col.table_name}.${col.column_name} : défaut « ${d} » NON transposé`)
  // Sur une colonne NOT NULL, ce n'est plus un avertissement : l'application
  // ne fournit pas cette valeur, donc chaque INSERT répondra « Cannot insert
  // the value NULL ». Sur une colonne nullable, la perte est réelle mais
  // n'empêche rien d'écrire — elle reste dans « à traiter ».
  if (col.is_nullable === 'NO') {
    bloquer(rapport,
      `${col.table_name}.${col.column_name} : défaut « ${d} » non transposé sur ` +
      'une colonne NOT NULL — toute insertion échouera')
  }
  return null
}

// ─── Colonnes calculées ──────────────────────────────────────────────────────
//
// Les trois colonnes fiscales de `tickets` sont dérivées de
// `issue_reception_date` par un déclencheur (migration 2026-10-26). En
// SQL Server elles deviennent des colonnes CALCULÉES et PERSISTÉES : la règle
// cesse d'être du code à maintenir, et aucune écriture ne peut plus les mettre
// en contradiction avec la date.
//
// La règle de Foliot, telle que `client/src/utils/fiscal.js` la définit :
// décembre est le mois fiscal 1 de l'année SUIVANTE.
const CALCULEES = {
  // `monthly_revenue` : PostgreSQL porte son unicité sur une EXPRESSION,
  // `UNIQUE (fiscal_year, fiscal_month, COALESCE(plant, ''))`, ce qui n'existe
  // pas en SQL Server. La colonne calculée rend la même clé — et elle rend
  // surtout VISIBLE la règle dont dépend toute la tranche des revenus : NULL et
  // la chaîne vide sont la MÊME case.
  monthly_revenue: {
    __ajouts: {
      // Borne a 400 : `plant` est un `text` sans limite cote PostgreSQL, mais
      // une cle d index SQL Server ne peut pas etre en nvarchar(max). Les noms
      // d usine font moins de cinquante caracteres ; 400 laisse de la marge
      // sans approcher la limite de 1700 octets par cle.
      plant_key: "AS (CAST(COALESCE([plant], N'') AS nvarchar(400))) PERSISTED",
    },
  },
  tickets: {
    // Surtout pas CONVERT(..., 23) : SQL Server tient cette conversion pour
    // NON DETERMINISTE et refuse alors de persister la colonne. YEAR et MONTH,
    // eux, le sont — d ou cette forme plus bavarde mais indexable.
    date_yyyy_mm:
      "AS (CAST(YEAR(issue_reception_date) AS nvarchar(4)) + N'-' + " +
      "RIGHT(N'0' + CAST(MONTH(issue_reception_date) AS nvarchar(2)), 2)) PERSISTED",
    fiscal_year:
      'AS (CASE WHEN MONTH(issue_reception_date) = 12 ' +
      'THEN YEAR(issue_reception_date) + 1 ELSE YEAR(issue_reception_date) END) PERSISTED',
    fiscal_month:
      'AS (CASE WHEN MONTH(issue_reception_date) = 12 ' +
      'THEN 1 ELSE MONTH(issue_reception_date) + 1 END) PERSISTED',
  },
}

// SQL SERVER REFUSE LES CHEMINS DE CASCADE MULTIPLES.
//
// PostgreSQL l'accepte sans broncher ; SQL Server non. Ici le conflit est
// réel : en supprimant une occurrence, `ticket_photos` est atteinte DEUX fois —
// directement par `ticket_id` (CASCADE), et par `occurrence_lines.line_id`
// (SET NULL). Le serveur refuse la seconde clé étrangère, avec un message
// vide, ce qui rend la panne d'autant plus déroutante.
//
// On retire donc l'action sur le chemin SECONDAIRE, et le code compense. Ce
// n'est pas un détail de schéma : si la compensation manque, supprimer une
// ligne qui porte des photos échoue.
const CASCADES_RETIREES = {
  ticket_photos_line_id_fkey: {
    pourquoi:
      'SQL Server refuse les chemins de cascade multiples : ticket_photos est ' +
      'atteinte depuis tickets directement ET via occurrence_lines.',
    compense:
      'server/src/occurrences/lines.js — deleteLine détache les photos ' +
      '(line_id à NULL) AVANT de supprimer la ligne. Même comportement qu avant, ' +
      'et valable sur les deux moteurs.',
  },
}

// Index que PostgreSQL pose sur une EXPRESSION, et leur équivalent une fois la
// colonne calculée en place. Écrit à la main, parce que c'est une décision de
// schéma : deviner à partir de l'expression produirait du SQL plausible et
// faux.
const INDEX_EXPRESSIONS = {
  monthly_revenue_fy_fm_plant_uniq: {
    table: 'monthly_revenue',
    unique: true,
    colonnes: ['fiscal_year', 'fiscal_month', 'plant_key'],
  },
}

// Index dont on se passe, et pourquoi. Les abandonner en silence serait le
// genre d'omission qu'on retrouve six mois plus tard.
const INDEX_ABANDONNES = {
  idx_tickets_fts:
    'index plein texte GIN (to_tsvector). SQL Server demanderait un catalogue ' +
    'de recherche en texte intégral, un autre dispositif — et RIEN ne l\'interroge : ' +
    'la recherche de la liste passe par ILIKE sur quality_issue.',
}

// ─── Contraintes CHECK ───────────────────────────────────────────────────────

// Contraintes CHECK réécrites à la main, parce qu'elles s'appuient sur des
// fonctions qui n'existent que chez PostgreSQL. Deviner une traduction
// produirait du SQL plausible et faux — et un CHECK faux ne se voit qu'au
// moment où il laisse passer ce qu'il devait arrêter.
const CHECKS_REECRITS = {
  // jsonb_typeof(config) = 'object'  →  ISJSON ne distingue pas un objet d'un
  // tableau, d'où le contrôle de la première accolade. C'est exactement la
  // règle que le service applique déjà côté API : un tableau n'est pas un
  // objet, et le pilote le transformerait sournoisement en {}.
  // pg_column_size(config) < 262144  →  DATALENGTH, en octets elle aussi.
  saved_reports_config_check:
    "ISJSON([config]) = 1 AND LEFT(LTRIM([config]), 1) = N'{' " +
    'AND DATALENGTH([config]) < 262144',
}

// Les seules fonctions qu'on accepte de laisser dans un CHECK transposé. Tout
// le reste est signalé : une fonction inconnue de SQL Server ne se découvre
// autrement qu'à l'exécution.
// « (a >= 1) AND (b <= 12) » : AND précède une parenthèse, mais ce n'est pas
// une fonction. Sans cette liste, toute conjonction serait signalée.
const MOTS_CLES = new Set(['and', 'or', 'not', 'in', 'between', 'like', 'is'])

const FONCTIONS_PORTABLES = new Set([
  'len', 'ltrim', 'rtrim', 'coalesce', 'abs', 'isjson', 'datalength',
  'left', 'right', 'cast', 'convert', 'year', 'month', 'day', 'upper', 'lower',
])

/**
 * PostgreSQL rend ses CHECK sous une forme analysée, pleine de transtypages.
 * On reconnaît les deux formes qui couvrent tout le schéma actuel ; le reste
 * est signalé plutôt que traduit approximativement.
 */
function checkSqlServer(nom, expression, rapport) {
  if (CHECKS_REECRITS[nom]) {
    rapport.decisions.push(`CHECK ${nom} : réécrit à la main (fonctions propres à PostgreSQL)`)
    return CHECKS_REECRITS[nom]
  }

  let e = expression.trim()
  if (e.startsWith('CHECK ')) e = e.slice(6).trim()
  // Les parenthèses enveloppantes de PostgreSQL.
  while (e.startsWith('((') && e.endsWith('))')) e = e.slice(1, -1).trim()

  // (colonne)::text = ANY ((ARRAY['a'::type, 'b'::type])::text[])
  const anyArray = e.match(/^\(?\(?([a-z_]+)\)?(?:::[a-z ]+)?\s*=\s*ANY\s*\(+\s*ARRAY\s*\[(.+?)\]/is)
  if (anyArray) {
    const colonne = anyArray[1]
    const valeurs = [...anyArray[2].matchAll(/'((?:[^']|'')*)'/g)].map(m => `'${m[1]}'`)
    if (valeurs.length) return `[${colonne}] IN (${valeurs.join(', ')})`
  }

  // Comparaisons simples : (col >= 1) AND (col <= 12), length(btrim(x)) > 0…
  // btrim(x) devient LTRIM(RTRIM(x)) : une parenthèse ouvrante de plus, qu'il
  // faut refermer. On repère l'appel entier plutôt que le seul nom de
  // fonction, sans quoi l'expression sort déséquilibrée.
  const simple = e
    .replace(/::[a-z ]+(\[\])?/gi, '')
    .replace(/\bbtrim\s*\(\s*\(?\s*([a-z_]+)\s*\)?\s*\)/gi, 'LTRIM(RTRIM($1))')
    .replace(/\blength\s*\(/gi, 'LEN(')
  if (/^[\w\s().,'"<>=+*\/-]+$/.test(simple) && !/\bANY\b|\bARRAY\b/i.test(simple)) {
    // Toute fonction citée doit être connue de SQL Server. Sans ce contrôle,
    // `jsonb_typeof(config) = 'object'` passe pour une comparaison ordinaire
    // et n'échoue qu'à l'exécution, sur la cible.
    const fonctions = [...simple.matchAll(/\b([a-z_]+)\s*\(/gi)].map(m => m[1].toLowerCase())
    const inconnues = fonctions.filter(f => !FONCTIONS_PORTABLES.has(f) && !MOTS_CLES.has(f))
    if (inconnues.length) {
      rapport.aTraiter.push(
        `CHECK ${nom} : fonction(s) « ${[...new Set(inconnues)].join(', ')} » sans équivalent — ` +
        'à réécrire dans CHECKS_REECRITS')
      return null
    }
    const ouvrantes = (simple.match(/\(/g) || []).length
    const fermantes = (simple.match(/\)/g) || []).length
    if (ouvrantes === fermantes) return simple
  }

  rapport.aTraiter.push(`CHECK ${nom} : « ${expression} » NON transposé`)
  return null
}

// ─── Lecture du catalogue ────────────────────────────────────────────────────

async function lireSchema(pg) {
  const tables = await pg('information_schema.tables')
    .where({ table_schema: 'public', table_type: 'BASE TABLE' })
    .orderBy('table_name').pluck('table_name')

  const colonnes = await pg('information_schema.columns')
    .where({ table_schema: 'public' })
    .orderBy('table_name').orderBy('ordinal_position')
    .select('table_name', 'column_name', 'ordinal_position', 'data_type', 'is_nullable',
      'column_default', 'character_maximum_length', 'numeric_precision', 'numeric_scale')

  const contraintes = await pg.raw(`
    SELECT c.conname AS nom, c.contype AS type, t.relname AS table_name,
           pg_get_constraintdef(c.oid) AS definition
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = 'public'
    ORDER BY t.relname, c.contype, c.conname`)

  const index = await pg.raw(`
    SELECT i.relname AS nom, t.relname AS table_name, pg_get_indexdef(x.indexrelid) AS definition,
           x.indisunique AS unique, x.indisprimary AS primary
    FROM pg_index x
    JOIN pg_class i ON i.oid = x.indexrelid
    JOIN pg_class t ON t.oid = x.indrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = 'public'
    ORDER BY t.relname, i.relname`)

  // Le prochain numéro de chaque séquence : le plus grand entre ce que la
  // séquence annonce et ce que la table contient. Repartir en dessous
  // produirait un doublon au premier ajout.
  const departsSequences = {}
  const seqs = await pg.raw(`
    SELECT s.sequencename AS nom, s.last_value, s.schemaname
    FROM pg_sequences s WHERE s.schemaname = 'public'`)
  for (const s of seqs.rows) {
    departsSequences[s.nom] = Number(s.last_value || 0) + 1
  }
  // tickets.occurrence_no : on confronte à la table elle-même.
  try {
    const r = await pg('tickets').max({ m: 'occurrence_no' }).first()
    const parTable = Number(r && r.m ? r.m : 0) + 1
    const nom = 'tickets_occurrence_no_seq'
    departsSequences[nom] = Math.max(departsSequences[nom] || 1, parTable)
  } catch { /* la table peut ne pas exister ailleurs */ }

  return { tables, colonnes, contraintes: contraintes.rows, index: index.rows, departsSequences }
}

// ─── Génération ──────────────────────────────────────────────────────────────

function generer(schema) {
  const rapport = { decisions: [], aTraiter: [], sequences: [], bloquants: [] }
  const morceaux = []

  morceaux.push(`-- Schéma SQL Server, produit par server/scripts/schema-sqlserver.js
-- Source : le catalogue de la base PostgreSQL, le ${new Date().toISOString().slice(0, 10)}.
-- Toutes les colonnes texte sont en nvarchar : la collation cible est en
-- page de code 1252, un varchar y perdrait les caractères hors jeu.
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
GO
`)

  // ── Tables ────────────────────────────────────────────────────────────────
  for (const table of schema.tables) {
    const cols = schema.colonnes.filter(c => c.table_name === table)
    const lignes = []

    for (const col of cols) {
      const calculee = CALCULEES[table] && CALCULEES[table][col.column_name]
      if (calculee) {
        lignes.push(`  [${col.column_name}] ${calculee}`)
        continue
      }
      const type = typeSqlServer(col, rapport)
      if (!type) continue
      const nul = col.is_nullable === 'NO' ? ' NOT NULL' : ' NULL'
      const defaut = defautSqlServer(col, rapport)
      const clause = defaut
        ? ` CONSTRAINT [DF_${table}_${col.column_name}] DEFAULT ${defaut}`
        : ''
      lignes.push(`  [${col.column_name}] ${type}${clause}${nul}`)
    }

    const ajouts = (CALCULEES[table] || {}).__ajouts || {}
    for (const [nom, definition] of Object.entries(ajouts)) {
      lignes.push(`  [${nom}] ${definition}`)
    }

    morceaux.push(`CREATE TABLE [dbo].[${table}] (\n${lignes.join(',\n')}\n);\nGO\n`)
  }

  // ── Séquences ─────────────────────────────────────────────────────────────
  //
  // `tickets.occurrence_no` est le numéro que les gens citent entre eux. Une
  // SEQUENCE plutôt qu'une colonne IDENTITY, pour deux raisons : elle démarre
  // au numéro voulu, et surtout elle laisse INSÉRER des valeurs explicites —
  // ce dont le chargement des données a besoin, là où IDENTITY exigerait
  // d'ouvrir et refermer IDENTITY_INSERT autour de chaque lot.
  for (const s of rapport.sequences) {
    const depart = schema.departsSequences[s.nom] || 1
    morceaux.push(
      `CREATE SEQUENCE [dbo].[${s.nom}] AS int START WITH ${depart} INCREMENT BY 1;\nGO\n`)
    morceaux.push(
      `ALTER TABLE [dbo].[${s.table}] ADD CONSTRAINT [DF_${s.table}_${s.colonne}] ` +
      `DEFAULT (NEXT VALUE FOR [dbo].[${s.nom}]) FOR [${s.colonne}];\nGO\n`)
    rapport.decisions.push(
      `${s.table}.${s.colonne} : séquence ${s.nom} recréée, START WITH ${depart}`)
  }

  // ── Clés primaires et unicité ─────────────────────────────────────────────
  for (const c of schema.contraintes.filter(c => c.type === 'p' || c.type === 'u')) {
    const colonnes = (c.definition.match(/\(([^)]*)\)/) || [, ''])[1]
      .split(',').map(s => `[${s.trim()}]`).join(', ')
    const genre = c.type === 'p' ? 'PRIMARY KEY' : 'UNIQUE'
    morceaux.push(
      `ALTER TABLE [dbo].[${c.table_name}] ADD CONSTRAINT [${c.nom}] ${genre} (${colonnes});\nGO\n`)
  }

  // ── CHECK ─────────────────────────────────────────────────────────────────
  for (const c of schema.contraintes.filter(c => c.type === 'c')) {
    const expr = checkSqlServer(c.nom, c.definition, rapport)
    if (expr) {
      morceaux.push(
        `ALTER TABLE [dbo].[${c.table_name}] ADD CONSTRAINT [${c.nom}] CHECK (${expr});\nGO\n`)
    }
  }

  // ── Clés étrangères ───────────────────────────────────────────────────────
  //
  // L'ordre importe : toutes les tables existent déjà à ce stade, donc les
  // cycles éventuels ne gênent pas.
  for (const c of schema.contraintes.filter(c => c.type === 'f')) {
    const m = c.definition.match(
      /FOREIGN KEY \(([^)]+)\) REFERENCES ([a-z_.]+)\(([^)]+)\)(.*)$/is)
    if (!m) { rapport.aTraiter.push(`FK ${c.nom} : « ${c.definition} » NON transposée`); continue }

    const [, locales, cible, distantes, suite] = m
    const table = cible.replace(/^public\./, '')
    // Les références au schéma `auth` de Supabase disparaissent : ce schéma
    // n'existe pas sur la cible, et l'authentification est un chantier à part.
    if (/^auth\./.test(cible)) {
      rapport.decisions.push(
        `FK ${c.nom} vers ${cible} ABANDONNÉE (schéma propre à Supabase)`)
      continue
    }
    let action = /ON DELETE CASCADE/i.test(suite) ? ' ON DELETE CASCADE'
      : /ON DELETE SET NULL/i.test(suite) ? ' ON DELETE SET NULL' : ''
    const retiree = CASCADES_RETIREES[c.nom]
    if (retiree && action) {
      rapport.decisions.push(
        `FK ${c.nom} :${action} RETIRÉ. ${retiree.pourquoi} Compensé par ${retiree.compense}`)
      action = ''
    }
    const col = (s) => s.split(',').map(x => `[${x.trim()}]`).join(', ')
    morceaux.push(
      `ALTER TABLE [dbo].[${c.table_name}] ADD CONSTRAINT [${c.nom}] ` +
      `FOREIGN KEY (${col(locales)}) REFERENCES [dbo].[${table}] (${col(distantes)})${action};\nGO\n`)
  }

  // ── Index ─────────────────────────────────────────────────────────────────
  const dejaFait = new Set(schema.contraintes.map(c => c.nom))
  for (const idx of schema.index) {
    if (idx.primary || dejaFait.has(idx.nom)) continue

    if (INDEX_ABANDONNES[idx.nom]) {
      rapport.decisions.push(`INDEX ${idx.nom} ABANDONNÉ : ${INDEX_ABANDONNES[idx.nom]}`)
      continue
    }

    const remplacant = INDEX_EXPRESSIONS[idx.nom]
    if (remplacant) {
      const colonnes = remplacant.colonnes.map(c => `[${c}]`).join(', ')
      morceaux.push(
        `CREATE ${remplacant.unique ? 'UNIQUE ' : ''}INDEX [${idx.nom}] ` +
        `ON [dbo].[${remplacant.table}] (${colonnes});\nGO\n`)
      rapport.decisions.push(
        `INDEX ${idx.nom} : index sur expression → colonne calculée persistée + index`)
      continue
    }

    const m = idx.definition.match(/USING btree \((.+)\)$/is)
    if (!m) { rapport.aTraiter.push(`INDEX ${idx.nom} : « ${idx.definition} » NON transposé`); continue }

    const expression = m[1]
    if (/\(/.test(expression)) {
      rapport.aTraiter.push(
        `INDEX ${idx.nom} sur EXPRESSION « ${expression} » : demande une colonne calculée persistée`)
      continue
    }
    const colonnes = expression.split(',').map(s => `[${s.trim().split(' ')[0]}]`).join(', ')
    morceaux.push(
      `CREATE ${idx.unique ? 'UNIQUE ' : ''}INDEX [${idx.nom}] ` +
      `ON [dbo].[${idx.table_name}] (${colonnes});\nGO\n`)
  }

  return { sql: morceaux.join('\n'), rapport }
}

// ─── Exécution ───────────────────────────────────────────────────────────────

async function appliquer(sql) {
  const db = cible()
  // Les lots séparés par GO : le pilote n'en sait rien, c'est une convention
  // des outils Microsoft. On les exécute un par un.
  const lots = sql.split(/^GO\s*$/im).map(s => s.trim()).filter(Boolean)
  let n = 0
  try {
    for (const lot of lots) {
      try {
        await db.raw(lot)
        n++
      } catch (e) {
        console.error(`\nÉCHEC du lot ${n + 1} :\n${lot.slice(0, 200)}\n→ ${e.message}`)
        throw e
      }
    }
    console.log(`\n${n} lots exécutés sur ${process.env.MSSQL_DATABASE}.`)
  } finally {
    await db.destroy()
  }
}

async function main() {
  const args = process.argv.slice(2)
  const sortie = args.includes('--out') ? args[args.indexOf('--out') + 1] : null

  configurerTypesPg()
  const pg = knexFactory({ client: 'pg', connection: chaineSource(), pool: { min: 0, max: 3 } })

  let schema
  try {
    schema = await lireSchema(pg)
  } finally {
    await pg.destroy()
  }

  const { sql, rapport } = generer(schema)

  // Le rapport part sur stderr : la sortie standard reste du SQL exploitable.
  const dire = (titre, lignes) => {
    if (!lignes.length) return
    console.error(`\n── ${titre} (${lignes.length}) ──`)
    for (const l of lignes) console.error('  • ' + l)
  }

  // AVANT d'écrire quoi que ce soit. Un schéma qu'on sait cassé ne s'applique
  // pas, et ne s'écrit pas davantage dans un fichier que quelqu'un exécutera
  // demain en croyant le rapport lu.
  if (rapport.bloquants.length > 0) {
    dire('DÉCISIONS PRISES, à relire', rapport.decisions)
    dire('À TRAITER À LA MAIN', rapport.aTraiter)
    dire('BLOQUANT — le schéma produit serait inutilisable', rapport.bloquants)
    console.error(
      '\nRien n\'a été produit ni appliqué. Ces cas ne sont pas des\n' +
      'avertissements : la conséquence est certaine, pas probable. Corrigez la\n' +
      'traduction dans defautSqlServer() ou typeSqlServer(), puis relancez.')
    process.exitCode = 1
    return
  }

  if (sortie) {
    fs.writeFileSync(sortie, sql, 'utf8')
    console.log(`Schéma écrit dans ${sortie} (${schema.tables.length} tables).`)
  } else if (!args.includes('--apply')) {
    process.stdout.write(sql)
  }

  dire('DÉCISIONS PRISES, à relire', rapport.decisions)
  dire('À TRAITER À LA MAIN', rapport.aTraiter)
  console.error(`\n${schema.tables.length} tables converties.`)
  console.error('Non couverts par ce script : les vues, les données, les politiques RLS.')

  if (args.includes('--apply')) await appliquer(sql)
}

// Sous garde : sans elle, importer ce fichier pour en tester les fonctions
// pures lance la conversion — donc une connexion à PostgreSQL — et le test
// échoue sur une absence d'identifiants plutôt que sur ce qu'il vérifie.
if (require.main === module) {
  main().catch((e) => {
    console.error('ERREUR :', String(e.message).replace(/:\/\/[^@]*@/, '://*****@'))
    process.exitCode = 1
  })
}

module.exports = { typeSqlServer, defautSqlServer, checkSqlServer, generer, CALCULEES, bloquer }
