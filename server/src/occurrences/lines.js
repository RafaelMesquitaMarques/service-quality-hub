// Opérations métier sur les lignes d'occurrence.
//
// Même forme que `service.js` : aucune connaissance de Knex ni d'Express, un
// « dépôt » reçu en paramètre, et l'appelant ouvre la transaction. Ce qui est
// écrit ici tient donc dans la même unité de travail que l'audit qui
// l'accompagne.
//
// Pourquoi cette tranche compte : la ligne porte le COÛT et la CLASSIFICATION.
// Le tableau de bord agrège les lignes, pas les en-têtes (voir
// metrics.js : « 1 événement = 1 ligne », coût = Σ cost_approx des lignes).
// Trois règles vivaient jusqu'ici dans le navigateur, et chacune a déjà coûté
// quelque chose :
//
//   1. `cost_approx` est DÉRIVÉ — trois postes moins le crédit fournisseur.
//      Le client le calculait et l'envoyait ; la base acceptait n'importe
//      quelle valeur. Ici il est recalculé et refusé en entrée.
//   2. Le TITRE de l'occurrence suit l'intitulé de la première ligne qui en a
//      un. Oublier de resynchroniser laissait l'ancien titre dans la liste,
//      l'export et la recherche.
//   3. L'AUDIT d'une ligne (`line:*`, `line_added`, `line_removed`) était écrit
//      par le navigateur, après coup, avec un try/catch qui avalait l'échec.

const { diffRows, lineEventRow } = require('./history')
const { NotFoundError, ValidationError } = require('../errors')

// Champs qu'une requête ne peut jamais fixer sur une ligne.
//
// `cost_approx` est le cas intéressant : ce n'est pas une donnée saisie, c'est
// le résultat de `deriveCost`. L'accepter depuis la requête ouvrirait une
// seconde source de vérité pour le chiffre que lit tout le tableau de bord.
// `photos` n'est pas une colonne : le client le trimballe dans son état local.
const IMMUTABLE_FIELDS = new Set([
  'id',
  'occurrence_id',
  'created_at',
  'cost_approx',
  'photos',
])

// Les trois postes de coût et le crédit fournisseur. Le crédit COMPTE comme un
// poste saisi : une ligne qui n'a qu'un crédit a bien un coût net (négatif),
// pas un coût inconnu — c'est une décision de 2026-09-11, et le tableau de bord
// s'en sert pour distinguer « pas encore chiffré » de « chiffré à zéro ».
const COST_PARTS = ['cost_furniture', 'cost_freight', 'cost_install']
const COST_FIELDS = [...COST_PARTS, 'supplier_credit']

// Colonnes numériques (numeric en base) et entières, à coercer avant écriture.
const NUMERIC_FIELDS = [...COST_FIELDS, 'cost_final']
const INTEGER_FIELDS = ['affected_qty', 'total_qty', 'sort_order']

// Contrainte CHECK de la base. La valider ici donne un 400 lisible au lieu
// d'une erreur de contrainte remontée en 500.
const COMPLETION_TYPES = new Set(['complete', 'parts'])

/** Vide, null et undefined sont la même absence de valeur. */
function estVide(v) {
  return v === null || v === undefined || (typeof v === 'string' && v.trim() === '')
}

/**
 * Arrondi au cent, en respectant le signe.
 *
 * Nécessaire parce que les colonnes sont en `numeric(10,2)` et que la somme de
 * valeurs à deux décimales ne l'est pas toujours en virgule flottante :
 * 1234.56 + 78.90 - 12.34 peut finir en ...0000001.
 */
function auCent(x) {
  const signe = x < 0 ? -1 : 1
  return signe * Math.round(Math.abs(x) * 100) / 100
}

/** Retire les champs non modifiables. Renvoie aussi ce qui a été écarté. */
function sanitizeLine(payload) {
  const clean = {}
  const rejected = []
  for (const [k, v] of Object.entries(payload || {})) {
    if (IMMUTABLE_FIELDS.has(k)) rejected.push(k)
    else clean[k] = v
  }
  return { clean, rejected }
}

/**
 * Coerce les colonnes typées et refuse ce que la base refuserait.
 *
 * Le piège évité : `Number('')` vaut 0. Un formulaire qui renvoie une case
 * vidée enverrait donc un coût de 0 € là où l'utilisateur a voulu effacer la
 * valeur — « chiffré à zéro » au lieu de « pas chiffré », deux choses que le
 * tableau de bord distingue.
 */
function normalizeLine(clean) {
  const out = { ...clean }

  for (const champ of NUMERIC_FIELDS) {
    if (!(champ in out)) continue
    if (estVide(out[champ])) { out[champ] = null; continue }
    const n = Number(out[champ])
    if (!Number.isFinite(n)) throw new ValidationError(`${champ} doit être un nombre`)
    out[champ] = n
  }

  for (const champ of INTEGER_FIELDS) {
    if (!(champ in out)) continue
    if (estVide(out[champ])) { out[champ] = null; continue }
    const n = Number(out[champ])
    if (!Number.isInteger(n)) throw new ValidationError(`${champ} doit être un entier`)
    out[champ] = n
  }

  if ('completion_type' in out) {
    if (estVide(out.completion_type)) out.completion_type = null
    else if (!COMPLETION_TYPES.has(out.completion_type)) {
      throw new ValidationError(
        `completion_type doit valoir ${[...COMPLETION_TYPES].join(' ou ')}`)
    }
  }

  return out
}

