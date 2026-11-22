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

## Les vues — **FAIT le 2026-11-22**

```bash
npm run views:sqlserver             # affiche le SQL
npm run views:sqlserver -- --apply  # l'exécute, puis compare les colonnes
```

Les vues ne se transposent pas, elles se **réécrivent**. Le corps est écrit à
la main ; ce que le script automatise, c'est le **contrôle** — il lit la liste
des colonnes exposées côté PostgreSQL et refuse de continuer si la version
SQL Server n'en produit pas exactement autant. Une colonne oubliée dans une vue
ne se voit pas : elle se traduit par un champ vide à l'écran, des mois plus
tard.

Résultat : `tickets_with_cost` 47 colonnes, `tickets_with_users` 36, des
deux côtés.

### Quatre enveloppes ramenées à une sous-requête

Côté PostgreSQL, `tickets_with_cost` est enveloppée **quatre fois** : chaque
`CREATE OR REPLACE VIEW` qui ajoutait une colonne a reconstruit la vue autour
de la précédente. C'est de l'accident, pas du sens. Tout cela dit :

```sql
SELECT <colonnes de tickets>,
       COALESCE(NULLIF(SUM(ol.cost_approx), 0), t.cost_approx) AS real_cost
```

La version SQL Server le dit en une fois, avec une **sous-requête** au lieu
d'un `GROUP BY` : SQL Server exigerait sinon de citer les 46 colonnes dans le
`GROUP BY`, là où PostgreSQL se contente de la clé primaire.

### La preuve : mêmes entrées, les deux moteurs

Réécrire une vue sans le prouver ne vaut rien. `verify:schema-sqlserver`
construit les **quatre formes** que prend le coût d'une occurrence, dans les
deux bases, et compare :

| | attendu | SQL Server | PostgreSQL |
|---|---|---|---|
| aucune ligne | 100 | 100 | 100 |
| lignes chiffrées (30 + 20) | 50 | 50 | 50 |
| **somme des lignes exactement nulle** (40 − 40) | 100 | 100 | 100 |
| lignes sans montant | 100 | 100 | 100 |

La troisième est la subtilité du `NULLIF` : une somme **exactement nulle**
retombe sur le coût de l'en-tête, ce qui n'est pas la même chose que « pas de
lignes ». À ne pas confondre avec la règle du tableau de bord, qui vit dans
`metrics.js` — là, une ligne chiffrée fait référence même à zéro. Les deux
cohabitent depuis le début ; ce n'est pas à une conversion de moteur de
trancher.

`security_invoker='true'` sur `tickets_with_users` disparaît : il faisait
s'appliquer la RLS, qui n'a plus lieu d'être.

## Les données — **FAIT le 2026-11-22**

```bash
npm run load:sqlserver -- --truncate
npm run verify:schema-sqlserver
```

**20 354 lignes chargées, chaque table au compte.** Et surtout : comparées
ligne à ligne, pas seulement comptées.

| | |
|---|---|
| Colonnes fiscales **recalculées** par SQL Server vs stockées par PostgreSQL | 2574 lignes, identiques |
| Dates de réception | 2574, aucune n'a glissé |
| `real_cost` rendu par la vue réécrite | 2574, identiques |
| Textes contenant un caractère hors CP1252 | 5, intacts |
| Somme des coûts de ligne | 2 676 110,76 des deux côtés |

Le premier contrôle est le plus parlant : PostgreSQL **stocke** ces trois
colonnes (un déclencheur les a écrites), SQL Server les **calcule** à partir de
la seule date. Qu'ils tombent d'accord sur 2574 lignes réelles vaut mieux que
trois cas choisis.

### Les quatre choses qui font échouer un chargement

1. **L'ordre.** Les clés étrangères ne pardonnent pas : une occurrence avant
   son compte créateur est refusée.
2. **Les colonnes calculées.** Les écrire est une **erreur**, pas une
   redondance. Elles sont lues dans le catalogue de la cible, pour que le
   script reste en phase avec le schéma.
3. **La limite de 2100 paramètres** par requête. Avec 46 colonnes, cela fait
   **45 lignes par lot**, pas 1000 — et dépassée, l'erreur ne parle pas de
   taille.
