# Production image of the SPA: Vite builds the bundle, nginx serves it.
# The Supabase URL and anon key are inlined by Vite at build time
# (import.meta.env), so they arrive as build args from the server's .env
# (see docker-compose.yml and .env.example). Changing them needs a rebuild.

FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
ARG VITE_SUPABASE_URL
ARG VITE_SUPABASE_ANON_KEY
RUN test -n "$VITE_SUPABASE_URL" && test -n "$VITE_SUPABASE_ANON_KEY" \
 || { echo "VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY are missing: put them in .env (see .env.example)" >&2; exit 1; }

# The front switch, both EMPTY by default — nothing goes through the API layer
# unless someone says so. See docs/migration-azure/05-bascule-du-front.md.
#
#   VITE_API_URL    empty = same origin, which is what the container does:
#                   nginx proxies /api beside the SPA. A value here would
#                   hard-code a host into the bundle, which is exactly what
#                   makes the current Railway url a trap.
#   VITE_API_AREAS  the screens that switch (e.g. `registries`, or `all`).
#
# `.env` files are excluded by .dockerignore, so these build args are the only
# thing that decides — no local file can leak into the image.
ARG VITE_API_URL=
ARG VITE_API_AREAS=
RUN echo "build: VITE_API_URL='${VITE_API_URL}' VITE_API_AREAS='${VITE_API_AREAS}'"
RUN npm run build

FROM nginx:stable-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
HEALTHCHECK --interval=30s --timeout=3s --retries=3 \
  CMD wget -q --spider http://127.0.0.1/healthz || exit 1
