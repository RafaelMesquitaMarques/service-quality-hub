const jwt = require('jsonwebtoken')
const { getKnex } = require('../db/knex')
const { userRepository } = require('../users/repository')

/**
 * Vérifie le jeton de session et attache le profil à la requête.
 *
 * LE PROFIL VIENT DE LA MÊME BASE QUE TOUT LE RESTE. Il venait de Supabase,
 * par supabase-js et la clé de service, pendant que les écrans écrivaient
 * déjà dans la base cible : changer le rôle d'un compte l'écrivait d'un côté
 * et l'autorisation continuait de lire l'ancien rôle de l'autre. Deux copies
 * de `user_profiles`, celle qui décide n'étant pas celle qu'on modifie — et
 * rien nulle part pour le dire, puisque les deux répondaient correctement.
 *
 * Le JETON, lui, reste émis par Supabase : c'est l'autorité
 * d'authentification jusqu'à la tranche Entra ID. `JWT_SECRET` doit donc être
 * EXACTEMENT le secret dont Supabase signe ses jetons — pas « une clé » :
 * une autre fait répondre 401 à chaque requête, sans que rien d'autre ne soit
 * en cause et sans que le message le laisse deviner.
 *
 * La lecture du profil est injectée pour que ce module — celui dont la panne
 * silencieuse coûte le plus cher — soit couvert sans base de données.
 */
function creerRequireAuth({ lireProfil }) {
  return async function requireAuth(req, res, next) {
    const header = req.headers.authorization
    if (!header || !header.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Missing authorization token' })
    }

    const token = header.split(' ')[1]

    let decoded
    try {
      decoded = jwt.verify(token, process.env.JWT_SECRET)
    } catch {
      return res.status(401).json({ error: 'Invalid or expired token' })
    }

    // Le profil porte le rôle et les dérogations `perm_*` : c'est lui qui
    // décide, pas le jeton. Un jeton valide dont le profil a disparu n'est
    // pas une autorisation.
    let profile
    try {
      profile = await lireProfil(decoded.sub)
    } catch (e) {
      // Une base injoignable n'est pas un refus d'authentification : la
      // distinguer évite de faire chercher un problème de compte là où il y a
      // un problème de connexion.
      return next(e)
    }

    if (!profile) {
      return res.status(401).json({ error: 'User profile not found' })
    }

    // `active` est annulable, et un profil sans valeur était déjà refusé
    // avant ce changement. Comportement inchangé, volontairement : élargir
    // l'accès n'est pas une correction à glisser dans un changement de source.
    if (!profile.active) {
      return res.status(403).json({ error: 'Account is deactivated' })
    }

    // L'identité vient du JETON, le reste du profil. Les deux ne peuvent pas
    // diverger — le profil est lu PAR cet id — mais l'ordre d'un spread n'est
    // pas une garantie, et ce champ sert à décider qui possède quoi.
    req.user = { ...profile, id: decoded.sub }
    next()
  }
}

const requireAuth = creerRequireAuth({
  // `getKnex()` à chaque requête, pas au chargement : rien ne se connecte au
  // simple `require` de ce module.
  lireProfil: (id) => userRepository(getKnex()).findForAuth(id),
})

// Role-based access control factory
function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Not authenticated' })
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({
        error: `Access denied. Required role: ${roles.join(' or ')}`
      })
    }
    next()
  }
}

module.exports = { requireAuth, creerRequireAuth, requireRole }
