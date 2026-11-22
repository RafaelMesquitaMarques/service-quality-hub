// Opérations métier sur les réunions qualité.
//
// Cette tranche porte la cicatrice la plus nette du projet. `meetings` n'a
// longtemps porté AUCUNE politique RLS pour UPDATE — et **un UPDATE refusé par
// la RLS ne lève aucune erreur, il touche zéro ligne**. Pendant six mois
// l'écran annonçait « enregistré » : 24 réunions, 0 avec des notes, 0 avec un
// `updated_at` différent de `created_at`.
//
// C'est réglé depuis le 2026-11-19 : la politique UPDATE a été ajoutée et les
// quatre écritures de l'écran contrôlent le nombre de lignes touchées. La
// fonctionnalité marche aujourd'hui, et ce module n'a rien à réparer.
//
// Ce qu'il change, c'est que ce contrôle cesse d'être une discipline que chaque
// appelant doit se rappeler d'appliquer, pour devenir une propriété du service :
// ici, une écriture qui ne touche aucune ligne lève, partout, sans qu'un écran
// ait à y penser. C'est la seule forme qui survive à l'ajout du prochain écran.
//
// Pas de piste d'audit : `ticket_history` porte l'historique des OCCURRENCES
// (sa clé est `ticket_id`). Les réunions n'en ont jamais eu, et en inventer une
// ici serait ajouter une fonctionnalité sous couvert de portage.

const { NotFoundError, ValidationError, ConflictError } = require('../errors')

// Statuts proposés par le sélecteur de l'écran Réunions. La base ne porte
// aucune contrainte CHECK dessus : la valider ici évite qu'une valeur
// fantaisiste entre en base et fausse le compte des actions ouvertes.
const ACTION_STATUSES = new Set(['todo', 'in_progress', 'done'])

// `meetings.type` est un varchar(30).
const TYPE_MAX = 30
const TYPE_DEFAUT = 'quality_review'

const MEETING_IMMUTABLE = new Set(['id', 'created_by', 'created_at'])
const ACTION_IMMUTABLE = new Set(['id', 'meeting_id', 'created_at'])

/**
 * Les colonnes DATE ne passent JAMAIS par `new Date`.
 *
 * C'est la leçon des dates à J-1 : `new Date('2026-11-22')` est interprété en
 * UTC puis réaffiché en heure locale, ce qui recule la date d'un jour à l'ouest
 * de Greenwich. `meeting_date` et `meeting_actions.due` sont des colonnes DATE,
 * sans heure ni fuseau : on valide la forme et on transmet la chaîne telle
 * quelle.
 */
const FORME_DATE = /^\d{4}-\d{2}-\d{2}$/

function validerDate(valeur, champ) {
  if (!FORME_DATE.test(String(valeur))) {
    throw new ValidationError(`${champ} doit être une date au format AAAA-MM-JJ`)
  }
  return String(valeur)
}

function estVide(v) {
  return v === null || v === undefined || (typeof v === 'string' && v.trim() === '')
}

function sanitize(payload, immuables) {
  const clean = {}
  const rejected = []
  for (const [k, v] of Object.entries(payload || {})) {
    if (immuables.has(k)) rejected.push(k)
    else clean[k] = v
  }
  return { clean, rejected }
}

// ─── Réunions ────────────────────────────────────────────────────────────────

/**
 * Crée une réunion.
 *
 * `meetings.meeting_date` est UNIQUE : une seule réunion par date. Le client
 * laissait remonter la violation de contrainte telle quelle ; ici c'est un 409
 * avec une phrase lisible.
 */
