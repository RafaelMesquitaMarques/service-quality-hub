// Le convertisseur de schéma n'avait aucun test, et c'est ce qui a permis au
// défaut du 2026-11-25 de passer : les 63 contraintes DEFAULT manquaient sur
// le DEV et la QA, et rien ne s'en est aperçu avant la première tentative de
// création depuis l'application.
//
// Ces contrôles ne vérifient pas la conversion entière — ils verrouillent la
// règle qui manquait : ce qui rend le schéma produit INUTILISABLE doit arrêter
// le script, pas finir dans un rapport que personne ne relit.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { typeSqlServer, defautSqlServer } = require('../schema-sqlserver.js')

const rapportVide = () => ({ decisions: [], aTraiter: [], sequences: [], bloquants: [] })

const colonne = (extra = {}) => ({
  table_name: 'departments',
  column_name: 'updated_at',
  data_type: 'timestamp with time zone',
  is_nullable: 'NO',
  ...extra,
})

// ─── Les treize formes réellement présentes en production ───────────────────
//
// Relevées le 2026-11-25 dans information_schema.columns du projet Supabase.
// Si l'une cesse d'être traduite, le schéma repart cassé — et comme la
// conversion ne tourne qu'une fois tous les six mois, personne ne s'en
// souviendra.

const DEFAUTS_REELS = [
  ['now()', 'SYSDATETIMEOFFSET()'],
  ['gen_random_uuid()', 'NEWID()'],
  ['true', '1'],
  ['false', '0'],
  ['0', '0'],
  ["'todo'::text", "'todo'"],
  ["'fr'::bpchar", "'fr'"],
  ["'quality_review'::character varying", "'quality_review'"],
  ["'private'::character varying", "'private'"],
  ["'not_started'::character varying", "'not_started'"],
]

for (const [source, attendu] of DEFAUTS_REELS) {
  test(`défaut « ${source} » → ${attendu}`, () => {
    const rapport = rapportVide()
    assert.equal(defautSqlServer(colonne({ column_default: source }), rapport), attendu)
    assert.deepEqual(rapport.bloquants, [], 'une forme connue ne bloque rien')
    assert.deepEqual(rapport.aTraiter, [], 'ni ne demande un traitement manuel')
  })
}

// ─── La règle nouvelle ──────────────────────────────────────────────────────

test('un défaut inconnu sur une colonne NOT NULL BLOQUE', () => {
  const rapport = rapportVide()
  const col = colonne({ column_default: 'quelque_chose_de_nouveau()', is_nullable: 'NO' })

  assert.equal(defautSqlServer(col, rapport), null)
  assert.equal(rapport.bloquants.length, 1)
  assert.match(rapport.bloquants[0], /NOT NULL/)
  assert.match(rapport.bloquants[0], /departments\.updated_at/)
})

test('le même défaut sur une colonne NULLABLE ne bloque pas', () => {
  const rapport = rapportVide()
  const col = colonne({ column_default: 'quelque_chose_de_nouveau()', is_nullable: 'YES' })

  assert.equal(defautSqlServer(col, rapport), null)
  assert.deepEqual(rapport.bloquants, [], 'la perte est réelle mais n\'empêche pas d\'écrire')
  assert.equal(rapport.aTraiter.length, 1, 'elle reste signalée')
})

test('auth.uid() est abandonné EXPRÈS, même sur une colonne NOT NULL', () => {
  const rapport = rapportVide()
  const col = colonne({
    table_name: 'saved_reports', column_name: 'owner_id',
    column_default: 'auth.uid()', is_nullable: 'NO',
  })

  assert.equal(defautSqlServer(col, rapport), null)
  assert.deepEqual(rapport.bloquants, [],
    'la couche API pose la valeur depuis la session : c\'est une décision, pas une perte')
  assert.equal(rapport.decisions.length, 1)
})

test('une séquence ne bloque pas : elle est émise après les tables', () => {
  const rapport = rapportVide()
  const col = colonne({
    table_name: 'tickets', column_name: 'occurrence_no',
    column_default: "nextval('tickets_occurrence_no_seq'::regclass)", is_nullable: 'NO',
  })

  assert.equal(defautSqlServer(col, rapport), null)
  assert.deepEqual(rapport.bloquants, [])
  assert.equal(rapport.sequences.length, 1)
  assert.equal(rapport.sequences[0].nom, 'tickets_occurrence_no_seq')
})

test('un type sans correspondance BLOQUE : la colonne serait absente', () => {
  const rapport = rapportVide()
  const col = colonne({ data_type: 'tsvector', column_default: null })

  assert.equal(typeSqlServer(col, rapport), null)
  assert.equal(rapport.bloquants.length, 1)
  assert.match(rapport.bloquants[0], /ABSENTE/)
})
