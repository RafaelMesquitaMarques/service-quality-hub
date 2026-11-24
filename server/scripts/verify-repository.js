// Vérification du dépôt d'occurrence contre une VRAIE base.
//
//     DATABASE_URL="postgresql://..." npm run verify:repository
//     DB_CLIENT=mssql DATABASE_URL="mssql://..." npm run verify:repository
//
// Les deux moteurs, car c est LE module qui parle SQL : ce qu il verifie —
// `returning` sur zero ligne, `numeric` rendu en texte, une transaction
// annulee qui defait vraiment — n a aucune raison de se comporter pareil
// ailleurs.
//
// Pourquoi un script à part et pas un test de `npm run test:api` : les tests de
// la couche API tournent sans base, par choix, et doivent le rester. Ce qu'ils
// ne peuvent pas couvrir, c'est le seul module qui parle SQL — le dépôt. D'où
// ce script, à lancer à la main quand une base est joignable.
//
// SÛRETÉ : tout ce qui écrit se passe dans une transaction qui se termine par
// un rollback provoqué. Rien n'est commité, et le script le vérifie lui-même à
// la fin en relisant hors transaction. Il peut donc tourner contre la base en
// service sans rien y changer — son coût est un verrou de quelques
// millisecondes sur une ligne.
//
// NON COUVERT : le comportement du verrou `forUpdate` face à une transaction
// concurrente. La requête s'exécute, mais tester la concurrence demanderait
// deux connexions qui s'attendent, avec le risque de bloquer. À faire
// séparément si le besoin se présente.

const fs = require('fs')
const path = require('path')
const knexFactory = require('knex')
const { occurrenceRepository } = require('../src/occurrences/repository')
const {
  updateOccurrence, createOccurrence, deleteOccurrence, NotFoundError,
} = require('../src/occurrences/service')
const { createLine, updateLine, deleteLine } = require('../src/occurrences/lines')
const { meetingRepository } = require('../src/meetings/repository')
const meetingService = require('../src/meetings/service')
const { ConflictError } = require('../src/errors')
// Ce script construit son instance Knex lui-meme, mais a partir de
// `buildConfig` : c est elle qui choisit le dialecte, decode les colonnes DATE
// et normalise la casse des uuid rendus par SQL Server. Reecrire ces
// frontieres ici en ferait une SECONDE definition, qui divergerait.
const { buildConfig, configurerTypesPg } = require('../src/db/knex')
const { registryRepository } = require('../src/registries/repository')
const registries = require('../src/registries/registries')
const { revenueRepository } = require('../src/revenue/repository')
const revenueService = require('../src/revenue/service')
const { reportRepository } = require('../src/reports/repository')
const reportService = require('../src/reports/service')
const { dashboardRepository } = require('../src/dashboard/repository')
const { datasetRepository } = require('../src/dataset/repository')
const datasetService = require('../src/dataset/service')
const { userRepository } = require('../src/users/repository')
const { photoRepository } = require('../src/photos/repository')
const photoStorage = require('../src/photos/storage')

function connectionString() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL
  // Repli : fichier hors dépôt, à l'abri, pour ne pas retaper la chaîne.
  const repli = path.join(process.env.USERPROFILE || process.env.HOME || '', '.checkmate', 'supabase-db-url.txt')
  if (fs.existsSync(repli)) {
    const m = fs.readFileSync(repli, 'utf8').match(/postgres(?:ql)?:\/\/\S+/)
    if (m) return m[0]
  }
  console.error('Aucune chaîne de connexion. Définir DATABASE_URL.')
  console.error('Prendre celle du « Session pooler » : la connexion directe n\'a pas')
  console.error('d\'enregistrement IPv4 et expire au lieu de refuser.')
  process.exit(2)
}

const SONDE = 'SONDE VERIFICATION ' + new Date().toISOString()
const UUID_ABSENT = '00000000-0000-0000-0000-000000000000'

let echecs = 0
function verifier(nom, ok, detail = '') {
  console.log(`  ${ok ? 'OK   ' : 'ECHEC'}  ${nom}${detail ? '   — ' + detail : ''}`)
  if (!ok) echecs++
}

