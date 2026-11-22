# Image de la couche API.
#
# Elle ne sert jamais de fichier statique : nginx s'en charge et relaie /api
# vers ce conteneur, qui ne publie donc aucun port sur l'hôte. Les ports que le
# TI a donnés à cette application (15105-15109) restent libres, un seul sert.
#
# `server/.env` est SUIVI PAR GIT et contient des secrets. Il n'est
# volontairement pas copié ici — voir .dockerignore. La configuration arrive
# par l'environnement du conteneur ; `dotenv` ne trouve simplement pas de
# fichier, et les variables d'environnement font foi.

FROM node:22-alpine

WORKDIR /app

# Les dépendances d'abord : cette couche ne change que si le verrou change.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# Le code ensuite. `src` seulement : ni `.env`, ni les scripts de vérification,
# qui parlent à la base de production et n'ont rien à faire dans une image.
COPY src ./src

ENV NODE_ENV=production \
    PORT=3001

EXPOSE 3001

# `/health` ne touche pas la base : il dit que le processus répond, pas que
# tout va bien. C'est ce qu'on veut d'une sonde de conteneur — redémarrer
# l'application parce que la base est lente n'aiderait personne.
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD wget -q --spider http://127.0.0.1:3001/health || exit 1

# L'image node fournit déjà cet utilisateur. Le processus n'a aucune raison
# d'être root : il lit la base et écrit des photos sur un volume.
USER node

CMD ["node", "src/app.js"]
