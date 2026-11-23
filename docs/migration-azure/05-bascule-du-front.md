# Bascule du front vers la couche API

État au 2026-11-22. Fait suite à [03-endpoints-api.md](03-endpoints-api.md),
qui décrit la couche API — désormais complète, hors volet authentification.

## Pourquoi cette étape vient maintenant, et pas après

L'objectif final est de quitter Supabase pour SQL Server. L'ordre n'est pas
indifférent : **si le moteur change pendant que le navigateur parle encore
directement à Supabase, l'application tombe.** `supabase-js` ne parle pas à
PostgreSQL, il parle à PostgREST, GoTrue et Storage — trois services qui
n'existeront plus.

La bascule du front est donc le pont obligé entre la couche API, qui existe, et
le changement de moteur, qui ne peut pas avoir lieu avant.

## Où tourne le serveur — réglé le 2026-11-22

Il manquait un endroit d'où servir la couche API. Railway échoue à chaque
commit depuis des mois, et le conteneur ne publiait que nginx avec le build
Vite.

La réponse est dans la pile elle-même : un service `api` à côté de `web`,
et **nginx qui relaie `/api`**. Rien de nouveau n'est publié sur le VM — le
port 15105 reste le seul, et les quatre autres que le TI a donnés restent
libres. La couche API n'est joignable que depuis nginx, pas depuis le réseau.

Deux conséquences qui comptent :

- **Même origine.** Le bundle appelle `/api/…` en relatif. Aucune adresse
  n'est figée dedans, donc rien à reconstruire quand la machine, le domaine ou
  le port changent — et pas de requête inter-origine à autoriser.
- **Rien ne démarre par accident.** Le service `api` est derrière un *profil*
  compose : `docker compose -p ai_checkmate up --build -d`, la commande du
  pipeline, est inchangée et continue de tourner **sans aucun `.env`**.
  L'allumer est un geste délibéré :

      docker compose -p ai_checkmate --profile api up --build -d

  et il exige alors `DATABASE_URL`, `JWT_SECRET` et
  `SUPABASE_SERVICE_KEY`. Sans eux, compose refuse de démarrer avec un
  message, plutôt que de lever une API qui ne joint rien.

C'est la même discipline des deux côtés : `VITE_API_AREAS` pour les écrans,
le profil `api` pour le serveur. Les deux sont éteints par défaut.

### Le détail nginx qui n'est pas un détail

L'amont passe par une **variable** :

```nginx
resolver 127.0.0.11 valid=10s;      # DNS interne de Docker
set $api_upstream http://api:3001;
proxy_pass $api_upstream$request_uri;
```

Écrit en dur, `proxy_pass http://api:3001` fait résoudre le nom **au
démarrage** : nginx refuserait de démarrer quand le service `api` est absent,
ce qui est le cas par défaut. Avec une variable, la résolution a lieu à la
requête — nginx démarre toujours, et `/api` répond 502 tant que l'API est
éteinte. En contrepartie, `proxy_pass` ne transmet plus l'URI tout seul,
d'où `$request_uri`.

Deux réglages s'y ajoutent, et chacun répare une panne qu'on aurait mis du
temps à comprendre : `client_max_body_size 50m` — nginx plafonne à 1 Mo et
répond 413 **sans que l'application voie passer la requête**, donc sans rien
dans ses journaux — et `proxy_read_timeout 120s`, parce que le jeu de données
complet fait plusieurs Mo.

### Le partage de photos

Le service `api` voit toujours le stockage en `/data/photos` ;
`PHOTO_STORAGE_PATH` dit ce qu'on y monte depuis l'hôte — le sous-dossier
d'environnement du partage de fichiers, monté sur le VM.

## Le drapeau : `VITE_API_AREAS`

Opt-in **explicite**, écran par écran, et c'est **lui seul** qui décide :

```
VITE_API_AREAS=registries          # un seul écran
VITE_API_AREAS=registries,meetings # plusieurs
VITE_API_AREAS=all                 # tout
                                   # absent ou vide : rien ne bascule
```

