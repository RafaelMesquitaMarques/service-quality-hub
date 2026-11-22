// Vérification du schéma converti, contre un vrai SQL Server.
//
//     MSSQL_HOST=... MSSQL_USER=... MSSQL_PASSWORD=... MSSQL_DATABASE=checkmate \
//     node server/scripts/verify-schema-sqlserver.js
//
// Ce que `schema-sqlserver.js --apply` prouve : que le SQL passe. Ce que ce
// script-ci prouve : qu'il fait ce qu'on croit. Ce n'est pas la même chose, et
// les trois contrôles qui comptent portent sur des pièges qui ne se voient
// qu'à l'usage.
//
// SÛRETÉ : tout ce qui écrit se passe dans une transaction annulée. Le script
// peut donc tourner contre une base en service — mais il est fait pour une
// base VIDE, fraîchement convertie.

const fs = require('fs')
const path = require('path')
const knexFactory = require('knex')
const { configurerTypesPg } = require('../src/db/knex')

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
  })
}

/** La source, pour la comparaison des vues. Facultative. */
function source() {
  let url = process.env.DATABASE_URL
  if (!url) {
    const repli = path.join(process.env.USERPROFILE || process.env.HOME || '', '.checkmate', 'supabase-db-url.txt')
    if (fs.existsSync(repli)) {
      const m = fs.readFileSync(repli, 'utf8').match(/postgres(?:ql)?:\/\/\S+/)
      if (m) url = m[0]
    }
  }
  if (!url) return null
  configurerTypesPg()
  return knexFactory({ client: 'pg', connection: url, pool: { min: 0, max: 2 } })
}

// Les quatre formes que prend le coût d'une occurrence. La troisième est la
// subtilité du `NULLIF` : une somme de lignes EXACTEMENT nulle retombe sur le
// coût de l'en-tête — ce n'est pas la même chose que « pas de lignes ».
const FORMES_COUT = [
  { nom: 'aucune ligne', entete: 100, lignes: [], attendu: 100 },
  { nom: 'lignes chiffrées', entete: 100, lignes: [30, 20], attendu: 50 },
  { nom: 'somme des lignes EXACTEMENT nulle', entete: 100, lignes: [40, -40], attendu: 100 },
  { nom: 'lignes sans montant', entete: 100, lignes: [null, null], attendu: 100 },
]

let echecs = 0
function verifier(nom, ok, detail = '') {
  console.log(`  ${ok ? 'OK   ' : 'ECHEC'}  ${nom}${detail ? '   — ' + detail : ''}`)
  if (!ok) echecs++
}

const ROLLBACK = '__ROLLBACK_VOULU__'
async function annule(db, travail) {
  try {
    await db.transaction(async (trx) => { await travail(trx); throw new Error(ROLLBACK) })
  } catch (e) { if (e.message !== ROLLBACK) throw e }
}

