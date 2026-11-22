// Tests de la configuration d'accès SQL. Aucune connexion n'est ouverte :
// `buildConfig` est pur, et Knex construit ses requêtes sans joindre la base.

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import db from '../knex.js'
import knexFactory from 'knex'
import { createRequire } from 'node:module'

// Pour inspecter le décodeur réellement pose sur le pilote pg.
const require_ = createRequire(import.meta.url)

const { buildConfig, DIALECTS } = db
const URL = 'postgresql://user:motdepasse@exemple.invalid:5432/base'

describe('buildConfig', () => {
  test('PostgreSQL par défaut', () => {
    const c = buildConfig({ DATABASE_URL: URL })
    assert.equal(c.client, 'pg')
    assert.equal(c.connection, URL)
  })

  test('le dialecte vient de l environnement', () => {
    assert.equal(buildConfig({ DATABASE_URL: URL, DB_CLIENT: 'mssql' }).client, 'mssql')
  })

  test('un dialecte inconnu lève, en disant lesquels sont acceptés', () => {
    assert.throws(
      () => buildConfig({ DATABASE_URL: URL, DB_CLIENT: 'oracle' }),
      /inconnu.*pg, mssql/s)
  })

  test('une chaîne de connexion absente lève, en rappelant le piège IPv6', () => {
    // La connexion directe de l hébergeur actuel n a pas d enregistrement A :
    // elle expire au lieu de refuser, ce qui ressemble à un mot de passe faux.
    assert.throws(() => buildConfig({}), /Session pooler/)
  })

  test('les tailles de pool sont réglables et numériques', () => {
    const c = buildConfig({ DATABASE_URL: URL, DB_POOL_MIN: '2', DB_POOL_MAX: '25' })
    assert.equal(c.pool.min, 2)
    assert.equal(c.pool.max, 25)
    assert.equal(typeof c.pool.max, 'number')
  })

  test('valeurs par défaut du pool', () => {
    const c = buildConfig({ DATABASE_URL: URL })
    assert.equal(c.pool.min, 0)
    assert.equal(c.pool.max, 10)
    assert.ok(c.pool.acquireTimeoutMillis > 0)
  })

  test('chaque dialecte déclaré a un pilote et un port', () => {
    for (const [nom, d] of Object.entries(DIALECTS)) {
      assert.ok(d.driver, nom)
      assert.ok(Number.isInteger(d.defaultPort), nom)
    }
  })
})

describe('portabilité du dialecte', () => {
  // La promesse du choix de Knex, vérifiée plutôt que supposée : la MÊME
  // expression produit le SQL de chaque moteur. Le pilote n est pas nécessaire
  // pour construire une requête, seulement pour l exécuter.
  const requete = (client) =>
    knexFactory({ client })
      .select('id', 'quality_issue')
      .from('tickets')
      .where('fiscal_year', 2026)
      .limit(5)
      .toString()

  test('PostgreSQL : guillemets et LIMIT', () => {
    const sql = requete('pg')
    assert.match(sql, /"tickets"/)
    assert.match(sql, /limit 5/)
  })

  test('SQL Server : crochets et TOP', () => {
    const sql = requete('mssql')
    assert.match(sql, /\[tickets\]/)
    assert.match(sql, /top \(5\)/)
    assert.doesNotMatch(sql, /limit/)
  })

  test('les paramètres sont liés, pas concaténés', () => {
    // Protection contre l injection : la valeur ne doit pas finir collée dans
    // le texte de la requête.
    const mechant = "O'Brien; DROP TABLE tickets"
    const q = knexFactory({ client: 'pg' })
      .select('*').from('tickets').where('quality_issue', mechant)

    // Forme générique : l emplacement est un « ? ».
    const { sql, bindings } = q.toSQL()
    assert.match(sql, /= \?$/)
    assert.deepEqual(bindings, [mechant])
    assert.doesNotMatch(sql, /DROP TABLE/)

    // Forme native du dialecte : PostgreSQL numérote ses paramètres.
    const natif = q.toSQL().toNative()
    assert.match(natif.sql, /\$1/)
    assert.deepEqual(natif.bindings, [mechant])
    assert.doesNotMatch(natif.sql, /DROP TABLE/)
  })
})

describe('colonnes DATE', () => {
  test('une colonne date revient en chaine, jamais en objet Date', () => {
    // Par defaut le pilote pg rend une colonne `date` en objet Date a minuit
    // LOCAL. Serialise en JSON, ce minuit local redevient un instant UTC :
    // selon le fuseau du serveur, la date envoyee au navigateur recule d un
    // jour. C est le bogue des dates a J-1, que le client a deja paye une fois.
    //
    // Constate le 2026-11-22 contre la vraie base : meeting_date valant
    // 2099-12-31 revenait en « Thu Dec 31 2099 00:00:00 GMT-0500 ».
    assert.equal(db.configurerTypesPg(), true)

    const decodeur = require_('pg').types.getTypeParser(db.OID_DATE)
    assert.equal(decodeur('2099-12-31'), '2099-12-31')
    assert.equal(typeof decodeur('2026-11-22'), 'string')
  })

  test('poser le decodeur deux fois est sans effet', () => {
    db.configurerTypesPg()
    db.configurerTypesPg()
    assert.equal(require_('pg').types.getTypeParser(db.OID_DATE)('2026-11-22'), '2026-11-22')
  })
})

describe('casse des identifiants', () => {
  const MAJ = '06D72916-F75B-4941-83B8-0523A087C287'
  const min = MAJ.toLowerCase()

  test('SQL Server rend les uuid en MAJUSCULES, on les ramene en minuscules', () => {
    // Sans cela, `record.created_by === user.id` serait FAUX sur SQL Server :
    // l identifiant du compte vient du jeton (minuscules), celui de la ligne
    // de la base (majuscules). Le createur d une occurrence ne pourrait plus
    // la modifier, et rien ne le dirait.
    assert.equal(db.normaliserUuids(MAJ), min)
  })

  test('les objets et les tableaux sont parcourus', () => {
    assert.deepEqual(db.normaliserUuids({ id: MAJ, n: 3 }), { id: min, n: 3 })
    assert.deepEqual(db.normaliserUuids([{ id: MAJ }]), [{ id: min }])
    assert.deepEqual(db.normaliserUuids({ a: { b: [MAJ] } }), { a: { b: [min] } })
  })

  test('ce qui n est pas un uuid n est pas touche', () => {
    assert.equal(db.normaliserUuids('PORTE RAYEE'), 'PORTE RAYEE')
    assert.equal(db.normaliserUuids('2026-11-22'), '2026-11-22')
    assert.equal(db.normaliserUuids(42), 42)
    assert.equal(db.normaliserUuids(null), null)
  })

  test('les dates restent des dates', () => {
    const d = new Date('2026-11-22T00:00:00Z')
    assert.equal(db.normaliserUuids(d), d)
  })

  test('le traitement n est pose QUE sur mssql', () => {
    const pg = buildConfig({ DATABASE_URL: URL })
    const ms = buildConfig({ DATABASE_URL: URL, DB_CLIENT: 'mssql' })
    assert.equal('postProcessResponse' in pg, false)
    assert.equal(typeof ms.postProcessResponse, 'function')
  })
})