Et surtout **pas** « `VITE_API_URL` est définie » : cette variable est déjà
renseignée en production, vers le Railway mort. S'en servir comme drapeau
basculerait la production vers un serveur qui ne répond pas.

`VITE_API_URL` doit d'ailleurs rester **vide** dans le conteneur : vide veut
dire *même origine*, et c'est la bonne configuration. Une adresse y serait
figée dans le bundle à la construction.

## La plomberie

| Fichier | Rôle |
|---|---|
| `client/src/services/http.js` | **pur** — assemblage d'URL, en-têtes, erreurs. Ni Vite ni Supabase, donc testé par `npm run test:http` |
| `client/src/services/apiClient.js` | le câblage : adresse, jeton de session, drapeau. Trois lignes, rien à décider |
| `client/src/services/registriesApi.js` | un adaptateur par zone : même forme rendue des deux côtés |

Le jeton vient de la session **Supabase**, qui reste l'autorité
d'authentification : `requireAuth` côté serveur vérifie ce même jeton avec
`JWT_SECRET`. C'est ce qui permet de basculer les écrans un par un sans toucher
à la connexion — et c'est aussi pourquoi le volet authentification est le
dernier à migrer, pas le premier.

Trois pièges que la plomberie traite, et qui se paient cher sinon :

- **un envoi de fichier ne porte pas de `Content-Type`** — le navigateur doit
  poser lui-même le délimiteur `multipart/form-data; boundary=…` ; l'écrire à
  la main produit une requête que le serveur rejette sans rien expliquer ;
- **les paramètres vides sont omis**, pas envoyés vides : `?fiscal_year=` serait
  lu comme une valeur et refusé par la validation ;
- **un serveur injoignable** donne « Le serveur n'a pas répondu », pas le
  « Failed to fetch » du navigateur — vu l'état de Railway, ce cas arrivera.

## Premier écran : les référentiels

Le plus petit écran qui exerce les quatre verbes, réservé aux administrateurs,
et où une panne est contenue : personne n'y saisit de réclamation.

**Une différence de comportement est voulue, et visible** dès que le drapeau est
levé : supprimer une entrée encore utilisée répond **409** au lieu de réussir en
silence. C'est tout l'intérêt de la bascule — côté Supabase, la suppression
passe et laisse des valeurs orphelines dans les occurrences (le département
« Client » est référencé par 449 occurrences et 188 lignes).

Encore fallait-il que le message arrive à l'écran : les deux mutations
affichaient `t('common.error')` et **jetaient** le message du serveur. Corrigé —
sans quoi la protection aurait été invisible, donc inutile.

## Deuxième écran : les revenus

Même page que les référentiels, onglet Revenus. Un seul verbe compte :
`PUT /api/revenue/:annee` **remplace** l'année entière — la grille ne
s'enregistre pas case par case, et c'est l'adresse qui le dit.

C'est la seule tranche où les deux chemins n'exécutent pas le même code côté
serveur : Supabase appelle `save_revenue_year`, écrite en plpgsql ; la couche
API exécute le service JS qui l'a portée. D'où la précaution dans
`revenueApi.js` : les lignes sont normalisées **une seule fois**, avant de
choisir le chemin. Si les deux filtraient différemment, une grille « vide »
d'un côté serait non vide de l'autre.

### Vider une année est un geste, pas un accident

La couche API refuse d'enregistrer une liste vide sur une année qui contient
des montants, sauf `allowEmpty` explicite : sans quoi une grille qui se
soumettrait avant d'avoir chargé ses données effacerait l'année en silence.

L'écran portait déjà cette garde sous un autre nom (`canSave`). Il ne reste
donc que le cas voulu : l'utilisateur a vidé la grille lui-même. L'écran le
**confirme** et passe `allowEmpty` — plutôt que de montrer à l'utilisateur un
message qui parle d'un paramètre de requête.

### Un chemin de perte de données trouvé en passant

La liste des usines — les **colonnes** de la grille — ignorait son erreur de
lecture. Sans colonnes, la grille ne montre plus que « non ventilé », et
enregistrer, qui remplace l'année, **supprimait tous les revenus par usine**.
`canSave` ne couvrait pas ce cas : les revenus, eux, s'étaient bien chargés.

