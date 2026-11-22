// Les revenus mensuels — deuxième écran branché sur la couche API.
//
// Même page que les référentiels (Référentiels › Revenus), même population,
// et un seul verbe qui compte : `PUT /api/revenue/:annee` REMPLACE l'année
// entière. La grille ne se modifie pas case par case, elle s'enregistre d'un
// bloc — c'est ce que dit l'adresse.
//
// C'est la seule tranche où les deux chemins n'exécutent pas le même code
// côté serveur : Supabase appelle `save_revenue_year`, écrite en plpgsql ;
// la couche API exécute le service JS qui l'a portée (la fonction ne survit
// pas au passage à SQL Server). D'où le soin pris ici à ce que les DEUX
// chemins reçoivent exactement les mêmes lignes — la normalisation est faite
// une fois, avant de choisir.
//
// Trois règles communes aux deux chemins :
//   - un montant ≤ 0 n'est pas écrit : c'est ainsi qu'on efface une case ;
//   - une usine vide devient NULL (l'ancien « non ventilé ») ;
//   - l'année vient de l'appel, jamais des lignes.
//
// Une seule différence visible quand le drapeau est levé : vider une année qui
// contient des montants exige `allowEmpty`. L'écran demande confirmation et le
// passe — voir `RevenueManager` dans `pages/Referentials/index.jsx`.

import { supabase } from './supabase'
import { api, usesApi } from './apiClient'

const ZONE = 'revenue'

/**
 * Les lignes telles que les deux chemins les veulent.
 * Faite ici, et pas deux fois : si les chemins ne filtraient pas pareil, une
 * grille « vide » d'un côté serait non vide de l'autre, et `allowEmpty` ne se
 * déclencherait pas au même moment.
 */
function preparerLignes(entries) {
  return (entries || [])
    .filter(e => Number(e.revenue) > 0)
    .map(e => ({
      fiscal_month: e.fiscal_month,
      plant: e.plant || null,
      revenue: Number(e.revenue),
    }))
}

export const revenueApi = {
  // Toutes les lignes. plant NULL = montant « non ventilé » (anciennes saisies
  // globales, d'avant la ventilation par usine).
  // Une erreur de lecture est levée (et non convertie en liste vide) : le
  // tableau de bord afficherait sinon « pas de revenu » et un SC % absent, sans
  // pouvoir distinguer une panne d'un revenu non saisi. Les deux chemins lèvent.
  all: async () => {
    if (usesApi(ZONE)) {
      const reponse = await api.get('/api/revenue')
      return reponse?.entries || []
    }
    const { data, error } = await supabase
      .from('monthly_revenue')
      .select('fiscal_year, fiscal_month, plant, revenue')
      .order('fiscal_year').order('fiscal_month').order('plant')
    if (error) throw error
    return data || []
  },

  /**
   * Remplace toutes les lignes d'une année fiscale.
   * @param {number} fiscalYear
   * @param {Array}  entries   [{ fiscal_month, plant|null, revenue }]
   * @param {{allowEmpty?: boolean}} options  effacer une année non vide
   */
  saveYear: async (fiscalYear, entries, { allowEmpty = false } = {}) => {
    const rows = preparerLignes(entries)

    if (usesApi(ZONE)) {
      await api.put(`/api/revenue/${fiscalYear}`, { entries: rows, allowEmpty })
      return true
    }

    // Chemin Supabase : une transaction via `save_revenue_year`
    // (migration 2026-10-26). L'ancien « DELETE puis INSERT » en deux requêtes
    // effaçait l'année entière si l'insertion échouait. Repli sur ce chemin
    // tant que la migration n'est pas appliquée (fonction absente → PGRST202).
    const { error: rpcError } = await supabase.rpc('save_revenue_year', {
      p_fiscal_year: fiscalYear, p_rows: rows,
    })
    if (!rpcError) return true
    if (rpcError.code !== 'PGRST202') throw rpcError

    const { error: delError } = await supabase
      .from('monthly_revenue')
      .delete()
      .eq('fiscal_year', fiscalYear)
    if (delError) throw delError
    if (rows.length === 0) return true
    const now = new Date().toISOString()
    const { error } = await supabase.from('monthly_revenue')
      .insert(rows.map(r => ({ ...r, fiscal_year: fiscalYear, updated_at: now })))
    if (error) throw error
    return true
  },
}

export default revenueApi
