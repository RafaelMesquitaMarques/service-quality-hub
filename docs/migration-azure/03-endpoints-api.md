# Surface de l'API — relevé des appels du front

Relevé le 2026-11-19 en parcourant les 120 points d'appel à Supabase dans
`client/src/`. Ce document dérive la liste des endpoints de ce que le front
fait réellement aujourd'hui, pas de ce qu'on aimerait qu'il fasse.

Il complète [02-modele-autorisation.md](02-modele-autorisation.md), qui dit
**qui** a le droit de faire quoi ; celui-ci dit **quoi** exposer.

## Avancement de la phase 1 — au 2026-11-22

| Tranche | État |
|---|---|
| Occurrences | **fait** (2026-11-19) |
| Lignes d'occurrence | **fait** (2026-11-22) |
| Réunions | **fait** (2026-11-22) |
| Référentiels (5 tables) | **fait** (2026-11-22) |
| Revenus | **fait** (2026-11-22) |
| Rapports enregistrés | **fait** (2026-11-22) |
| Utilisateurs (profils) | **fait** (2026-11-22) |
| Utilisateurs (invitation, mot de passe, avatar) | en attente — authentification et stockage |
| Tableau de bord (`/dashboard`) | **fait** (2026-11-22) |
| Jeu de données des rapports (`/reports/dataset`) | **fait** (2026-11-22) |
| Photos | **fait** (2026-11-22) |

392 tests sans base (`npm run test:api`), plus deux scripts qui vérifient
contre la vraie base sans rien y changer : `npm run verify:repository`
(tout ce qui écrit se passe dans une transaction annulée) et
`npm run verify:routes` (aucune écriture — les requêtes de modification
envoyées sont celles qui doivent être refusées).

**La bascule du front a commencé** : les référentiels passent par la couche
API dès que `VITE_API_AREAS` les nomme, les autres écrans restent sur
Supabase. Voir [05-bascule-du-front.md](05-bascule-du-front.md) — l'ordre des
écrans, le drapeau, et ce qui bloque (où tourne le serveur Express).

## Où vivent les appels

| Emplacement | Appels | Ce qu'il couvre |
|---|---|---|
| `services/api.js` | ~50 | occurrences, rapports, revenus, admin |
| 16 fichiers de pages et composants | ~70 | réunions, usines, lignes, photos, référentiels |

**C'est le point important pour chiffrer le travail :** la couche de données ne
couvre que la moitié. L'autre moitié est écrite directement dans les composants,
donc bâtir l'API ne touche pas un fichier mais dix-sept.

## Ce que l'API corrige au passage

Ces défauts viennent tous du même fait : le navigateur parle directement à la
base, donc il ne peut pas ouvrir de transaction.

### 1. Les écritures multi-étapes ne sont pas atomiques

| Opération | Aujourd'hui | Si une étape échoue |
|---|---|---|
| Créer une occurrence | 3 insertions séparées (en-tête, lignes, photos), **dupliquées dans 3 composants** | occurrence sans ses lignes |
| Modifier une occurrence | 3 allers-retours (lecture du snapshot, écriture, historique) | modification sans trace |
| Supprimer une occurrence | 3 suppressions en cascade côté client (photos, lignes, en-tête) | lignes et photos orphelines |
| Enregistrer les revenus | transaction via la fonction `save_revenue_year` | déjà corrigé — le repli non transactionnel est du code mort |

Chacune devient **un endpoint, une transaction**.

### 2. La piste d'audit est écrite par le client

`ticket_history` est alimentée depuis le navigateur (`logTicketHistory`,
`logLineHistory`, `logLineEvent`). Le client décide donc de ce qui entre dans
le journal d'audit — et peut ne rien y mettre. Un journal que l'auditté
contrôle n'est pas un journal d'audit.

Côté serveur, l'historique devient un effet de bord de l'écriture, impossible
à contourner.

### 3. La pagination et le découpage en lots disparaissent