Cette lecture passe maintenant par l'adaptateur des référentiels (c'est la même
table que l'onglet Usines de la page), lève son erreur, et entre dans
`canSave`. Au passage, l'écran Référentiels ne parle plus du tout à Supabase
en direct.

## Troisième écran : les réunions

Le premier écran où la bascule **retire** des requêtes au lieu de les déplacer.
`GET /api/meetings/:id` rend la réunion, son ordre du jour et ses actions d'un
coup. L'écran en faisait deux, qui pouvaient arriver dans le désordre et
échouer séparément ; il n'en fait plus qu'une, avec un seul état d'erreur — si
elle échoue, ni l'ordre du jour ni les actions ne sont connus, et c'est
exactement ce que la page affiche.

### Il manquait une adresse

L'écran lit **tous** les liens occurrence ↔ réunion, pour signaler « déjà
passée en réunion le … » dans le sélecteur. Rien ne rendait ça côté couche API.
Un écran « basculé » qui a encore besoin de Supabase pour une pastille n'est
pas basculé : `GET /api/meetings/links` a donc été ajoutée (413 liens
aujourd'hui).

Elle est **déclarée avant `/:id`**, et ce n'est pas une question de style :
Express essaie les routes dans l'ordre, `/:id` attraperait « links » comme
identifiant, et la garde uuid répondrait **404 sans jamais dire pourquoi**.
Deux contrôles de `verify:routes` sont là pour qu'un réordonnancement se voie.

### Le message jeté, encore

`saveNotesMut` levait `nothing_saved` avec soin — le contrôle écrit après six
mois de notes de réunion non enregistrées — puis son `onError` affichait
« une erreur est survenue ». Même correction que sur les référentiels. Comme
l'adaptateur ne connaît pas `t`, il lève un **code** et l'écran le traduit ;
côté couche API, c'est le message du serveur qui arrive tel quel.

### Ce qui ne bascule pas avec l'écran

Les occurrences et leurs lignes (`ticketApi.list`, `fetchOccurrenceLines`)
restent sur leur chemin : elles appartiennent à la zone « occurrences » et
basculeront avec elle. Les zones sont indépendantes, l'écran peut donc être à
moitié sur chaque — c'est voulu.

## Quatrième et cinquième : le tableau de bord et le jeu de données

Les deux plus gros gains, et les deux lectures les plus visibles de
l'application.

| | avant | après |
|---|---|---|
| Tableau de bord, une année | ~12 allers-retours | **1** — 1 428 occurrences et 1 360 lignes en 286 ms |
| Jeu de données des rapports | ~15 allers-retours | **1** — 2 574 occurrences et 2 828 lignes en 467 ms |

Ces deux-là **restent dans `api.js`**, au lieu d'avoir leur adaptateur comme
les trois écrans précédents : elles s'appuient sur `ticketApi.list` et
`fetchOccurrenceLines`, qui vivent dans ce fichier. Les en sortir créerait un
cycle d'imports pour ne rien gagner — ce qui compte est que les deux chemins
soient côte à côte, pas qu'ils soient dans un fichier séparé.

### Le périmètre du tableau de bord reste côté client

La route rend les lignes de **toutes** les occurrences de l'année, là où le
navigateur ne relit que celles des occurrences dans le périmètre. C'est voulu :
le périmètre (statuts `quality_meeting` + `completed`) est une règle du
client, que `metrics.js` teste. `buildUnits` saute les occurrences hors
périmètre, donc leurs lignes ne sont jamais regardées — elles sont inertes.
Poser la règle aussi côté serveur en ferait une **seconde définition**, à tenir
en double.

Même raison pour l'année fiscale : la route n'en suppose aucune. « Décembre
ouvre l'exercice suivant » vit côté client.

### La lecture répétable, qui n'existait pas

Le chemin Supabase lit les occurrences, puis les lignes, puis l'historique **à
des moments différents** : un rapport peut mélanger deux états de la base. Les
six lectures de `/api/reports/dataset` sont dans une transaction en lecture
répétable, donc elles voient toutes la même base.

### Ce que « rendre la même chose » veut dire

Un statut 200 ne le dit pas. **Une colonne manquante répond 200 elle aussi** —
et le moteur de rapports, qui lit ses colonnes par leur nom, rendrait une
colonne vide sans rien signaler. C'est le genre de défaut qu'on ne voit qu'au
moment d'expliquer un export à quelqu'un.

Les contrôles lisent donc les listes de colonnes **dans le code du navigateur**
(`REPORT_TICKET_COLS`, `REPORT_LINE_COLS`, `LINE_AGG_COLS` dans `api.js`) et
vérifient que chaque ligne rendue par le serveur les porte. Les recopier dans
le script de vérification les aurait laissées diverger en silence : le jour où
le moteur lit une colonne de plus, le contrôle doit échouer, pas l'export.

Résultat : **36 colonnes d'occurrence et 22 de ligne** pour les rapports,
**9 colonnes de ligne et 8 champs d'en-tête** pour le tableau de bord, aucune
manquante.

### La progression disparaît, et c'est honnête

L'écran Rapports affiche « occurrences 1 000 / 2 574 » pendant le chargement.
En une seule requête il n'y a rien à annoncer avant la réponse : l'écran reste
sur « occurrences … ». Moins bavard, mais vrai — et la réponse arrive en moins
d'une demi-seconde.

## Sixième : les occurrences et leurs lignes

Le cœur, et la seule tranche qui **écrit** les données métier. Elle déplace
aussi quelque chose qu'aucune autre ne déplaçait : **la piste d'audit**.

### L'audit n'est plus écrit par la partie auditée

Chaque écriture de ligne enchaînait trois requêtes indépendantes :

1. écrire la ligne ;
2. écrire l'entrée d'audit (`line:*`, `line_added`, `line_removed`) ;
3. resynchroniser le titre de l'occurrence sur sa première ligne.

Si la deuxième échoue, la ligne existe sans trace. Si la troisième échoue, le
titre reste celui d'avant — dans la liste, l'export et la recherche. Côté
couche API, les trois tiennent dans **une** transaction, et c'est le serveur
qui écrit l'audit.

D'où une règle à ne pas manquer dans `ticketApi.update` : sur le chemin de la
couche API, **ne pas appeler `logTicketHistory`**. Ce serait une deuxième
entrée pour la même modification — et l'audit écrit par la partie auditée, ce
que cette tranche existe précisément pour corriger.

### Deux champs ne sont plus envoyés

- **`cost_approx`** est *dérivé* : trois postes moins le crédit fournisseur.
  Le navigateur le calculait et la base acceptait n'importe quelle valeur. Le
  serveur le recalcule et le refuse en entrée — une seule source de vérité pour
  le chiffre que lit tout le tableau de bord.
- **`sort_order`** est calculé **dans** la transaction. Le navigateur lisait le
  rang maximum puis insérait : deux ajouts simultanés pouvaient se donner le
  même rang.

Les champs fiscaux non plus : la base les calcule, et sur SQL Server ce sont
des **colonnes calculées** — les écrire est une erreur.

### Création : une transaction au lieu de deux insertions

Trois écrans écrivaient la même séquence à la main (TicketModal,
MobileNewOccurrence, MobileTicketForm) : insérer l'en-tête, puis les lignes.
Une panne entre les deux laisse une occurrence vide en base. `POST
/api/occurrences` prend l'en-tête **et** les lignes, et rend les deux.

Les **photos** restent volontairement hors de la transaction : leur dépôt passe
par un stockage de fichiers, qui ne participe à aucune transaction SQL, et
l'application traite déjà leur échec comme non fatal — perdre une photo ne doit
pas faire perdre la réclamation.

### Suppression : l'ordre inverse, et c'est voulu

L'écran efface les fichiers **d'abord**, puis les enregistrements : si la suite
échoue, l'occurrence reste avec des vignettes cassées. Le serveur fait
l'inverse — les enregistrements dans une transaction, les fichiers **après** le
commit. Le pire cas y est un fichier orphelin, qui ne coûte que de l'espace.

Et la base cascade déjà, donc supprimer l'en-tête suffit. Le chemin Supabase
enchaîne quand même les quatre suppressions, faute de garantie que la cascade
soit permise au client par les anciennes politiques RLS.

### Deux adresses manquaient

- **`GET /api/occurrences/lines`** — les lignes de *plusieurs* occurrences.
  Sans elle, la liste ferait une requête par occurrence : mille quatre cents
  pour un exercice. Les colonnes sont demandées par l'appelant, parce que la
  largeur se paie à chaque ligne, et **validées contre celles de la table** :
  une faute de frappe répond 400 au lieu de rendre une colonne vide.
- **`GET /api/occurrences/:id/history`** — la piste d'audit. C'est le journal
  que cette couche écrit désormais ; le laisser lire par Supabase aurait fait
  d'un écran la moitié d'une bascule.

Les deux sont **déclarées avant `/:id`**. C'est la deuxième et la troisième
fois que ce piège se présente après `/meetings/links` : Express essaie les
routes dans l'ordre, `/:id` lirait « lines » comme un identifiant, et la garde
uuid répondrait **404 sans jamais dire pourquoi**. Un contrôle surveille
chacune.

### Ce qui ne bascule pas avec cette tranche

Les **photos** — elles ont leur propre tranche côté serveur, mais la bascule du
front demande d'abord de **copier les 1 590 fichiers** sur le partage et de
réécrire les 1 546 URL absolues. C'est tout ce qui reste de Supabase dans les
écrans d'occurrence, avec une lecture de `user_profiles`.

En passant, les sept listes déroulantes de ces écrans (usines, marques) lisent
désormais par l'adaptateur des référentiels. Leur erreur reste **avalée**,
comme avant : déplacer une lecture et changer son comportement en cas de panne
dans le même commit cacherait une régression dans l'autre.

## Septième : les comptes

La dernière tranche qui ne dépendait de rien d'autre. Elle porte deux objets de
base de données qui ne survivront pas au changement de moteur, et c'est ce qui
la rend intéressante.

### Un déclencheur, et une règle bien plus étroite qu'elle n'en a l'air

`user_profiles_guard_privileges` dit que « chacun modifie son profil » — mais
un compte **non administrateur** ne peut y changer que sa **langue**. Sans
cette seconde règle, « chacun modifie son profil » voudrait dire « chacun se
nomme administrateur ».

C'est la même séparation que pour les rapports enregistrés : la question
**USING** (quelle ligne on peut toucher) est posée par la route, la question
**WITH CHECK** (quels champs ont le droit de changer) par le service, parce
qu'elle dépend de la valeur demandée.

### Supprimer, ou désactiver

`admin_remove_user` supprime si possible et **désactive sinon** : cinq clés
étrangères pointent vers `user_profiles` sans `ON DELETE`, donc quiconque a
créé une occurrence est indéboulonnable. Les deux chemins rendent la même
chose, `'deleted'` ou `'deactivated'` — ce n'est pas la même nouvelle pour la
personne qui a cliqué, d'où le fait de la dire.

### Un refus peut porter un code

L'écran distingue trois refus à la suppression : se supprimer soi-même, ne pas
être administrateur, compte introuvable. Côté Supabase, la fonction lève des
messages porteurs et l'écran y cherche des sous-chaînes. Ça marche — jusqu'au
jour où la phrase change, et ça ne se traduit pas.

`ForbiddenError` accepte donc un **code** facultatif, que le gestionnaire
d'erreurs transmet (seulement sur les 4xx, pour ne jamais laisser filer un code
de pilote de base de données). Deux refus en portent un :
`cannot_delete_self` et `cannot_change_own_role`. Les refus **ordinaires**
n'en ont pas, et un contrôle le vérifie : « vous n'avez pas le droit » se dit
pareil pour toutes les actions, et un code partout ne voudrait plus rien dire.

