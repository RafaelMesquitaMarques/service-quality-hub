# Les photos : du seau public au partage interne

Dernière tranche du front qui dépendait d'autre chose que du code. Le code
existe depuis le 2026-11-22 ; ce document décrit **le déménagement des
fichiers**, et ce que l'essai a appris.

## Ce que la migration change vraiment

Le seau Supabase `ticket-photos` est **public**. N'importe qui ayant l'URL voit
les photos de réclamation client — sans compte, sans connexion. Après la
migration, un fichier ne sort que par

    GET /api/occurrences/:id/photos/:photoId/content

derrière l'authentification. L'URL seule ne donne plus rien.

Et les 1 563 lignes portent une URL **absolue** vers `…supabase.co`. C'est
exactement ce qui oblige à toutes les réécrire : une adresse relative survit à
un changement de machine, de domaine et de port.

## Comment

```bash
# Répétition à blanc : lit tout, compare tout, ne touche à rien.
PHOTO_STORAGE_ROOT="…\checkmate\dev" \
DATABASE_URL="…" \
npm run photos:migrate -- --source ~/Downloads/sqh-photos-2026-11-18

# Pour de vrai.
npm run photos:migrate -- --source … --apply
```

`--source` est une copie locale du seau. Son arborescence est déjà la bonne :
`ticket_photos.path` a la forme `tickets/<occurrence>/<horodatage>.<ext>`, la
même que la clé du seau, **par construction** — voir `cheminPour` dans
`src/photos/storage.js`. La copie est donc une copie, pas une réécriture
d'arborescence.

## L'ordre est le sujet du script

Un fichier est copié **avant** que sa ligne soit réécrite. Une ligne dont le
fichier n'a pas pu être placé **n'est pas réécrite** : elle garde son URL
Supabase, qui fonctionne encore. L'inverse ferait pointer la ligne vers un
fichier absent — une vignette cassée là où il y avait une photo.

Deux conséquences, et ce sont elles qui rendent l'opération tranquille :

- **reprenable** : relancé, le script copie ce qui manque et ne réécrit que ce
  qui est désormais sûr ;
- **idempotent** : une ligne déjà réécrite est reconnue et laissée tranquille.

Vérifié le 2026-11-22 contre le conteneur SQL Server local : 1 539 fichiers
copiés, 1 539 URL réécrites, second passage **inerte** (0 copie, 0 écriture).

## Ce que l'essai a trouvé

Trois choses, dont deux qu'aucune lecture de code n'aurait données.

### 1. Vingt-quatre lignes sans fichier

Le téléchargement date du 18 novembre, l'application a continué de tourner.
Plusieurs des fichiers manquants sont datés du 19. **Il faut une source à jour
le jour J** — et le script le dit au lieu de le cacher : ces lignes gardent
leur URL Supabase.

