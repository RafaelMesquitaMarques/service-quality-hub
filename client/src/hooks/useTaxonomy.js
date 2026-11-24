import { useQuery } from '@tanstack/react-query'
import { registriesApi } from '../services/registriesApi'
import { CATEGORIES, DEPARTMENTS } from '../constants/taxonomy'

// Listes département / catégorie gérées dans Référentiels, avec repli sur les
// constantes de taxonomy.js si la table est vide ou inaccessible — même schéma
// que brandOptions dans TicketModal.
//
// PASSE PAR L'ADAPTATEUR, et c'est une correction : ce crochet lisait les
// tables en direct, donc l'écran de détail appelait encore Supabase pour ses
// listes déroulantes alors que la zone `registries` était basculée depuis deux
// jours. Rien ne le signalait — les deux chemins rendent la même chose, et
// seul le trafic du navigateur l'a montré.
function useNames(queryKey, table, fallback) {
  const { data } = useQuery({
    queryKey: [queryKey],
    queryFn: () => registriesApi.list(table, { activeOnly: true }),
  })
  return data?.length ? data.map(r => r.name) : fallback
}

export function useDepartments() {
  return useNames('departments', 'departments', DEPARTMENTS)
}

export function useCategories() {
  return useNames('categories', 'categories', CATEGORIES)
}