async function createMeeting({ repo, payload, user, now = () => new Date().toISOString() }) {
  const { clean, rejected } = sanitize(payload, MEETING_IMMUTABLE)

  if (estVide(clean.meeting_date)) throw new ValidationError('meeting_date est obligatoire')
  const date = validerDate(clean.meeting_date, 'meeting_date')

  const type = estVide(clean.type) ? TYPE_DEFAUT : String(clean.type)
  if (type.length > TYPE_MAX) throw new ValidationError(`type dépasse ${TYPE_MAX} caractères`)

  const existante = await repo.findByDate(date)
  if (existante) {
    throw new ConflictError(`Une réunion existe déjà pour le ${date}`)
  }

  const meeting = await repo.insert({
    ...clean,
    meeting_date: date,
    type,
    notes: clean.notes === undefined ? '' : clean.notes,
    created_by: user ? user.id : null,
  })
  if (!meeting) throw new Error('La création de la réunion n\'a renvoyé aucune ligne')

  return { meeting, rejectedFields: rejected }
}

/**
 * Modifie une réunion — les NOTES, dans l'immense majorité des cas.
 *
 * @throws NotFoundError si la réunion n'existe pas, ou si l'écriture ne touche
 *         aucune ligne. C'est exactement le cas qui est passé inaperçu six mois.
 */
async function updateMeeting({ repo, id, patch, user, now = () => new Date().toISOString() }) {
  const before = await repo.findById(id)
  if (!before) throw new NotFoundError('Réunion introuvable')

  const { clean, rejected } = sanitize(patch, MEETING_IMMUTABLE)

  if ('meeting_date' in clean) {
    if (estVide(clean.meeting_date)) throw new ValidationError('meeting_date ne peut pas être vide')
    clean.meeting_date = validerDate(clean.meeting_date, 'meeting_date')
    // Déplacer une réunion sur une date déjà prise : 409, pas 500.
    const occupee = await repo.findByDate(clean.meeting_date, { sauf: id })
    if (occupee) throw new ConflictError(`Une réunion existe déjà pour le ${clean.meeting_date}`)
  }

  if ('type' in clean) {
    if (estVide(clean.type)) clean.type = TYPE_DEFAUT
    else if (String(clean.type).length > TYPE_MAX) {
      throw new ValidationError(`type dépasse ${TYPE_MAX} caractères`)
    }
  }

  // Demande vide, ou qui ne contenait que des champs non modifiables : état
  // courant renvoyé, rien d'écrit.
  if (Object.keys(clean).length === 0) {
    return { meeting: before, rejectedFields: rejected }
  }

  const updated = await repo.update(id, { ...clean, updated_at: now() })
  if (!updated) throw new NotFoundError('Réunion introuvable')

  return { meeting: updated, rejectedFields: rejected }
}

/**
 * Supprime une réunion.
 *
 * La base cascade vers `meeting_actions` et `meeting_tickets` : une seule
 * suppression suffit, et elle est atomique par construction. Le client, lui,
 * enchaîne trois suppressions — si la troisième échoue, les actions et les
 * liens sont déjà perdus alors que la réunion reste.
 *
 * Les OCCURRENCES ne sont pas touchées : seul le lien disparaît.
 */
async function deleteMeeting({ repo, id }) {
  const meeting = await repo.remove(id)
  if (!meeting) throw new NotFoundError('Réunion introuvable')
  return { meeting }
}

// ─── Ordre du jour ───────────────────────────────────────────────────────────

/**
 * Inscrit une occurrence à l'ordre du jour.
 *
 * Idempotent : `meeting_tickets` porte une contrainte UNIQUE sur
 * (meeting_id, ticket_id), et réinscrire une occurrence déjà présente n'est pas
 * une erreur de l'utilisateur — c'est un double clic. On renvoie le lien
 * existant avec `created: false` plutôt qu'une violation de contrainte.
 */
async function addOccurrence({ repo, meetingId, occurrenceId }) {
  if (estVide(occurrenceId)) throw new ValidationError('L\'identifiant de l\'occurrence est obligatoire')

  const meeting = await repo.findById(meetingId)
  if (!meeting) throw new NotFoundError('Réunion introuvable')

  if (!await repo.occurrenceExists(occurrenceId)) {
    throw new NotFoundError('Occurrence introuvable')
  }

  const existant = await repo.findLink(meetingId, occurrenceId)
  if (existant) return { link: existant, created: false }

  const link = await repo.insertLink({ meeting_id: meetingId, ticket_id: occurrenceId })
  if (!link) throw new Error('L\'inscription n\'a renvoyé aucune ligne')
  return { link, created: true }
}

