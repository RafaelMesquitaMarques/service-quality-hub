// Les comptes utilisateurs — profils, rôles et surcharges de permission.
//
// Cette tranche porte DEUX objets de base de données qui ne survivront pas au
// changement de moteur, et c'est ce qui la rend intéressante.
//
// 1. Le déclencheur `user_profiles_guard_privileges` (plpgsql). C'est lui qui
//    porte la vraie règle, et elle est bien plus étroite que « chacun modifie
//    son profil » : un compte non administrateur ne peut changer que sa
//    LANGUE et son indicateur `must_change_password`. Tout le reste — le rôle,
//    l'activation, les `perm_*`, l'usine — est réservé aux administrateurs,
//    même sur son propre profil. Sans quoi n'importe qui se nommerait admin.
//
// 2. La fonction `admin_remove_user` (plpgsql, migration 2026-07-24) :
//    supprimer si possible, désactiver si le compte est référencé ailleurs.
//
// Le partage des rôles est le même que pour les rapports enregistrés :
//
//    USING      quelles LIGNES on peut toucher          la route, requireCanOn
//    WITH CHECK quels CHAMPS ont le droit de changer    ici
//
// `policy.js` répond à la première (`selfOrAdmin`). La seconde dépend des
// champs demandés : elle ne peut pas s'exprimer dans la matrice, elle vit donc
// dans ce module.

const { NotFoundError, ValidationError } = require('../errors')
const { canChangeRole, ForbiddenError, ROLES } = require('../auth/policy')

// Les seuls champs qu'un compte non administrateur peut changer sur son propre
// profil. Repris mot pour mot du déclencheur (`self_editable`).
const AUTO_MODIFIABLES = new Set(['language', 'must_change_password'])

// Contraintes CHECK de la table.
const LANGUES = new Set(['fr', 'en'])
const NOM_MAX = 100

const IMMUTABLE_FIELDS = new Set(['id', 'created_at'])

// Les surcharges de permission, toutes booléennes.
const CHAMPS_PERM = [
  'perm_create_occurrence', 'perm_edit_occurrence', 'perm_delete_occurrence',
  'perm_view_dashboard', 'perm_admin', 'perm_manage_plants', 'perm_import_excel',
  'perm_create_mobile', 'perm_meetings', 'can_create_occurrence',
]

/**
 * Ce qu'un compte ordinaire voit d'un profil qui n'est pas le sien.
 *
 * ÉCART ASSUMÉ par rapport à la RLS, qui laisse tout compte connecté lire la
 * table entière. Le courriel et les surcharges de permission n'ont aucune
 * raison d'être servis à qui ne les administre pas ; ce dont l'application a
 * besoin partout, c'est du nom, pour afficher qui a créé quoi. La règle
 * d'autorisation ne change pas — la lecture reste ouverte — c'est la LARGEUR
 * de ce qui est rendu qui se resserre.
 */
const CHAMPS_PUBLICS = [
  'id', 'full_name', 'role', 'active', 'avatar_url', 'plant_id', 'plant_name', 'department',
]

function estVide(v) {
  return v === null || v === undefined || (typeof v === 'string' && v.trim() === '')
}

function estAdmin(user) {
  return !!user && user.role === 'admin' && user.active !== false
}

