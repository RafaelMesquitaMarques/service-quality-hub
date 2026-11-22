# Conversion du schéma vers SQL Server

État au 2026-11-22. Fait suite à [01-base-de-donnees.md](01-base-de-donnees.md),
qui pose la cible, et à [04-choix-query-builder.md](04-choix-query-builder.md),
qui disait ce que Knex ne règle PAS — ce document est ce « pas ».

## Ce qui est fait

Le schéma complet, converti et **exécuté sur un vrai SQL Server 2022**, avec la
collation de la cible (`SQL_Latin1_General_CP1_CI_AS`) : 15 tables, 74 lots,
toutes les contraintes et tous les index. Puis vérifié par un second script,
sur des cas qui ne se voient qu'à l'usage.

```bash
# Produit le SQL à partir du CATALOGUE de la base PostgreSQL
npm run schema:sqlserver -- --out schema.sql

# L'exécute sur une cible (MSSQL_HOST, MSSQL_USER, MSSQL_PASSWORD, MSSQL_DATABASE)
npm run schema:sqlserver -- --apply

# Vérifie qu'il se comporte comme on le croit
npm run verify:schema-sqlserver
```

Le schéma est lu dans le **catalogue**, pas dans un dump texte : les types, les
défauts, les contraintes et les index y sont déjà analysés, là où relire du SQL
à la main invite l'erreur silencieuse.

**Principe du script : ce qui ne peut pas être traduit fidèlement est SIGNALÉ,
jamais laissé de côté en silence.** Le rapport de fin est la partie qu'il faut
lire, pas le SQL.

## Pourquoi un SQL Server local

Le port 1433 est filtré depuis le poste, par nom **et** par adresse — vérifié
le 2026-11-22. Attendre l'ouverture du flux aurait mis la conversion derrière
une demande au TI.

Un conteneur `mcr.microsoft.com/mssql/server:2022-latest`, lancé avec la
collation de la cible, rend le même verdict : même moteur, même version, même
page de code. La dépendance quitte le chemin critique, et le SQL produit est
prêt à être exécuté sur le DEV le jour où le flux s'ouvre.

## Les neuf décisions

Aucune n'est un détail de frappe ; chacune change quelque chose.

| | |
|---|---|
| `uuid` → `uniqueidentifier`, `gen_random_uuid()` → `NEWID()` | 29 colonnes |
| `timestamptz` → `datetimeoffset` | 29 colonnes |
| **toutes les colonnes texte en `nvarchar`** | jamais `varchar` — voir plus bas |
| `numeric` sans précision → `decimal(18,2)` | 3 colonnes de montants |
| `jsonb` → `nvarchar(max)` + `CHECK ISJSON` | `saved_reports.config` |
| défaut `auth.uid()` abandonné | la couche API pose `owner_id` depuis la session |
| FK vers `auth.users` abandonnée | schéma propre à Supabase |
| séquence `occurrence_no` recréée | `START WITH 2872`, la série continue |
| index plein texte GIN abandonné | rien ne l'interroge |

### `nvarchar`, et la preuve

La collation cible est insensible à la casse mais en **page de code 1252**. Un
`varchar` y remplacerait silencieusement par « ? » tout caractère hors de ce
jeu — et les occurrences sont saisies par copier-coller depuis Word et des
courriels.

Le script de vérification ne se contente pas de compter les colonnes : il écrit
`Sonde → accentué ñ 日本` et le relit. Identique. C'est le contrôle qui ne peut
se faire qu'en écrivant.

### Les colonnes fiscales cessent d'être du code

`date_yyyy_mm`, `fiscal_year` et `fiscal_month` étaient produites par un
déclencheur plpgsql. Elles deviennent des colonnes **calculées et persistées** :
la règle de Foliot — décembre est le mois fiscal 1 de l'année suivante — est
dans la définition de la colonne, et aucune écriture ne peut plus les mettre en
contradiction avec la date.

Un piège au passage : `CONVERT(char(10), date, 23)` est tenu pour **non
déterministe** par SQL Server, qui refuse alors de persister la colonne. La
formule passe donc par `YEAR` et `MONTH`, qui le sont.

### `NULL` et la chaîne vide, la même case

PostgreSQL portait l'unicité des revenus sur une **expression** :
`UNIQUE (fiscal_year, fiscal_month, COALESCE(plant, ''))`. SQL Server n'indexe
pas une expression. Une colonne calculée persistée rend la même clé — et elle
rend surtout **visible** la règle dont dépend toute la tranche des revenus.

Elle doit être **bornée** (`nvarchar(400)`) : `plant` est un `text` sans limite
côté PostgreSQL, mais une clé d'index SQL Server ne peut pas être en
`nvarchar(max)`.

## Ce qui a surpris : les chemins de cascade multiples

**SQL Server refuse qu'une table soit atteinte deux fois par une même
suppression.** PostgreSQL l'accepte sans broncher.

Ici le conflit est réel : en supprimant une occurrence, `ticket_photos` est
atteinte **directement** par `ticket_id` (CASCADE) **et** par
`occurrence_lines.line_id` (SET NULL). Le serveur refuse la seconde clé
étrangère — avec un **message vide**, ce qui rend la panne d'autant plus
déroutante.

La clé `ticket_photos_line_id_fkey` part donc **sans action**, et le code
compense : `deleteLine` détache les photos (`line_id` à NULL) **avant** de
supprimer la ligne. Même comportement qu'avant, et valable sur les deux
moteurs — PostgreSQL le faisait seul, il le fait maintenant explicitement.

Ce n'est pas un détail de schéma : **sans la compensation, supprimer une ligne
qui porte des photos échouerait sur la base cible, et nulle part ailleurs.**

## Ce qui reste

- **Les vues** `tickets_with_cost` et `tickets_with_users` : du SQL à
  réécrire, pas à transposer. Toutes les lectures d'occurrences en dépendent.
- **Les données** : 20 209 lignes. Un autre script, et un autre problème —
  l'ordre des tables, les identifiants à préserver, les dates.
- **Les politiques RLS** : elles n'ont plus lieu d'être, l'autorisation vit
  dans `server/src/auth/policy.js` depuis novembre 2026.
- **`DB_CLIENT=mssql`** : faire tourner la couche API sur ce schéma, et
  repasser les suites de vérification dessus.