/** La demande touche-t-elle au chiffrage ? */
function touchesCost(patch) {
  return COST_FIELDS.some(champ => champ in (patch || {}))
}

/**
 * Coût net d'une ligne : trois postes moins le crédit fournisseur.
 *
 * `null` quand AUCUN des quatre champs n'est renseigné — et c'est la nuance
 * qui compte : une ligne sans coût n'entre pas dans les totaux et laisse le
 * coût de l'en-tête faire foi, tandis qu'une ligne à 0 est une ligne chiffrée.
 */
function deriveCost(ligne) {
  const valeurs = COST_FIELDS.map(champ => (estVide(ligne[champ]) ? null : Number(ligne[champ])))
  if (valeurs.every(v => v === null)) return null
  const [meuble, transport, pose, credit] = valeurs.map(v => v || 0)
  return auCent(meuble + transport + pose - credit)
}

/**
 * Réaligne `tickets.quality_issue` sur l'intitulé de la première ligne qui en
 * porte un.
 *
 * « Première qui en porte un », pas « celle de rang 0 » : vu en production
 * (#2651), les deux premières lignes avaient été vidées de leur intitulé, ce
 * qui figeait le titre pour toujours.
 *
 * Aucune ligne intitulée du tout : on garde le dernier titre connu plutôt que
 * de vider la colonne qu'affichent la liste, la recherche et l'export.
 *
 * Pas d'entrée d'audit ici : la modification est déjà tracée côté ligne
 * (`line:quality_issue`), la journaliser deux fois ferait du bruit.
 *
 * @returns le nouveau titre, ou null si rien n'a changé.
 */
async function syncOccurrenceTitle({ repo, occurrenceId, now = () => new Date().toISOString() }) {
  const lignes = await repo.findLines(occurrenceId)
  const premiere = (lignes || []).find(l => String(l.quality_issue || '').trim() !== '')
  if (!premiere) return null

  const titre = premiere.quality_issue
  const entete = await repo.findById(occurrenceId)
  // L'en-tête est verrouillé par findById et la ligne vient d'être écrite dans
  // cette transaction : son absence ici n'est pas un cas ordinaire.
  if (!entete) throw new NotFoundError('Occurrence introuvable')
  if (entete.quality_issue === titre) return null

  const maj = await repo.update(occurrenceId, { quality_issue: titre, updated_at: now() })
  if (!maj) throw new NotFoundError('Occurrence introuvable')
  return titre
}

/**
 * Ajoute une ligne à une occurrence.
 *
 * `sort_order` est calculé ici, dans la transaction, et non par le navigateur :
 * celui-ci lisait le maximum dans son état local, si bien que deux ajouts
 * concurrents produisaient deux lignes de même rang — et donc un ordre
 * indéterminé, qui décide du titre.
 *
 * @returns { line, historyRows, rejectedFields, title }
 */
async function createLine({ repo, occurrenceId, payload, user, now = () => new Date().toISOString() }) {
  const occurrence = await repo.findById(occurrenceId)
  if (!occurrence) throw new NotFoundError('Occurrence introuvable')

  const { clean, rejected } = sanitizeLine(payload)
  const normalise = normalizeLine(clean)

  let rang = normalise.sort_order
  if (rang === null || rang === undefined) {
    const existantes = await repo.findLines(occurrenceId)
    rang = existantes.reduce((m, l) => Math.max(m, Number(l.sort_order) || 0), -1) + 1
  }

  const aEcrire = {
    ...normalise,
    occurrence_id: occurrenceId,
    sort_order: rang,
    updated_at: now(),
  }
  // Le coût n'est posé que si la demande parlait de chiffrage : une ligne créée
  // sans montant garde `cost_approx` à NULL, ce que fait déjà le formulaire.
  if (touchesCost(normalise)) aEcrire.cost_approx = deriveCost(normalise)

  const line = await repo.insertLine(aEcrire)
  if (!line) throw new Error('La création de la ligne n\'a renvoyé aucune ligne')

  const historyRows = [lineEventRow({
    ticketId: occurrenceId,
    changedBy: user ? user.id : null,
    kind: 'line_added',
    label: line.quality_issue,
  })]
  await repo.insertHistory(historyRows)

  const title = await syncOccurrenceTitle({ repo, occurrenceId, now })

  return { line, historyRows, rejectedFields: rejected, title }
}

/**
 * Modifie une ligne.
 *
 * `occurrenceId` est vérifié quand il est fourni : la route est imbriquée
 * (`/occurrences/:id/lines/:lineId`), donc une ligne qui appartient à une autre
 * occurrence est introuvable à cette adresse — 404, pas une modification
 * silencieuse de l'occurrence du voisin.
 *
 * @returns { line, historyRows, rejectedFields, title }
 */
