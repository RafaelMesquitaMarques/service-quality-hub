// L'année fiscale, côté serveur.
//
// Foliot ouvre son exercice en décembre : décembre est le mois fiscal 1 de
// l'année SUIVANTE. Le calcul lui-même vit côté client (`utils/fiscal.js`) et
// dans la base (le déclencheur de la migration 2026-10-26) ; ce module ne
// porte que ce dont la couche API a besoin : savoir si une année reçue dans une
// requête est plausible.
//
// Les bornes ne sont pas une règle métier — elles ne disent pas quelles années
// existent, seulement qu'une faute de frappe (l'an 202, l'an 20260) doit être
// refusée avant d'aller écraser ou interroger quoi que ce soit. L'année
// courante, elle, se calcule et ne se code jamais en dur.

const { ValidationError } = require('./errors')

const ANNEE_MIN = 2000
const ANNEE_MAX = 2100

/**
 * @param valeur ce qui est arrivé dans l'URL ou le corps — donc du texte.
 * @param champ  le nom à citer dans le message d'erreur.
 * @returns l'année en nombre entier.
 * @throws ValidationError (400)
 */
function validerAnneeFiscale(valeur, champ = 'fiscal_year') {
  const n = Number(valeur)
  if (!Number.isInteger(n) || n < ANNEE_MIN || n > ANNEE_MAX) {
    throw new ValidationError(
      `${champ} doit être un entier entre ${ANNEE_MIN} et ${ANNEE_MAX}`)
  }
  return n
}

module.exports = { validerAnneeFiscale, ANNEE_MIN, ANNEE_MAX }