function projeter(profil, demandeur) {
  // Son propre profil, toujours en entier : on ne cache pas à quelqu'un ce que
  // l'application sait de lui.
  if (estAdmin(demandeur) || (demandeur && profil.id === demandeur.id)) return profil
  const reduit = {}
  for (const champ of CHAMPS_PUBLICS) {
    if (champ in profil) reduit[champ] = profil[champ]
  }
  return reduit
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

function valider(clean) {
  if ('full_name' in clean) {
    if (estVide(clean.full_name)) throw new ValidationError('full_name est obligatoire')
    clean.full_name = String(clean.full_name).trim()
    if (clean.full_name.length > NOM_MAX) {
      throw new ValidationError(`full_name dépasse ${NOM_MAX} caractères`)
    }
  }
  if ('language' in clean && !LANGUES.has(clean.language)) {
    throw new ValidationError(`language doit valoir ${[...LANGUES].join(' ou ')}`)
  }
  if ('role' in clean && !ROLES.includes(clean.role)) {
    throw new ValidationError(`role doit valoir ${ROLES.join(', ')}`)
  }
  for (const champ of [...CHAMPS_PERM, 'active', 'must_change_password']) {
    if (champ in clean && clean[champ] !== null && typeof clean[champ] !== 'boolean') {
      throw new ValidationError(`${champ} doit être un booléen`)
    }
  }
  return clean
}

/**
 * La question WITH CHECK : ces champs-là ont-ils le droit de changer ?
 *
 * @throws ForbiddenError — 403, pas 400 : la demande est bien formée, c'est
 *         l'auteur qui n'a pas le droit de la faire aboutir.
 */
function assertChampsAutorises({ user, before, clean }) {
  if (!estAdmin(user)) {
    // Non administrateur : son propre profil (la route l'a déjà vérifié), et
    // seulement sa langue. C'est la règle du déclencheur, mot pour mot.
    const interdits = Object.keys(clean).filter(c => !AUTO_MODIFIABLES.has(c)).sort()
    if (interdits.length > 0) {
      throw new ForbiddenError(`update (${interdits.join(', ')})`, 'users')
    }
    return
  }

  // Administrateur : tout, sauf se retirer à soi-même les moyens d'administrer.
  if ('role' in clean && clean.role !== before.role && !canChangeRole(user, before.id)) {
    // `canChangeRole` refuse qu'un admin change son PROPRE rôle : un admin
    // unique qui se rétrograde verrouille l'administration pour tout le monde.
    throw new ForbiddenError('changer son propre rôle', 'users', 'cannot_change_own_role')
  }

  // Même raisonnement, même conséquence : se désactiver soi-même ferme la porte
  // de l'intérieur. Le déclencheur ne l'interdit pas ; c'est un resserrement
  // assumé, cohérent avec le garde-fou déjà porté sur le rôle.
  if ('active' in clean && clean.active === false && before.id === user.id) {
    throw new ForbiddenError('se désactiver soi-même', 'users', 'cannot_deactivate_self')
  }
}

// ─── Opérations ──────────────────────────────────────────────────────────────

async function listUsers({ repo, user }) {
  const profils = await repo.findAll()
  return profils.map(p => projeter(p, user))
}

async function getUser({ repo, id, user }) {
  const profil = await repo.findForRead(id)
  if (!profil) throw new NotFoundError('Compte introuvable')
  return projeter(profil, user)
}

/**
 * Modifie un profil.
 *
 * @returns { user, rejectedFields }
 */
async function updateUser({ repo, id, patch, user, now = () => new Date().toISOString() }) {
  const before = await repo.findById(id)
  if (!before) throw new NotFoundError('Compte introuvable')

  const { clean, rejected } = sanitize(patch)
  valider(clean)
  assertChampsAutorises({ user, before, clean })

  if (Object.keys(clean).length === 0) {
    return { user: projeter(before, user), rejectedFields: rejected }
  }

  const updated = await repo.update(id, { ...clean, updated_at: now() })
  if (!updated) throw new NotFoundError('Compte introuvable')

  return { user: projeter(updated, user), rejectedFields: rejected }
}

/**
 * Supprime un compte — ou le désactive s'il a laissé des traces.
 *
 * Portage de `admin_remove_user`, à une différence près qu'il faut dire : la
 * fonction d'origine supprime la ligne de `auth.users`, qui cascade vers le
 * profil. Ici seul le PROFIL est supprimé. Le compte d'authentification
 * survit donc, mais il ne mène plus nulle part : `requireAuth` refuse une
 * session sans profil. Effacer le compte lui-même attend de savoir ce qui
 * remplacera l'authentification — comme les photos attendent la destination du
 * stockage.
 *
 * @returns { outcome: 'deleted' | 'deactivated', user }
 */
async function deleteUser({ repo, id, user, now = () => new Date().toISOString() }) {
  // Repris de la fonction : `cannot_delete_self`. Un admin qui s'efface laisse
  // peut-être l'application sans administrateur.
  if (user && user.id === id) {
    throw new ForbiddenError('se supprimer soi-même', 'users', 'cannot_delete_self')
  }

  const resultat = await repo.tryDeleteProfile(id)
  if (resultat === null) throw new NotFoundError('Compte introuvable')

  if (resultat.outcome === 'deleted') {
    return { outcome: 'deleted', user: resultat.row }
  }

  // Référencé ailleurs : on désactive plutôt que de perdre la trace de ce que
  // la personne a fait.
  const desactive = await repo.update(id, { active: false, updated_at: now() })
  if (!desactive) throw new NotFoundError('Compte introuvable')
  return { outcome: 'deactivated', user: desactive }
}

module.exports = {
  listUsers,
  getUser,
  updateUser,
  deleteUser,
  projeter,
  assertChampsAutorises,
  valider,
  sanitize,
  AUTO_MODIFIABLES,
  CHAMPS_PUBLICS,
  CHAMPS_PERM,
  LANGUES,
  NOM_MAX,
}
