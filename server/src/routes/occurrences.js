// Routes des occurrences — la première tranche verticale de la couche API.
//
// Elle assemble les quatre pièces écrites séparément : `policy.js` dit qui a le
// droit, `authorize.js` pose la question au bon moment, `service.js` orchestre,
// `repository.js` parle SQL. Chacune est testée seule ; c'est ici qu'elles se
// touchent.
//
// À NE PAS CONFONDRE avec `tickets.js`, l'ancien module : celui-là passe par la
// clé de service, qui contourne la RLS, et porte ses propres contrôles. Les
// deux cohabitent le temps de la bascule ; rien n'appelle encore celui-ci.

const router = require('express').Router()
const { requireAuth } = require('../middleware/auth')
const { requireCan, requireCanOn } = require('../middleware/authorize')
const { gardeUuidParam, estUuid } = require('../middleware/uuid')
const { getKnex, whereInsensible } = require('../db/knex')
const {
  occurrenceRepository, VIEW, COLONNES_LIGNES_LISIBLES,
} = require('../occurrences/repository')
const { fileStorage } = require('../photos/storage')
const {
  createOccurrence, createOccurrences, updateOccurrence, deleteOccurrence,
} = require('../occurrences/service')

// Toute la surface exige une session. `requireAuth` refuse déjà les comptes
// désactivés, et `policy.js` les refuse une seconde fois — une barrière qui
// dépend d'une seule vérification n'en est pas une.
router.use(requireAuth)
// Un identifiant mal forme n est pas une panne : PostgreSQL leve 22P02 sur une
// colonne uuid, ce qui deviendrait un 500. La garde en fait un 404.
router.param('id', gardeUuidParam)

// Les lignes d'une occurrence ont leur propre routeur, monté ici : il hérite
// ainsi de `requireAuth` et garde l'identifiant de l'occurrence dans
// l'adresse. L'ordre de déclaration ne décide de rien : `/:id` ne couvre
// qu'un seul segment, il ne peut donc pas absorber `/:id/lines`.
router.use('/:id/lines', require('./occurrence-lines'))
// Les photos, meme forme : fichiers sur le partage interne, servis derriere
// l authentification. A ne pas confondre avec routes/photos.js, l ancien
// module monte sous /api/tickets, qui depose dans le seau public.
router.use('/:id/photos', require('./occurrence-photos'))

// Filtres acceptés sur la liste. Repris de `ticketApi.list` côté client :
// l'API doit couvrir ce que l'écran fait déjà, pas ce qu'on aimerait qu'il fasse.
const FILTRES_EGALITE = ['status', 'plant', 'brand', 'department', 'fiscal_year']
const LIMITE_DEFAUT = 100
const LIMITE_MAX = 1000

/**
 * GET /api/occurrences
 *
 * Pagination volontaire : le client charge aujourd'hui TOUTES les occurrences
 * d'une année fiscale en bouclant sur `.range()`, parce que PostgREST plafonne
 * à 1000 lignes. Le besoin de tout charger d'un coup est réel, mais il est
 * propre au tableau de bord : il aura son endpoint, qui fera la jointure côté
 * serveur. La liste, elle, pagine.
 */
// Même plafond et même raison que pour `/lines` : l'appelant découpe, et le
// refus est explicite au lieu d'être une adresse trop longue refusée ailleurs.
const SC_MAX = 200

router.get('/', requireCan('read', 'occurrences'), async (req, res) => {
  const db = getKnex()
  const { search, date_from, date_to } = req.query

  // `sc_numbers` sert au contrôle de doublons de l'import Excel : « parmi ces
  // numéros, lesquels existent déjà ? ». Un filtre de liste, pas une adresse à
  // part — c'est la même lecture, avec un critère de plus.
  const scNumbers = String(req.query.sc_numbers || '')
    .split(',').map((s) => s.trim()).filter(Boolean)
  if (scNumbers.length > SC_MAX) {
    return res.status(400).json({
      error: `sc_numbers : ${scNumbers.length} valeurs, maximum ${SC_MAX} par requête`,
    })
  }

  const limite = req.query.limit === 'all'
    ? LIMITE_MAX
    : Math.min(Number(req.query.limit) || LIMITE_DEFAUT, LIMITE_MAX)
  const decalage = Math.max(Number(req.query.offset) || 0, 0)

  const base = () => {
    let q = db(VIEW)
    for (const champ of FILTRES_EGALITE) {
      if (req.query[champ] !== undefined && req.query[champ] !== '') q = q.where(champ, req.query[champ])
    }
    if (date_from) q = q.where('issue_reception_date', '>=', date_from)
    if (date_to) q = q.where('issue_reception_date', '<=', date_to)
    // Surtout pas `ilike` : il n'existe que chez PostgreSQL, knex l'envoie
    // tel quel, et SQL Server le refuse. Vérifié le 2026-11-22 — le
    // commentaire qui était ici affirmait le contraire.
    if (search) q = whereInsensible(q, 'quality_issue', `%${search}%`)
    if (scNumbers.length > 0) q = q.whereIn('sc_number', scNumbers)
    return q
  }

  const [{ count }] = await base().count({ count: '*' })

  // Tri secondaire sur l'identifiant : `issue_reception_date` n'est pas unique,
  // et sans départage la pagination peut répéter ou sauter des lignes.
  const occurrences = await base()
    .select('*')
    .orderBy('issue_reception_date', 'desc')
    .orderBy('id', 'asc')
    .limit(limite)
    .offset(decalage)

  res.json({
    occurrences,
    total: Number(count),
    limit: limite,
    offset: decalage,
  })
})