/** Retire une occurrence de l'ordre du jour. L'occurrence elle-même reste. */
async function removeOccurrence({ repo, meetingId, occurrenceId }) {
  const link = await repo.deleteLink(meetingId, occurrenceId)
  if (!link) throw new NotFoundError('Cette occurrence n\'est pas à l\'ordre du jour')
  return { link }
}

// ─── Actions de suivi ────────────────────────────────────────────────────────

function validerStatut(statut) {
  if (!ACTION_STATUSES.has(statut)) {
    throw new ValidationError(`status doit valoir ${[...ACTION_STATUSES].join(', ')}`)
  }
  return statut
}

async function addAction({ repo, meetingId, payload }) {
  const meeting = await repo.findById(meetingId)
  if (!meeting) throw new NotFoundError('Réunion introuvable')

  const { clean, rejected } = sanitize(payload, ACTION_IMMUTABLE)

  // `meeting_actions.text` est NOT NULL : le refuser ici donne un 400 lisible
  // au lieu d'une violation de contrainte remontée en 500.
  if (estVide(clean.text)) throw new ValidationError('text est obligatoire')

  const statut = estVide(clean.status) ? 'todo' : validerStatut(clean.status)
  const due = estVide(clean.due) ? null : validerDate(clean.due, 'due')

  const action = await repo.insertAction({
    ...clean,
    meeting_id: meetingId,
    text: String(clean.text),
    owner: estVide(clean.owner) ? null : String(clean.owner),
    due,
    status: statut,
  })
  if (!action) throw new Error('La création de l\'action n\'a renvoyé aucune ligne')

  return { action, rejectedFields: rejected }
}

/**
 * Modifie une action — son statut, presque toujours.
 *
 * `meetingId` est vérifié quand il est fourni : l'adresse est imbriquée, donc
 * une action d'une autre réunion est introuvable ici. Et le contrôle du nombre
 * de lignes touchées vaut pour la même raison que pour les notes.
 */
async function updateAction({ repo, id, patch, meetingId = null }) {
  const before = await repo.findActionById(id)
  if (!before) throw new NotFoundError('Action introuvable')
  if (meetingId != null && before.meeting_id !== meetingId) {
    throw new NotFoundError('Action introuvable')
  }

  const { clean, rejected } = sanitize(patch, ACTION_IMMUTABLE)

  if ('status' in clean) validerStatut(clean.status)
  if ('text' in clean && estVide(clean.text)) throw new ValidationError('text ne peut pas être vide')
  if ('due' in clean) clean.due = estVide(clean.due) ? null : validerDate(clean.due, 'due')
  if ('owner' in clean && estVide(clean.owner)) clean.owner = null

  if (Object.keys(clean).length === 0) {
    return { action: before, rejectedFields: rejected }
  }

  // Pas d'`updated_at` : la table n'en a pas.
  const updated = await repo.updateAction(id, clean)
  if (!updated) throw new NotFoundError('Action introuvable')

  return { action: updated, rejectedFields: rejected }
}

async function deleteAction({ repo, id, meetingId = null }) {
  const before = await repo.findActionById(id)
  if (!before) throw new NotFoundError('Action introuvable')
  if (meetingId != null && before.meeting_id !== meetingId) {
    throw new NotFoundError('Action introuvable')
  }

  const action = await repo.deleteAction(id)
  if (!action) throw new NotFoundError('Action introuvable')
  return { action }
}

module.exports = {
  createMeeting,
  updateMeeting,
  deleteMeeting,
  addOccurrence,
  removeOccurrence,
  addAction,
  updateAction,
  deleteAction,
  validerDate,
  ACTION_STATUSES,
  MEETING_IMMUTABLE,
  ACTION_IMMUTABLE,
  TYPE_DEFAUT,
}