async function main() {
  configurerTypesPg()
  const mssql = (process.env.DB_CLIENT || 'pg') === 'mssql'
  const db = knexFactory(buildConfig({
    ...process.env, DATABASE_URL: connectionString(), DB_POOL_MAX: '3',
  }))
  try {
    const cible = await db('tickets').orderBy('updated_at', 'desc')
      .first('id', 'occurrence_no', 'comment', 'updated_at')
    if (!cible) { console.error('Aucune occurrence : rien à vérifier.'); return }

    const compterHist = async (q = db) =>
      Number((await q('ticket_history').where({ ticket_id: cible.id }).count({ n: '*' }).first()).n)
    const histAvant = await compterHist()
    console.log(`Occurrence témoin : #${cible.occurrence_no}  (${histAvant} lignes d'historique)\n`)

    console.log('1. Écriture qui ne touche aucune ligne')
    await db.transaction(async (trx) => {
      const r = await occurrenceRepository(trx).update(UUID_ABSENT, { comment: SONDE })
      verifier('returning renvoie null', r === null, `reçu : ${JSON.stringify(r)}`)
    })

    console.log('\n2. Le service en fait un 404')
    await db.transaction(async (trx) => {
      try {
        await updateOccurrence({ repo: occurrenceRepository(trx), id: UUID_ABSENT, patch: { comment: SONDE }, user: null })
        verifier('NotFoundError levée', false, 'aucune erreur levée')
      } catch (e) {
        verifier('NotFoundError levée', e instanceof NotFoundError && e.status === 404, `${e.name} ${e.status || ''}`)
      }
    })

    console.log('\n3. Modification complète, dans une transaction annulée')
    try {
      await db.transaction(async (trx) => {
        const repo = occurrenceRepository(trx)
        const avant = await repo.findById(cible.id)
        verifier('findById avec forUpdate renvoie la ligne', !!avant && avant.id === cible.id)

        const r = await updateOccurrence({ repo, id: cible.id, patch: { comment: SONDE }, user: { id: null } })
        verifier('returning renvoie la ligne modifiée', !!r.occurrence && r.occurrence.comment === SONDE)
        verifier('une ligne d\'historique est calculée', r.historyRows.length === 1,
          `champ : ${r.historyRows.map(h => h.field).join(', ')}`)
        verifier('historique écrit DANS la transaction', (await compterHist(trx)) === histAvant + 1)

        throw new Error('__ROLLBACK_VOULU__')
      })
    } catch (e) {
      if (e.message !== '__ROLLBACK_VOULU__') throw e
    }

    console.log('\n4. Après le rollback, hors transaction')
    const apres = await db('tickets').where({ id: cible.id }).first('comment', 'updated_at')
    verifier('le commentaire est intact', apres.comment === cible.comment,
      apres.comment === SONDE ? 'LA SONDE A SURVÉCU' : 'inchangé')
    verifier('updated_at est intact', String(apres.updated_at) === String(cible.updated_at))
    verifier('aucune ligne d\'historique en trop', (await compterHist()) === histAvant)
    const sondes = Number((await db('ticket_history').where('new_value', SONDE).count({ n: '*' }).first()).n)
    verifier('aucune trace de la sonde dans tout le journal', sondes === 0)

    // ── 5. Création, puis rollback ──────────────────────────────────────────
    console.log('\n5. Création d\'une occurrence et de ses lignes, annulée')
    const occAvant = Number((await db('tickets').count({ n: '*' }).first()).n)
    let creee = null
    try {
      await db.transaction(async (trx) => {
        const r = await createOccurrence({
          repo: occurrenceRepository(trx), user: { id: null },
          header: { quality_issue: SONDE, issue_reception_date: '2026-11-19' },
          lines: [{ quality_issue: SONDE + ' ligne A' }, { quality_issue: SONDE + ' ligne B' }],
        })
        creee = r.occurrence
        verifier('l\'en-tête est créé avec un identifiant', !!r.occurrence && !!r.occurrence.id)
        verifier('un numéro d\'occurrence est attribué par la base', r.occurrence.occurrence_no != null,
          `n° ${r.occurrence.occurrence_no}`)
        verifier('les deux lignes sont créées', r.lines.length === 2)
        verifier('les lignes pointent vers l\'en-tête',
          r.lines.every(l => l.occurrence_id === r.occurrence.id))
        verifier('les champs fiscaux sont calculés par la base',
          r.occurrence.fiscal_year != null && r.occurrence.fiscal_month != null,
          `FY${r.occurrence.fiscal_year} M${r.occurrence.fiscal_month}`)
        throw new Error('__ROLLBACK_VOULU__')
      })
    } catch (e) { if (e.message !== '__ROLLBACK_VOULU__') throw e }

    verifier('rien n\'a été créé après le rollback',
      Number((await db('tickets').count({ n: '*' }).first()).n) === occAvant)
    if (creee) {
      const restant = await db('occurrence_lines').where({ occurrence_id: creee.id }).count({ n: '*' }).first()
      verifier('aucune ligne orpheline', Number(restant.n) === 0)
    }

    // ── 6. Suppression en cascade, puis rollback ────────────────────────────
    console.log('\n6. Suppression en cascade, annulée')
    const avecLignes = await db('occurrence_lines')
      .join('tickets', 'tickets.id', 'occurrence_lines.occurrence_id')
      .groupBy('tickets.id', 'tickets.occurrence_no')
      .select('tickets.id', 'tickets.occurrence_no')
      .count({ n: 'occurrence_lines.id' })
      .orderBy('n', 'desc').first()

    if (!avecLignes) {
      console.log('  (aucune occurrence avec lignes — bloc sauté)')
    } else {
      const cpt = async (q, table, col) =>
        Number((await q(table).where({ [col]: avecLignes.id }).count({ n: '*' }).first()).n)
      const av = {
        lignes: await cpt(db, 'occurrence_lines', 'occurrence_id'),
        photos: await cpt(db, 'ticket_photos', 'ticket_id'),
        hist: await cpt(db, 'ticket_history', 'ticket_id'),
      }
      console.log(`   témoin #${avecLignes.occurrence_no} : ${av.lignes} lignes, ${av.photos} photos, ${av.hist} historique`)

      try {
        await db.transaction(async (trx) => {
          const r = await deleteOccurrence({ repo: occurrenceRepository(trx), id: avecLignes.id })
          verifier('la suppression renvoie la ligne supprimée', !!r.occurrence && r.occurrence.id === avecLignes.id)
          verifier('les chemins des fichiers sont relevés avant', r.storagePaths.length === av.photos,
            `${r.storagePaths.length} chemin(s)`)
          verifier('la base a cascadé vers les lignes', (await cpt(trx, 'occurrence_lines', 'occurrence_id')) === 0)
          verifier('la base a cascadé vers les photos', (await cpt(trx, 'ticket_photos', 'ticket_id')) === 0)
          verifier('la base a cascadé vers l\'historique', (await cpt(trx, 'ticket_history', 'ticket_id')) === 0)
          throw new Error('__ROLLBACK_VOULU__')
        })
      } catch (e) { if (e.message !== '__ROLLBACK_VOULU__') throw e }

      const ap = {
        lignes: await cpt(db, 'occurrence_lines', 'occurrence_id'),
        photos: await cpt(db, 'ticket_photos', 'ticket_id'),
        hist: await cpt(db, 'ticket_history', 'ticket_id'),
      }
      verifier('tout est revenu après le rollback',
        ap.lignes === av.lignes && ap.photos === av.photos && ap.hist === av.hist,
        `${ap.lignes} lignes, ${ap.photos} photos, ${ap.hist} historique`)
      verifier('l\'occurrence elle-même est toujours là',
        !!(await db('tickets').where({ id: avecLignes.id }).first('id')))
    }

    // ── 7. Cycle complet d'une ligne, annulé ────────────────────────────────
    console.log('\n7. Lignes d\'occurrence : ajout, modification, suppression — annulés')
    try {
      await db.transaction(async (trx) => {
        const repo = occurrenceRepository(trx)

        // Occurrence d'accueil créée dans la même transaction : aucune ligne
        // réelle n'est touchée par ce bloc.
        const { occurrence: hote } = await createOccurrence({
          repo, user: { id: null },
          header: { quality_issue: SONDE, issue_reception_date: '2026-11-22' },
          lines: [],
        })

        const r1 = await createLine({
          repo, occurrenceId: hote.id, user: { id: null },
          payload: { quality_issue: SONDE + ' ligne 1', plant: 'SONDE' },
        })
        verifier('la ligne est créée avec un identifiant', !!r1.line && !!r1.line.id)
        verifier('created_at est posé par la base', r1.line.created_at != null)
        verifier('le rang de la première ligne est 0', r1.line.sort_order === 0)
        verifier('l\'entrée line_added est écrite dans la transaction',
          Number((await trx('ticket_history').where({ ticket_id: hote.id, field: 'line_added' }).count({ n: '*' }).first()).n) === 1)
        verifier('le titre de l\'occurrence suit l\'intitulé de la ligne',
          r1.title === SONDE + ' ligne 1', String(r1.title))

        const r2 = await createLine({
          repo, occurrenceId: hote.id, user: { id: null },
          payload: { quality_issue: SONDE + ' ligne 2' },
        })
        verifier('le rang de la deuxième ligne est 1', r2.line.sort_order === 1)
        verifier('le titre ne bouge pas : la ligne 1 le porte toujours', r2.title === null)
        verifier('findLines rend les lignes dans l\'ordre',
          (await repo.findLines(hote.id)).map(l => l.sort_order).join(',') === '0,1')

        // Chiffrage : c'est la colonne que somment le tableau de bord et les
        // rapports.
        const r3 = await updateLine({
          repo, id: r1.line.id, occurrenceId: hote.id, user: { id: null },
          patch: { cost_furniture: 100.5, cost_freight: 20, supplier_credit: 30.5 },
        })
        verifier('cost_approx est dérivé et écrit', Number(r3.line.cost_approx) === 90,
          `reçu : ${JSON.stringify(r3.line.cost_approx)}`)
        // PostgreSQL rend les colonnes NUMERIC en TEXTE. Le service compare en
        // nombres (history.sameValue) ; sans cela, rouvrir et resauvegarder
        // sans rien changer fabriquerait des lignes d'historique.
        verifier('l\'audit du coût dérivé est écrit',
          r3.historyRows.some(h => h.field === 'line:cost_approx'),
          r3.historyRows.map(h => h.field).join(', '))

        const r4 = await updateLine({
          repo, id: r1.line.id, occurrenceId: hote.id, user: { id: null },
          patch: { cost_furniture: 100.5, cost_freight: 20, supplier_credit: 30.5 },
        })
        verifier('resauvegarder à l\'identique ne journalise rien', r4.historyRows.length === 0,
          `type NUMERIC reçu : ${typeof r3.line.cost_approx} ; champs : ${r4.historyRows.map(h => h.field).join(', ')}`)

        try {
          await updateLine({ repo, id: r2.line.id, occurrenceId: UUID_ABSENT, user: { id: null }, patch: { plant: 'X' } })
          verifier('une ligne d\'une autre occurrence est un 404', false, 'aucune erreur levée')
        } catch (e) {
          verifier('une ligne d\'une autre occurrence est un 404', e instanceof NotFoundError)
        }

        verifier('updateLine sur un identifiant absent renvoie null',
          (await repo.updateLine(UUID_ABSENT, { plant: 'X' })) === null)
        verifier('deleteLine sur un identifiant absent renvoie null',
          (await repo.deleteLine(UUID_ABSENT)) === null)

        // Supprimer la ligne qui porte le titre : la suivante prend le relais.
        const r5 = await deleteLine({ repo, id: r1.line.id, occurrenceId: hote.id, user: { id: null } })
        verifier('la suppression renvoie la ligne supprimée', r5.line.id === r1.line.id)
        verifier('le titre bascule sur la ligne suivante', r5.title === SONDE + ' ligne 2', String(r5.title))
        verifier('l\'en-tête porte bien le nouveau titre',
          (await trx('tickets').where({ id: hote.id }).first('quality_issue')).quality_issue === SONDE + ' ligne 2')
        verifier('l\'entrée line_removed est écrite',
          Number((await trx('ticket_history').where({ ticket_id: hote.id, field: 'line_removed' }).count({ n: '*' }).first()).n) === 1)

        throw new Error('__ROLLBACK_VOULU__')
      })
    } catch (e) { if (e.message !== '__ROLLBACK_VOULU__') throw e }

    verifier('aucune sonde de ligne n\'a survécu au rollback',
      Number((await db('occurrence_lines').where('quality_issue', 'like', SONDE + '%').count({ n: '*' }).first()).n) === 0)

    // ── 8. Supprimer une ligne ne perd pas ses photos ───────────────────────
    //
    // ticket_photos.line_id est en ON DELETE SET NULL, pas CASCADE : les photos
    // d'une ligne supprimée retombent au niveau de l'occurrence. C'est pour ça
    // que deleteLine ne renvoie aucun chemin de stockage à effacer, contrairement
    // à deleteOccurrence. Relevé sur le schéma — vérifié ici sur la base.
    console.log('\n8. Photos d\'une ligne : detachees, jamais perdues')
    const ligneAvecPhotos = await db('ticket_photos')
      .whereNotNull('line_id')
      .groupBy('line_id')
      .select('line_id')
      .count({ n: '*' })
      .orderBy('n', 'desc')
      .first()

    if (!ligneAvecPhotos) {
      console.log('  (aucune photo rattachée à une ligne — bloc sauté)')
    } else {
      const nbPhotos = Number(ligneAvecPhotos.n)
      console.log(`   témoin : une ligne portant ${nbPhotos} photo(s)`)
      try {
        await db.transaction(async (trx) => {
          const repo = occurrenceRepository(trx)
          const avant = await repo.findLineById(ligneAvecPhotos.line_id)
          const compter = async (critere) =>
            Number((await trx('ticket_photos').where(critere).count({ n: '*' }).first()).n)

          const totalAvant = await compter({ ticket_id: avant.occurrence_id })
          await deleteLine({ repo, id: ligneAvecPhotos.line_id, occurrenceId: avant.occurrence_id, user: { id: null } })

          const totalApres = await compter({ ticket_id: avant.occurrence_id })
          verifier('aucune photo n\'est perdue avec la ligne', totalApres === totalAvant,
            `${totalApres} / ${totalAvant}`)
          verifier('line_id est passé à NULL', (await compter({ line_id: ligneAvecPhotos.line_id })) === 0)
          throw new Error('__ROLLBACK_VOULU__')
        })
      } catch (e) { if (e.message !== '__ROLLBACK_VOULU__') throw e }

      const apresPhotos = Number((await db('ticket_photos').where({ line_id: ligneAvecPhotos.line_id }).count({ n: '*' }).first()).n)
      verifier('après le rollback, les photos sont de nouveau sur leur ligne', apresPhotos === nbPhotos,
        `${apresPhotos} / ${nbPhotos}`)
      verifier('la ligne elle-même est toujours là',
        !!(await db('occurrence_lines').where({ id: ligneAvecPhotos.line_id }).first('id')))
    }

    // ── 9. Réunions : le cycle complet, annulé ──────────────────────────────
    //
    // C'est la tranche où la regle « zero ligne touchee n'est pas un succes »
    // s'est verifiee le plus durement : `meetings` n'a jamais porte de
    // politique UPDATE, et pendant six mois l'ecran annoncait « enregistre »
    // sans que rien ne le soit.
    console.log('\n9. Reunions : notes, ordre du jour, actions — annules')
    const DATE_SONDE = '2099-12-31'
    try {
      await db.transaction(async (trx) => {
        const repo = meetingRepository(trx)

        const { meeting } = await meetingService.createMeeting({
          repo, user: { id: null },
          payload: { meeting_date: DATE_SONDE, notes: '' },
        })
        verifier('la reunion est creee avec un identifiant', !!meeting && !!meeting.id)
        verifier('la date DATE revient telle quelle, sans decalage',
          String(meeting.meeting_date).slice(0, 10) === DATE_SONDE,
          String(meeting.meeting_date))
        verifier('le type par defaut est pose par le service', meeting.type === 'quality_review')

        // Contrainte UNIQUE sur meeting_date.
        try {
          await meetingService.createMeeting({
            repo, user: { id: null }, payload: { meeting_date: DATE_SONDE },
          })
          verifier('une seconde reunion a la meme date est un 409', false, 'aucune erreur levee')
        } catch (e) {
          verifier('une seconde reunion a la meme date est un 409',
            e instanceof ConflictError && e.status === 409, `${e.name} ${e.status || ''}`)
        }

        // LE point de la tranche : les notes s'enregistrent vraiment.
        const r = await meetingService.updateMeeting({
          repo, id: meeting.id, user: { id: null },
          patch: { notes: 'Compte rendu ' + SONDE },
        })
        verifier('les notes sont REELLEMENT ecrites', r.meeting.notes === 'Compte rendu ' + SONDE)
        verifier('updated_at est pose', r.meeting.updated_at != null)
        const relu = await trx('meetings').where({ id: meeting.id }).first('notes')
        verifier('et relues depuis la base dans la transaction',
          relu.notes === 'Compte rendu ' + SONDE)

        verifier('update sur un identifiant absent renvoie null',
          (await repo.update(UUID_ABSENT, { notes: 'x' })) === null)

        // Ordre du jour : une vraie occurrence, inscrite puis reinscrite.
        const occ = await trx('tickets').first('id', 'occurrence_no')
        const a1 = await meetingService.addOccurrence({ repo, meetingId: meeting.id, occurrenceId: occ.id })
        verifier('l occurrence est inscrite a l ordre du jour', a1.created === true, `n° ${occ.occurrence_no}`)
        const a2 = await meetingService.addOccurrence({ repo, meetingId: meeting.id, occurrenceId: occ.id })
        verifier('la reinscrire est idempotent, pas une violation de contrainte', a2.created === false)

        const odj = await repo.findOccurrences(meeting.id)
        verifier('l ordre du jour se lit par la vue, avec le cout calcule',
          odj.length === 1 && 'cost_approx' in odj[0], Object.keys(odj[0] || {}).length + ' colonnes')

        // Actions de suivi.
        const { action } = await meetingService.addAction({
          repo, meetingId: meeting.id,
          payload: { text: 'Action ' + SONDE, due: '2099-12-31' },
        })
        verifier('l action est creee avec le statut todo', action.status === 'todo')
        verifier('l echeance DATE revient telle quelle',
          String(action.due).slice(0, 10) === '2099-12-31', String(action.due))

        const maj = await meetingService.updateAction({
          repo, id: action.id, meetingId: meeting.id, patch: { status: 'done' },
        })
        verifier('le statut de l action est ecrit', maj.action.status === 'done')

        // Suppression : la base cascade vers les actions et les liens.
        const cpt = async (table) =>
          Number((await trx(table).where({ meeting_id: meeting.id }).count({ n: '*' }).first()).n)
        verifier('avant suppression : 1 lien et 1 action',
          (await cpt('meeting_tickets')) === 1 && (await cpt('meeting_actions')) === 1)

        await meetingService.deleteMeeting({ repo, id: meeting.id })
        verifier('la base a cascade vers les liens', (await cpt('meeting_tickets')) === 0)
        verifier('la base a cascade vers les actions', (await cpt('meeting_actions')) === 0)
        verifier('l occurrence elle-meme n est pas touchee',
          !!(await trx('tickets').where({ id: occ.id }).first('id')))

        throw new Error('__ROLLBACK_VOULU__')
      })
    } catch (e) { if (e.message !== '__ROLLBACK_VOULU__') throw e }

    verifier('aucune reunion sonde n a survecu au rollback',
      Number((await db('meetings').where({ meeting_date: DATE_SONDE }).count({ n: '*' }).first()).n) === 0)
    verifier('aucune action sonde n a survecu au rollback',
      Number((await db('meeting_actions').where('text', 'like', 'Action ' + SONDE + '%').count({ n: '*' }).first()).n) === 0)

    // ── 10. Referentiels : unicite du nom et usages, annules ────────────────
    //
    // Deux regles que la BASE ne porte pas : aucune des cinq tables n a de
    // contrainte d unicite sur `name`, et les occurrences referencent ces
    // entrees PAR LEUR NOM, dans des colonnes texte, sans cle etrangere.
    console.log('\n10. Referentiels : doublons et suppressions protegees — annules')
    try {
      await db.transaction(async (trx) => {
        const repo = registryRepository(trx)
        const NOM_SONDE = 'SONDE ' + Date.now()

        const { entry } = await registries.createEntry({
          repo, cle: 'brands', payload: { name: NOM_SONDE },
        })
        verifier('la marque est creee', !!entry && !!entry.id)
        verifier('active vaut vrai par defaut', entry.active === true)

        // findByName passe par lower() des deux cotes : PostgreSQL est sensible
        // a la casse, SQL Server ne l est pas. C est le seul SQL propre au
        // dialecte de cette tranche.
        try {
          await registries.createEntry({ repo, cle: 'brands', payload: { name: NOM_SONDE.toLowerCase() } })
          verifier('un doublon de casse differente est refuse (409)', false, 'aucune erreur levee')
        } catch (e) {
          verifier('un doublon de casse differente est refuse (409)',
            e instanceof ConflictError && e.status === 409, `${e.name} ${e.status || ''}`)
        }

        verifier('une marque sonde, inutilisee, se supprime',
          !!(await registries.deleteEntry({ repo, cle: 'brands', id: entry.id })).entry)

        throw new Error('__ROLLBACK_VOULU__')
      })
    } catch (e) { if (e.message !== '__ROLLBACK_VOULU__') throw e }

    verifier('aucune marque sonde n a survecu au rollback',
      Number((await db('brands').where('name', 'like', 'SONDE %').count({ n: '*' }).first()).n) === 0)

    // Le controle d usage, sur un departement reellement utilise.
    const deptUtilise = await db('tickets')
      .whereNotNull('department')
      .groupBy('department').select('department')
      .count({ n: '*' }).orderBy('n', 'desc').first()

    if (!deptUtilise) {
      console.log('  (aucun departement utilise — bloc saute)')
    } else {
      const ligne = await db('departments').whereRaw('lower(??) = lower(?)', ['name', deptUtilise.department]).first('id', 'name')
      if (!ligne) {
        console.log(`  (« ${deptUtilise.department} » n est pas dans le referentiel — bloc saute)`)
      } else {
        console.log(`   temoin : « ${ligne.name} », ${deptUtilise.n} occurrence(s)`)
        try {
          await db.transaction(async (trx) => {
            const repo = registryRepository(trx)
            try {
              await registries.deleteEntry({ repo, cle: 'departments', id: ligne.id })
              verifier('supprimer un departement utilise est refuse (409)', false, 'LA SUPPRESSION EST PASSEE')
            } catch (e) {
              verifier('supprimer un departement utilise est refuse (409)',
                e instanceof ConflictError && e.status === 409, e.message.slice(0, 80))
            }
            verifier('le departement est toujours la',
              !!(await trx('departments').where({ id: ligne.id }).first('id')))
            throw new Error('__ROLLBACK_VOULU__')
          })
        } catch (e) { if (e.message !== '__ROLLBACK_VOULU__') throw e }

        verifier('et toujours la hors transaction',
          !!(await db('departments').where({ id: ligne.id }).first('id')))
      }
    }

    // ── 11. Revenus : la fonction plpgsql, portee en JavaScript ─────────────
    //
    // save_revenue_year ne survivra pas au passage a SQL Server. Ce bloc
    // verifie que le portage se comporte comme elle contre la VRAIE base :
    // remplacement integral de l annee, montants <= 0 non stockes, et surtout
    // NULLIF(btrim(plant), '') — sans quoi l index unique, qui porte sur
    // COALESCE(plant, ''), se heurte a lui-meme.
    console.log('\n11. Revenus : remplacement d une annee — annule')
    const FY_SONDE = 2099
    try {
      await db.transaction(async (trx) => {
        const repo = revenueRepository(trx)

        verifier('l annee sonde est vide au depart', (await repo.countYear(FY_SONDE)) === 0)

        // L index unique porte sur COALESCE(plant, '') : NULL et '' sont la
        // MEME cle. On le prouve dans un point de reprise, pour que la
        // violation n emporte pas la transaction englobante.
        try {
          await trx.transaction(async (sp) => {
            await revenueRepository(sp).insertMany([
              { fiscal_year: FY_SONDE, fiscal_month: 1, plant: null, revenue: 1, updated_at: new Date().toISOString() },
              { fiscal_year: FY_SONDE, fiscal_month: 1, plant: '', revenue: 2, updated_at: new Date().toISOString() },
            ])
          })
          verifier('NULL et la chaine vide se heurtent a l index unique', false, 'AUCUNE erreur levee')
        } catch (e) {
          verifier('NULL et la chaine vide se heurtent a l index unique',
            /unique|duplicate/i.test(e.message), e.message.slice(0, 60))
        }
        verifier('le point de reprise a protege la transaction englobante',
          (await repo.countYear(FY_SONDE)) === 0)

        // Le service, lui, normalise avant d ecrire.
        const r1 = await revenueService.saveYear({
          repo, fiscalYear: FY_SONDE,
          entries: [
            { fiscal_month: 1, plant: '  ', revenue: 1000 },
            { fiscal_month: 2, plant: 'SONDE-USINE', revenue: 2000.555 },
            { fiscal_month: 3, revenue: 0 },
          ],
        })
        verifier('les montants > 0 sont ecrits', r1.inserted === 2, `${r1.inserted} ligne(s)`)
        verifier('le montant nul est ignore, pas stocke a zero', r1.ignored === 1)
        verifier('rien n a ete supprime : l annee etait vide', r1.deleted === 0)

        const lues = await repo.findAll({ fiscalYear: FY_SONDE })
        const nonVentile = lues.find(l => l.fiscal_month === 1)
        verifier('la chaine vide est devenue NULL en base', nonVentile.plant === null,
          JSON.stringify(nonVentile.plant))
        const ventile = lues.find(l => l.fiscal_month === 2)
        verifier('le montant est arrondi au cent', Number(ventile.revenue) === 2000.56,
          String(ventile.revenue))

        // Enregistrer a nouveau REMPLACE l annee.
        const r2 = await revenueService.saveYear({
          repo, fiscalYear: FY_SONDE,
          entries: [{ fiscal_month: 7, plant: 'SONDE-USINE', revenue: 500 }],
        })
        verifier('le second enregistrement supprime les deux lignes precedentes', r2.deleted === 2)
        verifier('et n en laisse qu une', (await repo.countYear(FY_SONDE)) === 1)

        // Le garde-fou : une liste vide sur une annee remplie.
        try {
          await revenueService.saveYear({ repo, fiscalYear: FY_SONDE, entries: [] })
          verifier('une liste vide sur une annee remplie est refusee (409)', false, 'aucune erreur levee')
        } catch (e) {
          verifier('une liste vide sur une annee remplie est refusee (409)',
            e instanceof ConflictError && e.status === 409, `${e.name} ${e.status || ''}`)
        }
        verifier('et la ligne est toujours la', (await repo.countYear(FY_SONDE)) === 1)

        const r3 = await revenueService.saveYear({
          repo, fiscalYear: FY_SONDE, entries: [], allowEmpty: true,
        })
        verifier('allowEmpty efface bien l annee', r3.deleted === 1 && (await repo.countYear(FY_SONDE)) === 0)

        throw new Error('__ROLLBACK_VOULU__')
      })
    } catch (e) { if (e.message !== '__ROLLBACK_VOULU__') throw e }

    verifier('aucune ligne sonde n a survecu au rollback',
      Number((await db('monthly_revenue').where({ fiscal_year: FY_SONDE }).count({ n: '*' }).first()).n) === 0)

    // ── 12. Rapports enregistres : visibilite et contraintes ────────────────
    //
    // Le modele d autorisation le plus fin du lot. Ce bloc ne verifie PAS les
    // regles elles-memes — elles sont pures et testees sans base — mais que la
    // base se comporte comme elles le supposent : les contraintes CHECK, et le
    // filtre de lecture « les miens + les partages ».
    console.log('\n12. Rapports enregistres : visibilite et contraintes — annules')
    const deuxComptes = await db('user_profiles').whereNot('active', false).limit(2).pluck('id')
    if (deuxComptes.length < 2) {
      console.log('  (moins de deux comptes actifs — bloc saute)')
    } else {
      const [moi, autre] = deuxComptes
      try {
        await db.transaction(async (trx) => {
          const repo = reportRepository(trx)
          const auteur = { id: moi, role: 'manager' }

          const { report } = await reportService.createReport({
            repo, user: auteur,
            payload: { name: SONDE, config: { filters: {}, columns: [] } },
          })
          verifier('le rapport est cree', !!report && !!report.id)
          verifier('la visibilite par defaut est private', report.visibility === 'private')
          verifier('le proprietaire vient de la session', report.owner_id === moi)
          verifier('config revient en objet, pas en texte',
            report.config && typeof report.config === 'object' && !Array.isArray(report.config),
            typeof report.config)

          const miens = await repo.findReadableBy(moi)
          verifier('le rapport prive apparait pour son auteur',
            miens.some(r => r.id === report.id))
          const siens = await repo.findReadableBy(autre)
          verifier('mais PAS pour quelqu un d autre',
            !siens.some(r => r.id === report.id))

          await reportService.updateReport({
            repo, id: report.id, user: auteur, patch: { visibility: 'shared' },
          })
          const siens2 = await repo.findReadableBy(autre)
          verifier('une fois partage, il apparait pour tout le monde',
            siens2.some(r => r.id === report.id))

          verifier('update sur un identifiant absent renvoie null',
            (await repo.update(UUID_ABSENT, { name: 'x' })) === null)
          verifier('remove sur un identifiant absent renvoie null',
            (await repo.remove(UUID_ABSENT)) === null)

          // Les contraintes CHECK, dans des points de reprise : on verifie que
          // la base refuse bien ce que le service refuse avant elle.
          const essayer = async (nom, ligne) => {
            try {
              await trx.transaction(async (sp) => {
                await sp('saved_reports').insert({ ...ligne, owner_id: moi })
              })
              verifier(nom, false, 'AUCUNE erreur levee')
            } catch (e) {
              verifier(nom, /violates check constraint|constraint/i.test(e.message), e.message.slice(0, 55))
            }
          }
          await essayer('la base refuse une visibilite hors private/shared',
            { name: SONDE, visibility: 'public', config: {} })
          await essayer('la base refuse un nom fait d espaces',
            { name: '   ', visibility: 'private', config: {} })
          // Pour atteindre la contrainte, il faut envoyer du TEXTE JSON : un
          // tableau JS, lui, n y arrive jamais (voir juste apres).
          await essayer('la base refuse une config qui n est pas un objet',
            { name: SONDE, visibility: 'private', config: JSON.stringify([]) })

          // Et voici pourquoi le service refuse les tableaux LUI-MEME, au lieu
          // de s en remettre a la contrainte. LES DEUX MOTEURS ECHOUENT
          // DIFFEREMMENT, et c est tout l interet de le verifier sur chacun :
          //
          //   - pg convertit un tableau JS en syntaxe de tableau PostgreSQL,
          //     « {} », que jsonb relit comme un OBJET vide. La contrainte
          //     passe donc, et la configuration est SILENCIEUSEMENT remplacee
          //     par {} — le pire des deux.
          //   - tedious refuse le parametre : « Validation failed for
          //     parameter 'p0'. Invalid string. » Rien n est ecrit, mais le
          //     message ne nomme ni la colonne ni la table.
          //
          // Dans les deux cas, se reposer sur la base serait une erreur : d un
          // cote elle accepte en denaturant, de l autre elle n est jamais
          // atteinte.
          try {
            await trx.transaction(async (sp) => {
              const lignes = await sp('saved_reports')
                .insert({ name: SONDE + ' tableau', visibility: 'private', config: [], owner_id: moi })
                .returning('config')
              const stocke = JSON.stringify(lignes[0].config)
              verifier('pg : un tableau JS devient {} sans erreur — d ou le refus cote service',
                stocke === '{}', stocke)
              throw new Error('__SP__')
            })
          } catch (e) {
            if (e.message === '__SP__') { /* pg : la sonde a ete annulee */ }
            else if (mssql && /Invalid string|Validation failed/i.test(e.message)) {
              verifier('mssql : le pilote refuse un tableau JS, rien n est ecrit', true,
                e.message.split(' - ').pop().slice(0, 48))
            } else throw e
          }

          const supprime = await reportService.deleteReport({ repo, id: report.id })
          verifier('le rapport se supprime', supprime.report.id === report.id)

          throw new Error('__ROLLBACK_VOULU__')
        })
      } catch (e) { if (e.message !== '__ROLLBACK_VOULU__') throw e }

      verifier('aucun rapport sonde n a survecu au rollback',
        Number((await db('saved_reports').where({ name: SONDE }).count({ n: '*' }).first()).n) === 0)
    }

    // ── 13. Tableau de bord : la jointure rend-elle ce que la boucle rend ? ─
    //
    // Bloc entierement EN LECTURE : aucune transaction, aucune ecriture, donc
    // rien a annuler. La question posee est la seule qui compte pour cette
    // tranche — remplacer une dizaine d alleres-retours pagines par deux
    // requetes ne vaut que si le resultat est IDENTIQUE.
    console.log('\n13. Tableau de bord : la jointure contre la boucle du client')
    const anneePleine = await db('tickets_with_cost')
      .whereNotNull('fiscal_year')
      .groupBy('fiscal_year').select('fiscal_year')
      .count({ n: '*' }).orderBy('n', 'desc').first()

    if (!anneePleine) {
      console.log('  (aucune occurrence datee — bloc saute)')
    } else {
      const FY = Number(anneePleine.fiscal_year)
      const attendu = Number(anneePleine.n)
      console.log(`   annee temoin : FY${FY}, ${attendu} occurrences`)

      const repo = dashboardRepository(db)
      const occurrences = await repo.findOccurrences(FY)
      verifier('toutes les occurrences de l annee reviennent, sans pagination',
        occurrences.length === attendu, `${occurrences.length} / ${attendu}`)
      verifier('le plafond de 1000 lignes de PostgREST ne s applique pas ici',
        occurrences.length > 1000 || attendu <= 1000,
        attendu > 1000 ? `${occurrences.length} > 1000` : `l annee n en a que ${attendu}`)

      verifier('la vue porte bien le cout calcule',
        occurrences.length === 0 || 'cost_approx' in occurrences[0],
        Object.keys(occurrences[0] || {}).length + ' colonnes')

      const dates = occurrences.map(o => String(o.issue_reception_date || ''))
      verifier('le tri est celui du client : date de reception decroissante',
        dates.every((d, i) => i === 0 || dates[i - 1] >= d))

      // LA comparaison : les memes lignes que la boucle par lots de 150.
      const lignes = await repo.findLines(FY)
      const ids = occurrences.map(o => o.id)
      const parLots = []
      for (let i = 0; i < ids.length; i += 150) {
        parLots.push(...await db('occurrence_lines').whereIn('occurrence_id', ids.slice(i, i + 150)).pluck('id'))
      }
      const ensembleJointure = new Set(lignes.map(l => l.id))
      const ensembleLots = new Set(parLots)
      verifier('la jointure rend EXACTEMENT les lignes de la boucle par lots',
        ensembleJointure.size === ensembleLots.size &&
        [...ensembleLots].every(id => ensembleJointure.has(id)),
        `jointure ${ensembleJointure.size}, boucle ${ensembleLots.size}`)
      console.log(`   ${lignes.length} lignes, en 2 requetes au lieu de ${Math.ceil(ids.length / 150) + Math.ceil(attendu / 1000)}`)

      const idsOccurrences = new Set(ids)
      verifier('aucune ligne orpheline : chacune appartient a une occurrence rendue',
        lignes.every(l => idsOccurrences.has(l.occurrence_id)))

      verifier('les colonnes des lignes sont celles dont metrics.js a besoin',
        lignes.length === 0 || ['id', 'occurrence_id', 'sort_order', 'quality_issue', 'cost_approx',
          'supplier_credit', 'department', 'plant', 'categories']
          .every(c => c in lignes[0]),
        Object.keys(lignes[0] || {}).join(', '))

      const parOccurrence = lignes.filter(l => l.occurrence_id === lignes[0]?.occurrence_id)
      verifier('les lignes d une occurrence arrivent dans l ordre d affichage',
        parOccurrence.every((l, i) => i === 0 || Number(parOccurrence[i - 1].sort_order) <= Number(l.sort_order)))
    }

    // ── 14. Jeu de donnees des rapports : rien ne manque ────────────────────
    //
    // Bloc EN LECTURE, dans une transaction en lecture repetable — c est
    // justement ce que la route fait, et il faut verifier que le pilote
    // l accepte : si knex refusait le niveau d isolation, la route echouerait
    // au premier appel et nulle part ailleurs.
    console.log('\n14. Jeu de donnees des rapports : rien ne manque')
    const compterDirect = async (table, filtre = null) => {
      let q = db(table)
      if (filtre) q = filtre(q)
      return Number((await q.count({ n: '*' }).first()).n)
    }
    const attendus = {
      tickets: await compterDirect('tickets_with_cost'),
      lignes: await compterDirect('occurrence_lines'),
      profils: await compterDirect('user_profiles'),
      liens: await compterDirect('meeting_tickets'),
    }
    console.log(`   base : ${attendus.tickets} occurrences, ${attendus.lignes} lignes, ${attendus.liens} liens de reunion`)

    const t0 = Date.now()
    const jeu = await db.transaction(
      (trx) => datasetService.loadReportDataset({ repo: datasetRepository(trx) }),
      { isolationLevel: 'repeatable read' })
    const msJeu = Date.now() - t0

    verifier('la transaction en lecture repetable est acceptee par le pilote', !!jeu,
      `${msJeu} ms`)
    verifier('toutes les occurrences sont la', jeu.counts.tickets === attendus.tickets,
      `${jeu.counts.tickets} / ${attendus.tickets}`)
    verifier('toutes les lignes sont la', jeu.counts.lines === attendus.lignes,
      `${jeu.counts.lines} / ${attendus.lignes}`)
    verifier('tous les profils sont la', jeu.counts.profiles === attendus.profils,
      `${jeu.counts.profiles} / ${attendus.profils}`)
    verifier('la jointure des reunions ne perd aucun lien',
      jeu.counts.meetingLinks === attendus.liens,
      `${jeu.counts.meetingLinks} / ${attendus.liens}`)

    // Le plafond de 1000 lignes de PostgREST, qui obligeait le client a
    // paginer, n existe pas ici.
    verifier('plus de 1000 occurrences en une seule lecture', jeu.counts.tickets > 1000,
      String(jeu.counts.tickets))

    const coutsAttendus = (await db('ticket_history')
      .whereIn('field', ['line:cost_furniture', 'line:cost_freight', 'line:cost_install',
        'line:cost_approx', 'line:supplier_credit'])
      .whereNotNull('ticket_id')
      .distinct('ticket_id')).length
    verifier('le distinct des couts edites est fait en SQL, pas en memoire',
      jeu.counts.costEdited === coutsAttendus,
      `${jeu.counts.costEdited} / ${coutsAttendus}`)

    // plants.active peut etre NULL : le client filtre sur active !== false,
    // donc NULL compte comme actif. Un whereNot('active', false) laisserait
    // ces lignes de cote en SQL.
    for (const table of ['departments', 'categories', 'plants']) {
      const attendu = await compterDirect(table, q =>
        q.where(function () { this.where('active', true).orWhereNull('active') }))
      verifier(`referentiel ${table} : les actifs, NULL compris`,
        jeu.referentials[table].length === attendu,
        `${jeu.referentials[table].length} / ${attendu}`)
    }

    const idsOcc = new Set(jeu.tickets.map(t => t.id))
    verifier('aucune ligne orpheline dans le jeu',
      jeu.lines.every(l => idsOcc.has(l.occurrence_id)))
    verifier('les colonnes des occurrences sont celles du moteur de rapports',
      ['id', 'occurrence_no', 'sc_number', 'status', 'fiscal_year', 'project_name', 'brand']
        .every(c => c in (jeu.tickets[0] || {})),
      Object.keys(jeu.tickets[0] || {}).length + ' colonnes')
    verifier('loadedAt est horodate', typeof jeu.loadedAt === 'string' && jeu.loadedAt.length > 10)

    // ── 15. Comptes : supprimer ou desactiver ───────────────────────────────
    //
    // Portage de admin_remove_user (plpgsql). Ce qui se verifie ici ne peut pas
    // l etre sans base : que PostgreSQL leve bien 23503 quand le compte est
    // reference, et que le POINT DE REPRISE laisse la transaction utilisable —
    // sans lui, la desactivation de repli echouerait a son tour.
    console.log('\n15. Comptes : supprimer ou desactiver — annule')

    // Qui est reference quelque part ? Cinq cles etrangeres, sans ON DELETE.
    const referenceIds = new Set()
    for (const [table, colonne] of [
      ['tickets', 'created_by'], ['tickets', 'assigned_to'],
      ['ticket_history', 'changed_by'], ['ticket_photos', 'uploaded_by'],
      ['meetings', 'created_by'],
    ]) {
      // `.distinct(col).pluck(col)` met la colonne DEUX FOIS dans le SELECT
      // (« select distinct [created_by], [created_by] »). PostgreSQL garde la
      // derniere et rend une chaine ; SQL Server rend les colonnes homonymes
      // en TABLEAU, donc chaque identifiant arrivait comme ['x','x'] et plus
      // aucun ne correspondait a un profil. Le compte etait absurde — « 26
      // comptes, dont 27 references » — sans qu aucune requete n echoue.
      for (const ligne of await db(table).whereNotNull(colonne).distinct(colonne)) {
        referenceIds.add(ligne[colonne])
      }
    }
    const tousProfils = await db('user_profiles').pluck('id')
    const libres = tousProfils.filter(id => !referenceIds.has(id))
    const desactivesAvant = Number((await db('user_profiles').where({ active: false }).count({ n: '*' }).first()).n)
    console.log(`   ${tousProfils.length} comptes, dont ${referenceIds.size} references ailleurs et ${libres.length} libres`)

    try {
      await db.transaction(async (trx) => {
        const repo = userRepository(trx)

        const tous = await repo.findAll()
        verifier('tous les comptes sont rendus', tous.length === tousProfils.length,
          `${tous.length} / ${tousProfils.length}`)
        verifier('le nom de l usine accompagne le profil',
          tous.some(u => u.plant_name != null) || tous.every(u => u.plant_id == null))
        const sansUsine = tous.filter(u => u.plant_id == null).length
        const sansUsineAttendu = Number((await trx('user_profiles').whereNull('plant_id').count({ n: '*' }).first()).n)
        verifier('la jointure EXTERNE garde les comptes sans usine',
          sansUsine === sansUsineAttendu, `${sansUsine} / ${sansUsineAttendu}`)

        verifier('update sur un identifiant absent renvoie null',
          (await repo.update(UUID_ABSENT, { language: 'en' })) === null)
        verifier('tryDeleteProfile sur un identifiant absent renvoie null',
          (await repo.tryDeleteProfile(UUID_ABSENT)) === null)

        // LE cas : un compte qui a laisse des traces.
        const [referenceeId] = [...referenceIds]
        if (!referenceeId) {
          console.log('  (aucun compte reference — cas saute)')
        } else {
          const r = await repo.tryDeleteProfile(referenceeId)
          verifier('un compte reference ailleurs n est PAS supprime',
            r && r.outcome === 'referenced', JSON.stringify(r))
          // Si le point de reprise n avait pas fait son office, la transaction
          // serait avortee et cette lecture leverait.
          verifier('le point de reprise laisse la transaction utilisable',
            !!(await trx('user_profiles').where({ id: referenceeId }).first('id')))
          const desactive = await repo.update(referenceeId, { active: false, updated_at: new Date().toISOString() })
          verifier('la desactivation de repli aboutit', desactive && desactive.active === false)
        }

        if (libres.length === 0) {
          console.log('  (aucun compte sans trace — suppression reelle non verifiee)')
        } else {
          const r = await repo.tryDeleteProfile(libres[0])
          verifier('un compte sans trace est reellement supprime',
            r && r.outcome === 'deleted', JSON.stringify(r && r.outcome))
          verifier('et il a bien disparu de la table',
            !(await trx('user_profiles').where({ id: libres[0] }).first('id')))
        }

        throw new Error('__ROLLBACK_VOULU__')
      })
    } catch (e) { if (e.message !== '__ROLLBACK_VOULU__') throw e }

    verifier('tous les comptes sont revenus apres le rollback',
      Number((await db('user_profiles').count({ n: '*' }).first()).n) === tousProfils.length)
    const desactivesApres = Number((await db('user_profiles').where({ active: false }).count({ n: '*' }).first()).n)
    verifier('aucun compte n est reste desactive par la sonde',
      desactivesApres === desactivesAvant, `${desactivesApres} / ${desactivesAvant}`)

    // ── 16. Photos : la base, puis le partage de fichiers ───────────────────
    console.log('\n16. Photos : metadonnees et stockage')

    const occAvecPhotos = await db('ticket_photos')
      .whereNotNull('ticket_id')
      .groupBy('ticket_id').select('ticket_id')
      .count({ n: '*' }).orderBy('n', 'desc').first()

    if (!occAvecPhotos) {
      console.log('  (aucune photo en base — bloc saute)')
    } else {
      const attendu = Number(occAvecPhotos.n)
      try {
        await db.transaction(async (trx) => {
          const repo = photoRepository(trx)

          const toutes = await repo.findByOccurrence(occAvecPhotos.ticket_id)
          verifier('les photos de l occurrence sont rendues', toutes.length === attendu,
            `${toutes.length} / ${attendu}`)

          const entete = await repo.findByOccurrence(occAvecPhotos.ticket_id, { lineId: null })
          const enteteAttendu = Number((await trx('ticket_photos')
            .where({ ticket_id: occAvecPhotos.ticket_id }).whereNull('line_id')
            .count({ n: '*' }).first()).n)
          verifier('line_id a null distingue les photos de l en-tete',
            entete.length === enteteAttendu, `${entete.length} / ${enteteAttendu}`)

          verifier('findById sur un identifiant absent renvoie null',
            (await repo.findById(UUID_ABSENT)) === null)
          verifier('remove sur un identifiant absent renvoie null',
            (await repo.remove(UUID_ABSENT)) === null)

          const une = toutes[0]
          const supprimee = await repo.remove(une.id)
          verifier('la suppression rend la ligne, avec son chemin',
            supprimee && supprimee.id === une.id && 'path' in supprimee)

          throw new Error('__ROLLBACK_VOULU__')
        })
      } catch (e) { if (e.message !== '__ROLLBACK_VOULU__') throw e }

      verifier('les photos sont revenues apres le rollback',
        Number((await db('ticket_photos').where({ ticket_id: occAvecPhotos.ticket_id })
          .count({ n: '*' }).first()).n) === attendu)
    }

    // ── Le partage de fichiers ──────────────────────────────────────────────
    //
    // Le chemin du partage n est PAS dans ce depot, qui est public : il arrive
    // par PHOTO_STORAGE_ROOT. Sans lui, le bloc se saute.
    if (!process.env.PHOTO_STORAGE_ROOT) {
      console.log('  (PHOTO_STORAGE_ROOT absent — stockage non verifie)')
    } else {
      const st = photoStorage.fileStorage()
      const sonde = `tickets/__sonde__/${Date.now()}.jpg`
      const contenu = Buffer.from('sonde de verification ' + new Date().toISOString())

      try {
        await st.write(sonde, contenu)
        verifier('ecriture sur le partage', await st.exists(sonde))
        verifier('la taille relue correspond', (await st.size(sonde)) === contenu.length)
        verifier('effacement', (await st.remove(sonde)) === true)
        verifier('le fichier a bien disparu', (await st.exists(sonde)) === false)
        verifier('effacer un fichier deja absent n est pas une erreur',
          (await st.remove(sonde)) === false)
      } catch (e) {
        verifier('acces au partage de fichiers', false, String(e.message).slice(0, 70))
      }

      // Le confinement, contre la VRAIE arborescence : on ne doit pas pouvoir
      // sortir du sous-dossier d environnement, ni atteindre celui d a cote.
      for (const evasion of ['../prod/x.jpg', '../../x.jpg', '/etc/passwd', '..\\qa\\x.jpg']) {
        let refuse = false
        try { st.resoudre(evasion) } catch { refuse = true }
        verifier(`chemin « ${evasion} » refuse`, refuse)
      }
    }

    console.log(`\n${echecs === 0 ? 'TOUT PASSE' : echecs + ' ECHEC(S)'}`)
  } finally {
    await db.destroy()
    process.exitCode = echecs ? 1 : 0
  }
}

main().catch((e) => {
  console.error('ERREUR :', String(e.message).replace(/:\/\/[^@]*@/, '://*****@'))
  process.exitCode = 1
})
