// Vérification HTTP de bout en bout des routes d'occurrence.
//
//     DATABASE_URL="postgresql://..." npm run verify:routes
//
// Ce que les tests sans base ne peuvent pas montrer : que les pièces se
// touchent vraiment. Ici la requête traverse toute la pile — HTTP, requireAuth,
// requireCan/requireCanOn, policy, service, repository, PostgreSQL — et un 403
// arrive parce qu'une règle a refusé, pas parce qu'un double l'a simulé.
//
// SÛRETÉ : aucune écriture. Uniquement des lectures et des refus attendus. Les
// requêtes de modification envoyées sont celles qui DOIVENT être refusées ;
// elles n'atteignent jamais la base.
//
// L'application est chargée en processus et écoute sur un port éphémère, ce qui
// ne demande aucun port libre convenu d'avance et n'entre en conflit avec rien.

const path = require('path')
const fs = require('fs')
const httpNode = require('http')   // `http` nomme deja la plomberie du NAVIGATEUR, plus bas
const crypto = require('crypto')
const jwt = require('jsonwebtoken')

/**
 * UN JWKS LOCAL, pour eprouver LE VRAI CHEMIN de verification.
 *
 * Avant, ce script signait ses jetons en HS256 avec `JWT_SECRET`, et l API les
 * verifiait de meme. Les 132 controles prouvaient donc que l API accepte les
 * jetons que ce script fabrique — jamais qu elle accepte ceux de Supabase, qui
 * arrivent en ES256. La suite etait coherente avec elle-meme et fausse sur le
 * seul point qui compte : elle n a pas vu un 401 sur chaque requete reelle.
 *
 * Ici une paire de cles est generee pour la duree du controle et sa cle
 * PUBLIQUE est servie sur un port ephemere. L API suit exactement le chemin de
 * production — lire un JWKS, choisir la cle par `kid`, verifier en ES256,
 * controler l emetteur — avec une autorite dont nous tenons la cle privee.
 */
async function autoriteLocale() {
  const kid = 'verif-' + crypto.randomUUID()
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid, alg: 'ES256', use: 'sig' }

  let lectures = 0
  const serveur = httpNode.createServer((req, res) => {
    lectures++
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ keys: [jwk] }))
  })
  await new Promise(r => serveur.listen(0, '127.0.0.1', r))
  const port = serveur.address().port
  const emetteur = `http://127.0.0.1:${port}`

  // Posees AVANT la premiere requete. Le verificateur resout son adresse a sa
  // premiere verification, justement pour que cela soit possible.
  process.env.AUTH_JWKS_URL = `${emetteur}/.well-known/jwks.json`
  process.env.AUTH_JWT_ISSUER = emetteur

  return {
    kid, emetteur, serveur,
    lectures: () => lectures,
    signer: (sub, options = {}) => jwt.sign({ sub, iss: emetteur }, privateKey,
      { algorithm: 'ES256', keyid: kid, expiresIn: '5m', ...options }),
    fermer: () => new Promise(r => serveur.close(r)),
  }
}

/**
 * Les colonnes que le NAVIGATEUR lit vraiment, extraites de son propre code.
 *
 * Les recopier ici les laisserait diverger en silence : le jour où le moteur
 * de rapports lit une colonne de plus, l'export rendrait une colonne vide, et
 * rien ne le dirait. Les LIRE oblige ce contrôle à parler du vrai client.
 *
 * C'est la question que la bascule pose : les deux chemins rendent-ils la même
 * chose ? Un statut 200 ne répond pas — une colonne manquante répond 200 aussi.
 */
function colonnesDuNavigateur() {
  const source = fs.readFileSync(
    path.join(__dirname, '..', '..', 'client', 'src', 'services', 'api.js'), 'utf8')

  const liste = (nom) => {
    const tableau = source.match(new RegExp('const ' + nom + ' = \\[([^\\]]*)\\]'))
    if (tableau) return (tableau[1].match(/'([^']+)'/g) || []).map(s => s.slice(1, -1))
    // Une constante de type chaine, parfois ecrite en plusieurs morceaux
    // concatenes (LINE_TEXT_COLS tient sur trois lignes) : on recolle les
    // litteraux avant de decouper sur la virgule.
    const chaine = source.match(new RegExp('const ' + nom + " = ((?:\\s*\\+?\\s*'[^']*')+)"))
    if (chaine) {
      return (chaine[1].match(/'([^']*)'/g) || []).map(s => s.slice(1, -1)).join('')
        .split(',').map(c => c.trim()).filter(Boolean)
    }
    throw new Error('constante introuvable dans api.js : ' + nom)
  }

  return {
    rapportsOccurrences: liste('REPORT_TICKET_COLS'),
    rapportsLignes: liste('REPORT_LINE_COLS'),
    // `withTitle` ajoute l'intitulé, l'id et l'ordre — voir fetchOccurrenceLines.
    tableauLignes: [...liste('LINE_AGG_COLS'), 'quality_issue', 'id', 'sort_order'],
    // `withTextFields` : tout ce qu'un utilisateur peut saisir sur une ligne,
    // ce que la LISTE des occurrences demande pour sa recherche.
    listeLignesTexte: [...liste('LINE_AGG_COLS'), ...liste('LINE_TEXT_COLS')],
    // Les champs que `buildUnits` et `inDashboardScope` lisent sur l'en-tête
    // (metrics.js). Ceux-là sont nommés à la main : ils ne viennent pas d'une
    // liste de colonnes, le client demandant la vue entière.
    tableauOccurrences: ['id', 'status', 'brand', 'fiscal_month', 'issue_reception_date',
      'cost_approx', 'project_name', 'ship_to'],
  }
}

/** Les colonnes attendues qui manquent à une ligne rendue. */
function colonnesManquantes(attendues, ligne) {
  return attendues.filter(c => !(c in (ligne || {})))
}

require('dotenv').config({ path: path.join(__dirname, '..', '.env') })

if (!process.env.DATABASE_URL) {
  const repli = path.join(process.env.USERPROFILE || process.env.HOME || '', '.checkmate', 'supabase-db-url.txt')
  if (fs.existsSync(repli)) {
    const m = fs.readFileSync(repli, 'utf8').match(/postgres(?:ql)?:\/\/\S+/)
    if (m) process.env.DATABASE_URL = m[0]
  }
}
if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL manquant.'); process.exit(2)
}
// Plus besoin de JWT_SECRET : ce script signe desormais ses jetons avec sa
// propre paire de cles et sert la cle publique sur un JWKS local, pour suivre
// exactement le chemin de verification de la production.