### Ce qui reste sur Supabase, volontairement

L'**invitation** (une edge function), la **réinitialisation de mot de passe**
et l'**avatar** (un seau de stockage). Les trois appartiennent à
l'authentification et au stockage, deux chantiers encore ouverts — et
`user_profiles.id` est une clé étrangère vers `auth.users(id)`, donc un profil
ne peut pas exister sans compte d'authentification.

En passant : les trois lectures « qui a créé ça ? » et la page **Usines**
(liste, activation, suppression) rejoignent leurs adaptateurs. La page Usines
gagne au passage le message du serveur sur ses deux mutations — supprimer une
usine encore utilisée répond **409** avec le nombre d'occurrences concernées,
et l'écran affichait `common.error` à la place.

### Où en est le front

Hors adaptateurs, il ne reste dans les écrans que :

| ce qui reste | combien | pourquoi |
|---|---|---|
| photos et stockage | 18 appels | attend la copie des 1 590 fichiers |
| `supabase.auth.getSession()` | 2 | Supabase reste l'autorité d'authentification |
| l'import Excel | 1 | insère des occurrences par lots, pas d'adresse |

## Huitième : l'import Excel

Le dernier chemin fonctionnel qui écrivait encore dans Supabase en direct,
photos et authentification mises à part.

### Un lot, une transaction

