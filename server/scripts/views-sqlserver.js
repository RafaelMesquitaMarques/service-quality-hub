// Les deux vues, converties pour SQL Server.
//
//     DATABASE_URL=... node server/scripts/views-sqlserver.js            (affiche)
//     ... --apply      MSSQL_HOST/USER/PASSWORD/DATABASE                 (exécute)
//
// Les vues ne se transposent pas, elles se RÉÉCRIVENT : le corps est écrit à
// la main ci-dessous. Ce que le script automatise, c'est le CONTRÔLE — il lit
// la liste des colonnes que chaque vue expose côté PostgreSQL, la compare à ce
// que la version SQL Server produira, et refuse de continuer si elles
// diffèrent. Une colonne oubliée dans une vue ne se voit pas : elle se traduit
// par un champ vide à l'écran, des mois plus tard.
//
// ─────────────────────────────────────────────────────────────────────────────
// CE QUE LA RÉÉCRITURE SIMPLIFIE, ET POURQUOI C'EST LÉGITIME
//
// `tickets_with_cost` est, côté PostgreSQL, enveloppée QUATRE fois : chaque
// `CREATE OR REPLACE VIEW` qui ajoutait une colonne a reconstruit la vue autour
// de la précédente. C'est de l'accident, pas du sens. Tout cela dit :
//
//     SELECT <colonnes de tickets>,
//            COALESCE(NULLIF(SUM(ol.cost_approx), 0), t.cost_approx) AS real_cost
//
// La version SQL Server le dit en une fois, avec une sous-requête au lieu d'un
// GROUP BY — SQL Server exigerait sinon de citer les 46 colonnes dans le
// GROUP BY, là où PostgreSQL se contente de la clé primaire.
//
// Le comportement est identique, y compris sa subtilité : `NULLIF(..., 0)`
// signifie qu'une somme de lignes EXACTEMENT nulle retombe sur le coût de
// l'en-tête. (À ne pas confondre avec la règle du tableau de bord, qui vit
// dans `metrics.js` : là, une ligne chiffrée fait référence même à zéro. Les
// deux cohabitent depuis le début ; ce n'est pas à une conversion de moteur de
// trancher.)
// ─────────────────────────────────────────────────────────────────────────────

const fs = require('fs')
const path = require('path')
const knexFactory = require('knex')
const { configurerTypesPg, normaliserUuids } = require('../src/db/knex')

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
    // SQL Server rend les uuid en majuscules — voir normaliserUuids.
    postProcessResponse: normaliserUuids,
  })
}

// ─── Les recettes ────────────────────────────────────────────────────────────
//
// Chacune dit : quelles colonnes viennent de la table, lesquelles sont
// ajoutées, et avec quel corps. Les colonnes de table sont DÉDUITES de la vue
// source (celles qui ne sont pas des ajouts), donc ajouter une colonne à
// `tickets` la fait entrer dans la vue sans toucher à ce fichier.

const RECETTES = {
  tickets_with_cost: {
    ajouts: {
      real_cost:
        'COALESCE(NULLIF((SELECT SUM(ol.[cost_approx]) FROM [dbo].[occurrence_lines] ol ' +
        'WHERE ol.[occurrence_id] = t.[id]), 0), t.[cost_approx])',
    },
    corps: (colonnes, ajouts) =>
      `SELECT\n${colonnes.map(c => `  t.[${c}]`).concat(
        Object.entries(ajouts).map(([n, e]) => `  ${e} AS [${n}]`)).join(',\n')}\n` +
      `FROM [dbo].[tickets] t`,
  },

  tickets_with_users: {
    // `security_invoker='true'` côté PostgreSQL : la vue s'exécute avec les
    // droits de l'appelant, pour que la RLS s'y applique. Sans équivalent en
    // SQL Server, et sans objet : l'autorisation vit dans `policy.js` depuis
    // novembre 2026.
    ajouts: {
      created_by_name: 'cp.[full_name]',
      created_by_role: 'cp.[role]',
      assigned_to_name: 'ap.[full_name]',
    },
    corps: (colonnes, ajouts) =>
      `SELECT\n${colonnes.map(c => `  t.[${c}]`).concat(
        Object.entries(ajouts).map(([n, e]) => `  ${e} AS [${n}]`)).join(',\n')}\n` +
      `FROM [dbo].[tickets] t\n` +
      `  LEFT JOIN [dbo].[user_profiles] cp ON cp.[id] = t.[created_by]\n` +
      `  LEFT JOIN [dbo].[user_profiles] ap ON ap.[id] = t.[assigned_to]`,
  },
}

