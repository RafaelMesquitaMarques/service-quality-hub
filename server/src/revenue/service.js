// Les revenus mensuels — la grille mois × usine qui sert de dénominateur au
// SC % du tableau de bord.
//
// Cette tranche a une particularité qui la rend importante pour la migration :
// elle est la SEULE à passer aujourd'hui par une fonction de base de données.
// `save_revenue_year(p_fiscal_year, p_rows jsonb)` est écrite en plpgsql, et
// elle ne survivra pas au passage à SQL Server — ni le langage, ni
// `jsonb_to_recordset`. La porter ici n'est donc pas un embellissement : c'est
// la condition pour que le changement de moteur reste une ligne de
// configuration.
//
// Elle est reprise à l'identique sur le fond :
//
//     DELETE FROM monthly_revenue WHERE fiscal_year = ?
//     INSERT ... SELECT ... WHERE revenue > 0
//
// Enregistrer une année, c'est donc la REMPLACER. Un montant mis à zéro n'est
// pas stocké à zéro : il disparaît — et c'est voulu, un mois sans revenu ne
// doit pas apparaître sur la courbe du SC %.

const { ValidationError, ConflictError } = require('../errors')

// Bornes de bon sens sur l'année fiscale. Pas une règle métier : juste de quoi
// refuser une faute de frappe (an 202, an 20260) avant qu'elle n'écrase une
// année réelle. L'année courante se calcule, elle ne se code jamais en dur.
const ANNEE_MIN = 2000
const ANNEE_MAX = 2100

const MOIS_MIN = 1
const MOIS_MAX = 12

function estVide(v) {
  return v === null || v === undefined || (typeof v === 'string' && v.trim() === '')
}

/** Arrondi au cent : la colonne est un numeric(14,2). */
function auCent(x) {
  const signe = x < 0 ? -1 : 1
  return signe * Math.round(Math.abs(x) * 100) / 100
}

function validerAnnee(valeur) {
  const n = Number(valeur)
  if (!Number.isInteger(n) || n < ANNEE_MIN || n > ANNEE_MAX) {
    throw new ValidationError(
      `fiscal_year doit être un entier entre ${ANNEE_MIN} et ${ANNEE_MAX}`)
  }
  return n
}

/**
 * Normalise l'usine : espaces de bord retirés, vide ramené à NULL.
 *
 * Reprend exactement `NULLIF(btrim(plant), '')` de la fonction. Ce n'est pas
 * cosmétique : l'index unique porte sur `COALESCE(plant, '')`, donc NULL et ''
 * sont la même clé. Deux lignes qui se croiraient distinctes — l'une avec NULL,
 * l'autre avec '' — se heurteraient à l'index au moment de l'insertion.
 */
function normaliserUsine(valeur) {
  return estVide(valeur) ? null : String(valeur).trim()
}

/**
 * Valide et normalise les lignes soumises.
 *
 * L'année ne vient JAMAIS des lignes : elle vient de l'adresse. Une ligne qui
 * porte `fiscal_year` se la verrait de toute façon ignorée par la fonction
 * d'origine ; ici elle est refusée et signalée, pour que l'appelant l'apprenne
 * au lieu de croire qu'elle a servi.
 *
 * @returns { rows, rejectedFields, ignorees }
 */