`fetchLineCostTotals` et `fetchOccurrenceLines` découpent les identifiants par
paquets de 150 (limite de longueur d'URL de PostgREST) et paginent chaque
paquet par 1000 (PostgREST tronque **silencieusement** au-delà). Le tableau de
bord d'une année fiscale déclenche ainsi une vingtaine de requêtes.

Côté serveur, c'est une jointure.

De même, `fetchReportDataset` charge **toute la base** dans le navigateur —
2 565 occurrences sur 37 colonnes, 2 817 lignes sur 22, plus les profils, les
liens de réunion et les référentiels — avec des vérifications de complétude
pour détecter une troncature. Un endpoint, ou un moteur de rapport côté
serveur, remplace tout ça.

## Les endpoints

### Authentification
```
POST   /auth/login              POST   /auth/logout
GET    /auth/session            POST   /auth/password
```

### Occurrences
```
GET    /occurrences             filtres : fiscal_year, status, plant, brand,
                                department, search, date_from, date_to
GET    /occurrences/:id
POST   /occurrences             transactionnel : en-tête + lignes + photos
PATCH  /occurrences/:id         transactionnel : écriture + historique
DELETE /occurrences/:id         transactionnel : cascade photos + lignes
GET    /occurrences/:id/history
```

### Lignes d'occurrence — **FAIT le 2026-11-22**
```
GET    /occurrences/:id/lines
POST   /occurrences/:id/lines              transactionnel : ligne + audit + titre
PATCH  /occurrences/:id/lines/:lineId      transactionnel : écriture + audit + titre
DELETE /occurrences/:id/lines/:lineId      transactionnel : audit + titre
```
Adresses **imbriquées**, et non `/lines/:id` comme prévu initialement : elles
portent alors les deux identifiants, ce qui permet de vérifier que la ligne
visée appartient bien à cette occurrence. Une ligne demandée sous une autre
occurrence répond 404. Le navigateur, lui, modifie une ligne par son seul
identifiant et ne vérifie rien.

Chaque écriture porte l'historique et la resynchronisation du titre **dans la
même transaction** — `syncOccurrenceTitle` était un appel client distinct qu'on
pouvait oublier, et que rien ne rattrapait.

Trois règles ont quitté le navigateur au passage :

- **`cost_approx` est dérivé**, pas saisi : trois postes moins le crédit
  fournisseur, arrondi au cent, `null` tant qu'aucun des quatre champs n'est
  renseigné. Envoyé dans la requête, il est refusé et signalé dans
  `rejectedFields`. Le recalcul se fait sur l'état **fusionné** (la demande
  par-dessus la ligne en base) et **uniquement si la demande touche au
  chiffrage** : sans cette condition, modifier l'usine d'une ligne importée —
  dont le coût n'a jamais été ventilé en postes — remettrait ce coût à NULL.
- **Le rang (`sort_order`) est calculé côté serveur**, dans la transaction. Le
  client lisait le maximum dans son état local ; deux ajouts simultanés
  produisaient deux lignes de même rang, donc un ordre indéterminé — et c'est
  cet ordre qui désigne la ligne dont l'intitulé devient le titre.
- **`completion_type` et les quantités sont validés** avant écriture : un 400
  lisible au lieu d'une violation de contrainte remontée en 500.

Vérifié contre la base réelle le 2026-11-22 (`npm run verify:repository`,
sections 7 et 8, en rollback) : `cost_approx` revient en **texte** (NUMERIC),
et resauvegarder à l'identique ne journalise rien ; `ticket_photos.line_id`
est bien en `ON DELETE SET NULL`, donc supprimer une ligne ne perd aucune
photo — 27 photos ont survécu à la suppression de leur ligne. Rien à effacer du
stockage, contrairement à la suppression d'une occurrence.

### Photos — **FAIT le 2026-11-22**

```
GET    /api/occurrences/:id/photos               ?line_id=<uuid> ou ?line_id=none
POST   /api/occurrences/:id/photos               multipart, champ « file »
GET    /api/occurrences/:id/photos/:photoId/content
DELETE /api/occurrences/:id/photos/:photoId
```

Les fichiers vivent désormais sur le partage interne — la destination a été
tranchée le 2026-11-19 : `\\qsfile01…\data\checkmate`, compte de service
dédié, héritage des permissions cassé, un sous-dossier par environnement.
`PHOTO_STORAGE_ROOT` désigne ce sous-dossier ; il n'est pas écrit dans ce
dépôt, qui est public.

**Ce que la tranche referme.** Le seau Supabase est **public** : n'importe qui
ayant l'URL voit les photos de réclamation client, sans être connecté. Ici un
fichier ne sort que par `/content`, derrière l'authentification, et la
réponse est marquée `Cache-Control: private`. L'URL seule ne donne plus rien.

**Et ce qu'elle évite pour la prochaine migration.** Les 1 546 lignes
existantes portent une URL **absolue** vers `…supabase.co` — c'est
précisément ce qui oblige à toutes les réécrire. Les nouvelles portent une
adresse **relative**, qui survit à un changement de machine, de domaine et de
port.

