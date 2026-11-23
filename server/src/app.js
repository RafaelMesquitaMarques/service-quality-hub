require('dotenv').config()
require('express-async-errors')

const express = require('express')
const cors    = require('cors')
const helmet  = require('helmet')

const authRoutes    = require('./routes/auth')
const ticketRoutes  = require('./routes/tickets')
const photoRoutes   = require('./routes/photos')
const meetingRoutes = require('./routes/meetings')
const importRoutes  = require('./routes/import')
const adminRoutes   = require('./routes/admin')
// Nouvelle couche API : policy + service + repository, via Knex.
// Cohabite avec ticketRoutes, qui passe encore par la clé de service.
const occurrenceRoutes = require('./routes/occurrences')
const meetingApiRoutes = require('./routes/meetings-api')
// Les cinq referentiels, montes chacun sur son adresse (voir monterRegistres).
const { monterRegistres } = require('./routes/registries')
const revenueRoutes = require('./routes/revenue')
const reportRoutes = require('./routes/reports')
const dashboardRoutes = require('./routes/dashboard')
const datasetRoutes = require('./routes/dataset')
const userRoutes = require('./routes/users')

const app = express()

// Security & parsing
app.use(helmet())
app.use(cors({ origin: process.env.CORS_ORIGIN || '*', credentials: false }))
app.use(express.json({ limit: '10mb' }))

// Health check. Deux adresses pour une seule sonde : /health pour le
// HEALTHCHECK du conteneur, qui interroge le processus de l interieur, et
// /api/health pour qu on puisse verifier la meme chose DEPUIS DEHORS, au
// travers du relais nginx. Sans la seconde, la seule facon de savoir si la
// couche API repond serait d appeler une route protegee et de lire un 401.
// Ni l une ni l autre ne touche la base : elles disent que le processus
// repond, pas que tout va bien — redemarrer l application parce que la base
// est lente n aiderait personne.
const sante = (req, res) => res.json({ status: 'ok', env: process.env.NODE_ENV })
app.get('/health', sante)
app.get('/api/health', sante)

// Routes
app.use('/api/auth',           authRoutes)
app.use('/api/tickets',        ticketRoutes)
app.use('/api/tickets/:ticketId/photos', photoRoutes)
// L'ancien module des réunions : clé de service, hors RLS, appelé par
// personne. Déplacé sous /api/legacy pour laisser /api/meetings à la couche
// API, qui le remplace. Conservé le temps de la bascule.
app.use('/api/legacy/meetings', meetingRoutes)
app.use('/api/import',         importRoutes)
app.use('/api/admin',          adminRoutes)
app.use('/api/occurrences',    occurrenceRoutes)
app.use('/api/meetings',       meetingApiRoutes)
monterRegistres(app)
app.use('/api/revenue',        revenueRoutes)
// AVANT /api/reports : le montage le plus specifique doit gagner, sinon la
// route /:id des rapports capterait « dataset ».
app.use('/api/reports/dataset', datasetRoutes)
app.use('/api/reports',        reportRoutes)
app.use('/api/dashboard',      dashboardRoutes)
app.use('/api/users',          userRoutes)

// Global error handler
app.use((err, req, res, next) => {
  const status = err.status || err.statusCode || 500
  // Un 4xx est une réponse attendue, pas un incident. Journaliser sa pile
  // remplirait les journaux de traces à chaque refus de permission
  // ordinaire — et noierait les vraies pannes dedans. Seuls les 5xx la méritent.
  if (status >= 500) console.error(err)
  else console.warn(`${status} ${req.method} ${req.originalUrl} — ${err.message}`)
  // Le `code` n'accompagne que les refus que l'interface doit distinguer :
  // sans lui, le navigateur en serait réduit à chercher des morceaux de
  // phrase française dans le message.
  const corps = { error: err.message || 'Internal server error' }
  if (err.code && typeof err.code === 'string' && status < 500) corps.code = err.code
  res.status(status).json(corps)
})

// N'écoute que lancé directement, pas quand on l'importe. Sans ce garde,
// un require de ce module démarre un serveur : impossible de tester les
// routes en processus, et un script qui ne voulait que charger le module
// reste suspendu.
/**
 * Les variables sans lesquelles l'API ne peut rien faire d'utile.
 *
 * Ce contrôle vivait dans `docker-compose.yml`, sous la forme
 * `${VAR:?message}`. C'était le mauvais endroit : cette syntaxe fait échouer
 * `docker compose config` quand la variable est absente — même pour un
 * service derrière un profil inactif. Le contrôle de ports du pipeline rend le
 * fichier pour lister ce que la VM expose ; il a reçu une erreur
 * d'interpolation, conclu « aucun port », et rejeté la construction.
 *
 * Ici, l'exigence tient quel que soit le lanceur — compose, npm, ou la main —
 * et elle ne rend le fichier illisible pour personne.
 *
 * Au DÉMARRAGE seulement : `verify:routes` et les tests importent ce module
 * sans écouter, et n'ont pas tous ces besoins.
 */
const VARIABLES_REQUISES = [
  ['DATABASE_URL', 'la base de données que la couche API interroge'],
]

// Vérifier un jeton demande les CLÉS PUBLIQUES du projet, plus un secret
// partagé : `SUPABASE_URL` suffit à en déduire l'adresse du JWKS, et
// `AUTH_JWKS_URL` la donne directement. L'une des deux, pas les deux.
const AU_MOINS_UNE = [
  [['SUPABASE_URL', 'AUTH_JWKS_URL'],
   'de quoi lire les clés publiques qui vérifient les jetons de session'],
]

function verifierEnvironnement(env = process.env) {
  const vide = (nom) => !env[nom] || !String(env[nom]).trim()
  return [
    ...VARIABLES_REQUISES
      .filter(([nom]) => vide(nom))
      .map(([nom, role]) => `  ${nom} — ${role}`),
    ...AU_MOINS_UNE
      .filter(([noms]) => noms.every(vide))
      .map(([noms, role]) => `  ${noms.join(' ou ')} — ${role}`),
  ]
}

if (require.main === module) {
  const manquantes = verifierEnvironnement()
  if (manquantes.length > 0) {
    console.error('Démarrage refusé : variable(s) d\'environnement absente(s).\n')
    console.error(manquantes.join('\n'))
    console.error('\nVoir .env.example. Mieux vaut ne pas démarrer que servir des')
    console.error('500 à chaque requête sur une API qui ne joint rien.')
    process.exit(1)
  }

  const PORT = process.env.PORT || 3001
  app.listen(PORT, () => console.log(`SQH server running on port ${PORT}`))
}

module.exports = app
// Exportée pour être testable sans démarrer quoi que ce soit.
module.exports.verifierEnvironnement = verifierEnvironnement
