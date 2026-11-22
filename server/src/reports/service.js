// Les rapports enregistrés — la tranche au modèle d'autorisation le plus fin,
// et la première depuis les occurrences où la règle dépend du CONTENU de la
// ligne, pas seulement du rôle.
//
// `policy.js` porte déjà ce modèle et le dit mieux que ce commentaire ne le
// ferait : la politique RLS distingue deux questions que `can()` seul ne peut
// pas exprimer.
//
//   USING      — quelles lignes vous pouvez toucher        → can()
//   WITH CHECK — dans quel état la ligne a le droit de finir → canSetVisibility()
//
// La route pose la première avec `requireCanOn`. La seconde se pose ICI, parce
// qu'elle dépend de la valeur demandée, et c'est elle qui produit les deux cas
// qu'on oublie :
//
//   - un `cpm` propriétaire d'un rapport partagé peut le modifier (USING passe)
//     mais pas le laisser partagé : partager est réservé aux admins et managers ;
//   - un admin peut modifier le rapport PARTAGÉ de quelqu'un d'autre, mais pas
//     le rendre privé — ce serait le confisquer.

const { NotFoundError, ValidationError } = require('../errors')
const { canSetVisibility, ForbiddenError } = require('../auth/policy')

const VISIBILITES = new Set(['private', 'shared'])

// Bornes des colonnes, reprises du schéma.
const NOM_MAX = 150
const TEMPLATE_MAX = 50

// CHECK (pg_column_size(config) < 262144). La taille sur disque d'un `jsonb`
// n'est pas celle de son texte JSON — elle est souvent plus petite, parfois
// plus grande. Ce contrôle est donc un garde-fou précoce qui rend un 400
// lisible pour les cas francs, pas une garantie : la base reste l'arbitre.
const CONFIG_MAX_OCTETS = 262144

const IMMUTABLE_FIELDS = new Set(['id', 'owner_id', 'created_at'])

function estVide(v) {
  return v === null || v === undefined || (typeof v === 'string' && v.trim() === '')
}

function sanitize(payload) {
  const clean = {}
  const rejected = []
  for (const [k, v] of Object.entries(payload || {})) {
    if (IMMUTABLE_FIELDS.has(k)) rejected.push(k)
    else clean[k] = v
  }
  return { clean, rejected }
}

/**
 * Le nom porte une contrainte CHECK : `length(btrim(name)) > 0`. Un nom fait
 * d'espaces est donc refusé par la base ; autant le dire avant, et rogner les
 * bords au passage.
 */
function normaliserNom(valeur) {
  if (estVide(valeur)) throw new ValidationError('name est obligatoire')
  const nom = String(valeur).trim()
  if (nom.length > NOM_MAX) throw new ValidationError(`name dépasse ${NOM_MAX} caractères`)
  return nom
}

function validerVisibilite(valeur) {
  if (!VISIBILITES.has(valeur)) {
    throw new ValidationError(`visibility doit valoir ${[...VISIBILITES].join(' ou ')}`)
  }
  return valeur
}

/**
 * `config` doit être un OBJET JSON, pas un tableau ni une chaîne.
 *
 * La base le vérifie (`jsonb_typeof(config) = 'object'`), et c'est important :
 * tout le moteur de rapports lit `config.filters`, `config.columns`... Un
 * tableau passerait le typage JSON et casserait à la lecture.
 */
function validerConfig(valeur) {
  if (valeur === null || valeur === undefined) {
    throw new ValidationError('config est obligatoire')
  }
  if (typeof valeur !== 'object' || Array.isArray(valeur)) {
    throw new ValidationError('config doit être un objet')
  }
  let octets
  try {
    octets = Buffer.byteLength(JSON.stringify(valeur), 'utf8')
  } catch {
    throw new ValidationError('config n\'est pas sérialisable en JSON')
  }
  if (octets >= CONFIG_MAX_OCTETS) {
    throw new ValidationError(
      `config dépasse ${Math.floor(CONFIG_MAX_OCTETS / 1024)} Ko`)
  }
  return valeur
}

/**
 * La question WITH CHECK : dans quel état la ligne a-t-elle le droit de finir ?
 *
 * @throws ForbiddenError — 403, pas 400 : la demande est bien formée, c'est
 *         l'auteur qui n'a pas le droit de la faire aboutir.
 */