#### L'ordre des deux moitiés

Aucune transaction SQL ne couvre un système de fichiers. Tout ce module
consiste à choisir l'ordre, et le choix se fait toujours de la même façon :
préférer un **fichier orphelin**, qui ne coûte que de l'espace, à une **ligne
qui pointe vers rien**, qui casse un écran.

| | |
|---|---|
| Ajout | le fichier d'abord, la ligne ensuite ; si la ligne échoue, le fichier est effacé |
| Suppression | la ligne d'abord, le fichier **après le commit** |

Le client fait l'inverse à la suppression — il efface le fichier puis la
ligne — si bien qu'un échec ensuite laisse une vignette cassée pour toujours.
La suppression d'une **occurrence** entière est câblée de la même façon :
`deleteOccurrence` relevait déjà les chemins avant la cascade, ils sont
maintenant effacés après le commit.

#### Le point dur : le confinement des chemins

`ticket_photos.path` vient de la base, mais il a été fabriqué à partir d'un
nom de fichier fourni par l'utilisateur. Un chemin qui remonte
(`../../../etc/passwd`), un chemin absolu, un nom qui se fait passer pour un
chemin UNC : s'ils passent, une « lecture de photo » sert n'importe quel
fichier du serveur, et une suppression efface n'importe quoi.

La vérification porte sur le chemin **résolu**, jamais sur la chaîne d'entrée —
filtrer « .. » à la main se contourne toujours, comparer le résultat non. Et la
comparaison inclut le séparateur, sans quoi un dossier voisin nommé
`checkmate-autre` passerait pour une racine `checkmate`.

Pour une nouvelle photo, le chemin est fabriqué **côté serveur** : seule
l'extension du nom d'origine survit, réduite à huit caractères alphanumériques.
Le nom d'origine est conservé à part, dans `name`.

Vérifié contre le **vrai partage** le 2026-11-22 : écriture, relecture de la
taille, effacement, et quatre tentatives d'évasion refusées — dont
`../prod/x.jpg`, qui prouve qu'un environnement ne peut pas atteindre celui
d'à côté.

#### Ce qui reste dehors

La conversion HEIC et la normalisation des vidéos se font **côté client**
(`normalizeMediaFile`), avant l'envoi — elles y restent. L'annotation d'une
photo réécrit un fichier existant : c'est un ajout, pas un portage, et il
attend que les écrans basculent.

### L'inventaire d'origine
```
GET    /occurrences/:id/photos  POST   /occurrences/:id/photos
PATCH  /photos/:id              DELETE /photos/:id
```
La suppression doit retirer **le fichier stocké en plus de la ligne**, ce qui
n'est pas garanti aujourd'hui.

### Rapports enregistrés — **FAIT le 2026-11-22**

```
GET    /api/reports             les miens + les partagés
POST   /api/reports
GET    /api/reports/:id
PATCH  /api/reports/:id
DELETE /api/reports/:id
```

C'est la tranche au modèle d'autorisation le plus fin, et la première depuis
les occurrences où la règle dépend du **contenu** de la ligne. D'où le retour
de `requireCanOn` : appeler `requireCan` sur `savedReports` lèverait au
démarrage du serveur, et c'est voulu — se tromper de garde est une erreur
silencieuse autrement.

La politique RLS distingue deux questions que `can()` seul ne peut pas
exprimer, et les deux vivent maintenant à leur place :

| | Question | Où |
|---|---|---|
| `USING` | quelles lignes vous pouvez toucher | la route, `requireCanOn` |
| `WITH CHECK` | dans quel état la ligne a le droit de finir | le service |

La seconde dépend de la valeur demandée, et elle produit les deux cas qu'on
oublie : un **cpm propriétaire d'un rapport partagé** peut le modifier (USING
passe) mais pas le laisser partagé — partager est réservé aux admins et
managers ; un **admin** peut corriger le rapport partagé de quelqu'un d'autre
mais pas le rendre privé — ce serait le confisquer.

`GET /api/reports` est la seule route de la couche sans garde d'autorisation,
et ce n'est pas un oubli : il n'y a pas de ligne unique sur laquelle décider.
Le droit de lecture **est** le filtre, posé en SQL, et `readableBy` repasse
ensuite dessus avec `policy.js` — le filet, au cas où la clause et la règle
divergeraient.

Un écart assumé : un rapport privé qui n'est pas le vôtre répond **403**, là où
la RLS le rendait simplement invisible (donc 404). Le corps ne révèle rien du
rapport, et faire mentir la couche sur l'existence d'une ligne l'obligerait à
dupliquer la règle en SQL.