async function updateLine({ repo, id, patch, user, occurrenceId = null, now = () => new Date().toISOString() }) {
  const before = await repo.findLineById(id)
  if (!before) throw new NotFoundError('Ligne introuvable')
  if (occurrenceId != null && before.occurrence_id !== occurrenceId) {
    throw new NotFoundError('Ligne introuvable')
  }

  const { clean, rejected } = sanitizeLine(patch)
  const normalise = normalizeLine(clean)

  // Demande vide, ou qui ne contenait que des champs non modifiables : état
  // courant renvoyé, rien d'écrit, rien de journalisé.
  if (Object.keys(normalise).length === 0) {
    return { line: before, historyRows: [], rejectedFields: rejected, title: null }
  }

  const aEcrire = { ...normalise, updated_at: now() }
  // Recalcul SUR L'ÉTAT FUSIONNÉ : une demande qui ne change que le crédit doit
  // reprendre les trois postes déjà en base.
  //
  // Et seulement si la demande touche au chiffrage. Sans cette condition,
  // modifier l'usine d'une ligne IMPORTÉE — dont `cost_approx` est renseigné
  // mais les trois postes vides, les coûts de l'historique Excel n'ayant jamais
  // été ventilés — remettrait son coût à NULL. Soit une perte de données à
  // chaque retouche d'un champ sans rapport.
  if (touchesCost(normalise)) {
    aEcrire.cost_approx = deriveCost({ ...before, ...normalise })
  }

  const updated = await repo.updateLine(id, aEcrire)
  // Zéro ligne touchée alors que la lecture avait réussi : 404, jamais un
  // succès silencieux.
  if (!updated) throw new NotFoundError('Ligne introuvable')

  const historyRows = diffRows({
    ticketId: before.occurrence_id,
    changedBy: user ? user.id : null,
    before,
    // Le coût dérivé entre dans l'audit au même titre que les postes : c'est
    // lui que lisent les totaux.
    after: 'cost_approx' in aEcrire
      ? { ...normalise, cost_approx: aEcrire.cost_approx }
      : normalise,
    prefix: 'line:',
    note: normalise.quality_issue !== undefined ? normalise.quality_issue : before.quality_issue,
  })
  if (historyRows.length > 0) await repo.insertHistory(historyRows)

  // Le titre ne dépend que de l'intitulé et de l'ordre. Resynchroniser après
  // une simple saisie de coût ne ferait que relire des lignes pour rien.
  const toucheAuTitre = 'quality_issue' in normalise || 'sort_order' in normalise
  const title = toucheAuTitre
    ? await syncOccurrenceTitle({ repo, occurrenceId: before.occurrence_id, now })
    : null

  return { line: updated, historyRows, rejectedFields: rejected, title }
}

/**
 * Supprime une ligne.
 *
 * Les photos rattachées survivent : elles retombent au niveau de l'occurrence.
 * On les détache EXPLICITEMENT avant la suppression, et c'est important —
 * PostgreSQL le ferait seul (`ON DELETE SET NULL`), mais SQL Server refuse
 * les chemins de cascade multiples et la clé y est sans action. Sans ce
 * détachement, supprimer une ligne qui porte des photos échouerait sur la base
 * cible, et nulle part ailleurs.
 *
 * Rien à effacer du stockage, donc, contrairement à la suppression d'une
 * occurrence.
 *
 * @returns { line, historyRows, title, photosDetached }
 */
async function deleteLine({ repo, id, user, occurrenceId = null, now = () => new Date().toISOString() }) {
  const before = await repo.findLineById(id)
  if (!before) throw new NotFoundError('Ligne introuvable')
  if (occurrenceId != null && before.occurrence_id !== occurrenceId) {
    throw new NotFoundError('Ligne introuvable')
  }

  // Avant la suppression, pas après : après, la clé étrangère aurait déjà
  // refusé l'effacement.
  const photosDetached = await repo.detachPhotosFromLine(id)

  const removed = await repo.deleteLine(id)
  if (!removed) throw new NotFoundError('Ligne introuvable')

  const historyRows = [lineEventRow({
    ticketId: before.occurrence_id,
    changedBy: user ? user.id : null,
    kind: 'line_removed',
    label: before.quality_issue,
  })]
  await repo.insertHistory(historyRows)

  // La ligne supprimée était peut-être celle qui donnait le titre : la suivante
  // prend le relais.
  const title = await syncOccurrenceTitle({ repo, occurrenceId: before.occurrence_id, now })

  return { line: removed, historyRows, title, photosDetached }
}

module.exports = {
  createLine,
  updateLine,
  deleteLine,
  syncOccurrenceTitle,
  sanitizeLine,
  normalizeLine,
  deriveCost,
  touchesCost,
  ValidationError,
  IMMUTABLE_FIELDS,
  COST_FIELDS,
  COMPLETION_TYPES,
}
