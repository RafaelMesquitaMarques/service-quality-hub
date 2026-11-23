// Le seul endroit de la couche occurrence qui parle SQL.
//
// Volontairement mince : tout ce qui est décision est dans service.js, qui ne
// connaît pas la base et se teste sans elle. Quand le moteur changera, c'est
// ici — et seulement ici — qu'il faudra regarder.
//
// Le dépôt est construit AUTOUR d'une transaction. L'appelant ouvre la
// transaction, passe `trx` ici, et la lecture, l'écriture et le journal
// partagent la même unité de travail.
//
//     await knex.transaction(async (trx) => {
//       const repo = occurrenceRepository(trx)
//       return updateOccurrence({ repo, id, patch, user })
//     })

// Règle du projet (voir CLAUDE.md) : les LECTURES d'affichage passent par la
// vue `tickets_with_cost`, qui porte le coût calculé ; les ÉCRITURES vont sur
// la table `tickets`. L'instantané pris avant une modification lit la TABLE :
// il sert à calculer la piste d'audit, donc il lui faut les valeurs réelles
// des colonnes, pas les colonnes dérivées de la vue.
const TABLE = 'tickets'
const VIEW = 'tickets_with_cost'
const HISTORY = 'ticket_history'
const LINES = 'occurrence_lines'
const PHOTOS = 'ticket_photos'

// Marge sous le plafond de 2 100 paramètres par instruction de SQL Server.
// PostgreSQL en accepte davantage, mais écrire pour le plus strict des deux
// évite un défaut qui n'apparaîtrait qu'après le changement de moteur.
const PARAMETRES_MAX = 2000

/**
 * Les colonnes d'`occurrence_lines` qu'une lecture a le droit de demander.
 *
 * Une liste écrite, et pas « tout ce que la table porte » : la colonne
 * demandée entre dans un SELECT, elle ne peut pas venir telle quelle de la
 * requête. Et pas `select('*')` non plus : la liste des occurrences charge
 * les lignes de plus de mille occurrences, où chaque colonne se paie.
 *
 * `verify:routes` la compare au catalogue de la base. Une colonne ajoutée à
 * la table sans être ajoutée ici serait illisible — autant que le contrôle le
 * dise, plutôt qu'un écran se vide.
 */
