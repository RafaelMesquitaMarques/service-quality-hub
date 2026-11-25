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
const { configurerTypesPg, normaliserMssql, COLONNES_DATE } = require('../src/db/knex')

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

    // ── 7 bis. Les valeurs par défaut existent-elles vraiment ? ────────────
    //
    // LE CONTRÔLE QUI MANQUAIT, et qui aurait épargné le 2026-11-25. Les 63
    // contraintes DEFAULT n'existaient pas sur le DEV ni sur la QA, et rien
    // ici ne pouvait s'en apercevoir : regardez les insertions ci-dessus,
    // elles posent toutes `id: trx.raw('NEWID()')` à la main. Le chargement
    // fait pareil, en fournissant chaque colonne explicitement. Le défaut
    // manquant était donc contourné partout — sauf par l'application, qui
    // elle n'envoie que les colonnes métier et répond 500.
    //
    // D'où la règle : insérer comme l'APPLICATION insère. Pas d'id, pas
    // d'horodatage, pas de booléen — seulement ce que l'utilisateur saisit.
    console.log('\n7 bis. Insertion « comme l application » (sans id ni horodatage)')
    const SANS_DEFAUT = [
      ['brands', { name: 'Sonde defaut' }, ['id', 'active', 'created_at', 'updated_at']],
      ['departments', { name: 'Sonde defaut' }, ['id', 'active', 'created_at', 'updated_at']],
      ['categories', { name: 'Sonde defaut' }, ['id', 'active', 'created_at', 'updated_at']],
      ['clients', { name: 'Sonde defaut' }, ['id', 'active', 'created_at', 'updated_at']],
      ['plants', { name: 'Sonde defaut' }, ['id', 'active', 'created_at']],
      ['meetings', { meeting_date: '2099-01-15' }, ['id', 'type', 'created_at']],
      ['tickets', { quality_issue: 'Sonde defaut', issue_reception_date: '2026-11-22' },
        ['id', 'status', 'notification_sent', 'occurrence_no', 'created_at', 'updated_at']],
    ]
    for (const [table, saisie, attendues] of SANS_DEFAUT) {
      await annule(db, async (trx) => {
        let row = null
        let erreur = null
        try {
          ;[row] = await trx(table).insert(saisie).returning(attendues)
        } catch (e) {
          erreur = e.message
        }
        verifier(`${table} : insertion sans les colonnes techniques`, !erreur,
          erreur ? erreur.split('\n')[0].slice(0, 120) : '')
        if (!row) return
        const vides = attendues.filter(c => row[c] === null || row[c] === undefined)
        verifier(`${table} : chaque colonne technique est remplie`, vides.length === 0,
          vides.length ? 'laissées à NULL : ' + vides.join(', ') : attendues.join(', '))
      })
    }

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

    // ── 8bis. La liste des colonnes DATE est-elle toujours juste ? ─────────
    //
    // `normaliserMssql` rend les colonnes DATE en chaîne AAAA-MM-JJ, et il les
    // reconnaît par leur NOM — `postProcessResponse` ne reçoit que des lignes,
    // sans leur typage. La règle n'est sûre que tant que ces noms ne désignent
    // nulle part ailleurs une colonne d'un autre type. Ajouter une colonne
    // pourrait la rendre fausse en silence : d'où ce contrôle.
    console.log('\n8bis. Les colonnes DATE, reconnues par leur nom')
    const typesParNom = {}
    for (const c of await db('information_schema.columns')
      .where({ table_schema: 'dbo' })
      .whereIn('data_type', ['date', 'datetimeoffset', 'datetime2', 'datetime', 'time'])
      .select('table_name', 'column_name', 'data_type')) {
      ;(typesParNom[c.column_name] = typesParNom[c.column_name] || new Set()).add(c.data_type)
    }

    const vraiesDates = Object.entries(typesParNom)
      .filter(([, t]) => t.has('date')).map(([n]) => n).sort()
    const connues = [...COLONNES_DATE].sort()
    verifier('la liste du code correspond aux colonnes date de la base',
      JSON.stringify(vraiesDates) === JSON.stringify(connues),
      `base : ${vraiesDates.join(', ')} | code : ${connues.join(', ')}`)

    const ambigus = Object.entries(typesParNom)
      .filter(([, t]) => t.has('date') && t.size > 1)
      .map(([n, t]) => `${n} (${[...t].join('/')})`)
    verifier('aucun de ces noms ne désigne ailleurs une colonne d un autre type',
      ambigus.length === 0, ambigus.join(', ') || 'aucune ambiguïté')

    // ── 9. Les données chargées, comparées LIGNE À LIGNE ───────────────────
    //
    // Compter les lignes ne prouve rien sur leur contenu. Ici on compare les
    // deux bases occurrence par occurrence, sur les trois choses qui peuvent
    // avoir bougé en chemin : les colonnes fiscales (que SQL Server RECALCULE
    // au lieu de les recevoir), le coût rendu par la vue, et les caractères.
    const pg2 = source()
    if (!pg2) {
      console.log('\n9. (pas de DATABASE_URL — comparaison des données sautée)')
    } else {
      try {
        const chargees = Number((await db('tickets').count({ n: '*' }).first()).n)
        if (chargees === 0) {
          console.log('\n9. (aucune donnée chargée — comparaison sautée)')
        } else {
          console.log(`\n9. Données : ${chargees} occurrences comparées des deux côtés`)

          // ── Les colonnes fiscales : calculées ici, reçues là-bas ──────────
          //
          // Le contrôle le plus parlant du lot. PostgreSQL les STOCKE (un
          // déclencheur les a écrites) ; SQL Server les CALCULE à partir de la
          // seule date. S'ils tombent d'accord sur 2574 lignes réelles, la
          // formule est juste — pas seulement sur trois cas choisis.
          const colsFiscales = ['id', 'date_yyyy_mm', 'fiscal_year', 'fiscal_month']
          const sourceFiscal = new Map(
            (await pg2('tickets').select(colsFiscales)).map(r => [r.id, r]))
          const cibleFiscal = await db('tickets').select(colsFiscales)

          let ecarts = []
          for (const c of cibleFiscal) {
            const s = sourceFiscal.get(c.id)
            if (!s) { ecarts.push(`${c.id} absente de la source`); continue }
            const memeYm = String(s.date_yyyy_mm || '').trim() === String(c.date_yyyy_mm || '').trim()
            if (!memeYm || s.fiscal_year !== c.fiscal_year || s.fiscal_month !== c.fiscal_month) {
              ecarts.push(`${c.id} : ${s.date_yyyy_mm}/${s.fiscal_year}/${s.fiscal_month} ≠ ` +
                `${c.date_yyyy_mm}/${c.fiscal_year}/${c.fiscal_month}`)
            }
          }
          verifier('les colonnes fiscales recalculées valent les stockées',
            ecarts.length === 0, ecarts.length ? ecarts.slice(0, 3).join(' | ') : `${cibleFiscal.length} lignes`)

          // ── La date elle-même n'a pas glissé ──────────────────────────────
          const sourceDates = new Map(
            (await pg2('tickets').whereNotNull('issue_reception_date')
              .select('id', 'issue_reception_date')).map(r => [r.id, String(r.issue_reception_date).slice(0, 10)]))
          const cibleDates = await db('tickets').whereNotNull('issue_reception_date')
            .select('id', 'issue_reception_date')
          const datesEcart = cibleDates.filter(c => {
            const s = sourceDates.get(c.id)
            const v = c.issue_reception_date instanceof Date
              ? c.issue_reception_date.toISOString().slice(0, 10)
              : String(c.issue_reception_date).slice(0, 10)
            return s && s !== v
          })
          verifier('aucune date de réception n a glissé d un jour',
            datesEcart.length === 0, `${cibleDates.length} dates`)

          // ── Le coût rendu par la vue ──────────────────────────────────────
          const sourceCout = new Map(
            (await pg2('tickets_with_cost').select('id', 'real_cost'))
              .map(r => [r.id, r.real_cost === null ? null : Number(r.real_cost)]))
          const cibleCout = await db('tickets_with_cost').select('id', 'real_cost')
          const coutEcart = cibleCout.filter(c => {
            const s = sourceCout.get(c.id)
            const v = c.real_cost === null ? null : Number(c.real_cost)
            if (s === null && v === null) return false
            if (s === null || v === null) return true
            return Math.abs(s - v) > 0.005
          })
          verifier('real_cost identique sur toutes les occurrences',
            coutEcart.length === 0,
            coutEcart.length ? coutEcart.slice(0, 3).map(c => c.id).join(', ') : `${cibleCout.length} lignes`)

          // ── Les caractères hors CP1252, sur les VRAIES données ────────────
          //
          // Le relevé du 2026-11-19 en comptait deux : la flèche « → ».
          const horsJeu = await pg2('tickets')
            .whereRaw("quality_issue ~ '[^\\x00-\\xFF]'")
            .select('id', 'quality_issue')
          if (horsJeu.length === 0) {
            console.log('  (aucun caractère hors CP1252 dans les données — contrôle sauté)')
          } else {
            const ids = horsJeu.map(r => r.id)
            const arrivee = new Map(
              (await db('tickets').whereIn('id', ids).select('id', 'quality_issue'))
                .map(r => [r.id, r.quality_issue]))
            const abimes = horsJeu.filter(r => arrivee.get(r.id) !== r.quality_issue)
            verifier(`les ${horsJeu.length} textes hors CP1252 sont intacts`,
              abimes.length === 0,
              abimes.length ? JSON.stringify(arrivee.get(abimes[0].id)) : JSON.stringify(horsJeu[0].quality_issue.slice(0, 40)))
          }

          // ── Les montants n'ont pas été arrondis autrement ─────────────────
          const sommeSource = Number((await pg2('occurrence_lines').sum({ s: 'cost_approx' }).first()).s || 0)
          const sommeCible = Number((await db('occurrence_lines').sum({ s: 'cost_approx' }).first()).s || 0)
          verifier('la somme des coûts de ligne est identique au cent près',
            Math.abs(sommeSource - sommeCible) < 0.005,
            `${sommeSource.toFixed(2)} vs ${sommeCible.toFixed(2)}`)
        }
      } finally {
        await pg2.destroy()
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