L'import écrivait par lots de cent, directement. Si le troisième lot échouait,
les deux premiers étaient déjà en base et personne ne savait où reprendre.
`POST /api/occurrences/bulk` prend un lot entier dans **une** transaction : il
passe ou il ne passe pas. L'import reste responsable de son découpage — ce qui
ne le rend pas atomique dans son ensemble, mais rend chaque lot vérifiable.

Les **lignes** y sont refusées explicitement : l'import ne crée que des
en-têtes, et les ignorer en silence ferait croire qu'elles ont été écrites.

### Le plafond de paramètres, encore

`insertOccurrences` découpe par **nombre de paramètres**, pas par nombre de
lignes. SQL Server plafonne à 2 100 par instruction, et un INSERT multi-lignes
en consomme un par colonne et par ligne : l'import écrit une vingtaine de
colonnes, donc cent lignes d'un coup auraient été refusées — **sur SQL Server
seulement**, ce qui en aurait fait un défaut invisible jusqu'au changement de
moteur. Le script de chargement avait déjà payé ce prix (45 lignes par lot).

### Un défaut trouvé en chemin

Le contrôle de doublons passait **tous** les numéros SC du fichier dans un seul
`.in()`, donc dans l'adresse. Quelques centaines de lignes et l'adresse
déborde : le contrôle échouait silencieusement au moment précis où il servait
le plus. Il est maintenant découpé des deux côtés, par l'adaptateur, et la
liste accepte un filtre `sc_numbers` borné à 200 par requête.

