// Erreurs de la couche API — une classe par réponse HTTP attendue.
//
// Chacune porte son `status`, que le gestionnaire d'erreurs d'`app.js` lit
// directement. C'est ce qui permet à un service de refuser sans rien savoir
// d'Express : il lève, la route n'a rien à traduire.
//
// Pourquoi un module partagé plutôt qu'une classe par tranche : un
// `instanceof NotFoundError` doit rester vrai d'un module à l'autre. Deux
// classes du même nom dans deux fichiers ne sont pas la même classe, et le
// contrôle passe à côté sans rien dire.

class NotFoundError extends Error {
  constructor(message = 'Ressource introuvable') {
    super(message)
    this.name = 'NotFoundError'
    this.status = 404
  }
}

/** Demande malformée : le service refuse avant d'écrire. */
class ValidationError extends Error {
  constructor(message) {
    super(message)
    this.name = 'ValidationError'
    this.status = 400
  }
}

/**
 * La demande est valide mais se heurte à l'état existant — une contrainte
 * d'unicité, typiquement. 409 plutôt que 500 : ce n'est pas une panne, et le
 * client peut en faire quelque chose.
 */
class ConflictError extends Error {
  constructor(message) {
    super(message)
    this.name = 'ConflictError'
    this.status = 409
  }
}

module.exports = { NotFoundError, ValidationError, ConflictError }