// ─── Génération ──────────────────────────────────────────────────────────────

async function colonnesDeLaVue(pg, nom) {
  return pg('information_schema.columns')
    .where({ table_schema: 'public', table_name: nom })
    .orderBy('ordinal_position')
    .pluck('column_name')
}

async function generer(pg) {
  const morceaux = []
  const rapport = []

  for (const [nom, recette] of Object.entries(RECETTES)) {
    const exposees = await colonnesDeLaVue(pg, nom)
    if (!exposees.length) {
      console.error(`La vue ${nom} est introuvable dans la source.`)
      process.exit(1)
    }
    const ajouts = Object.keys(recette.ajouts)
    const deLaTable = exposees.filter(c => !ajouts.includes(c))

    // Contrôle : tout ce qui n'est pas un ajout doit exister sur `tickets`.
    const colonnesTickets = await pg('information_schema.columns')
      .where({ table_schema: 'public', table_name: 'tickets' }).pluck('column_name')
    const orphelines = deLaTable.filter(c => !colonnesTickets.includes(c))
    if (orphelines.length) {
      console.error(`${nom} : colonnes sans équivalent sur tickets — ${orphelines.join(', ')}`)
      process.exit(1)
    }

    morceaux.push(
      `IF OBJECT_ID('dbo.${nom}', 'V') IS NOT NULL DROP VIEW [dbo].[${nom}];\nGO\n`)
    morceaux.push(
      `CREATE VIEW [dbo].[${nom}] AS\n${recette.corps(deLaTable, recette.ajouts)};\nGO\n`)

    rapport.push(`${nom} : ${deLaTable.length} colonnes de tickets + ${ajouts.length} ajoutée(s)`)
  }

  return { sql: morceaux.join('\n'), rapport }
}

/** Les vues de la cible rendent-elles les mêmes colonnes que la source ? */
async function comparer(pg, ms) {
  let echecs = 0
  for (const nom of Object.keys(RECETTES)) {
    const source = (await colonnesDeLaVue(pg, nom)).slice().sort()
    const arrivee = (await ms('information_schema.columns')
      .where({ table_schema: 'dbo', table_name: nom })
      .pluck('column_name')).slice().sort()

    const manquantes = source.filter(c => !arrivee.includes(c))
    const enTrop = arrivee.filter(c => !source.includes(c))
    const ok = manquantes.length === 0 && enTrop.length === 0
    console.log(`  ${ok ? 'OK   ' : 'ECHEC'}  ${nom} : ${arrivee.length} colonnes` +
      (ok ? '' : ` — manquantes: ${manquantes.join(', ')} | en trop: ${enTrop.join(', ')}`))
    if (!ok) echecs++
  }
  return echecs
}

async function main() {
  configurerTypesPg()
  const pg = knexFactory({ client: 'pg', connection: chaineSource(), pool: { min: 0, max: 3 } })

  let sql, rapport
  try {
    ({ sql, rapport } = await generer(pg))

    if (!process.argv.includes('--apply')) {
      process.stdout.write(sql)
      console.error('\n' + rapport.map(r => '  • ' + r).join('\n'))
      return
    }

    const ms = cible()
    try {
      const lots = sql.split(/^GO\s*$/im).map(s => s.trim()).filter(Boolean)
      for (const lot of lots) await ms.raw(lot)
      console.log(`${lots.length} lots exécutés sur ${process.env.MSSQL_DATABASE}.\n`)
      console.log('Mêmes colonnes des deux côtés ?')
      const echecs = await comparer(pg, ms)
      console.log(`\n${echecs === 0 ? 'TOUT PASSE' : echecs + ' ECHEC(S)'}`)
      process.exitCode = echecs ? 1 : 0
    } finally {
      await ms.destroy()
    }
  } finally {
    await pg.destroy()
  }
}

main().catch((e) => {
  console.error('ERREUR :', String(e.message).replace(/:\/\/[^@]*@/, '://*****@'))
  process.exitCode = 1
})
