// Le jeu de données du module Rapports — tout l'historique, en une fois.
//
// Comme le tableau de bord, ce module ne CALCULE rien : les filtres, les
// agrégations, les exports xlsx et csv vivent dans
// `client/src/pages/Reports/engine/`, couvert par `npm run test:reports`. Il
// livre la matière, rien d'autre.
//
// Deux choses le distinguent de la version navigateur, et toutes deux portent
// sur la CONFIANCE qu'on peut avoir dans le jeu rendu.
//
// 1. UN SEUL INSTANT. Le client lit les occurrences, puis les lignes, puis
//    l'historique — à des moments différents. Une occurrence créée entre deux
//    de ces lectures peut arriver avec des lignes et sans en-tête, ou
//    l'inverse. Ici tout est lu dans une transaction en lecture répétable :
//    les six lectures voient la même base.
//
// 2. PLUS RIEN À TRONQUER. Le client pagine par 1000 et compare ce qu'il a
//    reçu au nombre attendu, parce qu'une insertion pendant la lecture décale
//    les pages — une ligne peut revenir deux fois, ou manquer. Il déduplique
//    et refuse d'afficher un export court (`REPORT_INCOMPLETE`). Sans
//    pagination, ces deux précautions n'ont plus d'objet : la garantie devient
//    structurelle au lieu d'être vérifiée après coup.

/**
 * @param repo le dépôt, lié à la transaction ouverte par l'appelant
 * @param now  horloge injectable, pour que les tests soient déterministes
 * @returns le jeu complet, dans la forme attendue par le moteur de rapports
 */
async function loadReportDataset({ repo, now = () => new Date().toISOString() }) {
  // En parallèle : six lectures indépendantes, dans la même transaction donc
  // le même instantané.
  const [occurrences, lines, profiles, meetingLinks, costEditedIds, referentiels] =
    await Promise.all([
      repo.findOccurrences(),
      repo.findLines(),
      repo.findProfiles(),
      repo.findMeetingLinks(),
      repo.findCostEditedIds(),
      repo.findReferentials(),
    ])

  return {
    // `tickets` et non `occurrences` : c'est le nom que le moteur de rapports
    // attend. Le renommer ici obligerait à toucher le moteur, qui est testé —
    // et le vocabulaire de la base est de toute façon resté « ticket ».
    tickets: occurrences,
    lines,
    profiles,
    meetingLinks,
    costEditedIds,
    referentials: {
      departments: referentiels.departments || [],
      categories: referentiels.categories || [],
      plants: referentiels.plants || [],
    },
    loadedAt: now(),
    // Annoncés plutôt que laissés à compter, comme pour le tableau de bord.
    counts: {
      tickets: occurrences.length,
      lines: lines.length,
      profiles: profiles.length,
      meetingLinks: meetingLinks.length,
      costEdited: costEditedIds.length,
    },
  }
}

module.exports = { loadReportDataset }
