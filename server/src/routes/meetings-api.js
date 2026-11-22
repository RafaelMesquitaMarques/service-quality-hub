// Routes des réunions qualité — deuxième module de la couche API à remplacer
// un module existant plutôt qu'à en ouvrir un nouveau.
//
// L'ancien `routes/meetings.js` passe par la clé de service, qui contourne la
// RLS, et n'est appelé par personne : le navigateur parle directement à
// Supabase pour tout l'écran Réunions, et aucun appel client ne vise le serveur
// Express (`VITE_API_URL` n'est utilisé nulle part). Il garde son nom et reste
// monté, sous /api/legacy/meetings, le temps de la bascule.
//
// Trois autorisations distinctes, et c'est voulu :
//   - `meetings`       — créer, modifier, supprimer une réunion : encadrants ;
//   - `meetingLinks`   — inscrire une occurrence à l'ordre du jour : tout sauf
//                        viewer ;
//   - `meetingActions` — les actions de suivi : tout sauf viewer.
// La RLS disait « authenticated » sur les deux dernières tables — un viewer
// pouvait donc modifier l'ordre du jour et les actions. Le nettoyage du
// 2026-11-19 l'a refermé côté base ; ce module porte la même règle côté
// serveur, pour qu'elle survive au changement de moteur.

const router = require('express').Router()
const { requireAuth } = require('../middleware/auth')
const { requireCan } = require('../middleware/authorize')
const { gardeUuidParam } = require('../middleware/uuid')
const { getKnex } = require('../db/knex')
const { meetingRepository } = require('../meetings/repository')
const {
  createMeeting, updateMeeting, deleteMeeting,
  addOccurrence, removeOccurrence,
  addAction, updateAction, deleteAction,
} = require('../meetings/service')

router.use(requireAuth)

// Un identifiant mal forme n est pas une panne : PostgreSQL leve 22P02 sur une
// colonne uuid, ce qui deviendrait un 500. La garde en fait un 404.
router.param('id', gardeUuidParam)
router.param('occurrenceId', gardeUuidParam)
router.param('actionId', gardeUuidParam)

const LIMITE_DEFAUT = 100
const LIMITE_MAX = 500

/** GET /api/meetings — liste, la plus récente d'abord. */
router.get('/', requireCan('read', 'meetings'), async (req, res) => {
  const repo = meetingRepository(getKnex())
  const limit = Math.min(Number(req.query.limit) || LIMITE_DEFAUT, LIMITE_MAX)
  const offset = Math.max(Number(req.query.offset) || 0, 0)

  const [meetings, total] = await Promise.all([
    repo.findAll({ limit, offset }),
    repo.countAll(),
  ])
  res.json({ meetings, total, limit, offset })
})

/**
 * GET /api/meetings/links — tous les liens occurrence ↔ réunion.
 *
 * DÉCLARÉE AVANT `/:id`, et ce n'est pas une question de style : Express
 * essaie les routes dans l'ordre, `/:id` attraperait « links » comme
 * identifiant, et la garde uuid répondrait 404 sans jamais dire pourquoi.
 *
 * Sert le badge « déjà passée en réunion » du sélecteur d'occurrences, la
 * dernière lecture de l'écran qui n'avait pas d'adresse ici.
 */
router.get('/links', requireCan('read', 'meetings'), async (req, res) => {
  const repo = meetingRepository(getKnex())
  const links = await repo.findAllLinks()
  res.json({ links, total: links.length })
})

/**
 * GET /api/meetings/:id — la réunion, son ordre du jour et ses actions.
 *
 * Une seule requête HTTP là où l'écran en fait trois (la réunion, les
 * occurrences liées, les actions), chacune pouvant arriver dans le désordre.
 */
router.get('/:id', requireCan('read', 'meetings'), async (req, res) => {
  const repo = meetingRepository(getKnex())
  const meeting = await repo.findForRead(req.params.id)
  if (!meeting) return res.status(404).json({ error: 'Réunion introuvable' })

  const [occurrences, actions] = await Promise.all([
    repo.findOccurrences(req.params.id),
    repo.findActions(req.params.id),
  ])
  res.json({ meeting, occurrences, actions })
})

/** POST /api/meetings — une seule réunion par date (contrainte UNIQUE → 409). */
router.post('/', requireCan('create', 'meetings'), async (req, res) => {
  const resultat = await getKnex().transaction((trx) =>
    createMeeting({ repo: meetingRepository(trx), payload: req.body || {}, user: req.user }))

  res.status(201).json({ meeting: resultat.meeting, rejectedFields: resultat.rejectedFields })
})