// Plafond d'identifiants par requête. Le navigateur découpe déjà par 150 —
// une adresse trop longue est refusée par les serveurs bien avant d'arriver
// ici. Le plafond est là pour que le refus soit EXPLICITE au lieu d'être une
// erreur de transport illisible.
const LIGNES_MAX_OCCURRENCES = 200

/**
 * GET /api/occurrences/lines?occurrence_ids=…&columns=…
 *
 * Les lignes de PLUSIEURS occurrences. Sans elle, les écrans qui affichent une
 * liste feraient une requête par occurrence : mille quatre cents pour un
 * exercice. Côté Supabase c'est un `.in()` découpé par lots, et c'est la
 * même découpe qui est gardée ici.
 *
 * DÉCLARÉE AVANT `/:id`, comme `/meetings/links` : Express essaie les routes
 * dans l'ordre, `/:id` lirait « lines » comme un identifiant, et la garde uuid
 * répondrait 404 sans jamais dire pourquoi. C'est la deuxième fois que ce
 * piège se présente ; un contrôle le surveille des deux côtés.
 *
 * `columns` est demandé par l'appelant parce que la largeur se paie à chaque
 * ligne : la liste des occurrences veut tout ce qu'un utilisateur peut saisir
 * (sa recherche porte dessus), le tableau de bord six colonnes.
 */
router.get('/lines', requireCan('read', 'lines'), async (req, res) => {
  const ids = String(req.query.occurrence_ids || '')
    .split(',').map((s) => s.trim()).filter(Boolean)

  // Aucun identifiant n'est une demande vide, pas une erreur : l'écran qui
  // n'affiche aucune occurrence n'a aucune ligne à lire.
  if (ids.length === 0) return res.json({ lines: [], total: 0 })

  if (ids.length > LIGNES_MAX_OCCURRENCES) {
    return res.status(400).json({
      error: `occurrence_ids : ${ids.length} identifiants, ` +
        `maximum ${LIGNES_MAX_OCCURRENCES} par requête`,
    })
  }

  const malForme = ids.find((id) => !estUuid(id))
  if (malForme) {
    return res.status(400).json({
      error: `occurrence_ids : « ${malForme} » n'est pas un identifiant`,
    })
  }

  const demandees = String(req.query.columns || '')
    .split(',').map((s) => s.trim()).filter(Boolean)
  const inconnue = demandees.find((c) => !COLONNES_LIGNES_LISIBLES.includes(c))
  if (inconnue) {
    return res.status(400).json({ error: `columns : « ${inconnue} » n'est pas une colonne de ligne` })
  }
  // Sans `columns`, tout : c'est ce qu'attend un appelant qui ne choisit pas.
  const colonnes = demandees.length > 0 ? demandees : [...COLONNES_LIGNES_LISIBLES]

  const lines = await occurrenceRepository(getKnex()).findLinesForOccurrences(ids, colonnes)
  res.json({ lines, total: lines.length })
})

/** GET /api/occurrences/:id — lecture d'affichage, par la vue (coût calculé). */
router.get('/:id', requireCan('read', 'occurrences'), async (req, res) => {
  const occurrence = await getKnex()(VIEW).where({ id: req.params.id }).first()
  if (!occurrence) return res.status(404).json({ error: 'Occurrence introuvable' })
  res.json({ occurrence })
})

/**
 * GET /api/occurrences/:id/history — la piste d'audit de l'occurrence.
 *
 * C'est le journal que cette couche ÉCRIT désormais elle-même, dans la même
 * transaction que la modification. Le laisser lire par Supabase aurait fait
 * d'un écran la moitié d'une bascule.
 *
 * La forme imbriquée `changed_by_profile: { full_name }` est celle que
 * PostgREST rend pour une jointure, et celle que l'écran lit. La reproduire
 * ici est le travail de cette couche — remplacer PostgREST fidèlement, pas
 * obliger l'écran à connaître deux formes.
 */
