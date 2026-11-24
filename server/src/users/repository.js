// Le seul endroit de la tranche « utilisateurs » qui parle SQL.

const TABLE = 'user_profiles'
const USINES = 'plants'

// Tout ce que porte un profil. `user_profiles` ne contient aucun secret — le
// mot de passe vit dans le schéma d'authentification — mais il contient des
// données personnelles : le courriel, le nom. Qui voit quoi se décide dans le
// service, pas ici.
const COLONNES = [
  'id', 'full_name', 'email', 'role', 'language', 'active', 'department',
  'plant_id', 'avatar_url', 'invited_at', 'must_change_password',
  'created_at', 'updated_at',
  'perm_create_occurrence', 'perm_edit_occurrence', 'perm_delete_occurrence',
  'perm_view_dashboard', 'perm_admin', 'perm_manage_plants', 'perm_import_excel',
  'perm_create_mobile', 'perm_meetings', 'can_create_occurrence',
]

/**
 * Une violation de clé étrangère, quel que soit le moteur.
 *
 * Pure et exportée pour être éprouvée sans base : c'est une correspondance de
 * codes, et une correspondance de codes se teste par une table de cas, pas en
 * provoquant la panne.
 */
function estViolationDeCleEtrangere(e) {
  if (!e) return false
  return e.code === '23503'        // PostgreSQL
    || e.number === 547            // SQL Server
}

function userRepository(trx) {
  return {
    /**
     * Tous les profils, avec le nom de leur usine.
     *
     * Jointure EXTERNE : `plant_id` est facultatif, et une jointure interne
     * ferait disparaître de la liste tous les comptes sans usine — y compris,
     * potentiellement, le seul administrateur.
     */
    async findAll() {
      return trx(TABLE)
        .leftJoin(USINES, `${USINES}.id`, `${TABLE}.plant_id`)
        .orderBy(`${TABLE}.full_name`, 'asc')
        .orderBy(`${TABLE}.id`, 'asc')
        .select([...COLONNES.map(c => `${TABLE}.${c}`), `${USINES}.name as plant_name`])
    },

    /**
     * Le profil tel que l'authentification en a besoin : les colonnes, et
     * RIEN d'autre — pas de jointure sur l'usine, parce que celle-ci est lue
     * à CHAQUE requête et que `plant_name` n'a jamais servi à décider d'un
     * droit.
     *
     * Elle existe à part de `findForRead` pour cette raison seule : l'une
     * sert un écran, l'autre sert toutes les requêtes.
     */
    async findForAuth(id) {
      const row = await trx(TABLE).where({ id }).first(COLONNES)
      return row || null
    },

    async findForRead(id) {
      const row = await trx(TABLE)
        .leftJoin(USINES, `${USINES}.id`, `${TABLE}.plant_id`)
        .where(`${TABLE}.id`, id)
        .first([...COLONNES.map(c => `${TABLE}.${c}`), `${USINES}.name as plant_name`])
      return row || null
    },

    /** Instantané avant modification, verrou compris. */
    async findById(id) {
      const row = await trx(TABLE).where({ id }).forUpdate().first()
      return row || null
    },

    /** null si l'écriture n'a touché aucune ligne — le service en fait un 404. */
    async update(id, patch) {
      const rows = await trx(TABLE).where({ id }).update(patch).returning(COLONNES)
      return rows && rows.length ? rows[0] : null
    },

    /**
     * Tente de supprimer le profil.
     *
     * Portage de la moitié SQL de `admin_remove_user` (fonction plpgsql de la
     * migration 2026-07-24, qui ne survivra pas au changement de moteur).
     *
     * Cinq clés étrangères pointent vers `user_profiles` SANS clause
     * `ON DELETE` — `tickets.created_by`, `tickets.assigned_to`,
     * `ticket_history.changed_by`, `ticket_photos.uploaded_by`,
     * `meetings.created_by`. Quiconque a créé une occurrence, écrit une ligne
     * d'historique ou déposé une photo est donc indéracinable, et c'est voulu :
     * l'effacer emporterait la trace de ce qu'il a fait. Seul
     * `saved_reports.owner_id` est en `ON DELETE SET NULL`.
     *
     * La tentative se fait dans un POINT DE REPRISE : une violation de
     * contrainte avorte la transaction en cours chez PostgreSQL, et sans lui
     * la désactivation de repli échouerait à son tour.
     *
     * Les deux moteurs ne nomment pas la même chose. PostgreSQL met `23503`
     * dans `code` ; SQL Server met `EREQUEST` dans `code` et `547` dans
     * `number`. Regarder le seul `code` laissait donc la violation s'échapper
     * sur le moteur cible : au lieu de désactiver le compte, la suppression
     * remontait une erreur SQL brute à l'écran. Vérifié contre un vrai serveur
     * (`npm run verify:repository` avec `DB_CLIENT=mssql`), pas déduit.
     *
     * @returns { outcome: 'deleted', row } | { outcome: 'referenced' } | null
     */
    async tryDeleteProfile(id) {
      try {
        const rows = await trx.transaction((sp) =>
          sp(TABLE).where({ id }).del().returning(['id', 'full_name']))
        return rows && rows.length ? { outcome: 'deleted', row: rows[0] } : null
      } catch (e) {
        if (estViolationDeCleEtrangere(e)) return { outcome: 'referenced' }
        throw e
      }
    },
  }
}

module.exports = { userRepository, estViolationDeCleEtrangere, TABLE, COLONNES }