4. **Les types qui ne voyagent pas seuls.** `jsonb` revient en objet et doit
   repartir en texte ; les booléens deviennent des bits.

### Ce qui a failli passer inaperçu : la casse des identifiants

**SQL Server rend ses `uniqueidentifier` en MAJUSCULES. PostgreSQL les rend
en minuscules.** La valeur est la même, son écriture non — et tout le code
compare ces identifiants **comme des chaînes**.

Ce que ça cassait, en silence :

- `ownerOrEncadrant` : `record.created_by === user.id`. L'identifiant du
  compte vient du jeton (minuscules), celui de la ligne vient de la base
  (majuscules). Jamais égaux. **Le créateur d'une occurrence ne pourrait plus
  la modifier, et rien ne dirait pourquoi.**
- `isOwner` des rapports enregistrés, `selfOrAdmin` des comptes : pareil.
- Côté navigateur, toutes les correspondances par identifiant — les lignes
  rattachées à leur occurrence, les photos à leur ligne.

C'est la comparaison des données qui l'a révélé : trois contrôles échouaient
d'un coup, tous sur des identifiants « absents de la source » qui y étaient
pourtant. La normalisation est posée au **même endroit** que celle des
colonnes DATE — `db/knex.js`, la frontière d'accès aux données. Une règle, un
endroit.

## La couche API sur SQL Server — **FAIT le 2026-11-22**

```bash
DB_CLIENT=mssql \
DATABASE_URL="mssql://utilisateur:motdepasse@hote:1433/checkmate?encrypt=false&trust=true" \
npm run verify:routes
```

**97 contrôles passent — exactement les mêmes que sur PostgreSQL.** La même
suite, la même application, le même code : seule la variable change.

Trois choses ont dû être réglées, et aucune ne se voyait avant d'essayer.

### La chaîne de connexion ne suffisait pas

Le document 04 promettait que changer de moteur serait « `DB_CLIENT` et une
autre chaîne de connexion ». Presque : knex accepte bien une adresse
`mssql://…`, mais il en rend le **port sous forme de texte**, et le pilote
tedious exige un nombre. L'erreur — « config.options.port must be of type
number » — ne dit pas d'où elle vient. `buildConfig` construit donc lui-même
la configuration pour SQL Server.

### Les colonnes DATE, le même piège sur l'autre moteur

Le pilote `tedious` rend une colonne `date` en objet Date, comme le pilote
`pg` le faisait. Même réponse : la chaîne **AAAA-MM-JJ**, posée au même
endroit. Les trois chemins — PostgREST, pg, tedious — rendent maintenant la
même chose au navigateur.

Comme `postProcessResponse` ne reçoit que des lignes, sans leur typage, les
colonnes sont reconnues **par leur nom**. C'est sûr tant qu'aucun de ces cinq
noms ne désigne ailleurs une colonne d'un autre type — et
`verify:schema-sqlserver` le revérifie à chaque passage, pour qu'ajouter une
colonne ne rende pas la règle fausse en silence.

### `ilike` n'existe pas, et un commentaire disait le contraire

`routes/occurrences.js` cherchait avec `ilike`, et son commentaire affirmait
que « sur la base cible, Knex produira un LIKE ordinaire ». **C'est faux** :
knex l'envoie tel quel, et SQL Server répond « An expression of non-boolean
type specified in a context where a condition is expected, near 'ilike' ».

Seul un contrôle qui **cherche vraiment du texte** pouvait le dire — aucun ne
le faisait, parce que le filtre testé portait sur le statut. Le contrôle existe
maintenant, et la recherche rend **40 résultats des deux côtés**.

`whereInsensible` (dans `db/knex.js`) fait `lower(??) like lower(?)`, qui
marche partout.

## Ce qui reste

- `verify:repository` est encore écrit pour PostgreSQL seulement : il
  fabrique son instance avec `client: 'pg'`. Le rendre agnostique donnerait un
  second jeu de contrôles sur SQL Server, au niveau du dépôt cette fois.
- **Les politiques RLS** : elles n'ont plus lieu d'être, l'autorisation vit
  dans `server/src/auth/policy.js` depuis novembre 2026.
- Exécuter tout cela sur le **vrai serveur du DEV**, le jour où le flux 1433
  s'ouvre depuis un poste — ou le faire exécuter par le TI.