## Où en est le front

Hors adaptateurs, les écrans ne contiennent plus que ceci :

| ce qui reste | combien | pourquoi |
|---|---|---|
| photos et stockage | 19 appels | attend la copie des fichiers sur le partage |
| `supabase.auth.getSession()` | 2 | Supabase reste l'autorité d'authentification |

**Tout le reste passe par la couche API quand le drapeau est levé.** Les deux
qui restent ne sont pas des questions de code : l'une attend que les 1 590
fichiers soient sur le partage, l'autre la réponse sur Entra ID.

## Ce qui est vérifié, et ce qui ne l'est pas

Vérifié le 2026-11-22 :

- `npm run test:http` — 21 contrôles sur la plomberie, `fetch` injecté ;
- `npm run verify:routes` section 16 — le module `http.js` **que le navigateur
  utilise vraiment** fait parler au serveur réel : une liste lue, un refus qui
  arrive en `ApiError` avec son statut et son message, un 404, et un serveur
  injoignable. C'est la seule chose qu'un faux `fetch` ne peut pas dire : que
  les deux moitiés se comprennent ;
- `npm run build` — le bundle se construit (10 s sur C:).

Et au fil de la bascule : **132 contrôles** de `verify:routes` sur SQL Server
(97 au départ ; deux pour `/meetings/links`, cinq pour les colonnes du tableau
de bord et du jeu de données, onze pour les lignes en masse, quatre pour la
piste d'audit, quatre pour les codes de refus, neuf pour l'import en lot et le
filtre par numéro SC), **493 tests** sans base.

