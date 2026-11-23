-- Élargir ticket_photos.mime_type — 2026-11-22
--
-- POURQUOI
--
-- La colonne accepte 50 caractères. Les types MIME des formats Office en font
-- davantage :
--
--   application/vnd.openxmlformats-officedocument.spreadsheetml.sheet      65
--   application/vnd.openxmlformats-officedocument.wordprocessingml.document 71
--
-- Tant que `mime_type` restait NULL partout — ce qui est le cas des 1 563
-- lignes — la largeur ne gênait personne : c'est Supabase qui devinait le type
-- à la sortie du seau public. La migration des photos vers le partage interne
-- change ça : le fichier sort par `GET /api/occurrences/:id/photos/:id/content`,
-- qui envoie `mime_type || 'application/octet-stream'`. Sans type, un classeur
-- se télécharge au lieu de s'ouvrir, et une VIDÉO ne se lit pas.
--
-- Découvert en faisant tourner `verify:routes` contre un partage réellement
-- rempli : le contrôle de lecture d'un fichier, jusque-là sauté faute de
-- stockage, a montré `application/octet-stream` sur une photo .jpg.
--
-- CE QUE ÇA NE FAIT PAS
--
-- Rien d'autre. 255 est large pour un type MIME (le plus long en usage
-- courant en fait 91) et la colonne reste `varchar` : aucune donnée
-- existante n'est touchée, aucune contrainte n'est ajoutée.
--
-- À APPLIQUER AVANT `npm run photos:migrate -- --apply`, sinon les 9 lignes
-- concernées (8 classeurs, 1 document Word) gardent `mime_type` à NULL. Le
-- script le signale et n'écrit rien pour elles plutôt que de les tronquer :
-- un type tronqué est un type faux, ce qui est pire que pas de type.

ALTER TABLE ticket_photos
  ALTER COLUMN mime_type TYPE varchar(255);

-- Vérification : doit rendre 255.
-- SELECT character_maximum_length
--   FROM information_schema.columns
--  WHERE table_name = 'ticket_photos' AND column_name = 'mime_type';
