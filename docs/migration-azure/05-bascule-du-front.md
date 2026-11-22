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

## Ce qui est vérifié, et ce qui ne l'est pas

Vérifié le 2026-11-22 :

- `npm run test:http` — 21 contrôles sur la plomberie, `fetch` injecté ;
- `npm run verify:routes` section 16 — le module `http.js` **que le navigateur
  utilise vraiment** fait parler au serveur réel : une liste lue, un refus qui
  arrive en `ApiError` avec son statut et son message, un 404, et un serveur
  injoignable. C'est la seule chose qu'un faux `fetch` ne peut pas dire : que
  les deux moitiés se comprennent ;
- `npm run build` — le bundle se construit (9,5 s sur C:).

**Pas vérifié : le clic.** Ouvrir l'écran et cliquer demande une session, donc
des identifiants. Reste donc à faire, par quelqu'un qui peut se connecter :
lever `VITE_API_AREAS=registries` contre un serveur joignable, et faire le tour
des quatre actions — lister, créer, renommer, désactiver, supprimer.

## Ordre proposé pour la suite

1. **Référentiels** — fait, derrière le drapeau.
2. **Revenus** — même écran, même population, un seul verbe.
3. **Réunions** — l'écran gagne une requête au lieu de trois.
4. **Tableau de bord** et **jeu de données** — lecture seule, gros gain
   (deux requêtes au lieu de douze), mais très visibles : à faire quand la
   plomberie aura servi ailleurs.
5. **Occurrences et lignes** — le cœur, et le plus de monde dessus. En dernier.
6. **Comptes**, puis l'**authentification**, qui attend la réponse sur Entra ID.