async function main() {
  const db = cible()
  try {
    const collation = (await db.raw("SELECT CONVERT(nvarchar(128), DATABASEPROPERTYEX(DB_NAME(), 'Collation')) AS c"))[0].c
    console.log(`Base ${process.env.MSSQL_DATABASE} — collation ${collation}\n`)

    // ── 1. Inventaire ───────────────────────────────────────────────────────
    console.log('1. Inventaire')
    const tables = await db('information_schema.tables')
      .where({ table_schema: 'dbo', table_type: 'BASE TABLE' }).pluck('table_name')
    verifier('les quinze tables sont là', tables.length === 15, `${tables.length} tables`)

    // ── 2. nvarchar PARTOUT ─────────────────────────────────────────────────
    //
    // La collation est en page de code 1252. Un `varchar` remplacerait
    // silencieusement par « ? » tout caractère hors de ce jeu — et les
    // occurrences sont saisies par copier-coller depuis Word et des courriels.
    console.log('\n2. Aucune colonne varchar')
    const varchars = await db('information_schema.columns')
      .where({ table_schema: 'dbo' })
      .whereIn('data_type', ['varchar', 'char', 'text'])
      .select('table_name', 'column_name', 'data_type')
    verifier('aucune colonne en varchar/char/text', varchars.length === 0,
      varchars.map(c => `${c.table_name}.${c.column_name}:${c.data_type}`).join(', ') || 'aucune')

    // ── 3. Le caractère qui disparaît ───────────────────────────────────────
    //
    // Le contrôle décisif, et il ne se fait qu'en écrivant. La flèche « → »
    // (U+2192) existe deux fois dans les données de production.
    console.log('\n3. Un caractère hors CP1252 survit à l aller-retour')
    await annule(db, async (trx) => {
      const texte = 'Sonde → accentué ñ 日本'
      await trx('brands').insert({ id: trx.raw('NEWID()'), name: texte })
      const relu = await trx('brands').where('name', 'like', 'Sonde%').first('name')
      verifier('le texte revient identique', relu && relu.name === texte,
        relu ? JSON.stringify(relu.name) : 'rien relu')
    })

    // ── 4. Les colonnes fiscales se calculent toutes seules ────────────────
    //
    // Elles étaient produites par un déclencheur plpgsql ; ce sont désormais
    // des colonnes calculées persistées. La règle de Foliot : décembre est le
    // mois fiscal 1 de l'année SUIVANTE.
    console.log('\n4. Colonnes fiscales calculées')
    await annule(db, async (trx) => {
      for (const [date, fy, fm, ym] of [
        ['2025-12-15', 2026, 1, '2025-12'],
        ['2026-01-10', 2026, 2, '2026-01'],
        ['2026-11-30', 2026, 12, '2026-11'],
      ]) {
        const [row] = await trx('tickets')
          .insert({ id: trx.raw('NEWID()'), issue_reception_date: date, quality_issue: 'Sonde' })
          .returning(['fiscal_year', 'fiscal_month', 'date_yyyy_mm'])
        verifier(`${date} → FY${fy} M${fm} ${ym}`,
          row.fiscal_year === fy && row.fiscal_month === fm && row.date_yyyy_mm === ym,
          `FY${row.fiscal_year} M${row.fiscal_month} ${row.date_yyyy_mm}`)
      }
    })

    // ── 5. NULL et la chaîne vide sont la MÊME case ────────────────────────
    //
    // PostgreSQL portait l'unicité sur COALESCE(plant, ''). La colonne
    // calculée doit rendre exactement la même clé — c'est la règle dont dépend
    // toute la tranche des revenus.
    console.log('\n5. Revenus : NULL et la chaîne vide se heurtent')
    await annule(db, async (trx) => {
      await trx('monthly_revenue').insert({ id: trx.raw('NEWID()'), fiscal_year: 2099, fiscal_month: 1, plant: null, revenue: 1 })
      let refuse = false
      try {
        await trx('monthly_revenue').insert({ id: trx.raw('NEWID()'), fiscal_year: 2099, fiscal_month: 1, plant: '', revenue: 2 })
      } catch (e) { refuse = /duplicate|unique/i.test(e.message) }
      verifier('la seconde insertion est refusée par l index unique', refuse)
    })

    // ── 6. La cascade, et ce qui n en fait plus partie ─────────────────────
    console.log('\n6. Cascade de suppression')
    const cascades = await db.raw(`
      SELECT fk.name AS nom, OBJECT_NAME(fk.parent_object_id) AS enfant,
             OBJECT_NAME(fk.referenced_object_id) AS parent, fk.delete_referential_action_desc AS action
      FROM sys.foreign_keys fk ORDER BY parent, enfant`)
    const versTickets = cascades.filter(c => c.parent === 'tickets' && c.action === 'CASCADE')
    verifier('les enfants de tickets cascadent', versTickets.length >= 3,
      versTickets.map(c => c.enfant).join(', '))
    const photosLigne = cascades.find(c => c.nom === 'ticket_photos_line_id_fkey')
    verifier('la clé photos → ligne n a PLUS d action (chemins multiples)',
      photosLigne && photosLigne.action === 'NO_ACTION',
      photosLigne ? photosLigne.action : 'clé absente')

    // ── 7. Le numéro d occurrence continue la série ────────────────────────
    console.log('\n7. Numéro d occurrence')
    await annule(db, async (trx) => {
      const [row] = await trx('tickets')
        .insert({ id: trx.raw('NEWID()'), quality_issue: 'Sonde numero', issue_reception_date: '2026-11-22' })
        .returning(['occurrence_no'])
      verifier('un numéro est attribué, au-delà de l existant', Number(row.occurrence_no) > 2500,
        String(row.occurrence_no))
    })

    // ── 8. Les vues rendent-elles la même chose que PostgreSQL ? ───────────
    //
    // Mêmes entrées, les deux moteurs, même sortie. C'est la seule façon de
    // savoir si la réécriture de `tickets_with_cost` — quatre enveloppes
    // ramenées à une sous-requête — dit toujours la même chose.
    console.log('\n8. tickets_with_cost : les deux moteurs, les mêmes entrées')
    const pg = source()
    if (!pg) {
      console.log('  (pas de DATABASE_URL — comparaison sautée)')
    } else {
      try {
        for (const forme of FORMES_COUT) {
          const lus = {}

          // Côté SQL Server.
          await annule(db, async (trx) => {
            const [t] = await trx('tickets')
              .insert({ id: trx.raw('NEWID()'), quality_issue: 'Sonde vue',
                issue_reception_date: '2026-11-22', cost_approx: forme.entete })
              .returning(['id'])
            for (const montant of forme.lignes) {
              await trx('occurrence_lines').insert({
                id: trx.raw('NEWID()'), occurrence_id: t.id, cost_approx: montant,
              })
            }
            const vue = await trx('tickets_with_cost').where({ id: t.id }).first('real_cost')
            lus.mssql = vue ? Number(vue.real_cost) : null
          })

          // Côté PostgreSQL, exactement les mêmes entrées.
          try {
            await pg.transaction(async (trx) => {
              const [t] = await trx('tickets')
                .insert({ quality_issue: 'Sonde vue', issue_reception_date: '2026-11-22',
                  cost_approx: forme.entete })
                .returning(['id'])
              for (const montant of forme.lignes) {
                await trx('occurrence_lines').insert({ occurrence_id: t.id, cost_approx: montant })
              }
              const vue = await trx('tickets_with_cost').where({ id: t.id }).first('real_cost')
              lus.pg = vue ? Number(vue.real_cost) : null
              throw new Error(ROLLBACK)
            })
          } catch (e) { if (e.message !== ROLLBACK) throw e }

          verifier(`${forme.nom}`,
            lus.mssql === forme.attendu && lus.pg === forme.attendu,
            `SQL Server ${lus.mssql} / PostgreSQL ${lus.pg} / attendu ${forme.attendu}`)
        }
      } finally {
        await pg.destroy()
      }
    }

    console.log(`\n${echecs === 0 ? 'TOUT PASSE' : echecs + ' ECHEC(S)'}`)
  } finally {
    await db.destroy()
    process.exitCode = echecs ? 1 : 0
  }
}

main().catch((e) => {
  console.error('ERREUR :', String(e.message))
  process.exitCode = 1
})