(Une de ces lignes est `tickets/test/test.jpg`, qui n'a jamais existé.)

**Et l'écart grandit.** Recompté le 2026-11-27 en comparant les chemins de la
base aux fichiers de la copie : **45 lignes sans fichier**, contre 24 cinq
jours plus tôt, et 51 fichiers que plus aucune ligne ne réclame. Environ deux
à trois lignes par jour. Ce n'est pas une raison de retélécharger maintenant —
ce serait périmé pareil — mais une raison de le faire **le matin même**.

Et contrairement à ce qu'on croirait, ce retéléchargement n'est **pas** bloqué
par le départ de `server/.env` : le seau est PUBLIC. Un `curl` sans aucune clé
rend le fichier — vérifié le 2026-11-27, et c'est exactement ce que cette
tranche ferme. `download-photos.js` réclame `SUPABASE_SERVICE_KEY` seulement
parce qu'il passe par l'API authentifiée de stockage ; la liste, elle, vient de
la base.

### 2. `mime_type` est NULL sur les 1 563 lignes

Le navigateur ne l'a jamais écrit. Tant que les fichiers sortaient du seau
public, **Supabase devinait le type lui-même**. La route de contenu, elle,
envoie `mime_type || 'application/octet-stream'`.

Conséquence si on ne fait rien : tout sort en `application/octet-stream`. Avec
`Content-Disposition: inline`, c'est la combinaison que certains navigateurs
transforment en téléchargement — et les **25 vidéos** ne se liraient pas.

Le script déduit donc le type de l'extension, et le **vérifie** contre
`media_type` : un désaccord n'est pas tranché, il est signalé. Deviner ici
reviendrait à inventer une donnée.

**C'est un contrôle qui n'avait jamais pu tourner qui l'a montré.**
`verify:routes` sautait la lecture d'un fichier faute de `PHOTO_STORAGE_ROOT` ;
exécuté contre un partage réellement rempli, il a rendu `application/octet-stream`
sur une photo `.jpg`. Le contrôle décide maintenant **depuis le disque** — il
couvre les deux cas, fichier présent et fichier absent — au lieu de supposer un
état de la migration qui vieillit.

### 3. Le seau ne contient pas que des photos

Relevé le 2026-11-27 sur les 1 584 lignes — **55 pièces jointes** :

| | |
|---|---|
| pdf | 40 |
| xlsx | 8 |
| msg (courriels Outlook) | 2 |
| zip | 2 |
| docx, odt, `.signedquote2` | 1 chacun |

Ce sont des **pièces jointes de réclamations réelles** — devis signés,
courriels de fournisseur. Elles doivent continuer de s'ouvrir, donc le script
leur donne leur vrai type.

**Les deux questions qu'elles posaient sont tranchées (2026-11-27), et la
première était mal posée.**

**La vignette cassée n'existe pas.** Ce document affirmait que `media_type =
'image'` fait afficher ces lignes en vignette. C'est faux : `isImageMedia` lit
`mime_type`, puis l'extension de l'URL — **jamais `media_type`**, qui ne sert
qu'à reconnaître une vidéo. Vérifié en exécutant les prédicats sur un PDF dans
les trois états (seau, après migration, et `mime_type` resté NULL) : les trois
rendent « pièce jointe ». L'étiquette est fausse en base, elle n'est lue nulle
part. Elle est quand même remise à `file` par la migration, dans la passe qui
écrit déjà `mime_type` — laisser « image » sur un PDF, c'est laisser un piège
au prochain qui écrira `media_type === 'image'`.

**`validerFichier` acceptait trop peu et trop à la fois.** Trop peu : basculer
la zone photos avec `^(image|video)/` aurait retiré une possibilité utilisée
55 fois, sans que rien ne le dise. Trop : ce préfixe couvre `image/svg+xml`, et
un SVG porte du script — rendu `inline`, il s'exécutait sur l'**origine de
l'application**, là où le jeton de session vit dans `localStorage`. La règle
est désormais une **liste explicite** (images sans le SVG, vidéos, PDF, Office,
OpenDocument, courriels, zip, csv, texte), et `categorieMedia` dit en un seul
endroit à quelle famille un type appartient. La route de contenu s'en sert pour
ne rendre `inline` que les images et les vidéos : **tout le reste part en
téléchargement**, y compris les lignes sans `name`, qui n'avaient aucun
`Content-Disposition` du tout et s'affichaient donc par défaut.

Quand `mime_type` manque — c'est-à-dire sur les 1 584 lignes d'aujourd'hui —
`categorieMedia` retombe sur l'extension du chemin. Sans ce repli, activer la
zone avant la migration ferait **télécharger** chaque photo au lieu de
l'afficher.

Et une migration de schéma était nécessaire pour eux :
`migration_2026-11-22_mime_type_width.sql`. La colonne acceptait **50**
caractères, les types Office en font jusqu'à **73**. Le script refuse de
tronquer — un type tronqué est un type faux, ce qui est pire que pas de type —
et nommait la migration dans son rapport.

**APPLIQUÉE le 2026-11-22** sur la production (50 → 255, vérifié par
relecture), et sur le conteneur SQL Server local pour que les deux restent
comparables. Les 1 563 lignes sont inchangées : `mime_type` était NULL
partout, et élargir un `varchar` ne réécrit aucune donnée. La répétition à
blanc ne signale plus rien de ce côté — 1 538 types seraient désormais écrits.

Le convertisseur n'a rien à apprendre : `schema-sqlserver.js` lit le catalogue
PostgreSQL, donc une nouvelle conversion produira `nvarchar(255)` d'elle-même.

## À faire le jour du déménagement

1. ~~Appliquer `migration_2026-11-22_mime_type_width.sql`~~ — fait le
   2026-11-22.
2. Retélécharger le seau **le jour même**, pour ne pas rejouer les 24
   manquantes.
3. Répétition à blanc, et **lire le rapport**.
4. `--apply`, puis relire le rapport.
5. Vérifier par l'application : ouvrir une occurrence qui porte une photo, une
   qui porte une vidéo, une qui porte un PDF.

Le script peut être relancé autant de fois qu'on veut.

## Ce qui n'est pas fait

Les 52 fichiers du seau que **personne ne réclame** (aucune ligne ne les
désigne, dont des variantes `_annotated`) ne sont pas copiés : ils ne seraient
jamais servis et ne coûteraient que de l'espace. Ils restent dans le seau et
dans la copie locale, le temps qu'on décide de leur sort.

Le **front** n'est pas encore branché sur la zone photos : les écrans déposent
toujours dans le seau. C'est volontaire — tant que les fichiers ne sont pas sur
le partage, basculer l'écran reviendrait à couper l'accès aux 1 563 photos
existantes.
