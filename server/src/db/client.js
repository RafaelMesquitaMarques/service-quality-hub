// Le client Supabase des ANCIENNES routes (`/api/auth`, `/api/tickets`,
// `/api/legacy/meetings`, `/api/import`, `/api/admin`, les photos d'origine).
// Le navigateur ne les appelle plus : il passe par la couche API.
//
// IL EST PARESSEUX, ET C'EST LE POINT. Construit au `require`, il exigeait
// `SUPABASE_URL` et `SUPABASE_SERVICE_KEY` pour que l'application DÉMARRE —
// alors qu'aucune requête ne s'en sert. Deux secrets à déposer sur chaque VM
// pour du code mort, et un démarrage refusé si on les oubliait.
//
// Construit à la première utilisation, l'exigence suit l'usage : tant que
// personne n'appelle ces routes, les variables ne servent à rien et peuvent
// rester absentes. Le jour où quelqu'un les appelle, le message dit ce qui
// manque au lieu d'échouer au chargement, loin de la cause.
//
// Elles disparaîtront avec ces routes. Ce fichier est donc un sursis, pas une
// fondation.

const { createClient } = require('@supabase/supabase-js')

let client = null

function clientSupabase() {
  if (client) return client

  const url = process.env.SUPABASE_URL
  const cle = process.env.SUPABASE_SERVICE_KEY
  if (!url || !cle) {
    throw new Error(
      'SUPABASE_URL et SUPABASE_SERVICE_KEY sont nécessaires à cette route ' +
      '(une ancienne route, que le navigateur n\'appelle plus).',
    )
  }

  client = createClient(url, cle, {
    auth: { autoRefreshToken: false, persistSession: false },
  })
  return client
}

// Un mandataire pour que les appelants restent inchangés : ils écrivent
// toujours `supabase.from(...)`, et rien ne se construit avant cet accès.
module.exports = new Proxy({}, {
  get(_, propriete) {
    const reel = clientSupabase()
    const valeur = reel[propriete]
    return typeof valeur === 'function' ? valeur.bind(reel) : valeur
  },
})
