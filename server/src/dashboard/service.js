// Le chargement du tableau de bord.
//
// Ce module ne CALCULE rien. Tous les chiffres du tableau de bord viennent de
// `client/src/pages/Dashboard/metrics.js`, un module pur couvert par
// `npm run test:dashboard` : événement = ligne, coût = somme des lignes dès
// qu'une est chiffrée, département et usine dérivés de la ligne avec repli sur
// l'en-tête, périmètre limité aux statuts « réunion qualité » et « complété ».
//
// Le porter ici serait la pire des idées. Ces règles ont été établies pour que
// les chiffres de l'application se comparent à l'historique Excel importé ;
// elles ont coûté un audit de 34 contrôles sur données réelles. Les réécrire
// côté serveur créerait une seconde définition, et deux définitions d'une même
// règle finissent par diverger — silencieusement, puisque les deux produisent
// des nombres plausibles.
//
// Ce que cette tranche apporte est donc entièrement ailleurs : livrer les
// MÊMES données en une requête au lieu d'une dizaine, sans la fragilité de la
// pagination côté client.

const { validerAnneeFiscale } = require('../fiscal')

/**
 * Les occurrences d'une année fiscale et les lignes qui s'y rattachent.
 *
 * Une seule année par appel, volontairement : l'écran en charge deux (l'année
 * affichée et la précédente, pour la comparaison à date) et les garde dans deux
 * entrées de cache distinctes. Les réunir ici ferait recharger les deux dès que
 * l'une change.
 *
 * @returns { fiscalYear, occurrences, lines, counts }
 */
async function loadDashboardYear({ repo, fiscalYear }) {
  const annee = validerAnneeFiscale(fiscalYear)

  // En parallèle : les deux lectures sont indépendantes, et aucune n'écrit.
  const [occurrences, lines] = await Promise.all([
    repo.findOccurrences(annee),
    repo.findLines(annee),
  ])

  return {
    fiscalYear: annee,
    occurrences,
    lines,
    // Annoncés plutôt que laissés à compter : un jeu tronqué doit se voir. Ici
    // rien ne peut tronquer — il n'y a pas de pagination — mais le dire rend la
    // promesse vérifiable par l'appelant, et c'est la leçon du module Rapports,
    // qui refuse d'afficher un export incomplet sans le signaler.
    counts: { occurrences: occurrences.length, lines: lines.length },
  }
}

module.exports = { loadDashboardYear }