Les contrôles de l'import **n'écrivent rien** : les corps envoyés sont
construits pour être refusés, le seul qui aboutit porte une liste vide, et le
nombre d'occurrences est relu après le bloc pour le prouver.

Les contrôles sur les colonnes méritent une mention : ils **lisent les listes
dans le code du navigateur** et vérifient que le serveur rend chacune. Les trois
jeux que `fetchOccurrenceLines` demande — 9, 20 et 22 colonnes — sont essayés
tels quels contre l'adresse réelle.

**Les adaptateurs eux-mêmes ne sont pas testés**, et c'est structurel : ils
importent le client Supabase, qui a besoin de `import.meta.env`, donc ils ne se
chargent pas sous Node. C'est précisément pourquoi la partie qui mérite des
tests — construction d'url, jeton, correspondance des erreurs — vit dans
`http.js`, qui n'importe ni Vite ni Supabase. Les adaptateurs restent minces
exprès : un `if`, deux appels.

**Pas vérifié : le clic.** Ouvrir l'écran et cliquer demande une session, donc
des identifiants. Reste donc à faire, par quelqu'un qui peut se connecter :
lever le drapeau contre un serveur joignable et faire le tour des écrans.

```bash
VITE_API_AREAS=all
```

- **Référentiels** : lister, créer, renommer, désactiver, supprimer (une entrée
  encore utilisée doit répondre 409 **avec son message**) ;
- **Revenus** : charger une année, modifier une case, enregistrer ; vider la
  grille entière et vérifier que la confirmation apparaît ;
- **Réunions** : ouvrir une réunion, cocher une action, ajouter et retirer une
  occurrence de l'ordre du jour, enregistrer des notes, créer une réunion à une
  date **déjà prise** (409), en supprimer une ;
- **Tableau de bord** : comparer les chiffres drapeau levé / drapeau baissé.
  Ils doivent être **identiques** — c'est la vérification qui compte, et la
  seule qu'un humain puisse faire ici ;
- **Rapports** : lancer un rapport et l'exporter, puis comparer au même export
  fait drapeau baissé ;
- **Occurrences** : c'est celui qui compte. Créer une occurrence à deux lignes,
  modifier l'en-tête, modifier une ligne, la classer (coûts), en ajouter une,
  en supprimer une, supprimer l'occurrence. Après chaque geste, **ouvrir la
  piste d'audit** : une entrée par modification, jamais deux. Et vérifier que
  le titre de l'occurrence suit bien l'intitulé de sa première ligne ;
- **Comptes** : modifier un profil, changer un rôle, désactiver quelqu'un,
  supprimer un compte qui a créé des occurrences (il doit être **désactivé**,
  pas supprimé, et le dire). Puis essayer de changer **son propre** rôle : le
  refus doit arriver traduit, pas en français brut.

## Ordre proposé pour la suite

1. **Référentiels** — fait le 2026-11-22, derrière le drapeau.
2. **Revenus** — fait le 2026-11-22.
3. **Réunions** — fait le 2026-11-22.
4. **Tableau de bord** et **jeu de données** — fait le 2026-11-22. Lecture
   seule, le plus gros gain (une requête au lieu d'une douzaine), et les plus
   visibles : d'où les contrôles sur les colonnes.
5. **Occurrences et lignes** — fait le 2026-11-22, piste d'audit comprise.
6. **Comptes** — fait le 2026-11-22.
7. **Import Excel** — fait le 2026-11-23.
8. **Photos** — la tranche serveur existe, et le script de migration aussi
   (`npm run photos:migrate`, voir `07-photos.md`). Il reste à l'exécuter
   contre le vrai partage, ce qui demande une source à jour **et** l'accès au
   partage.
9. **L'authentification**, qui attend la réponse sur Entra ID.

Ce qui reste du front ne tient donc plus qu'à deux choses qui ne sont pas du
code : la copie des photos, et la réponse sur Entra ID.