const COLONNES_LIGNES_LISIBLES = Object.freeze([
  'id', 'occurrence_id', 'line_item', 'foliot_id', 'quality_issue', 'plant',
  'affected_qty', 'cost_approx', 'cost_final', 'categories', 'sort_order',
  'created_at', 'updated_at', 'department', 'description', 'root_cause',
  'total_qty', 'completion_type', 'corrective_action', 'ref_so',
  'cost_furniture', 'cost_freight', 'cost_install', 'supplier_credit',
])
function occurrenceRepository(trx) {
  return {
    /**
     * Instantané avant modification, sur la table.
     * `forUpdate` verrouille la ligne jusqu'à la fin de la transaction : sans
     * lui, deux modifications simultanées calculent leur historique sur le même
     * état initial et la seconde écrase la première sans que rien ne le dise.
     * Knex traduit le verrou selon le dialecte.
     */
    async findById(id) {
      const row = await trx(TABLE).where({ id }).forUpdate().first()
      return row || null
    },

    /** Lecture d'affichage, avec le coût calculé. Hors transaction d'écriture. */
    async findForDisplay(id) {
      const row = await trx(VIEW).where({ id }).first()
      return row || null
    },

    /**
     * Renvoie la ligne modifiée, ou null si l'écriture n'a touché aucune ligne.
     * Ce null est significatif : le service en fait un 404. Une écriture qui ne
     * touche rien ne doit jamais ressembler à un succès.
     */
    async update(id, patch) {
      const rows = await trx(TABLE).where({ id }).update(patch).returning('*')
      return rows && rows.length ? rows[0] : null
    },

    /** Journal en ajout seul. Aucune mise à jour, aucune suppression. */
    async insertHistory(rows) {
      if (!rows || rows.length === 0) return 0
      await trx(HISTORY).insert(rows)
      return rows.length
    },

    /** Création de l'en-tête. Renvoie la ligne créée, avec ses valeurs par défaut. */
    async insertOccurrence(row) {
      const rows = await trx(TABLE).insert(row).returning('*')
      return rows && rows.length ? rows[0] : null
    },

    /**
     * Création de PLUSIEURS occurrences, découpée par nombre de PARAMÈTRES.
     *
     * SQL Server plafonne à 2 100 paramètres par instruction, et un INSERT
     * multi-lignes en consomme un par colonne et par ligne. L'import Excel
     * écrit une vingtaine de colonnes : cent lignes d'un coup, et la requête
     * est refusée — sur SQL Server seulement, ce qui en ferait un défaut
     * invisible jusqu'au changement de moteur. Le script de chargement a déjà
     * payé ce prix (45 lignes par lot).
     *
     * Le découpage est INTERNE et reste dans la transaction de l'appelant :
     * les morceaux ne sont pas des lots séparés, ils tombent ensemble.
     */
    async insertOccurrences(rows) {
      if (!rows || rows.length === 0) return []

      const colonnes = new Set()
      for (const r of rows) for (const c of Object.keys(r)) colonnes.add(c)
      const parLot = Math.max(1, Math.floor(PARAMETRES_MAX / Math.max(colonnes.size, 1)))

      const creees = []
      for (let i = 0; i < rows.length; i += parLot) {
        creees.push(...await trx(TABLE).insert(rows.slice(i, i + parLot)).returning('*'))
      }
      return creees
    },

    /** Création des lignes en un seul INSERT, pour ne pas multiplier les allers-retours. */
    async insertLines(rows) {
      if (!rows || rows.length === 0) return []
      return trx(LINES).insert(rows).returning('*')
    },

    /**
     * Chemins des fichiers rattachés, AVANT suppression.
     * À relever pendant la transaction, à effacer après le commit.
     */
    async findPhotoPaths(occurrenceId) {
      const rows = await trx(PHOTOS).where({ ticket_id: occurrenceId }).select('path')
      return rows.map(r => r.path).filter(Boolean)
    },

    /**
     * Suppression de l'en-tête seulement : la base cascade vers
     * `occurrence_lines`, `ticket_photos`, `ticket_history` et
     * `meeting_tickets`. Renvoie la ligne supprimée, ou null si rien n'a été
     * touché — ce null devient un 404.
     */
    async deleteOccurrence(id) {
      const rows = await trx(TABLE).where({ id }).del().returning('*')
      return rows && rows.length ? rows[0] : null
    },

    // ─── Lignes d'occurrence ─────────────────────────────────────────────────

    /**
     * Lignes d'une occurrence, dans l'ordre d'affichage.
     *
     * Le départage par `id` n'est pas cosmétique : `sort_order` vaut 0 par
     * défaut, donc plusieurs lignes peuvent le partager, et le client se
     * contentait de `.order('sort_order')`. L'ordre devenait alors celui que
     * la base voulait bien rendre — or c'est cet ordre qui désigne la ligne
     * dont l'intitulé devient le titre de l'occurrence. Le titre pouvait donc
     * changer sans que rien n'ait changé.
     */
    async findLines(occurrenceId) {
      return trx(LINES)
        .where({ occurrence_id: occurrenceId })
        .orderBy('sort_order', 'asc')
        .orderBy('id', 'asc')
    },

    /**
     * Les lignes de PLUSIEURS occurrences, pour les écrans qui en affichent
     * une liste. Sans elle, la liste des occurrences ferait une requête par
     * occurrence — mille quatre cents requêtes pour un exercice.
     *
     * Les colonnes sont choisies par l'appelant parce que la largeur se paie à
     * chaque ligne : la liste des occurrences veut tout ce qu'on peut saisir
     * (pour la recherche), le tableau de bord six colonnes. Elles sont
     * validées par la route contre `COLONNES_LIGNES_LISIBLES` avant d'arriver
     * ici — une colonne demandée entre dans un SELECT.
     *
     * Trié comme `findLines` : l'ordre des lignes sous une occurrence est
     * celui que l'écran montre.
     */
    /**
     * La piste d'audit d'une occurrence, la plus récente d'abord, avec le nom
     * de l'auteur.
     *
     * La jointure est à GAUCHE : l'import historique a écrit des entrées sans
     * auteur, et une jointure interne les ferait simplement disparaître du
     * journal — le pire comportement possible pour un journal.
     */
    async findHistory(occurrenceId) {
      return trx(HISTORY)
        .leftJoin('user_profiles', 'user_profiles.id', `${HISTORY}.changed_by`)
        .where(`${HISTORY}.ticket_id`, occurrenceId)
        .orderBy(`${HISTORY}.changed_at`, 'desc')
        .orderBy(`${HISTORY}.id`, 'desc')
        .select(`${HISTORY}.*`, 'user_profiles.full_name as changed_by_full_name')
    },

    async findLinesForOccurrences(occurrenceIds, colonnes) {
      if (!occurrenceIds || occurrenceIds.length === 0) return []
      return trx(LINES)
        .whereIn('occurrence_id', occurrenceIds)
        .orderBy('occurrence_id', 'asc')
        .orderBy('sort_order', 'asc')
        .orderBy('id', 'asc')
        .select(colonnes)
    },

    /** Instantané d'une ligne avant modification, verrou compris (cf. findById). */
    async findLineById(id) {
      const row = await trx(LINES).where({ id }).forUpdate().first()
      return row || null
    },

    async insertLine(row) {
      const rows = await trx(LINES).insert(row).returning('*')
      return rows && rows.length ? rows[0] : null
    },

    /** null si l'écriture n'a touché aucune ligne — le service en fait un 404. */
    async updateLine(id, patch) {
      const rows = await trx(LINES).where({ id }).update(patch).returning('*')
      return rows && rows.length ? rows[0] : null
    },

    /**
     * Détache les photos d'une ligne : leur `line_id` repasse à NULL, elles
     * retombent au niveau de l'occurrence.
     *
     * Sur PostgreSQL, `ticket_photos.line_id` est en `ON DELETE SET NULL` et
     * la base le ferait seule. **Sur SQL Server, non** : `ticket_photos` est
     * atteinte depuis `tickets` directement ET via `occurrence_lines`, et
     * SQL Server refuse les chemins de cascade multiples — la clé y est donc
     * sans action. Le faire ici explicitement donne le même résultat sur les
     * deux moteurs, et le rend lisible plutôt que supposé.
     *
     * @returns le nombre de photos détachées.
     */
    async detachPhotosFromLine(lineId) {
      return Number(await trx(PHOTOS).where({ line_id: lineId }).update({ line_id: null }))
    },

    /**
     * Supprime une ligne. Les photos qui lui étaient rattachées ne sont PAS
     * perdues — le service les détache juste avant. Rien à effacer du
     * stockage, contrairement à la suppression d'une occurrence entière.
     */
    async deleteLine(id) {
      const rows = await trx(LINES).where({ id }).del().returning('*')
      return rows && rows.length ? rows[0] : null
    },
  }
}

module.exports = { occurrenceRepository, TABLE, VIEW, HISTORY, LINES, PHOTOS, COLONNES_LIGNES_LISIBLES }