function assertVisibiliteAutorisee({ user, before, next }) {
  const estProprietaire = before.owner_id != null && before.owner_id === user.id

  if (estProprietaire) {
    // Le propriétaire fait ce qu'il veut de son rapport, sauf le partager s'il
    // n'est ni admin ni manager.
    if (!canSetVisibility(user, next)) throw new ForbiddenError('share', 'savedReports')
    return
  }

  // Non-propriétaire : seul un admin est arrivé jusqu'ici, et seulement sur un
  // rapport partagé. Il peut le corriger, pas se l'approprier en le rendant
  // privé — ce serait le retirer à son auteur.
  if (next !== 'shared') throw new ForbiddenError('unshare', 'savedReports')
}

// ─── Opérations ──────────────────────────────────────────────────────────────

/** Les rapports visibles par l'appelant : les siens, et les partagés. */
async function listReports({ repo, user }) {
  return repo.findReadableBy(user ? user.id : null)
}

/**
 * Crée un rapport.
 *
 * `owner_id` vient de la session, jamais de la charge utile — c'est lui qui
 * décide ensuite de qui peut modifier et supprimer.
 */
async function createReport({ repo, payload, user, now = () => new Date().toISOString() }) {
  const { clean, rejected } = sanitize(payload)

  const nom = normaliserNom(clean.name)
  const visibilite = validerVisibilite(estVide(clean.visibility) ? 'private' : clean.visibility)
  const config = validerConfig(clean.config)

  if (!estVide(clean.template_id) && String(clean.template_id).length > TEMPLATE_MAX) {
    throw new ValidationError(`template_id dépasse ${TEMPLATE_MAX} caractères`)
  }

  // Le droit de créer AVEC cette visibilité a déjà été posé par la route
  // (`savedReports:create` dépend de la ligne), mais la route décide sur ce
  // qu'elle a lu de la requête. On repose la question sur la valeur réellement
  // écrite, après normalisation.
  if (!canSetVisibility(user, visibilite)) throw new ForbiddenError('share', 'savedReports')

  const report = await repo.insert({
    name: nom,
    description: estVide(clean.description) ? null : clean.description,
    visibility: visibilite,
    template_id: estVide(clean.template_id) ? null : String(clean.template_id),
    config,
    owner_id: user ? user.id : null,
    updated_at: now(),
  })
  if (!report) throw new Error('La création n\'a renvoyé aucune ligne')

  return { report, rejectedFields: rejected }
}

/**
 * Modifie un rapport.
 *
 * La route a déjà répondu à la question USING. Reste la question WITH CHECK,
 * qui dépend de la visibilité demandée.
 */
async function updateReport({ repo, id, patch, user, now = () => new Date().toISOString() }) {
  const before = await repo.findById(id)
  if (!before) throw new NotFoundError('Rapport introuvable')

  const { clean, rejected } = sanitize(patch)

  if ('name' in clean) clean.name = normaliserNom(clean.name)
  if ('config' in clean) clean.config = validerConfig(clean.config)
  if ('description' in clean && estVide(clean.description)) clean.description = null
  if ('template_id' in clean) {
    clean.template_id = estVide(clean.template_id) ? null : String(clean.template_id)
    if (clean.template_id && clean.template_id.length > TEMPLATE_MAX) {
      throw new ValidationError(`template_id dépasse ${TEMPLATE_MAX} caractères`)
    }
  }
  if ('visibility' in clean) clean.visibility = validerVisibilite(clean.visibility)

  // Toujours posée, même quand la demande ne touche pas à la visibilité : un
  // admin qui corrige le nom d'un rapport partagé doit le laisser partagé, et
  // la valeur qui compte est alors celle déjà en base.
  assertVisibiliteAutorisee({
    user, before,
    next: 'visibility' in clean ? clean.visibility : before.visibility,
  })

  if (Object.keys(clean).length === 0) {
    return { report: before, rejectedFields: rejected }
  }

  const report = await repo.update(id, { ...clean, updated_at: now() })
  if (!report) throw new NotFoundError('Rapport introuvable')

  return { report, rejectedFields: rejected }
}

/**
 * Supprime un rapport.
 *
 * Le client comptait déjà les lignes touchées ici — `delete({ count: 'exact' })`
 * puis `if (count === 0) throw` — parce que sous RLS une suppression refusée
 * n'est pas une erreur. C'est une des rares écritures du front qui le faisait.
 */
async function deleteReport({ repo, id }) {
  const report = await repo.remove(id)
  if (!report) throw new NotFoundError('Rapport introuvable')
  return { report }
}

module.exports = {
  listReports,
  createReport,
  updateReport,
  deleteReport,
  assertVisibiliteAutorisee,
  normaliserNom,
  validerConfig,
  validerVisibilite,
  sanitize,
  VISIBILITES,
  NOM_MAX,
  CONFIG_MAX_OCTETS,
  IMMUTABLE_FIELDS,
}
