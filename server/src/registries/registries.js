// Les cinq référentiels : usines, marques, départements, catégories, clients.
//
// Un seul module pour les cinq, parce qu'ils ont la même forme — une liste de
// noms qu'on active ou désactive — et la même règle d'autorisation : tout le
// monde lit, seuls les admins écrivent. L'écran Référentiels est déjà bâti
// ainsi, piloté par une configuration ; la couche API le reprend.
//
// Ce qui change par rapport à aujourd'hui, et ce sont deux vrais trous :
//
//   1. AUCUNE de ces tables n'a de contrainte d'unicité sur `name`. Deux
//      marques « Foliot » sont donc possibles, et elles apparaissent deux fois
//      dans toutes les listes déroulantes, qui sont alimentées par la base.
//
//   2. Ces référentiels sont référencés PAR LEUR NOM, pas par une clé
//      étrangère : `tickets.department`, `occurrence_lines.plant`,
//      `tickets.brand`... sont des colonnes texte. Supprimer une entrée
//      n'efface donc rien ailleurs : elle laisse derrière elle des valeurs
//      orphelines, dans des occurrences qu'aucun filtre ne retrouvera plus.
//      L'écran supprime sans rien vérifier — alors qu'il offre, juste à côté,
//      un bouton « désactiver » qui est la bonne réponse.

const { NotFoundError, ValidationError, ConflictError } = require('../errors')

/**
 * Description des cinq registres.
 *
 * `colonnes` est une liste blanche : tout le reste de la charge utile est
 * refusé et signalé. `usages` dit où le nom de l'entrée est recopié ailleurs,
 * ce qui permet de refuser une suppression qui laisserait des orphelins.
 */
const REGISTRES = {
  plants: {
    table: 'plants',
    resource: 'plants',
    // `plants.name` est un `text` : pas de longueur maximale.
    nomMax: null,
    colonnes: ['name', 'country', 'city', 'contact_email', 'contact_phone', 'notes', 'active'],
    usages: [
      { table: 'tickets', colonne: 'plant', libelle: 'occurrence(s)' },
      { table: 'occurrence_lines', colonne: 'plant', libelle: 'ligne(s) d\'occurrence' },
      { table: 'monthly_revenue', colonne: 'plant', libelle: 'ligne(s) de revenu' },
      // Seule référence par clé étrangère de tout le lot : user_profiles.plant_id
      // pointe vers plants(id), sans ON DELETE. La suppression échouerait donc
      // en violation de contrainte — autant le dire avant.
      { table: 'user_profiles', colonne: 'plant_id', parIdentifiant: true, libelle: 'compte(s)' },
    ],
  },
  brands: {
    table: 'brands',
    resource: 'brands',
    nomMax: 100,
    colonnes: ['name', 'active'],
    usages: [
      { table: 'tickets', colonne: 'brand', libelle: 'occurrence(s)' },
    ],
  },
  departments: {
    table: 'departments',
    resource: 'departments',
    nomMax: 100,
    colonnes: ['name', 'active'],
    usages: [
      { table: 'tickets', colonne: 'department', libelle: 'occurrence(s)' },
      { table: 'occurrence_lines', colonne: 'department', libelle: 'ligne(s) d\'occurrence' },
    ],
  },
  categories: {
    table: 'categories',
    resource: 'categories',
    nomMax: 100,
    // La colonne s'appelle `categories` au singulier d'usage mais au pluriel en
    // base, des deux côtés (tickets et occurrence_lines).
    colonnes: ['name', 'active'],
    usages: [
      { table: 'tickets', colonne: 'categories', libelle: 'occurrence(s)' },
      { table: 'occurrence_lines', colonne: 'categories', libelle: 'ligne(s) d\'occurrence' },
    ],
  },
  clients: {
    table: 'clients',
    resource: 'clients',
    nomMax: 200,
    colonnes: ['name', 'contact_name', 'contact_email', 'contact_phone', 'city', 'notes', 'active'],
    // Aucun usage à vérifier : le client d'une occurrence est un texte libre
    // (`project_name` ou `ship_to`), il ne vient pas de cette table. Le registre
    // des clients n'alimente encore aucune liste déroulante.
    usages: [],
  },
}

const CLES = Object.keys(REGISTRES)

function registre(cle) {
  if (!Object.prototype.hasOwnProperty.call(REGISTRES, cle)) {
    throw new Error(`Registre inconnu : « ${cle} ». Valeurs acceptées : ${CLES.join(', ')}.`)
  }
  return REGISTRES[cle]
}

function estVide(v) {
  return v === null || v === undefined || (typeof v === 'string' && v.trim() === '')
}

/** Retient les colonnes connues, signale le reste. */
function sanitize(payload, def) {
  const clean = {}
  const rejected = []
  for (const [k, v] of Object.entries(payload || {})) {
    if (def.colonnes.includes(k)) clean[k] = v
    else rejected.push(k)
  }
  return { clean, rejected }
}

/**
 * Valide et normalise le nom.
 *
 * Les espaces de bord sont retirés : « Logistique » et « Logistique  » sont le
 * même département pour un humain, et deux entrées différentes pour une base.
 */
