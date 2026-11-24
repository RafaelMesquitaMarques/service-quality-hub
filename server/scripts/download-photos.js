// Récupère les fichiers du seau Supabase vers un dossier — typiquement le
// partage interne, directement.
//
//     DATABASE_URL=... SUPABASE_URL=... SUPABASE_SERVICE_KEY=... \
//     node server/scripts/download-photos.js --dest <dossier>
//
//     --limit N   ne traite que les N premières lignes (essai)
//     --force     retélécharge même si le fichier est déjà là
//
// ─── Pourquoi la liste vient de la BASE, pas du seau ─────────────────────────
//
// On pourrait énumérer le seau. Mais ce qui compte n'est pas ce qu'il contient,
// c'est ce que les lignes RÉCLAMENT : une ligne dont le fichier manque est un
// problème à connaître, et un fichier que plus aucune ligne ne cite n'a pas à
// être recopié. La base est donc la référence, et l'écart est rapporté.
//
// ─── Pourquoi écrire directement sur la destination ──────────────────────────
//
// Un dossier intermédiaire doublerait l'espace et les entrées-sorties pour
// rien. Le script est REPRENABLE à la place : un fichier déjà présent et non
// vide est sauté, donc relancer après une coupure reprend où ça s'est arrêté.
// C'est aussi ce qui permet de le lancer une première fois avec `--limit` pour
// vérifier que la destination est la bonne.
//
// Il ne touche JAMAIS à la base : il ne fait que lire `ticket_photos.path`.
// La réécriture des URL est le travail de `photos:migrate`, et elle vient
// APRÈS — une ligne réécrite dont le fichier n'est pas arrivé afficherait une
// vignette cassée.

const fs = require('fs')
const fsp = require('fs/promises')
const path = require('path')

const { getKnex, closeKnex } = require('../src/db/knex')

const SEAU = 'ticket-photos'
const EN_PARALLELE = 5
const EXEMPLES = 8

function lireArguments(argv) {
  const o = { dest: null, limite: 0, force: false }
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--dest') o.dest = argv[++i]
    else if (argv[i] === '--limit') o.limite = Number(argv[++i]) || 0
    else if (argv[i] === '--force') o.force = true
  }
  return o
}

function octets(n) {
  if (n < 1024) return `${n} o`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} Ko`
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} Mo`
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} Go`
}

/**
 * Un chemin de seau est une clé, pas un chemin de système de fichiers : il
 * peut théoriquement contenir « .. ». On vérifie le chemin RÉSOLU, jamais la
 * chaîne — même règle que `src/photos/storage.js`.
 */
function destinationSure(racine, relatif) {
  const complet = path.resolve(racine, relatif)
  const base = path.resolve(racine)
  if (complet !== base && !complet.startsWith(base + path.sep)) {
    throw new Error(`chemin hors du dossier de destination : ${relatif}`)
  }
  return complet
}

async function main() {
  const o = lireArguments(process.argv.slice(2))
  if (!o.dest) {
    console.error('Il faut --dest <dossier> : où écrire les fichiers.')
    process.exit(2)
  }
  const base = (process.env.SUPABASE_URL || '').replace(/\/+$/, '')
  const cle = process.env.SUPABASE_SERVICE_KEY
  if (!base || !cle) {
    console.error('Il faut SUPABASE_URL et SUPABASE_SERVICE_KEY.')
    process.exit(2)
  }

  await fsp.mkdir(o.dest, { recursive: true })
  const db = getKnex()

  try {
    let q = db('ticket_photos').whereNotNull('path').orderBy('created_at', 'asc')
      .select('id', 'path', 'name', 'url')
    if (o.limite) q = q.limit(o.limite)
    const lignes = await q

    console.log(`${lignes.length} ligne(s) a recuperer vers ${o.dest}\n`)

    const bilan = { recuperes: 0, sautes: 0, absents: [], erreurs: [], octets: 0 }

    async function traiter(ligne) {
      const cible = destinationSure(o.dest, ligne.path)

      if (!o.force) {
        try {
          const st = await fsp.stat(cible)
          if (st.size > 0) { bilan.sautes++; return }
        } catch { /* absent : on telecharge */ }
      }

      // Le seau est public, mais la cle de service marche aussi et survivra
      // au jour ou il cessera de l etre.
      const adresse = `${base}/storage/v1/object/${SEAU}/${encodeURI(ligne.path)}`
      let reponse
      try {
        reponse = await fetch(adresse, { headers: { Authorization: `Bearer ${cle}`, apikey: cle } })
      } catch (e) {
        bilan.erreurs.push(`${ligne.path} — ${e.message}`)
        return
      }
      if (reponse.status === 404 || reponse.status === 400) {
        // La ligne existe, le fichier non. Ce n est pas une panne : c est
        // exactement ce qu il faut savoir avant de reecrire son URL.
        bilan.absents.push(ligne.path)
        return
      }
      if (!reponse.ok) {
        bilan.erreurs.push(`${ligne.path} — HTTP ${reponse.status}`)
        return
      }

      const donnees = Buffer.from(await reponse.arrayBuffer())
      await fsp.mkdir(path.dirname(cible), { recursive: true })
      // Ecriture sous un nom temporaire puis renommage : une coupure ne laisse
      // pas un fichier a moitie ecrit que la reprise sauterait comme « deja la ».
      const temporaire = cible + '.partiel'
      await fsp.writeFile(temporaire, donnees)
      await fsp.rename(temporaire, cible)
      bilan.recuperes++
      bilan.octets += donnees.length
    }

    for (let i = 0; i < lignes.length; i += EN_PARALLELE) {
      await Promise.all(lignes.slice(i, i + EN_PARALLELE).map(traiter))
      const fait = Math.min(i + EN_PARALLELE, lignes.length)
      process.stdout.write(`\r  ${fait}/${lignes.length}  —  ${bilan.recuperes} recupere(s), ` +
        `${bilan.sautes} deja la, ${bilan.absents.length} absent(s)   `)
    }
    process.stdout.write('\n')

    console.log(`\n── Rapport ──`)
    console.log(`  recuperes      : ${bilan.recuperes}  (${octets(bilan.octets)})`)
    console.log(`  deja presents  : ${bilan.sautes}`)
    console.log(`  ABSENTS du seau: ${bilan.absents.length}`)
    for (const p of bilan.absents.slice(0, EXEMPLES)) console.log(`      ${p}`)
    if (bilan.absents.length > EXEMPLES) console.log(`      … et ${bilan.absents.length - EXEMPLES} autre(s)`)
    console.log(`  erreurs        : ${bilan.erreurs.length}`)
    for (const e of bilan.erreurs.slice(0, EXEMPLES)) console.log(`      ${e}`)
    if (bilan.erreurs.length > EXEMPLES) console.log(`      … et ${bilan.erreurs.length - EXEMPLES} autre(s)`)

    console.log(`\nLes lignes dont le fichier est ABSENT ne doivent pas voir leur URL`)
    console.log(`reecrite : elles gardent celle du seau, qui fonctionne encore.`)
    console.log(`C est deja ce que fait \`photos:migrate\`.`)

    process.exitCode = bilan.erreurs.length ? 1 : 0
  } finally {
    await closeKnex()
  }
}

main().catch((e) => {
  console.error('\nERREUR :', String(e.message).replace(/:\/\/[^@]*@/, '://*****@'))
  process.exitCode = 1
})
