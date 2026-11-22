// Le câblage de la plomberie HTTP : adresse du serveur, jeton de session,
// drapeau de bascule.
//
// Tout ce qui se teste vit dans `http.js`, qui ne dépend ni de Vite ni de
// Supabase. Ce fichier-ci n'est que du branchement — il n'a pas de tests, et
// c'est voulu : il n'y a rien à y décider.

import { createHttpClient, parseAreas, areaUsesApi } from './http'
import { supabase } from './supabase'

// Vide = MÊME ORIGINE. C'est ce que fait le conteneur : nginx relaie /api à
// côté de la SPA, et le bundle appelle des chemins relatifs — qui survivent à
// un changement de machine, de nom de domaine et de port. Une adresse écrite
// ici serait figée dans le bundle, et c'est précisément ce qui rend l'URL
// Railway actuelle dangereuse.
const BASE = import.meta.env.VITE_API_URL || ''
const AREAS = parseAreas(import.meta.env.VITE_API_AREAS)

/**
 * Le jeton vient de la session Supabase, qui reste pour l'instant l'autorité
 * d'authentification : `requireAuth` côté serveur vérifie ce même jeton avec
 * `JWT_SECRET`. C'est ce qui permet de basculer les écrans un par un sans
 * toucher à la connexion.
 */
async function jetonDeSession() {
  try {
    const { data } = await supabase.auth.getSession()
    return data?.session?.access_token || null
  } catch {
    return null
  }
}

export const api = createHttpClient({ baseUrl: BASE, getToken: jetonDeSession })

/**
 * Cet écran passe-t-il par la couche API ?
 *
 * `VITE_API_AREAS` SEUL décide, et surtout pas « `VITE_API_URL` est
 * renseignée » : cette variable l'est déjà en production, vers un déploiement
 * Railway qui échoue à chaque commit. S'en servir comme drapeau basculerait la
 * production vers un serveur mort.
 *
 * Et une adresse vide est une configuration LÉGITIME — c'est même la bonne :
 * derrière nginx, l'API est à la même origine que la SPA. Exiger une adresse
 * non vide interdirait donc le déploiement qu'on vise.
 *
 * Absent ou vide : tout reste sur Supabase, et rien ne change pour personne.
 */
export function usesApi(zone) {
  return areaUsesApi(AREAS, zone)
}

/** Pour l'affichage d'un diagnostic, et pour les tests manuels. */
export const apiConfig = { baseUrl: BASE, areas: [...AREAS] }