/**
 * PATCH /api/meetings/:id — les notes, presque toujours.
 *
 * C'est l'écriture qui n'a rien enregistré pendant six mois, faute de politique
 * RLS pour UPDATE : un UPDATE refusé par la RLS ne lève aucune erreur, il
 * touche zéro ligne. Corrigé côté base le 2026-11-19. Ici, l'exigence qu'une
 * ligne ait été touchée est portée par le service, donc elle ne dépend plus de
 * ce que chaque écran pense à vérifier.
 */
router.patch('/:id', requireCan('update', 'meetings'), async (req, res) => {
  const resultat = await getKnex().transaction((trx) =>
    updateMeeting({ repo: meetingRepository(trx), id: req.params.id, patch: req.body || {}, user: req.user }))

  res.json({ meeting: resultat.meeting, rejectedFields: resultat.rejectedFields })
})

/** DELETE /api/meetings/:id — la base cascade vers les liens et les actions. */
router.delete('/:id', requireCan('delete', 'meetings'), async (req, res) => {
  const resultat = await getKnex().transaction((trx) =>
    deleteMeeting({ repo: meetingRepository(trx), id: req.params.id }))

  res.json({ deleted: resultat.meeting.id })
})

// ─── Ordre du jour ───────────────────────────────────────────────────────────

/** GET /api/meetings/:id/occurrences — par la vue, donc avec le coût calculé. */
router.get('/:id/occurrences', requireCan('read', 'meetings'), async (req, res) => {
  const repo = meetingRepository(getKnex())
  if (!await repo.findForRead(req.params.id)) {
    return res.status(404).json({ error: 'Réunion introuvable' })
  }
  const occurrences = await repo.findOccurrences(req.params.id)
  res.json({ occurrences, total: occurrences.length })
})

/**
 * POST /api/meetings/:id/occurrences — corps : { occurrence_id }
 *
 * Idempotent : réinscrire une occurrence déjà à l'ordre du jour répond 200 avec
 * `created: false`, au lieu d'une violation de contrainte. Un double clic n'est
 * pas une erreur de l'utilisateur.
 */
router.post('/:id/occurrences', requireCan('create', 'meetingLinks'), async (req, res) => {
  const occurrenceId = (req.body || {}).occurrence_id ?? (req.body || {}).ticket_id

  const resultat = await getKnex().transaction((trx) =>
    addOccurrence({ repo: meetingRepository(trx), meetingId: req.params.id, occurrenceId }))

  res.status(resultat.created ? 201 : 200).json(resultat)
})

/** DELETE /api/meetings/:id/occurrences/:occurrenceId — seul le lien disparaît. */
router.delete('/:id/occurrences/:occurrenceId', requireCan('delete', 'meetingLinks'), async (req, res) => {
  await getKnex().transaction((trx) =>
    removeOccurrence({
      repo: meetingRepository(trx),
      meetingId: req.params.id,
      occurrenceId: req.params.occurrenceId,
    }))

  res.json({ removed: req.params.occurrenceId })
})

// ─── Actions de suivi ────────────────────────────────────────────────────────

router.get('/:id/actions', requireCan('read', 'meetings'), async (req, res) => {
  const repo = meetingRepository(getKnex())
  if (!await repo.findForRead(req.params.id)) {
    return res.status(404).json({ error: 'Réunion introuvable' })
  }
  const actions = await repo.findActions(req.params.id)
  res.json({ actions, total: actions.length })
})

router.post('/:id/actions', requireCan('create', 'meetingActions'), async (req, res) => {
  const resultat = await getKnex().transaction((trx) =>
    addAction({ repo: meetingRepository(trx), meetingId: req.params.id, payload: req.body || {} }))

  res.status(201).json({ action: resultat.action, rejectedFields: resultat.rejectedFields })
})

/**
 * PATCH /api/meetings/:id/actions/:actionId
 *
 * Le changement de statut passait lui aussi par un UPDATE dont personne ne
 * vérifiait l'effet : le sélecteur revenait à son ancienne valeur au prochain
 * rendu, sans explication.
 */
router.patch('/:id/actions/:actionId', requireCan('update', 'meetingActions'), async (req, res) => {
  const resultat = await getKnex().transaction((trx) =>
    updateAction({
      repo: meetingRepository(trx),
      id: req.params.actionId,
      meetingId: req.params.id,
      patch: req.body || {},
    }))

  res.json({ action: resultat.action, rejectedFields: resultat.rejectedFields })
})

router.delete('/:id/actions/:actionId', requireCan('delete', 'meetingActions'), async (req, res) => {
  const resultat = await getKnex().transaction((trx) =>
    deleteAction({
      repo: meetingRepository(trx),
      id: req.params.actionId,
      meetingId: req.params.id,
    }))

  res.json({ deleted: resultat.action.id })
})

module.exports = router