router.get('/:id/history', requireCan('read', 'history'), async (req, res) => {
  const db = getKnex()
  const occurrence = await db('tickets').where({ id: req.params.id }).first('id')
  if (!occurrence) return res.status(404).json({ error: 'Occurrence introuvable' })

  const lignes = await occurrenceRepository(db).findHistory(req.params.id)
  const history = lignes.map(({ changed_by_full_name, ...entree }) => ({
    ...entree,
    changed_by_profile: changed_by_full_name ? { full_name: changed_by_full_name } : null,
  }))
  res.json({ history, total: history.length })
})

/** POST /api/occurrences — en-tête et lignes dans une seule transaction. */
router.post('/', requireCan('create', 'occurrences'), async (req, res) => {
  const { lines, ...header } = req.body || {}

  const resultat = await getKnex().transaction((trx) =>
    createOccurrence({
      repo: occurrenceRepository(trx),
      header,
      lines: Array.isArray(lines) ? lines : [],
      user: req.user,
    }))

  res.status(201).json(resultat)
})

/**
 * POST /api/occurrences/bulk — l'import Excel, un lot par requête.
 *
 * Corps : `{ occurrences: [ … ] }`. Tout le lot dans UNE transaction : si une
 * ligne échoue, le lot entier est annulé. L'import en écrit cent à la fois,
 * donc il reste responsable de son propre découpage — mais il sait désormais
 * exactement ce qui est passé et ce qui ne l'est pas.
 *
 * Le droit est celui de CRÉER une occurrence, pas un droit d'import à part :
 * écrire mille occurrences d'un coup ou une à la fois, c'est la même action.
 */
router.post('/bulk', requireCan('create', 'occurrences'), async (req, res) => {
  const corps = req.body || {}

  const resultat = await getKnex().transaction((trx) =>
    createOccurrences({
      repo: occurrenceRepository(trx),
      rows: corps.occurrences,
      user: req.user,
    }))

  res.status(201).json({
    created: resultat.occurrences.length,
    occurrences: resultat.occurrences,
    rejectedFields: resultat.rejectedFields,
  })
})

/**
 * PATCH /api/occurrences/:id
 *
 * `requireCanOn` charge la ligne AVANT de décider : la règle dit « le créateur
 * modifie la sienne », elle ne peut pas se trancher sur le seul rôle. Le
 * service relit ensuite la ligne dans la transaction, avec un verrou — deux
 * lectures, mais la première décide et la seconde protège.
 */
router.patch('/:id',
  requireCanOn('update', 'occurrences', (req) =>
    getKnex()('tickets').where({ id: req.params.id }).first()),
  async (req, res) => {
    const resultat = await getKnex().transaction((trx) =>
      updateOccurrence({
        repo: occurrenceRepository(trx),
        id: req.params.id,
        patch: req.body || {},
        user: req.user,
      }))

    res.json({
      occurrence: resultat.occurrence,
      // Dire ce qui a été refusé plutôt que de l'ignorer en silence : un client
      // qui envoie `created_by` doit l'apprendre, pas le deviner.
      rejectedFields: resultat.rejectedFields,
      historyCount: resultat.historyRows.length,
    })
  })

/**
 * DELETE /api/occurrences/:id — réservé aux admins.
 *
 * La base cascade (lignes, photos, historique, liens de réunion), donc une
 * seule suppression suffit. Les fichiers du stockage, eux, ne participent à
 * aucune transaction : leurs chemins sont relevés avant, et effacés APRÈS le
 * commit — dans cet ordre, le pire cas est un fichier orphelin, qui ne coûte
 * que de l'espace. Le client fait l'inverse et laisse des vignettes cassées.
 *
 * Un effacement qui échoue ne défait PAS une suppression déjà validée : la
 * réponse dit combien de fichiers sont partis, et le reste se voit dans les
 * journaux.
 */
router.delete('/:id', requireCan('delete', 'occurrences'), async (req, res) => {
  const resultat = await getKnex().transaction((trx) =>
    deleteOccurrence({ repo: occurrenceRepository(trx), id: req.params.id }))

  let effaces = 0
  if (resultat.storagePaths.length > 0) {
    const storage = fileStorage()
    for (const chemin of resultat.storagePaths) {
      try {
        if (await storage.remove(chemin)) effaces++
      } catch (e) {
        console.warn(`occurrence ${resultat.occurrence.id} : fichier « ${chemin} » non efface — ${e.message}`)
      }
    }
  }

  res.json({
    deleted: resultat.occurrence.id,
    storagePaths: resultat.storagePaths,
    filesRemoved: effaces,
  })
})

module.exports = router
