// Le câblage de la plomberie HTTP : adresse du serveur, jeton de session,
// drapeau de bascule.
//
// Tout ce qui se teste vit dans `http.js`, qui ne dépend ni de Vite ni de
// Supabase. Ce fichier-ci n'est que du branchement — il n'a pas de tests, et
// c'est voulu : il n'y a rien à y décider.

import { createHttpClient, parseAreas, areaUsesApi } from './http'
import { supabase } from './supabase'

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
 * Deux conditions, et la seconde n'est pas une précaution de trop :
 * `VITE_API_URL` est DÉJÀ renseignée en production — elle pointe vers un
 * déploiement Railway qui échoue à chaque commit. Le drapeau est donc
 * `VITE_API_AREAS`, un opt-in explicite, et l'adresse ne fait que le rendre
 * utilisable.
 *
 * Absent ou vide : tout reste sur Supabase, et rien ne change pour personne.
 */
export function usesApi(zone) {
  return Boolean(BASE) && areaUsesApi(AREAS, zone)
}

/** Pour l'affichage d'un diagnostic, et pour les tests manuels. */
export const apiConfig = { baseUrl: BASE, areas: [...AREAS] }