function normaliserNom(valeur, def) {
  if (estVide(valeur)) throw new ValidationError('name est obligatoire')
  const nom = String(valeur).trim()
  if (def.nomMax && nom.length > def.nomMax) {
    throw new ValidationError(`name dépasse ${def.nomMax} caractères`)
  }
  return nom
}

/**
 * Refuse un doublon de nom, sans tenir compte de la casse.
 *
 * Aucune des cinq tables ne porte de contrainte d'unicité : c'est donc la seule
 * barrière. Insensible à la casse parce que « foliot » et « Foliot » sont le
 * même nom pour l'utilisateur — et parce que la collation de la base cible
 * l'est déjà, ce qui rendrait la règle incohérente d'un moteur à l'autre si on
 * s'en remettait au moteur.
 */
async function refuserDoublon({ repo, def, nom, sauf = null }) {
  const existante = await repo.findByName(def.table, nom, { sauf })
  if (existante) {
    throw new ConflictError(`« ${nom} » existe déjà dans ce référentiel`)
  }
}

// ─── Opérations ──────────────────────────────────────────────────────────────

/** Liste, par nom. `actifsSeulement` sert aux listes déroulantes. */
async function listEntries({ repo, cle, actifsSeulement = false }) {
  const def = registre(cle)
  return repo.findAll(def.table, { actifsSeulement })
}

// Pas d'`updated_at` à la création : `plants` n'a pas de valeur par défaut sur
// cette colonne et les quatre autres en ont une. Le formulaire actuel ne
// l'envoie pas non plus.
async function createEntry({ repo, cle, payload }) {
  const def = registre(cle)
  const { clean, rejected } = sanitize(payload, def)

  clean.name = normaliserNom(clean.name, def)
  await refuserDoublon({ repo, def, nom: clean.name })

  // `active` par défaut à vrai : on crée une entrée pour s'en servir.
  if (clean.active === undefined) clean.active = true

  const entry = await repo.insert(def.table, clean)
  if (!entry) throw new Error('La création n\'a renvoyé aucune ligne')
  return { entry, rejectedFields: rejected }
}

async function updateEntry({ repo, cle, id, patch, now = () => new Date().toISOString() }) {
  const def = registre(cle)

  const before = await repo.findById(def.table, id)
  if (!before) throw new NotFoundError('Entrée introuvable')

  const { clean, rejected } = sanitize(patch, def)

  if ('name' in clean) {
    clean.name = normaliserNom(clean.name, def)
    await refuserDoublon({ repo, def, nom: clean.name, sauf: id })
  }

  if (Object.keys(clean).length === 0) {
    return { entry: before, rejectedFields: rejected }
  }

  const entry = await repo.update(def.table, id, { ...clean, updated_at: now() })
  // Zéro ligne touchée alors que la lecture avait réussi : 404, jamais un
  // succès silencieux.
  if (!entry) throw new NotFoundError('Entrée introuvable')

  return { entry, rejectedFields: rejected }
}

/**
 * Compte les usages d'une entrée ailleurs dans la base.
 *
 * @returns [{ table, colonne, libelle, nombre }] — uniquement ceux non nuls.
 */
async function compterUsages({ repo, def, entry }) {
  const trouves = []
  for (const usage of def.usages) {
    const valeur = usage.parIdentifiant ? entry.id : entry.name
    const nombre = await repo.countUsage(usage.table, usage.colonne, valeur)
    if (nombre > 0) trouves.push({ ...usage, nombre })
  }
  return trouves
}

/**
 * Supprime une entrée — à condition que plus rien ne s'y réfère.
 *
 * Les occurrences portent le NOM du département, de l'usine, de la marque,
 * jamais une clé étrangère. Supprimer une entrée encore utilisée ne casse donc
 * rien visiblement : elle laisse des valeurs orphelines, qu'aucun filtre ne
 * retrouvera plus puisque la liste déroulante ne les propose plus. C'est une
 * perte silencieuse, exactement le genre que cette couche existe pour empêcher.
 *
 * La bonne réponse est la désactivation, que l'écran offre déjà juste à côté :
 * l'entrée disparaît des listes sans que l'historique perde son sens. Le
 * message le dit.
 */
async function deleteEntry({ repo, cle, id, force = false }) {
  const def = registre(cle)

  const before = await repo.findById(def.table, id)
  if (!before) throw new NotFoundError('Entrée introuvable')

  if (!force) {
    const usages = await compterUsages({ repo, def, entry: before })
    if (usages.length > 0) {
      const detail = usages.map(u => `${u.nombre} ${u.libelle}`).join(', ')
      throw new ConflictError(
        `« ${before.name} » est encore utilisé par ${detail}. ` +
        'Désactivez l\'entrée plutôt que de la supprimer : elle disparaîtra des ' +
        'listes sans que l\'historique perde son sens.')
    }
  }

  const entry = await repo.remove(def.table, id)
  if (!entry) throw new NotFoundError('Entrée introuvable')
  return { entry }
}

module.exports = {
  REGISTRES,
  CLES,
  registre,
  listEntries,
  createEntry,
  updateEntry,
  deleteEntry,
  compterUsages,
  normaliserNom,
  sanitize,
}