function preparerLignes(entries, fiscalYear, now) {
  if (!Array.isArray(entries)) {
    throw new ValidationError('entries doit être une liste')
  }

  const rejected = new Set()
  const rows = []
  let ignorees = 0
  const vues = new Map()

  entries.forEach((entree, i) => {
    if (!entree || typeof entree !== 'object') {
      throw new ValidationError(`entries[${i}] doit être un objet`)
    }
    if ('fiscal_year' in entree) rejected.add('fiscal_year')
    if ('id' in entree) rejected.add('id')

    const mois = Number(entree.fiscal_month)
    if (!Number.isInteger(mois) || mois < MOIS_MIN || mois > MOIS_MAX) {
      // La base porte la même contrainte (CHECK fiscal_month BETWEEN 1 AND 12).
      // La vérifier ici donne un 400 qui dit quelle ligne, au lieu d'une
      // violation de contrainte remontée en 500 pour toute la requête.
      throw new ValidationError(
        `entries[${i}].fiscal_month doit être un entier entre ${MOIS_MIN} et ${MOIS_MAX}`)
    }

    if (estVide(entree.revenue)) {
      // Une case vidée n'est pas zéro : c'est une absence de saisie, et elle se
      // traduit par une ligne absente — comme un montant nul.
      ignorees++
      return
    }
    const montant = Number(entree.revenue)
    if (!Number.isFinite(montant)) {
      throw new ValidationError(`entries[${i}].revenue doit être un nombre`)
    }

    // `WHERE revenue > 0` dans la fonction d'origine : un montant nul ou négatif
    // n'est pas stocké. C'est ainsi qu'on efface une case.
    if (montant <= 0) { ignorees++; return }

    const usine = normaliserUsine(entree.plant)

    // L'index unique porte sur (fiscal_year, fiscal_month, COALESCE(plant,'')).
    // Deux lignes pour la même case feraient échouer l'insertion entière, avec
    // un message de contrainte illisible. On refuse en disant laquelle.
    const cle = `${mois}|${usine === null ? '' : usine}`
    if (vues.has(cle)) {
      throw new ConflictError(
        `Deux montants pour le même mois ${mois} et la même usine ` +
        `« ${usine === null ? 'non ventilé' : usine} » (lignes ${vues.get(cle)} et ${i})`)
    }
    vues.set(cle, i)

    rows.push({
      fiscal_year: fiscalYear,
      fiscal_month: mois,
      plant: usine,
      revenue: auCent(montant),
      updated_at: now(),
    })
  })

  return { rows, rejectedFields: [...rejected], ignorees }
}

/** Lecture : tout, ou une seule année fiscale. */
async function listRevenue({ repo, fiscalYear = null }) {
  const annee = fiscalYear == null ? null : validerAnnee(fiscalYear)
  return repo.findAll({ fiscalYear: annee })
}

/**
 * Remplace une année fiscale entière.
 *
 * Le DELETE puis l'INSERT tiennent dans la transaction ouverte par l'appelant.
 * C'était déjà le cas via la fonction ; ça ne l'était PAS avant elle, et le
 * commentaire du client garde la trace de ce que ça coûtait : « l'ancien
 * DELETE puis INSERT en deux requêtes effaçait l'année entière si l'insertion
 * échouait ». Le repli non transactionnel vit d'ailleurs encore dans
 * `revenueApi.saveYear`, au cas où la fonction serait absente.
 *
 * GARDE-FOU AJOUTÉ ICI, que la fonction n'a pas : enregistrer une liste VIDE
 * sur une année qui contient des montants efface tout, en silence. C'est la
 * façon légitime d'effacer une année, mais c'est aussi ce qui arriverait si la
 * grille se soumettait avant d'avoir chargé ses données. `allowEmpty` oblige à
 * le dire.
 *
 * @returns { fiscalYear, deleted, inserted, ignored, rejectedFields }
 */
async function saveYear({
  repo, fiscalYear, entries, allowEmpty = false,
  now = () => new Date().toISOString(),
}) {
  const annee = validerAnnee(fiscalYear)
  const { rows, rejectedFields, ignorees } = preparerLignes(entries, annee, now)

  if (rows.length === 0 && !allowEmpty) {
    const existantes = await repo.countYear(annee)
    if (existantes > 0) {
      throw new ConflictError(
        `Aucun montant à enregistrer pour ${annee}, mais ${existantes} ligne(s) ` +
        'existent déjà. Pour effacer l\'année, renvoyer la demande avec allowEmpty.')
    }
  }

  const deleted = await repo.deleteYear(annee)
  const inserees = await repo.insertMany(rows)

  return {
    fiscalYear: annee,
    deleted,
    inserted: inserees.length,
    ignored: ignorees,
    rejectedFields,
  }
}

module.exports = {
  listRevenue,
  saveYear,
  preparerLignes,
  validerAnnee,
  normaliserUsine,
  auCent,
  ANNEE_MIN,
  ANNEE_MAX,
}