const app = require('../src/app')
const { getKnex, closeKnex } = require('../src/db/knex')

let echecs = 0
const verifier = (nom, ok, detail = '') => {
  console.log(`  ${ok ? 'OK   ' : 'ECHEC'}  ${nom}${detail ? '   — ' + detail : ''}`)
  if (!ok) echecs++
}

async function main() {
  const db = getKnex()

  // Les comptes témoins sont découverts, pas codés en dur : le script marche
  // sur n'importe quelle base portant ce schéma.
  const comptes = {}
  for (const role of ['admin', 'manager', 'cpm', 'viewer']) {
    const u = await db('user_profiles').where({ role }).whereNot('active', false).first('id')
    if (u) comptes[role] = u.id
  }
  const manquants = ['admin', 'manager', 'cpm', 'viewer'].filter(r => !comptes[r])
  if (manquants.length) {
    console.error('Aucun compte actif pour : ' + manquants.join(', ')); process.exit(2)
  }
  const autorite = await autoriteLocale()
  const jeton = (role) => autorite.signer(comptes[role])

  const serveur = app.listen(0)
  await new Promise(r => serveur.once('listening', r))
  const RACINE = `http://127.0.0.1:${serveur.address().port}/api`
  const BASE = RACINE + '/occurrences'
  console.log(`Application en écoute sur le port ${serveur.address().port}\n`)

  const appel = async (chemin, { role, methode = 'GET', corps, token, racine } = {}) => {
    const h = {}
    const t = token !== undefined ? token : (role ? jeton(role) : null)
    if (t) h.Authorization = 'Bearer ' + t
    if (corps) h['Content-Type'] = 'application/json'
    const r = await fetch((racine || BASE) + chemin, {
      method: methode, headers: h, body: corps ? JSON.stringify(corps) : undefined,
    })
    let data = null
    try { data = await r.json() } catch {}
    return { status: r.status, data }
  }

  // Meme appelant, autre prefixe : la tranche des reunions a sa racine.
  const appelReunion = (chemin, opts = {}) => appel(chemin, { ...opts, racine: RACINE + '/meetings' })
  const appelRegistre = (cle, chemin, opts = {}) => appel(chemin, { ...opts, racine: RACINE + '/' + cle })
  const appelRevenu = (chemin, opts = {}) => appel(chemin, { ...opts, racine: RACINE + '/revenue' })
  const appelRapport = (chemin, opts = {}) => appel(chemin, { ...opts, racine: RACINE + '/reports' })
  const appelTableau = (chemin, opts = {}) => appel(chemin, { ...opts, racine: RACINE + '/dashboard' })
  const appelJeu = (chemin, opts = {}) => appel(chemin, { ...opts, racine: RACINE + '/reports/dataset' })
  const appelCompte = (chemin, opts = {}) => appel(chemin, { ...opts, racine: RACINE + '/users' })

  try {
    console.log('1. Authentification')
    verifier('sans jeton : 401', (await appel('/', { token: null })).status === 401)
    verifier('jeton invalide : 401', (await appel('/', { token: 'nimporte.quoi.ici' })).status === 401)

    console.log('\n2. Lecture — ouverte à tous les rôles actifs')
    const liste = await appel('/?limit=5', { role: 'viewer' })
    verifier('un viewer lit la liste : 200', liste.status === 200, `total ${liste.data?.total}`)
    verifier('la pagination est respectée', liste.data?.occurrences?.length === 5)
    const unId = liste.data?.occurrences?.[0]?.id
    const une = await appel('/' + unId, { role: 'viewer' })
    verifier('un viewer lit une occurrence : 200', une.status === 200,
      `n° ${une.data?.occurrence?.occurrence_no}`)

    console.log('\n3. Filtres')
    const f = await appel('/?status=completed&limit=3', { role: 'manager' })
    verifier('filtre par statut : 200', f.status === 200)
    verifier('toutes les lignes respectent le filtre',
      (f.data?.occurrences || []).length > 0 && f.data.occurrences.every(o => o.status === 'completed'))

    // La recherche passe par `ilike`, qui n'existe QUE chez PostgreSQL. Si
    // knex ne le traduit pas sur SQL Server, c'est ici que ça se voit — et
    // nulle part ailleurs, puisque aucun autre contrôle ne cherche de texte.
    const recherche = await appel('/?search=porte&limit=5', { role: 'manager' })
    verifier('la recherche texte répond : 200', recherche.status === 200,
      (recherche.data?.occurrences?.length ?? 0) + ' résultat(s) sur ' + recherche.data?.total)
    verifier('tous les résultats contiennent le terme cherché',
      (recherche.data?.occurrences || []).length > 0 &&
      (recherche.data?.occurrences || []).every(o => /porte/i.test(o.quality_issue || '')))

    // Le filtre par numero SC : le controle de doublons de l import Excel.
    const avecSc = (liste.data?.occurrences || []).find(o => o.sc_number)
    if (!avecSc) {
      console.log('  (aucune occurrence avec numero SC — filtre non verifie)')
    } else {
      const parSc = await appel('/?sc_numbers=' + encodeURIComponent(avecSc.sc_number),
        { role: 'manager' })
      verifier('filtre par numero SC : 200', parSc.status === 200,
        (parSc.data?.occurrences?.length ?? 0) + ' resultat(s)')
      verifier('et il ne rend que ce numero',
        (parSc.data?.occurrences || []).length > 0 &&
        parSc.data.occurrences.every(o => o.sc_number === avecSc.sc_number))
    }
    verifier('trop de numeros SC : 400, explicitement',
      (await appel('/?sc_numbers=' + Array.from({ length: 201 }, (_, i) => 'SC' + i).join(','),
        { role: 'manager' })).status === 400)

    console.log('\n3bis. Import en lot')
    //
    // AUCUNE ecriture : les corps envoyes sont construits pour etre refuses,
    // et le seul qui aboutit porte une liste VIDE.
    verifier('un viewer n importe pas : 403',
      (await appel('/bulk', { role: 'viewer', methode: 'POST', corps: { occurrences: [] } })).status === 403)
    verifier('une liste vide : 201 et zero cree, pas une erreur',
      await (async () => {
        const r = await appel('/bulk', { role: 'admin', methode: 'POST', corps: { occurrences: [] } })
        return r.status === 201 && r.data?.created === 0
      })())
    verifier('ce qui n est pas une liste : 400',
      (await appel('/bulk', { role: 'admin', methode: 'POST', corps: { occurrences: { a: 1 } } })).status === 400)
    verifier('un lot trop gros : 400, avant d ecrire quoi que ce soit',
      (await appel('/bulk', {
        role: 'admin', methode: 'POST',
        corps: { occurrences: Array.from({ length: 501 }, () => ({ quality_issue: 'x' })) },
      })).status === 400)
    verifier('des lignes dans un import : 400',
      (await appel('/bulk', {
        role: 'admin', methode: 'POST',
        corps: { occurrences: [{ quality_issue: 'x', lines: [{ quality_issue: 'y' }] }] },
      })).status === 400)

    // Et la preuve que rien n a ete ecrit par ce bloc.
    const apresImport = await appel('/?limit=1', { role: 'viewer' })
    verifier('le nombre d occurrences n a pas bouge',
      apresImport.data?.total === liste.data?.total,
      `${liste.data?.total} -> ${apresImport.data?.total}`)

    console.log('\n4. Autorisation — les refus')
    verifier('un viewer ne crée pas : 403',
      (await appel('/', { role: 'viewer', methode: 'POST', corps: { quality_issue: 'x' } })).status === 403)
    for (const role of ['viewer', 'cpm', 'manager']) {
      verifier(`un ${role} ne supprime pas : 403`,
        (await appel('/' + unId, { role, methode: 'DELETE' })).status === 403)
    }

    console.log('\n5. La règle qui dépend de la ligne')
    const importee = await db('tickets').whereNull('created_by').first('id', 'occurrence_no')
    if (importee) {
      verifier('un cpm ne modifie pas une occurrence sans créateur : 403',
        (await appel('/' + importee.id, { role: 'cpm', methode: 'PATCH', corps: { comment: 'x' } })).status === 403,
        `n° ${importee.occurrence_no}`)
    }
    verifier('occurrence inexistante : 404',
      (await appel('/00000000-0000-0000-0000-000000000000',
        { role: 'admin', methode: 'PATCH', corps: { comment: 'x' } })).status === 404)

    console.log('\n6. Lignes d\'occurrence')
    //
    // AUCUNE écriture ne doit aboutir ici. Les deux requêtes de modification
    // envoyées sont construites pour être refusées AVANT d'atteindre la base :
    //   - l'une vise une ligne qui n'existe pas ;
    //   - l'autre porte un corps VIDE, que le service renvoie sans rien écrire
    //     même si la vérification d'appartenance venait à manquer.
    const UUID_RIEN = '00000000-0000-0000-0000-000000000000'
    const uneLigne = await db('occurrence_lines').whereNotNull('occurrence_id').first('id', 'occurrence_id')

    if (!uneLigne) {
      console.log('  (aucune ligne en base — bloc sauté)')
    } else {
      const lst = await appel(`/${uneLigne.occurrence_id}/lines`, { role: 'viewer' })
      verifier('un viewer lit les lignes : 200', lst.status === 200, `${lst.data?.total} ligne(s)`)
      const rangs = (lst.data?.lines || []).map(l => Number(l.sort_order))
      verifier('les lignes arrivent triées par rang',
        rangs.every((r, i) => i === 0 || rangs[i - 1] <= r), rangs.join(','))

      verifier('occurrence inconnue : 404',
        (await appel(`/${UUID_RIEN}/lines`, { role: 'admin' })).status === 404)

      verifier('un viewer n\'ajoute pas de ligne : 403',
        (await appel(`/${uneLigne.occurrence_id}/lines`,
          { role: 'viewer', methode: 'POST', corps: { quality_issue: 'x' } })).status === 403)
      verifier('un viewer ne modifie pas une ligne : 403',
        (await appel(`/${uneLigne.occurrence_id}/lines/${uneLigne.id}`,
          { role: 'viewer', methode: 'PATCH', corps: {} })).status === 403)
      verifier('un viewer ne supprime pas une ligne : 403',
        (await appel(`/${uneLigne.occurrence_id}/lines/${uneLigne.id}`,
          { role: 'viewer', methode: 'DELETE' })).status === 403)

      verifier('ligne inexistante : 404',
        (await appel(`/${uneLigne.occurrence_id}/lines/${UUID_RIEN}`,
          { role: 'admin', methode: 'PATCH', corps: { plant: 'x' } })).status === 404)
      // Corps vide : même si l'appartenance n'était pas vérifiée, rien ne
      // s'écrirait. Un 404 prouve que la vérification a bien eu lieu.
      verifier('ligne appartenant à une autre occurrence : 404',
        (await appel(`/${UUID_RIEN}/lines/${uneLigne.id}`,
          { role: 'admin', methode: 'PATCH', corps: {} })).status === 404)
    }

    console.log('\n6bis. Lignes de PLUSIEURS occurrences')
    //
    // L adresse qui manquait a la bascule : sans elle, la liste des
    // occurrences ferait une requete par occurrence.
    const { COLONNES_LIGNES_LISIBLES } = require('../src/occurrences/repository')

    // La liste du code doit etre celle de la table. Une colonne ajoutee a la
    // table sans etre ajoutee ici serait illisible, et un ecran se viderait.
    const colonnesReelles = (await db('information_schema.columns')
      .where({ table_name: 'occurrence_lines' })
      .select('column_name')).map(c => c.column_name).sort()
    const colonnesCode = [...COLONNES_LIGNES_LISIBLES].sort()
    verifier('les colonnes lisibles sont celles de la table',
      JSON.stringify(colonnesReelles) === JSON.stringify(colonnesCode),
      `table ${colonnesReelles.length} / code ${colonnesCode.length}`)

    if (!uneLigne) {
      console.log('  (aucune ligne en base — bloc saute)')
    } else {
      // Si /:id attrapait « lines », la garde uuid rendrait 404 sans rien dire.
      const masse = await appel(
        `/lines?occurrence_ids=${uneLigne.occurrence_id}&columns=occurrence_id,cost_approx`,
        { role: 'viewer' })
      verifier('/lines n est PAS capte par la route /:id',
        masse.status === 200 && Array.isArray(masse.data?.lines),
        `statut ${masse.status}, ${masse.data?.total} ligne(s)`)
      verifier('les lignes rendues sont bien celles demandees',
        (masse.data?.lines || []).every(l => l.occurrence_id === uneLigne.occurrence_id))
      verifier('et elles ne portent QUE les colonnes demandees',
        (masse.data?.lines || []).every(l =>
          JSON.stringify(Object.keys(l).sort()) === JSON.stringify(['cost_approx', 'occurrence_id'])),
        Object.keys(masse.data?.lines?.[0] || {}).join(', '))

      // Les trois jeux de colonnes que le navigateur demande vraiment.
      const colClient = colonnesDuNavigateur()
      for (const [nom, liste] of [
        ['les colonnes du tableau de bord', colClient.tableauLignes],
        ['les colonnes des rapports', colClient.rapportsLignes],
        ['les colonnes de recherche de la liste', colClient.listeLignesTexte],
      ]) {
        const r = await appel(
          `/lines?occurrence_ids=${uneLigne.occurrence_id}&columns=${liste.join(',')}`,
          { role: 'viewer' })
        verifier(`${nom} sont acceptees : 200`, r.status === 200,
          `${liste.length} colonnes — ${r.status === 200 ? 'ok' : r.data?.error}`)
      }

      verifier('une colonne inconnue : 400, en le disant',
        (await appel(`/lines?occurrence_ids=${uneLigne.occurrence_id}&columns=mot_de_passe`,
          { role: 'viewer' })).status === 400)
      verifier('un identifiant mal forme : 400, pas 500',
        (await appel('/lines?occurrence_ids=pas-un-uuid', { role: 'viewer' })).status === 400)
      verifier('trop d identifiants : 400, explicitement',
        (await appel('/lines?occurrence_ids=' +
          Array.from({ length: 201 }, () => UUID_RIEN).join(','), { role: 'viewer' })).status === 400)
      const vide = await appel('/lines', { role: 'viewer' })
      verifier('aucun identifiant : 200 et liste vide, pas une erreur',
        vide.status === 200 && vide.data?.total === 0)

      // La piste d'audit : c'est le journal que cette couche ECRIT desormais.
      // Le laisser lire par Supabase aurait fait d un ecran la moitie d une
      // bascule.
      const journal = await appel(`/${uneLigne.occurrence_id}/history`, { role: 'viewer' })
      verifier('un viewer lit la piste d audit : 200',
        journal.status === 200 && Array.isArray(journal.data?.history),
        `${journal.data?.total} entree(s)`)
      // La forme imbriquee est celle que PostgREST rend, et celle que l ecran
      // lit. Une entree sans auteur (import historique) garde null — une
      // jointure INTERNE les ferait disparaitre du journal.
      verifier('chaque entree porte son auteur, ou null',
        (journal.data?.history || []).every(h =>
          h.changed_by_profile === null ||
          typeof h.changed_by_profile?.full_name === 'string'),
        `${(journal.data?.history || []).filter(h => h.changed_by_profile === null).length} sans auteur`)
      verifier('la plus recente en premier',
        (journal.data?.history || []).every((h, i, t) =>
          i === 0 || String(t[i - 1].changed_at) >= String(h.changed_at)))
      verifier('occurrence inconnue : 404, pas un journal vide',
        (await appel(`/${UUID_RIEN}/history`, { role: 'admin' })).status === 404)
    }

    console.log('\n7. Reunions')
    //
    // AUCUNE ecriture. Le seul PATCH qui atteint le service porte un corps
    // VIDE : le service renvoie alors l etat courant sans rien ecrire. Il
    // prouve que le chemin complet fonctionne — c est celui qui n enregistrait
    // rien pendant six mois — sans toucher aux donnees.
    const uneReunion = await db('meetings').orderBy('meeting_date', 'desc').first('id', 'notes')

    if (!uneReunion) {
      console.log('  (aucune reunion en base — bloc saute)')
    } else {
      const liste = await appelReunion('/?limit=5', { role: 'viewer' })
      verifier('un viewer lit la liste des reunions : 200', liste.status === 200,
        `total ${liste.data?.total}`)

      const detail = await appelReunion('/' + uneReunion.id, { role: 'viewer' })
      verifier('le detail rend la reunion, son ordre du jour et ses actions',
        detail.status === 200 && !!detail.data?.meeting
          && Array.isArray(detail.data?.occurrences) && Array.isArray(detail.data?.actions),
        `${detail.data?.occurrences?.length} occurrence(s), ${detail.data?.actions?.length} action(s)`)
      verifier('la date revient en AAAA-MM-JJ, pas en horodatage',
        /^\d{4}-\d{2}-\d{2}$/.test(String(detail.data?.meeting?.meeting_date)),
        String(detail.data?.meeting?.meeting_date))

      // `/links` est DECLAREE AVANT `/:id`. Sinon Express lit « links » comme
      // un identifiant, la garde uuid repond 404, et rien ne dit pourquoi. Ce
      // controle est la pour qu un reordonnancement des routes se voie.
      const liens = await appelReunion('/links', { role: 'viewer' })
      verifier('tous les liens occurrence-reunion : 200, pas 404',
        liens.status === 200 && Array.isArray(liens.data?.links),
        `statut ${liens.status}, ${liens.data?.links?.length} lien(s)`)
      verifier('chaque lien porte sa date de reunion en AAAA-MM-JJ',
        (liens.data?.links || []).length > 0
          && liens.data.links.every(l => l.ticket_id && l.meeting_id
            && /^\d{4}-\d{2}-\d{2}$/.test(String(l.meeting_date))),
        String(liens.data?.links?.[0]?.meeting_date))

      verifier('reunion inconnue : 404',
        (await appelReunion('/' + UUID_RIEN, { role: 'admin' })).status === 404)

      verifier('un viewer ne cree pas de reunion : 403',
        (await appelReunion('/', { role: 'viewer', methode: 'POST', corps: {} })).status === 403)
      verifier('un cpm non plus — creer une reunion est reserve aux encadrants : 403',
        (await appelReunion('/', { role: 'cpm', methode: 'POST', corps: {} })).status === 403)
      verifier('un viewer ne modifie pas une reunion : 403',
        (await appelReunion('/' + uneReunion.id, { role: 'viewer', methode: 'PATCH', corps: {} })).status === 403)
      verifier('un viewer n inscrit pas d occurrence a l ordre du jour : 403',
        (await appelReunion(`/${uneReunion.id}/occurrences`,
          { role: 'viewer', methode: 'POST', corps: {} })).status === 403)
      verifier('un viewer ne cree pas d action : 403',
        (await appelReunion(`/${uneReunion.id}/actions`,
          { role: 'viewer', methode: 'POST', corps: {} })).status === 403)

      // Le chemin complet, sans ecriture.
      const vide = await appelReunion('/' + uneReunion.id, { role: 'admin', methode: 'PATCH', corps: {} })
      verifier('un manager atteint la reunion de bout en bout : 200',
        vide.status === 200 && vide.data?.meeting?.id === uneReunion.id)
      const apres = await db('meetings').where({ id: uneReunion.id }).first('notes')
      verifier('et rien n a ete ecrit', apres.notes === uneReunion.notes)

      verifier('reunion inconnue en modification : 404',
        (await appelReunion('/' + UUID_RIEN, { role: 'admin', methode: 'PATCH', corps: {} })).status === 404)
    }

    console.log('\n8. Referentiels')
    //
    // AUCUNE ecriture. Les suppressions envoyees visent un identifiant qui
    // n existe pas : elles doivent repondre 404 sans rien toucher. Le refus a
    // 409 sur une entree utilisee est verifie par verify:repository, en
    // rollback — l essayer ici supprimerait pour de vrai si le controle etait
    // casse.
    const marques = await appelRegistre('brands', '/', { role: 'viewer' })
    verifier('un viewer lit les marques : 200', marques.status === 200, `${marques.data?.total} marque(s)`)
    verifier('les marques arrivent triees par nom',
      (marques.data?.entries || []).every((e, i, t) =>
        i === 0 || String(t[i - 1].name).localeCompare(String(e.name), 'fr') <= 0))

    const usines = await appelRegistre('plants', '/?active=true', { role: 'cpm' })
    verifier('le filtre « actives seulement » est applique',
      usines.status === 200 && (usines.data?.entries || []).every(e => e.active === true),
      `${usines.data?.total} usine(s) active(s)`)

    for (const cle of ['brands', 'departments', 'categories', 'clients', 'plants']) {
      verifier(`/api/${cle} repond a la lecture : 200`,
        (await appelRegistre(cle, '/', { role: 'viewer' })).status === 200)
    }

    verifier('un viewer ne cree pas de marque : 403',
      (await appelRegistre('brands', '/', { role: 'viewer', methode: 'POST', corps: {} })).status === 403)
    verifier('un MANAGER non plus — les referentiels sont reserves aux admins : 403',
      (await appelRegistre('brands', '/', { role: 'manager', methode: 'POST', corps: {} })).status === 403)
    verifier('un manager ne supprime pas un departement : 403',
      (await appelRegistre('departments', '/' + UUID_RIEN, { role: 'manager', methode: 'DELETE' })).status === 403)

    verifier('entree inconnue en modification : 404',
      (await appelRegistre('brands', '/' + UUID_RIEN,
        { role: 'admin', methode: 'PATCH', corps: {} })).status === 404)
    verifier('entree inconnue en suppression : 404',
      (await appelRegistre('brands', '/' + UUID_RIEN, { role: 'admin', methode: 'DELETE' })).status === 404)

    console.log('\n9. Revenus')
    //
    // AUCUNE ecriture. Les deux PUT envoyes sont refuses AVANT la moindre
    // requete : l un porte une annee hors bornes, l autre un mois impossible.
    // Un PUT valide remplacerait l annee entiere — ce n est pas quelque chose
    // qu on essaie contre la production.
    const revenus = await appelRevenu('/', { role: 'viewer' })
    verifier('un viewer lit les revenus : 200', revenus.status === 200, `${revenus.data?.total} ligne(s)`)

    const uneAnnee = (revenus.data?.entries || [])[0]?.fiscal_year
    if (uneAnnee) {
      const filtre = await appelRevenu('/?fiscal_year=' + uneAnnee, { role: 'cpm' })
      verifier('le filtre par annee fiscale est applique',
        filtre.status === 200 && (filtre.data?.entries || []).every(e => e.fiscal_year === uneAnnee),
        `FY${uneAnnee} : ${filtre.data?.total} ligne(s)`)
    }

    verifier('un viewer n enregistre pas les revenus : 403',
      (await appelRevenu('/2099', { role: 'viewer', methode: 'PUT', corps: { entries: [] } })).status === 403)
    verifier('un cpm non plus — les revenus sont reserves aux admins et managers : 403',
      (await appelRevenu('/2099', { role: 'cpm', methode: 'PUT', corps: { entries: [] } })).status === 403)

    verifier('une annee hors bornes est refusee : 400',
      (await appelRevenu('/99', { role: 'manager', methode: 'PUT', corps: { entries: [] } })).status === 400)
    verifier('un mois impossible est refuse : 400',
      (await appelRevenu('/2099', {
        role: 'manager', methode: 'PUT',
        corps: { entries: [{ fiscal_month: 99, revenue: 1 }] },
      })).status === 400)

    console.log('\n10. Rapports enregistres')
    //
    // AUCUNE ecriture. Attention au piege : un viewer PEUT creer un rapport
    // PRIVE — la regle le permet, et ce n est pas un trou (une configuration ne
    // contient aucune donnee, l executer relit les occurrences avec les droits
    // de celui qui l ouvre). On n envoie donc aucun POST qui aboutirait. Les
    // deux refus essayes ici sont prononces par la ROUTE, avant le service,
    // donc rien n atteint la base.
    const mesRapports = await appelRapport('/', { role: 'manager' })
    verifier('un manager lit ses rapports : 200', mesRapports.status === 200,
      `${mesRapports.data?.total} rapport(s)`)
    verifier('un viewer aussi : 200', (await appelRapport('/', { role: 'viewer' })).status === 200)

    const partage = await db('saved_reports').where({ visibility: 'shared' }).first('id', 'name')
    if (partage) {
      verifier('un rapport partage se lit : 200',
        (await appelRapport('/' + partage.id, { role: 'viewer' })).status === 200, partage.name)
    } else {
      console.log('  (aucun rapport partage — lecture par identifiant sautee)')
    }

    verifier('rapport inconnu : 404',
      (await appelRapport('/' + UUID_RIEN, { role: 'admin' })).status === 404)

    verifier('un cpm ne cree pas un rapport PARTAGE : 403',
      (await appelRapport('/', {
        role: 'cpm', methode: 'POST',
        corps: { name: 'refuse', config: {}, visibility: 'shared' },
      })).status === 403)

    const priveAutrui = await db('saved_reports').where({ visibility: 'private' }).first('id', 'owner_id')
    if (priveAutrui) {
      verifier('un viewer ne modifie pas le rapport prive d autrui : 403',
        (await appelRapport('/' + priveAutrui.id, { role: 'viewer', methode: 'PATCH', corps: {} })).status === 403)
    } else {
      console.log('  (aucun rapport prive — refus de modification saute)')
    }

    console.log('\n11. Tableau de bord')
    //
    // Lecture seule de bout en bout : cet endpoint n ecrit rien, par
    // construction.
    const anneeTableau = await db('tickets_with_cost')
      .whereNotNull('fiscal_year')
      .groupBy('fiscal_year').select('fiscal_year')
      .count({ n: '*' }).orderBy('n', 'desc').first()

    if (!anneeTableau) {
      console.log('  (aucune occurrence datee — bloc saute)')
    } else {
      const FY = Number(anneeTableau.fiscal_year)
      const t0 = Date.now()
      const rep = await appelTableau('/?fiscal_year=' + FY, { role: 'viewer' })
      const ms = Date.now() - t0
      verifier('un viewer charge une annee : 200', rep.status === 200,
        `FY${FY} : ${rep.data?.counts?.occurrences} occurrences, ${rep.data?.counts?.lines} lignes, ${ms} ms`)
      verifier('les comptes annonces correspondent aux listes rendues',
        rep.data?.counts?.occurrences === rep.data?.occurrences?.length &&
        rep.data?.counts?.lines === rep.data?.lines?.length)
      verifier('le compte des occurrences correspond a la base',
        rep.data?.counts?.occurrences === Number(anneeTableau.n),
        `${rep.data?.counts?.occurrences} / ${anneeTableau.n}`)
      verifier('l annee est rendue en nombre', rep.data?.fiscalYear === FY)

      // Les COLONNES, pas seulement le statut. Le tableau de bord ne calcule
      // rien ici : si une colonne manque, les chiffres sont faux en silence.
      const colonnes = colonnesDuNavigateur()
      const uneOcc = rep.data?.occurrences?.[0]
      const uneLigne = rep.data?.lines?.[0]
      verifier('chaque occurrence porte ce que metrics.js lit sur l en-tete',
        !!uneOcc && colonnesManquantes(colonnes.tableauOccurrences, uneOcc).length === 0,
        uneOcc ? 'manque : ' + (colonnesManquantes(colonnes.tableauOccurrences, uneOcc).join(', ') || 'rien')
               : 'aucune occurrence')
      if (!uneLigne) {
        console.log('  (aucune ligne cette annee — colonnes des lignes non verifiees)')
      } else {
        verifier('chaque ligne porte les memes colonnes que par Supabase',
          colonnesManquantes(colonnes.tableauLignes, uneLigne).length === 0,
          'manque : ' + (colonnesManquantes(colonnes.tableauLignes, uneLigne).join(', ') || 'rien'))
      }

      verifier('sans annee : 400',
        (await appelTableau('/', { role: 'viewer' })).status === 400)
      verifier('annee invalide : 400',
        (await appelTableau('/?fiscal_year=bidon', { role: 'viewer' })).status === 400)
      verifier('une annee sans donnees rend des listes vides : 200',
        (await appelTableau('/?fiscal_year=2001', { role: 'viewer' })).status === 200)
    }

    console.log('\n12. Jeu de donnees des rapports')
    //
    // Lecture seule de bout en bout.
    const t1 = Date.now()
    const jeu = await appelJeu('/', { role: 'viewer' })
    const msJeu = Date.now() - t1
    verifier('un viewer charge tout le jeu : 200', jeu.status === 200,
      `${jeu.data?.counts?.tickets} occurrences, ${jeu.data?.counts?.lines} lignes, ${msJeu} ms`)
    verifier('l adresse n est PAS captee par la route /:id des rapports',
      jeu.status === 200 && Array.isArray(jeu.data?.tickets))
    verifier('les comptes annonces correspondent aux listes rendues',
      jeu.data?.counts?.tickets === jeu.data?.tickets?.length &&
      jeu.data?.counts?.lines === jeu.data?.lines?.length)
    verifier('les referentiels sont des listes de noms',
      ['departments', 'categories', 'plants'].every(k => Array.isArray(jeu.data?.referentials?.[k])),
      `${jeu.data?.referentials?.departments?.length} departements`)

    // Le moteur de rapports lit ces colonnes PAR LEUR NOM. Une qui manque ne
    // fait pas echouer l export : elle le rend vide, colonne par colonne.
    const colJeu = colonnesDuNavigateur()
    const occJeu = jeu.data?.tickets?.[0]
    const ligneJeu = jeu.data?.lines?.[0]
    verifier('chaque occurrence porte les colonnes demandees a Supabase',
      !!occJeu && colonnesManquantes(colJeu.rapportsOccurrences, occJeu).length === 0,
      occJeu ? 'manque : ' + (colonnesManquantes(colJeu.rapportsOccurrences, occJeu).join(', ') || 'rien')
             : 'aucune occurrence')
    verifier('chaque ligne porte les colonnes demandees a Supabase',
      !!ligneJeu && colonnesManquantes(colJeu.rapportsLignes, ligneJeu).length === 0,
      ligneJeu ? 'manque : ' + (colonnesManquantes(colJeu.rapportsLignes, ligneJeu).join(', ') || 'rien')
               : 'aucune ligne')
    verifier('les liens de reunion sont a plat, avec leur date',
      Array.isArray(jeu.data?.meetingLinks) && jeu.data.meetingLinks.every(
        l => 'ticket_id' in l && 'meeting_date' in l),
      `${jeu.data?.meetingLinks?.length} lien(s)`)

    console.log('\n13. Identifiants mal formes : 404, jamais 500')
    //
    // PostgreSQL leve 22P02 sur une colonne uuid, ce qui devenait un 500 — une
    // panne annoncee la ou il n y a qu une adresse qui ne designe rien.
    const malFormes = [
      ['occurrences', '/pas-un-uuid'],
      ['occurrences', '/pas-un-uuid/lines'],
      ['meetings', '/12'],
      ['meetings', '/' + UUID_RIEN + '/actions/abc'],
      ['brands', '/dataset'],
      ['reports', '/dataset-bidon'],
    ]
    for (const [cle, chemin] of malFormes) {
      const r = await appel(chemin, { role: 'admin', racine: RACINE + '/' + cle })
      verifier(`GET /api/${cle}${chemin} : 404`, r.status === 404, 'recu ' + r.status)
    }

    console.log('\n14. Comptes utilisateurs')
    //
    // AUCUNE ecriture. Les trois modifications envoyees sont refusees avant
    // d atteindre la base : deux par la route, une par le service — un viewer
    // qui tente de se nommer admin sur SON PROPRE profil, ce que la regle
    // USING autorise et que la regle WITH CHECK refuse.
    const vueViewer = await appelCompte('/', { role: 'viewer' })
    verifier('un viewer lit la liste des comptes : 200', vueViewer.status === 200,
      `${vueViewer.data?.total} comptes`)

    const autresPourViewer = (vueViewer.data?.users || []).filter(u => u.id !== comptes.viewer)
    verifier('un viewer ne voit NI courriel NI permissions des autres',
      autresPourViewer.length > 0 && autresPourViewer.every(u => !('email' in u) && !('perm_admin' in u)),
      Object.keys(autresPourViewer[0] || {}).join(', '))
    const sienne = (vueViewer.data?.users || []).find(u => u.id === comptes.viewer)
    verifier('mais il voit SON propre profil en entier', !!sienne && 'email' in sienne)

    const vueAdmin = await appelCompte('/', { role: 'admin' })
    verifier('un admin voit tout', (vueAdmin.data?.users || []).every(u => 'email' in u))

    verifier('compte inconnu : 404',
      (await appelCompte('/' + UUID_RIEN, { role: 'admin' })).status === 404)

    verifier('un viewer ne modifie pas le profil d un autre : 403',
      (await appelCompte('/' + comptes.admin, { role: 'viewer', methode: 'PATCH', corps: {} })).status === 403)
    verifier('un viewer ne supprime aucun compte : 403',
      (await appelCompte('/' + comptes.cpm, { role: 'viewer', methode: 'DELETE' })).status === 403)

    // USING passe (c est sa ligne), WITH CHECK refuse (ce n est pas son champ).
    verifier('un viewer ne se nomme pas administrateur sur SON profil : 403',
      (await appelCompte('/' + comptes.viewer,
        { role: 'viewer', methode: 'PATCH', corps: { role: 'admin' } })).status === 403)

    const suicide = await appelCompte('/' + comptes.admin, { role: 'admin', methode: 'DELETE' })
    verifier('un admin ne se supprime pas lui-meme : 403', suicide.status === 403)

    // Les refus que l INTERFACE doit distinguer portent un CODE. Sans lui, le
    // navigateur en serait reduit a chercher des morceaux de phrase francaise
    // dans le message — ce qui casse le jour ou la phrase change, et ne se
    // traduit pas.
    verifier('et ce refus-la porte son code, pas seulement une phrase',
      suicide.data?.code === 'cannot_delete_self', String(suicide.data?.code))

    const sonRole = await appelCompte('/' + comptes.admin,
      { role: 'admin', methode: 'PATCH', corps: { role: 'manager' } })
    verifier('un admin ne change pas son PROPRE role : 403', sonRole.status === 403)
    verifier('avec son code, lui aussi',
      sonRole.data?.code === 'cannot_change_own_role', String(sonRole.data?.code))

    // Et le code reste l exception : un refus ordinaire n en porte pas, sinon
    // il ne voudrait plus rien dire d en avoir un.
    const refusOrdinaire = await appelCompte('/' + comptes.cpm, { role: 'viewer', methode: 'DELETE' })
    verifier('un refus ordinaire ne porte AUCUN code',
      refusOrdinaire.status === 403 && refusOrdinaire.data?.code === undefined,
      Object.keys(refusOrdinaire.data || {}).join(', '))

    console.log('\n15. Photos d occurrence')
    //
    // AUCUNE ecriture : le seul POST envoye est refuse par la route.
    const photoTemoin = await db('ticket_photos').whereNotNull('ticket_id').first('id', 'ticket_id', 'path')

    if (!photoTemoin) {
      console.log('  (aucune photo en base — bloc saute)')
    } else {
      const base = `/${photoTemoin.ticket_id}/photos`
      const liste = await appel(base, { role: 'viewer', racine: RACINE + '/occurrences' })
      verifier('un viewer lit les photos d une occurrence : 200', liste.status === 200,
        `${liste.data?.total} photo(s)`)
      verifier('le filtre line_id=none est accepte',
        (await appel(base + '?line_id=none', { role: 'viewer', racine: RACINE + '/occurrences' })).status === 200)
      verifier('un line_id mal forme : 400',
        (await appel(base + '?line_id=abc', { role: 'viewer', racine: RACINE + '/occurrences' })).status === 400)

      verifier('un viewer n ajoute pas de photo : 403',
        (await appel(base, { role: 'viewer', methode: 'POST', racine: RACINE + '/occurrences' })).status === 403)
      verifier('un viewer n en supprime pas : 403',
        (await appel(`${base}/${photoTemoin.id}`,
          { role: 'viewer', methode: 'DELETE', racine: RACINE + '/occurrences' })).status === 403)

      verifier('photo inconnue : 404',
        (await appel(`${base}/${UUID_RIEN}/content`,
          { role: 'admin', racine: RACINE + '/occurrences' })).status === 404)

      if (!process.env.PHOTO_STORAGE_ROOT) {
        console.log('  (PHOTO_STORAGE_ROOT absent — lecture du fichier non verifiee)')
      } else {
        // Ce controle DECIDE DEPUIS LE DISQUE, et non depuis une hypothese sur
        // l etat de la migration. Avant `photos:migrate`, le partage est vide ;
        // apres, il porte les fichiers copies — et des lignes restent sans
        // fichier, par choix (voir migrate-photos.js). Les deux cas doivent
        // etre vrais, et le controle ecrit en supposant l un des deux vieillit
        // le jour ou l autre arrive. C est exactement ce qui s est produit.
        const stockage = require('../src/photos/storage').fileStorage()
        const existe = async (chemin) => {
          try { return await stockage.exists(chemin) } catch { return false }
        }
        const lireContenu = async (occurrenceId, photoId) => {
          // `appel` tente de lire du JSON : pour des octets, il faut y aller
          // directement, sinon on ne saurait pas s il en est arrive.
          const r = await fetch(
            `${RACINE}/occurrences/${occurrenceId}/photos/${photoId}/content`,
            { headers: { Authorization: 'Bearer ' + jeton('admin') } })
          const octets = r.status === 200 ? (await r.arrayBuffer()).byteLength : 0
          return { status: r.status, octets, type: r.headers.get('content-type') }
        }

        const temoin = await lireContenu(photoTemoin.ticket_id, photoTemoin.id)
        if (await existe(photoTemoin.path)) {
          verifier('un fichier du partage est servi : 200, avec des octets',
            temoin.status === 200 && temoin.octets > 0,
            `${temoin.octets} octet(s), ${temoin.type}`)
        } else {
          verifier('fichier absent du partage : 404, jamais 500',
            temoin.status === 404, 'recu ' + temoin.status)
        }

        // L autre cas, s il se presente. Le balayage est plafonne : sur un
        // partage reseau, 1 500 appels systeme coutent cher pour un controle.
        const candidates = await db('ticket_photos')
          .whereNotNull('path').whereNotNull('ticket_id')
          .select('id', 'ticket_id', 'path').limit(400)
        let sansFichier = null
        for (const p of candidates) {
          if (!await existe(p.path)) { sansFichier = p; break }
        }
        if (!sansFichier) {
          console.log('  (toutes les lignes examinees ont leur fichier — second cas non verifie)')
        } else {
          const vide = await lireContenu(sansFichier.ticket_id, sansFichier.id)
          verifier('une ligne SANS fichier : 404, jamais 500',
            vide.status === 404, 'recu ' + vide.status)
        }
      }
    }

    // Le REMPLACEMENT du contenu d'une photo — l'annotation.
    //
    // AUCUNE ecriture : seuls les refus sont envoyes. Un remplacement qui
    // aboutirait deposerait un fichier sur le partage et reecrirait une ligne,
    // ce qu'un controle n'a pas a faire.
    if (photoTemoin) {
      const basePh = `/${photoTemoin.ticket_id}/photos`
      verifier('un viewer ne remplace pas une photo : 403',
        (await appel(`${basePh}/${photoTemoin.id}/content`, { role: 'viewer', methode: 'PUT' })).status === 403)
      verifier('sans fichier : 400, explicitement',
        (await appel(`${basePh}/${photoTemoin.id}/content`, { role: 'admin', methode: 'PUT' })).status === 400)
      verifier('un identifiant de photo malforme : 404, jamais 500',
        (await appel(`${basePh}/pas-un-uuid/content`, { role: 'admin', methode: 'PUT' })).status === 404)

      // Et la preuve que ce bloc n'a rien change.
      const apresPh = await db('ticket_photos').where({ id: photoTemoin.id }).first('path')
      verifier('le chemin du fichier temoin n a pas bouge',
        apresPh && apresPh.path === photoTemoin.path)
    }

    console.log('\n16. La plomberie du NAVIGATEUR contre ce serveur')
    //
    // On charge ici le module que le navigateur utilise vraiment —
    // client/src/services/http.js — et on le fait parler au serveur qui tourne
    // dans ce processus. Les tests de ce module injectent un faux fetch ; ce
    // bloc-ci verifie la seule chose qu un faux ne peut pas dire : que les deux
    // moities se comprennent. Aucune ecriture n aboutit.
    const http = await import('file://' + path.resolve(__dirname, '..', '..', 'client', 'src', 'services', 'http.js'))

    const clientHttp = http.createHttpClient({
      baseUrl: RACINE.replace(/\/api$/, ''),
      getToken: async () => jeton('admin'),
    })

    const listeClient = await clientHttp.get('/api/brands')
    verifier('le client lit une liste au travers de sa propre plomberie',
      Array.isArray(listeClient && listeClient.entries), `${listeClient?.total} marque(s)`)

    const usinesClient = await clientHttp.get('/api/plants', { active: 'true', vide: '' })
    verifier('les parametres vides sont omis, le serveur repond',
      Array.isArray(usinesClient && usinesClient.entries), `${usinesClient?.total} usine(s)`)

    // Un refus du serveur doit arriver en ApiError, avec son statut ET son
    // message — c est ce que l ecran affiche.
    const clientManager = http.createHttpClient({
      baseUrl: RACINE.replace(/\/api$/, ''),
      getToken: async () => jeton('manager'),
    })
    try {
      await clientManager.post('/api/brands', { name: 'refuse' })
      verifier('un refus arrive en ApiError', false, 'aucune erreur levee')
    } catch (e) {
      verifier('un refus arrive en ApiError, avec statut et message',
        e instanceof http.ApiError && e.status === 403 && e.isRefusal && /Action refus/.test(e.message),
        `${e.status} — ${e.message}`)
    }

    try {
      await clientHttp.get('/api/brands/' + UUID_RIEN)
      verifier('un 404 arrive en ApiError', false, 'aucune erreur levee')
    } catch (e) {
      verifier('un 404 arrive en ApiError', e instanceof http.ApiError && e.status === 404,
        String(e.status))
    }

    // Le cas qui nous attend vraiment : VITE_API_URL pointe aujourd hui vers un
    // deploiement Railway qui echoue a chaque commit.
    const clientMort = http.createHttpClient({
      baseUrl: 'http://127.0.0.1:1', getToken: async () => null,
    })
    try {
      await clientMort.get('/api/brands')
      verifier('un serveur injoignable arrive en ApiError', false, 'aucune erreur levee')
    } catch (e) {
      verifier('un serveur injoignable donne un message lisible, pas « Failed to fetch »',
        e instanceof http.ApiError && e.status === 0 && /n'a pas r/.test(e.message),
        e.message.slice(0, 60))
    }

    // La preuve que tout ce qui precede a suivi le VRAI chemin : l'API est
    // allee lire le JWKS. Sans ce controle, la suite pourrait passer par un
    // contournement et ne rien dire de la production — c'est exactement ce
    // qui s'etait produit avec les jetons HS256 qu'elle se signait.
    console.log('')
    console.log('17. Le chemin de verification lui-meme')
    verifier('l API est allee lire le JWKS', autorite.lectures() > 0,
      autorite.lectures() + ' lecture(s)')
    verifier('et une seule fois, pas a chaque requete', autorite.lectures() === 1,
      autorite.lectures() + ' lecture(s)')

    console.log(`\n${echecs === 0 ? 'TOUT PASSE' : echecs + ' ECHEC(S)'}`)
  } finally {
    serveur.close()
    await autorite.fermer()
    await closeKnex()
    process.exitCode = echecs ? 1 : 0
  }
}

main().catch((e) => {
  console.error('ERREUR :', String(e.message).replace(/:\/\/[^@]*@/, '://*****@'))
  process.exitCode = 1
})