#### Trouvé en vérifiant : un tableau JS devient `{}`, en silence

`config` doit être un objet JSON — la base le vérifie
(`jsonb_typeof(config) = 'object'`), et tout le moteur de rapports lit
`config.filters`, `config.columns`. Le service le vérifie aussi, et on
pourrait croire ce doublon inutile.

Il ne l'est pas. Le pilote `pg` convertit un **tableau JS** en syntaxe de
tableau PostgreSQL — `{}` — que `jsonb` relit comme un **objet vide**. La
contrainte ne voit donc jamais un tableau : elle passe, et la configuration est
silencieusement remplacée par `{}`. Constaté contre la vraie base le
2026-11-22. Le refus côté service est la seule barrière réelle.

### Tableau de bord — **FAIT le 2026-11-22**

```
GET  /api/dashboard?fiscal_year=2026   les occurrences de l'année et leurs lignes
```

Une adresse, deux requêtes SQL. Le navigateur en fait aujourd'hui une par page
de 1000 occurrences, puis une par lot de 150 identifiants pour les lignes,
chaque lot repaginé — **douze allers-retours** pour FY2025, mesuré le
2026-11-22.

**Cette route ne calcule rien, et c'est le point.** Tous les chiffres restent
ceux de `client/src/pages/Dashboard/metrics.js`, module pur couvert par
`npm run test:dashboard` : événement = ligne, coût = somme des lignes dès
qu'une est chiffrée, département et usine dérivés de la ligne avec repli sur
l'en-tête, périmètre limité aux statuts « réunion qualité » et « complété ».
Ces règles ont été établies pour que les chiffres de l'application se comparent
à l'historique Excel importé, et elles ont coûté un audit de 34 contrôles sur
données réelles. Les réécrire côté serveur créerait une seconde définition —
et deux définitions d'une même règle finissent par diverger, silencieusement,
puisque les deux produisent des nombres plausibles.

Même raison pour le **périmètre** : la route rend les lignes de TOUTES les
occurrences de l'année, pas seulement celles du périmètre. `buildUnits` saute
déjà les occurrences hors périmètre, donc il ne regarde jamais les lignes en
trop — et le serveur n'a pas à savoir ce qu'est le périmètre.

Et l'année n'a **pas de valeur par défaut** : `CURRENT_FISCAL_YEAR` se calcule
à partir de la date du jour, et la règle de Foliot (décembre ouvre l'exercice
suivant) vit côté client, qui la teste. En deviner une ici en poserait une
seconde définition de plus.

#### Ce que la jointure gagne, mesuré

Vérifié contre la vraie base le 2026-11-22, en lecture seule, sur FY2025 —
l'année la plus chargée :

| | |
|---|---|
| Occurrences rendues | **1428**, en une requête |
| Lignes rendues | **1360**, en une requête |
| Allers-retours économisés | 2 au lieu de 12 |
| Réponse HTTP complète | 779 ms |

Les **1428** comptent : PostgREST plafonne à 1000 lignes par requête, d'où la
boucle `.range()` côté client. Côté serveur, ce plafond n'existe pas.

Et surtout, la jointure rend **exactement** les mêmes 1360 lignes que la boucle
par lots de 150 du client — c'est la seule chose qui rendait le remplacement
acceptable, et elle est vérifiée ensemble à ensemble, pas de tête.

La pagination côté client avait d'ailleurs un défaut que la jointure n'a pas :
une insertion pendant la lecture décale les pages, si bien qu'une ligne peut
revenir deux fois, ou manquer. Le chargement du module Rapports s'en protège
(dédoublonnage et comparaison au nombre attendu) ; celui du tableau de bord,
non.

### Jeu de données des rapports — **FAIT le 2026-11-22**

```
GET  /api/reports/dataset      tout l'historique, en une réponse
```

Six lectures SQL. Le navigateur en fait une quinzaine : deux comptages, puis
une requête par page de 1000 pour les occurrences, autant pour les lignes,
autant pour l'historique des coûts et les liens de réunion, plus les profils et
les trois référentiels.

Pas de pagination, et c'est volontaire : le moteur de rapports filtre et agrège
**en mémoire**, sur le jeu complet. Lui en servir une partie ne ferait pas un
rapport plus rapide, il ferait un rapport **faux**.

Comme le tableau de bord, cette route ne calcule rien — filtres, agrégations et
exports restent dans `client/src/pages/Reports/engine/`, couverts par
`npm run test:reports`. Deux choses la distinguent pourtant de la version
navigateur, et toutes deux portent sur la **confiance** qu'on peut avoir dans
le jeu rendu.

