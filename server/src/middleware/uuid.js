// Garde sur les identifiants d'URL.
//
// Toutes les clés primaires de l'application sont des `uuid`. Donné autre
// chose, PostgreSQL ne renvoie pas « rien trouvé » : il lève
// `22P02 invalid input syntax for type uuid`, que le gestionnaire d'erreurs
// transforme en 500. Vérifié contre la vraie base le 2026-11-22, sur
// `saved_reports`, `tickets` et `meetings` — c'est le même 22P02 partout.
//
// Un identifiant mal formé n'est pas une panne du serveur : c'est une adresse
// qui ne désigne rien. La réponse est donc 404, comme pour un uuid bien formé
// qui n'existe pas — et le client n'a pas à distinguer les deux cas.
//
// Au passage, cela retire une dépendance à l'ordre de déclaration : sans cette
// garde, `GET /api/reports/dataset` renvoyait 500 si la route `/:id` la
// captait, au lieu de 404. L'ordre reste correct, mais il n'est plus la seule
// chose qui tient.

// Les uuid de la base sont tous produits par `gen_random_uuid()` (version 4),
// mais on accepte n'importe quelle version : la garde ne sert qu'à éviter un
// aller-retour vers une base qui refusera de toute façon.
const FORME_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function estUuid(valeur) {
  return typeof valeur === 'string' && FORME_UUID.test(valeur)
}

const INTROUVABLE = { error: 'Ressource introuvable' }

/**
 * Pour `router.param(nom, gardeUuidParam)` : la garde se pose une fois par
 * routeur et couvre toutes ses routes qui portent ce paramètre.
 */
function gardeUuidParam(req, res, next, valeur) {
  if (!estUuid(valeur)) return res.status(404).json(INTROUVABLE)
  next()
}

/**
 * Pour les paramètres qui viennent du chemin de MONTAGE d'un routeur imbriqué
 * (`router.use('/:id/lines', enfant)`) : `router.param` ne s'y déclenche pas,
 * mais `mergeParams` les a déjà posés sur `req.params` quand le middleware du
 * routeur enfant s'exécute.
 */
function exigerUuids(...noms) {
  return function (req, res, next) {
    for (const nom of noms) {
      const valeur = req.params ? req.params[nom] : undefined
      if (valeur !== undefined && !estUuid(valeur)) {
        return res.status(404).json(INTROUVABLE)
      }
    }
    next()
  }
}

module.exports = { estUuid, gardeUuidParam, exigerUuids, FORME_UUID }
