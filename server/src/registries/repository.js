// Le seul endroit de la tranche « référentiels » qui parle SQL.
//
// Il reçoit le nom de la table en paramètre, ce qui est inhabituel et mérite
// d'être dit : les cinq registres ont exactement la même forme, et écrire cinq
// dépôts identiques n'aurait rien apporté. Le nom ne vient JAMAIS de la
// requête — il est pris dans `REGISTRES`, une table figée du code, et la route
// est montée une fois par clé. Rien d'extérieur ne choisit une table ici.

function registryRepository(trx) {
  return {
    /** Par nom, pour que les listes déroulantes soient dans l'ordre affiché. */
    async findAll(table, { actifsSeulement = false } = {}) {
      let q = trx(table)
      if (actifsSeulement) q = q.where({ active: true })
      // Départage par identifiant : `name` n'est pas unique (c'est précisément
      // ce que le service vérifie), donc l'ordre serait sinon indéterminé.
      return q.orderBy('name', 'asc').orderBy('id', 'asc')
    },

    async findById(table, id) {
      const row = await trx(table).where({ id }).first()
      return row || null
    },

    /**
     * Recherche par nom, insensible à la casse.
     *
     * `lower()` des deux côtés plutôt que de s'en remettre à la collation :
     * PostgreSQL est sensible à la casse, SQL Server (la cible) ne l'est pas.
     * Sans ce `lower()` explicite, la règle « pas deux fois le même nom »
     * changerait de sens au changement de moteur.
     */
    async findByName(table, nom, { sauf = null } = {}) {
      let q = trx(table).whereRaw('lower(??) = lower(?)', ['name', nom])
      if (sauf) q = q.whereNot({ id: sauf })
      const row = await q.first()
      return row || null
    },

    async insert(table, row) {
      const rows = await trx(table).insert(row).returning('*')
      return rows && rows.length ? rows[0] : null
    },

    /** null si l'écriture n'a touché aucune ligne — le service en fait un 404. */
    async update(table, id, patch) {
      const rows = await trx(table).where({ id }).update(patch).returning('*')
      return rows && rows.length ? rows[0] : null
    },

    async remove(table, id) {
      const rows = await trx(table).where({ id }).del().returning('*')
      return rows && rows.length ? rows[0] : null
    },

    /**
     * Combien de lignes de `table` portent encore cette valeur ?
     *
     * Sert à refuser une suppression qui laisserait des orphelins. Les
     * référentiels sont référencés par leur NOM dans des colonnes texte, donc
     * aucune contrainte de base ne protège : c'est ce compte, ou rien.
     */
    async countUsage(table, colonne, valeur) {
      const row = await trx(table).where({ [colonne]: valeur }).count({ n: '*' }).first()
      return Number(row.n)
    },
  }
}

module.exports = { registryRepository }