**Un seul instant.** Le client lit les occurrences, puis les lignes, puis
l'historique — à des moments différents. Une occurrence créée entre deux
lectures peut arriver avec ses lignes et sans en-tête. Ici, tout est lu dans
une transaction en **lecture répétable** : les six lectures voient la même
base. Vérifié contre le pilote, puisqu'un niveau d'isolation refusé n'aurait
échoué qu'au premier appel réel.

**Plus rien à tronquer.** Le client pagine par 1000 et compare ce qu'il a reçu
au nombre attendu, parce qu'une insertion pendant la lecture décale les pages —
une ligne peut revenir deux fois, ou manquer. Il déduplique et refuse
d'afficher un export court (`REPORT_INCOMPLETE`). Sans pagination, ces deux
précautions n'ont plus d'objet : la garantie devient structurelle au lieu
d'être vérifiée après coup.

Un détail qui aurait fait une différence silencieuse : `plants.active` peut
être **NULL** (la colonne n'y est pas NOT NULL). Le client filtre sur
`active !== false`, donc NULL compte comme actif ; un `whereNot('active',
false)` en SQL aurait laissé ces usines de côté, et elles seraient apparues
« hors référentiel » dans les filtres.

#### Mesuré contre la vraie base, en lecture seule

| | |
|---|---|
| Occurrences | **2574** |
| Lignes | **2828** |
| Liens de réunion | 413 |
| Occurrences à coût saisi à la main | 395, par un `distinct` SQL |
| Réponse HTTP complète | 1359 ms |

Le `distinct` compte : le client pagine les 12 640 lignes d'historique —
filtrées, mais toujours par pages de 1000 — pour n'en tirer qu'un ensemble
d'identifiants.

#### Au passage : un identifiant mal formé rendait 500

Toutes les clés primaires sont des `uuid`. Donné autre chose, PostgreSQL ne
répond pas « rien trouvé » : il lève `22P02 invalid input syntax for type
uuid`, que le gestionnaire d'erreurs transforme en **500**. Vérifié le
2026-11-22 sur `saved_reports`, `tickets` et `meetings` — c'est le même
22P02 partout, donc le défaut touchait **toutes** les tranches, pas seulement
les rapports.

C'est ce qui l'a fait remarquer : `/api/reports/dataset` serait tombé sur la
route `/:id` des rapports et aurait rendu 500. Une garde posée sur chaque
routeur en fait un **404** — une adresse mal formée ne désigne rien, ce n'est
pas une panne du serveur. L'ordre de montage reste correct, mais il n'est plus
la seule chose qui tient.

### Revenus — **FAIT le 2026-11-22**

```
GET  /api/revenue                 ?fiscal_year=2026 pour une seule année
PUT  /api/revenue/:fiscalYear     remplace l'année entière
```

Un `PUT`, parce que la grille ne se modifie pas case par case : elle
s'enregistre d'un bloc, et l'année est **remplacée**, pas complétée.

C'est la tranche qui compte le plus pour le changement de moteur, et pas par sa
taille : elle est la **seule à passer aujourd'hui par une fonction de base de
données**. `save_revenue_year(p_fiscal_year, p_rows jsonb)` est écrite en
plpgsql et s'appuie sur `jsonb_to_recordset` — ni l'un ni l'autre ne survit à
SQL Server. La porter ici n'est donc pas un embellissement : c'est la condition
pour que le changement de moteur reste une ligne de configuration.

Les règles sont reprises telles quelles :

- `DELETE` de l'année puis `INSERT`, dans la même transaction ;
- **les montants ≤ 0 ne sont pas stockés** — c'est ainsi qu'on efface une case,
  et un mois sans revenu ne doit pas apparaître sur la courbe du SC % ;
- `NULLIF(btrim(plant), '')` : l'usine vide devient NULL.

Cette dernière n'est pas cosmétique. L'index unique porte sur
`(fiscal_year, fiscal_month, COALESCE(plant, ''))`, donc **NULL et la chaîne
vide sont la même clé**. Vérifié contre la base le 2026-11-22, dans un point de
reprise : insérer les deux côte à côte se heurte bien à l'index. Sans la
normalisation, deux saisies qui se croient distinctes feraient échouer
l'insertion de toute l'année.

Deux ajouts par rapport à la fonction :

**Un garde-fou contre l'effacement silencieux.** Enregistrer une liste vide sur
une année qui contient des montants efface tout. C'est la façon légitime
d'effacer une année — c'est aussi ce qui arriverait si la grille se soumettait
avant d'avoir chargé ses données. Il faut désormais le dire : `allowEmpty`.

**Le refus des doublons.** Deux montants pour le même mois et la même usine
feraient échouer l'insertion entière sur un message de contrainte illisible ;
la réponse est un 409 qui dit quelles lignes.

#### L'inventaire d'origine
```
GET    /revenue
PUT    /revenue/:fiscalYear     remplace l'année entière, transactionnel
```

### Référentiels — **FAIT le 2026-11-22**

```
GET    /api/<registre>            ?active=true pour les listes déroulantes
POST   /api/<registre>
PATCH  /api/<registre>/:id
DELETE /api/<registre>/:id        ?force=true pour passer outre
```

où `<registre>` est l'un de `plants`, `brands`, `departments`,
`categories`, `clients`. Un seul module pour les cinq : même forme, même
règle — tout le monde lit, **seuls les admins écrivent** (un manager est refusé).
Une fabrique monte un routeur par clé, pour que l'adresse reste celle de la
ressource et surtout pour que `requireCan` reçoive un nom de ressource **figé**,
pris dans le code au montage : si la clé venait de l'URL, l'autorisation se
déciderait sur une valeur fournie par l'appelant.

Deux règles vivent désormais ici, parce que **la base ne les porte pas** :

**1. Pas deux fois le même nom.** Aucune des cinq tables n'a de contrainte
d'unicité sur `name`. Deux marques « Foliot » sont donc possibles aujourd'hui,
et elles apparaissent deux fois dans toutes les listes déroulantes, qui sont
alimentées par la base. Le contrôle est **insensible à la casse** — `lower()`
des deux côtés plutôt que de s'en remettre à la collation, qui est sensible à la
casse sur PostgreSQL et ne l'est pas sur SQL Server : sans ça, la règle
changerait de sens au changement de moteur.

**2. On ne supprime pas une entrée encore utilisée.** Les occurrences portent le
**nom** du département, de l'usine, de la marque — `tickets.department`,
`occurrence_lines.plant`, `tickets.brand` sont des colonnes texte, pas des
clés étrangères. Supprimer une entrée ne casse donc rien de visible : elle
laisse des valeurs orphelines, dans des occurrences qu'aucun filtre ne
retrouvera plus puisque la liste déroulante ne les propose plus. L'écran
supprime aujourd'hui sans rien vérifier, derrière un simple `window.confirm`.

Mesuré le 2026-11-22 sur la production : le département « Client » est
référencé par **449 occurrences et 188 lignes**. Un clic sur la corbeille les
orphelinait. La réponse est maintenant un 409 qui dit combien, et qui rappelle
que **désactiver** — le bouton juste à côté dans l'écran — fait ce que
l'utilisateur voulait sans que l'historique perde son sens.

`?force=true` passe outre, pour le cas assumé d'une entrée créée par erreur et
déjà utilisée une fois. Les valeurs orphelines restent alors en base, et c'est
une décision.

Seule exception : `plants` est aussi référencée par une **clé étrangère**
(`user_profiles.plant_id`, sans `ON DELETE`), donc son usage se compte par
identifiant et non par nom — là, la suppression échouerait de toute façon, en
violation de contrainte.

#### L'inventaire d'origine
```
GET|POST /plants  /brands  /departments  /categories  /clients
PATCH|DELETE  .../:id
```

### Réunions
**FAIT le 2026-11-22.**

```
GET    /meetings                                 liste paginée
POST   /meetings                                 409 si la date est déjà prise
POST   /occurrences/bulk                         l'import Excel, un lot = une transaction
GET    /occurrences?sc_numbers=…                 contrôle de doublons, 200 max par requête
GET    /occurrences/lines                        lignes de PLUSIEURS occurrences, AVANT /:id
GET    /occurrences/:id/history                  la piste d'audit, auteur compris
GET    /meetings/links                           tous les liens, AVANT /:id
GET    /meetings/:id                             réunion + ordre du jour + actions
PATCH  /meetings/:id                             les notes, presque toujours
DELETE /meetings/:id                             cascade vers liens et actions

GET    /meetings/:id/occurrences
POST   /meetings/:id/occurrences                 idempotent
DELETE /meetings/:id/occurrences/:occurrenceId

GET    /meetings/:id/actions
POST   /meetings/:id/actions
PATCH  /meetings/:id/actions/:actionId
DELETE /meetings/:id/actions/:actionId
```

`GET /meetings/:id` rend la réunion, son ordre du jour et ses actions en **une**
requête, là où l'écran en fait trois qui peuvent arriver dans le désordre.

Ce module est le premier à **remplacer** un module existant plutôt qu'à ouvrir
une adresse neuve : l'ancien `routes/meetings.js` passait par la clé de
service, hors RLS, et n'était appelé par personne — aucun appel du navigateur ne
vise le serveur Express, `VITE_API_URL` n'est utilisé nulle part. Il garde son
nom et reste monté sous `/api/legacy/meetings` le temps de la bascule.

Trois autorisations distinctes, reprises telles quelles : créer ou modifier une
réunion est réservé aux **encadrants** ; l'ordre du jour et les actions sont
ouverts à **tout sauf le viewer**.

Ce que la couche change ici n'est pas de réparer le bogue des notes — il l'est
depuis le 2026-11-19 — mais de déplacer le contrôle. Exiger qu'une écriture ait
touché une ligne cesse d'être une discipline que chaque écran doit se rappeler
d'appliquer : c'est une propriété du service, donc le prochain écran l'hérite.

Deux refus qui étaient des 500 deviennent des réponses : une **date déjà prise**
(contrainte UNIQUE sur `meeting_date`) répond 409, et réinscrire une occurrence
déjà à l'ordre du jour est **idempotent** — un double clic n'est pas une erreur
de l'utilisateur.

#### Trouvé en vérifiant : les colonnes DATE revenaient décalées

Le pilote `pg` convertit par défaut une colonne `date` en objet `Date` à
minuit **local**. Sérialisé en JSON, ce minuit local redevient un instant UTC :
selon le fuseau du serveur, la date envoyée au navigateur **recule d'un jour**.
Constaté le 2026-11-22 contre la vraie base — `meeting_date` valant
`2099-12-31` revenait en `Thu Dec 31 2099 00:00:00 GMT-0500`.

C'est le bogue des dates à J-1 que le client a déjà payé une fois, d'où
`client/src/utils/date.js` et sa règle « une colonne DATE ne passe jamais par
`new Date` ». Le serveur n'avait aucune raison de le repayer :
`db/knex.js` décode désormais le type `date` en **chaîne AAAA-MM-JJ**, ce qui
est aussi exactement ce que renvoie PostgREST aujourd'hui — le navigateur ne
verra donc aucune différence à la bascule.

### Comptes utilisateurs — **FAIT le 2026-11-22**

```
GET    /api/users
GET    /api/users/:id
PATCH  /api/users/:id
DELETE /api/users/:id      supprime, ou désactive si le compte a laissé des traces
```

Cette tranche porte **deux** objets de base de données qui ne survivront pas au
changement de moteur, et c'est ce qui la rend intéressante.

**Le déclencheur `user_profiles_guard_privileges`** (plpgsql) porte la vraie
règle, et elle est bien plus étroite que ce que la matrice laisse croire.
`policy.js` dit `selfOrAdmin` — « son propre profil, ou n'importe lequel si
l'on est administrateur ». Prise seule, cette règle voudrait dire que **chacun
peut se nommer administrateur**. Le déclencheur la complétait : un compte non
administrateur ne peut changer que sa **langue** et son indicateur
`must_change_password`. Tout le reste — rôle, activation, `perm_*`, usine —
est réservé aux administrateurs, y compris sur son propre profil.

C'est le même partage que pour les rapports enregistrés :

| | Question | Où |
|---|---|---|
| `USING` | quelle **ligne** on peut toucher | la route, `requireCanOn` |
| `WITH CHECK` | quels **champs** ont le droit de changer | le service |

Deux garde-fous s'y ajoutent, et ils ont la même raison d'être : un
administrateur ne peut **ni changer son propre rôle** (déjà porté par
`canChangeRole`, parce qu'un admin unique qui se rétrograde verrouille
l'administration) **ni se désactiver lui-même**. Le second est un resserrement
assumé — le déclencheur ne l'interdit pas — mais la porte se ferme de
l'intérieur exactement de la même façon.

**La fonction `admin_remove_user`** (plpgsql, migration 2026-07-24) :
supprimer si possible, désactiver si le compte est référencé ailleurs. Cinq
clés étrangères pointent vers `user_profiles` **sans clause `ON DELETE`** —
`tickets.created_by`, `tickets.assigned_to`, `ticket_history.changed_by`,
`ticket_photos.uploaded_by`, `meetings.created_by`. Quiconque a créé une
occurrence, écrit une ligne d'historique ou déposé une photo est donc
indéracinable, et c'est voulu : l'effacer emporterait la trace de ce qu'il a
fait. Seul `saved_reports.owner_id` est en `ON DELETE SET NULL`.

La tentative se fait dans un **point de reprise** : une violation de contrainte
avorte la transaction en cours chez PostgreSQL, et sans lui la désactivation de
repli échouerait à son tour. Le code `23503` est celui de PostgreSQL ;
SQL Server lève `547`, et c'est dans le dépôt — à un seul endroit — qu'il
faudra regarder.

Une différence qu'il faut dire : la fonction d'origine supprime la ligne de
`auth.users`, qui cascade vers le profil. Ici seul le **profil** est
supprimé. Le compte d'authentification survit donc, mais il ne mène plus nulle
part — `requireAuth` refuse une session sans profil.

#### Ce qui reste dehors, et pourquoi

L'**invitation** d'un compte (fonction edge `invite-user`), la
**réinitialisation de mot de passe** et le **dépôt d'avatar**. Les deux
premières appartiennent à l'authentification, dont le sort n'est pas tranché —
comptes locaux ou Entra ID, la question 6 est toujours ouverte avec le TI ; la
troisième attend la destination du stockage, comme les photos. Les porter
maintenant reviendrait à écrire du code dont on sait qu'il est à jeter.

D'ailleurs `user_profiles.id` est une clé étrangère vers `auth.users(id)` :
on ne peut pas créer un profil sans compte d'authentification. La frontière
n'est pas une préférence de dessin, elle est dans le schéma.

#### Un écart assumé sur ce qui est rendu

La RLS laisse tout compte connecté lire la table entière, courriels compris. La
règle d'autorisation ne change pas — la lecture reste ouverte, l'application a
besoin des **noms** partout pour afficher qui a créé quoi — mais la **largeur**
de ce qui est rendu se resserre : un compte ordinaire ne reçoit ni les
courriels ni les surcharges de permission des autres. Son propre profil lui est
rendu en entier ; on ne cache pas à quelqu'un ce que l'application sait de lui.

### Reste de l'administration
```
POST   /users             (invitation — attend l'authentification)
POST   /users/:id/avatar  (attend le stockage)
GET    /admin/stats
POST   /import            (Excel — déjà partiellement dans server/)
```

Soit une quarantaine d'endpoints pour 120 points d'appel : le rapport vient de
ce que beaucoup d'appels actuels sont des morceaux d'une même opération.

## Bogue confirmé — CORRIGÉ le 2026-11-19

> Politique UPDATE ajoutée (`migration_2026-11-19b_meetings_update_policy.sql`,
> appliquée et vérifiée : 4 politiques sur `meetings`) et les 4 écritures de
> `Meetings/index.jsx` contrôlent désormais le nombre de lignes touchées.
> Le récit ci-dessous est conservé parce que le piège vaut pour toute la base.

### Enregistrer des notes de réunion ne faisait rien

`Meetings/index.jsx` ligne 608 :

```js
const { error } = await supabase.from('meetings')
  .update({ notes, updated_at: new Date().toISOString() }).eq('id', selId)
if (error) throw error
```

La table `meetings` n'a **aucune politique RLS pour UPDATE** (vérifié le
2026-11-19 : seulement SELECT, INSERT et DELETE). Un UPDATE ne correspond donc
à aucune ligne autorisée : PostgREST ne renvoie pas d'erreur, il modifie zéro
ligne. Le code ne teste que `error`, donc `onSuccess` se déclenche et un toast
annonce que les notes sont enregistrées.

Vérifié sur les données de production du 2026-11-18 :

| | |
|---|---|
| Réunions (juin → novembre 2026) | 24 |
| Avec des notes non vides | **0** |
| Avec `updated_at` différent de `created_at` | **0** |

Aucune réunion n'a jamais été modifiée avec succès, en six mois d'utilisation.

**Correctif :** ajouter la politique UPDATE manquante, alignée sur la création
et la suppression (admin / manager / service_desk). C'est un **élargissement**,
volontairement exclu de la migration de sécurité du 2026-11-19 qui ne faisait
que resserrer — mais il s'agit d'une fonctionnalité cassée, pas d'une mesure de
sécurité.

À faire en même temps : le front doit vérifier le **nombre de lignes affectées**
et pas seulement l'absence d'erreur. Dans l'API, une modification qui ne touche
aucune ligne devra répondre 404, jamais 200.
