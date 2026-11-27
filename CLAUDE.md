# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
# Install all dependencies (root + client + server)
npm run install:all

# Start both dev servers (client :5173, server :3001)
npm run dev

# Start individually
npm run dev:client
npm run dev:server

# Build frontend for production
npm run build

# Tests of the Reports module engine (filters, aggregations, xlsx/csv export, permissions, i18n)
npm run test:reports

# Tests of the browser's HTTP plumbing towards the API layer (url building,
# session token, multipart, error mapping, the VITE_API_AREAS flag). Pure:
# fetch is injected, no browser and no server needed.
npm run test:http

# Tests of the Dashboard calculations (event = line, cost rule, YoY to date, SC%, fiscal calendar)
npm run test:dashboard

# Tests of the media predicates: is a `ticket_photos` row an image, a video or
# an attachment? The sorting used to read the URL's EXTENSION, which an API url
# does not have — every photo would have become a generic attachment.
npm run test:media

# Tests of the API layer being built in server/src (authorization model, Express
# guards, audit-trail diff, Knex config). Pure logic, no database needed.
npm run test:api

# Tests of the schema converter's pure functions: the thirteen default forms
# that actually exist in production, and the rule that a NOT NULL column whose
# default cannot be transposed STOPS the script.
npm run test:schema

# Converts the PostgreSQL schema to SQL Server, from the CATALOGUE of the live
# database. Anything it cannot translate faithfully is REPORTED, never dropped
# in silence — and what would make the result UNUSABLE now stops the script
# before it writes anything (see "Defaults", below).
npm run schema:sqlserver -- --out schema.sql
npm run schema:sqlserver -- --apply   # MSSQL_HOST / USER / PASSWORD / DATABASE

# Checks the converted schema behaves as believed: nvarchar round-trips a
# character outside CP1252, the fiscal columns compute themselves, NULL and the
# empty string collide on the revenue key. Writes inside a rolled-back
# transaction.
npm run views:sqlserver -- --apply    # the two views, then column-by-column compare
npm run load:sqlserver -- --truncate  # the data, in FK order, 45 rows per batch
npm run load:sqlserver -- --export <dir>  # the source written to files
npm run load:sqlserver -- --from <dir> --truncate   # loaded from those files
npm run verify:schema-sqlserver

# Verifies the one module that cannot be covered without a database: the
# occurrence repository. Everything it writes happens inside a transaction that
# is rolled back on purpose, so it is safe against the live database.
DATABASE_URL="postgresql://..." npm run verify:repository

# End-to-end HTTP check of the occurrence routes: starts the app in-process on
# an ephemeral port and drives it with real tokens for each role. Read-only —
# the write requests it sends are the ones that must be refused.
DATABASE_URL="postgresql://..." npm run verify:routes

# Production container (Vite build served by nginx) on http://localhost:8080
# needs a root .env (template: .env.example; gitignored)
docker compose up --build -d

# Same stack PLUS the Express API layer, which nginx proxies at /api. Behind a
# compose profile, so the line above is unchanged and still needs no .env at
# all. This one REQUIRES DATABASE_URL (plus DB_CLIENT=mssql for SQL Server).
# NOT JWT_SECRET: tokens are verified against the project's PUBLIC keys.
docker compose --profile api up --build -d

# The photo share is mounted BY THE CONTAINER, in CIFS, through
# docker-compose.override.yml — which Compose merges automatically when it is
# present, so no deployment command changes. Template:
# docker-compose.override.yml.example. The real file stays on the VM, like the
# .env: this repository is public, and neither the file server's name, nor the
# share path, nor the service account belong in it.
```

No linting is configured; `test:reports`, `test:dashboard`, `test:media`, `test:http`, `test:api` and `test:schema` are the automated test suites (Node ≥ 22, no dependency) — 603 checks.

## Architecture

This is a full-stack quality defect tracking app for Foliot Furniture. The `client/` is a React/Vite SPA; `server/` is an Express API (currently mostly unused — see below).

### Key architectural detail: the frontend talks directly to Supabase

All API calls in `client/src/services/api.js` use the Supabase JS client directly — they do **not** go through the Express server. The Express backend (`server/`) exists for operations that require a service key (e.g., admin user management, Excel import) but the frontend bypasses it for almost everything. When adding features, use `supabase` client calls in `api.js`, not `fetch`/`axios` to the Express server.

### Frontend (`client/src/`)

- **Routing**: `main.jsx` — two separate route trees: desktop (`/` via `Layout`) and mobile (`/mobile/*` via `MobileLayout`)
- **State**: Zustand — `authStore.js` (session + user profile), `themeStore.js` (dark mode)
- **Data fetching**: TanStack Query wraps calls to `api.js`
- **Permissions**: `usePermissions.js` — derives capabilities from `user.role` with optional per-user overrides via `perm_*` boolean fields on `user_profiles`
- **i18n**: react-i18next, translations in `i18n/fr.json` and `i18n/en.json`
- **Icons**: Tabler Icons loaded via CDN (`ti ti-*` CSS classes)

### Database (Supabase/PostgreSQL)

Core tables: `tickets`, `user_profiles`, `meetings`, `ticket_photos`, `ticket_history`, `plants`.

**Important**: ticket reads use the `tickets_with_cost` **view**, not the raw `tickets` table. Writes go to `tickets`.

### Fiscal calendar

Foliot's fiscal year starts in December. December = fiscal month 1 of the **next** calendar year. The helpers `getFiscalYear()` and `getFiscalMonth()` live in `utils/fiscal.js` (re-exported by `api.js`). `CURRENT_FISCAL_YEAR` / `currentFiscalYear()` are computed from today's date — never hardcode a year. `tickets.fiscal_year` / `fiscal_month` / `date_yyyy_mm` are derived from `issue_reception_date` (recomputed by `ticketApi.update` and by the DB trigger of migration 2026-10-26).

### Dashboard calculations

All dashboard numbers come from the pure module `client/src/pages/Dashboard/metrics.js` (tested by `test:dashboard`); `index.jsx` only loads and renders. Rules: scope = statuses `quality_meeting` + `completed`; **1 event = 1 occurrence line** (an occurrence without lines counts 1, an untitled line 0) so app data compares with the imported Excel history; cost = Σ line `cost_approx` as soon as one line is costed, else the header cost; department/plant/category from the line with header fallback; client = `project_name || ship_to`; YoY for the current FY compares with the previous FY cut at the same date.

### Roles & permissions

Five roles: `admin > manager > cpm > service_desk > viewer`. The `usePermissions` hook in `client/src/hooks/usePermissions.js` resolves each capability, first checking a `perm_*` field on the user profile (explicit override), then falling back to a role-based default. Always gate UI and mutations through this hook.

### API layer (in progress, Nov 2026)

The frontend talks straight to Supabase today, which means **authorization lives
in the database** as 44 RLS policies. Migrating off Supabase therefore requires
building the API layer that does not exist yet. What is already there, all pure
logic with no database dependency (`npm run test:api`):

- `server/src/auth/policy.js` — the authorization matrix, role × resource ×
  action, default-deny. The reference for who may do what.
- `server/src/middleware/authorize.js` — `requireCan` for role-only rules,
  `requireCanOn` for rules that need the row loaded. Using the wrong one throws
  **at route definition**, so the server fails to boot rather than misbehave.
- `server/src/occurrences/history.js` — the audit-trail diff, ported from the
  browser so the log stops being written by the audited party.
- `server/src/db/knex.js` — `DB_CLIENT` picks the dialect (`pg` today). It
  also forces `date` columns to come back as **`YYYY-MM-DD` strings**: the
  `pg` driver otherwise returns a `Date` at **local** midnight, which JSON
  serialisation turns into a UTC instant — the date shifts by a day depending
  on the server's timezone. Same trap the browser already paid for in
  `client/src/utils/date.js`. A string is also exactly what PostgREST returns
  today, so the front sees no difference at the switch.
- `server/src/errors.js` — `NotFoundError` (404), `ValidationError` (400),
  `ConflictError` (409), shared so that `instanceof` stays true across slices.
- `server/src/occurrences/service.js` — the transactional update: snapshot,
  write and audit entry in one unit of work. Rejects `created_by` from the
  payload (the authorization rule says "the creator may edit their own", so
  rewriting that field would be self-granting). A write touching no row is a
  404, never a success.
- `server/src/occurrences/service.js` also holds `createOccurrence` (header +
  lines in one transaction; photos stay outside, their failure is non-fatal by
  design) and `deleteOccurrence`. **The database already cascades**:
  `occurrence_lines`, `ticket_photos`, `ticket_history` and `meeting_tickets`
  all carry `ON DELETE CASCADE` towards `tickets`, so deleting the header is
  enough — do not re-implement the cascade by hand. Photo file paths are
  collected before the delete and returned, to be cleared from storage *after*
  the commit.
- `server/src/occurrences/lines.js` — the occurrence **lines**, which carry
  the cost and the classification the dashboard aggregates. `cost_approx` is
  **derived** (three cost parts minus the supplier credit, rounded to the cent)
  and refused from the payload. It is recomputed on the **merged** state, and
  **only when the patch touches a cost field** — recomputing on every write
  would blank the cost of imported lines, whose costs were never itemised into
  parts. Every write carries its audit entry (`line:*`, `line_added`,
  `line_removed`) and the occurrence-title resynchronisation in the same
  transaction. `sort_order` is computed server-side, inside the transaction.
  Routes are nested — `/api/occurrences/:id/lines/:lineId` — so a line that
  belongs to another occurrence answers 404 instead of being edited.
- `server/src/occurrences/repository.js` — the only module that speaks SQL.
  Verified against the real database on 2026-11-19 and extended on 2026-11-22
  (`npm run verify:repository`): `returning` gives `null` on zero rows, a
  rollback really does undo both the write and its history row, `numeric`
  comes back as **text** (so comparisons must be numeric, or re-saving an
  unchanged row fabricates history), and `ticket_photos.line_id` is
  `ON DELETE SET NULL` — deleting a line keeps its photos, which fall back to
  the occurrence, so there is nothing to erase from storage. Not covered:
  `forUpdate` under concurrency.

- `server/src/meetings/` — the quality meetings: the meeting, its agenda
  (`meeting_tickets`) and its follow-up actions. Three separate authorization
  rules: creating or editing a meeting is for **supervisors**, the agenda and
  the actions are for **everyone but the viewer**. A duplicate meeting date
  answers 409 (UNIQUE constraint), and re-adding an occurrence already on the
  agenda is idempotent. `GET /api/meetings/:id` returns the meeting, its
  agenda and its actions in one request, where the screen makes three. Mounted
  at `/api/meetings`; the old service-key module moved to
  `/api/legacy/meetings` — nothing calls it, the browser talks to Supabase.

- `server/src/registries/` — the five reference tables (`plants`, `brands`,
  `departments`, `categories`, `clients`), one module for all five, mounted
  at `/api/<name>`. Everyone reads, **only admins write**. Two rules live here
  because the database does not carry them: **no duplicate name** (no table has
  a UNIQUE constraint on `name`; the check is case-insensitive via `lower()`
  on both sides, since PostgreSQL is case-sensitive and SQL Server is not), and
  **no deleting an entry still in use** — occurrences reference these by
  **name** in text columns, not by foreign key, so a delete silently orphans
  them (the `Client` department alone is used by 449 occurrences and 188
  lines). The answer is 409 with the counts, pointing at the deactivate button;
  `?force=true` overrides.

- `server/src/revenue/` — the monthly revenue grid (month × plant), the
  denominator of the dashboard's SC %. **The only slice that replaced a
  database function**: `save_revenue_year` is plpgsql and uses
  `jsonb_to_recordset`, neither of which survives SQL Server. Saving a year
  **replaces** it (DELETE then INSERT, one transaction); amounts ≤ 0 are not
  stored — that is how a cell is cleared; an empty plant becomes NULL, which
  matters because the unique index is on
  `(fiscal_year, fiscal_month, COALESCE(plant, ''))` — NULL and `''` are the
  same key. Two additions over the function: saving an empty list over a
  non-empty year needs an explicit `allowEmpty`, and two amounts for the same
  cell answer 409 instead of failing the whole insert.

- `server/src/reports/` — the saved reports, the finest authorization model
  of the lot and the first slice since occurrences whose rule depends on the
  **row**, so it brings back `requireCanOn`. The RLS `USING` question (which
  rows you may touch) is the route's; the `WITH CHECK` question (what state
  the row may end in) is the service's, because it depends on the value asked
  for. Hence the two cases everyone forgets: a **cpm who owns a shared report**
  may edit it but not leave it shared, and an **admin** may fix someone else's
  shared report but not make it private. `GET /api/reports` is the only route
  with no authorization guard — there is no single row to decide on, the read
  right **is** the SQL filter, with `readableBy` as the net.
  **`config` must be rejected as an array by the service**: the `pg` driver
  turns a JS array into PostgreSQL array syntax `{}`, which `jsonb` reads
  back as an empty **object**, so the CHECK never sees an array and the config
  is silently replaced by `{}`.

- `server/src/dashboard/` — `GET /api/dashboard?fiscal_year=N` returns an
  entire fiscal year's occurrences **and** their lines in one request, where
  the browser pages occurrences by 1000 and then re-fetches lines in batches of
  150 ids — twelve round trips for FY2025, two here. **It computes nothing**:
  every number still comes from `client/src/pages/Dashboard/metrics.js`
  (`npm run test:dashboard`), and the dashboard **scope** stays there too, so
  the route returns the lines of *all* the year's occurrences — `buildUnits`
  already skips out-of-scope ones. No default fiscal year either: the "December
  opens the next year" rule lives client-side. Verified read-only against the
  real database: the join returns exactly the same 1360 lines as the client's
  batched loop, and 1428 occurrences where PostgREST caps at 1000.
- `server/src/fiscal.js` — one definition of what counts as a plausible
  fiscal year, shared by the dashboard and the revenue grid.

- `server/src/dataset/` — `GET /api/reports/dataset`, the whole history in
  one response: six SQL reads where the browser makes about fifteen. No
  pagination on purpose — the reports engine filters and aggregates **in
  memory** over the complete set, so serving part of it would not make a
  faster report, it would make a wrong one. Read inside a **repeatable read**
  transaction so the six reads see the same database; the browser reads
  occurrences, then lines, then history at different moments. Mounted at
  `/api/reports/dataset` **before** `/api/reports` in `app.js`, so the
  more specific mount wins. Watch `plants.active`: it is nullable, and the
  client treats NULL as active, so the SQL must be
  `active = true OR active IS NULL`.
- `server/src/middleware/uuid.js` — every primary key is a `uuid`, and
  PostgreSQL answers a malformed one with `22P02`, which the error handler
  turned into a **500**. The guard makes it a **404** on every router
  (`router.param('id', gardeUuidParam)`, plus `exigerUuids` for params that
  come from a nested router's mount path, where `router.param` does not fire).

- `server/src/users/` — the user profiles, roles and `perm_*` overrides.
  Ports **two** database objects that will not survive the engine change. The
  `user_profiles_guard_privileges` trigger carries the real rule, far narrower
  than `selfOrAdmin` suggests: a non-admin may change only their **language**
  and `must_change_password`, even on their own profile — otherwise "everyone
  edits their own profile" would mean "everyone makes themselves admin". Same
  USING/WITH CHECK split as the saved reports. Two lockout guards: an admin may
  not change their own role (`canChangeRole`) nor deactivate themselves.
  `admin_remove_user` becomes `tryDeleteProfile`: delete if possible,
  **deactivate** if referenced — five foreign keys point at `user_profiles`
  with no `ON DELETE`, so anyone who created an occurrence is undeletable.
  The attempt runs inside a **savepoint**: a constraint violation aborts the
  running transaction in PostgreSQL, so without it the fallback would fail too
  (error `23503` here, `547` on SQL Server). Invitation, password reset and
  avatar upload stay out — they belong to authentication and storage, both
  still undecided; `user_profiles.id` is a foreign key to `auth.users(id)`,
  so a profile cannot exist without an auth account. Reads stay open, but a
  non-admin no longer receives other people's **email** or `perm_*`.

- `server/src/photos/` — the photos and videos, now on the internal file
  share instead of the **public** Supabase bucket: a file only comes out
  through `GET /api/occurrences/:id/photos/:photoId/content`, behind
  authentication. New rows carry a **relative** url, where the 1546 existing
  ones carry an absolute `supabase.co` one — which is exactly what forces a
  rewrite at migration time. No SQL transaction covers a filesystem, so the
  whole module is about **ordering**: on upload the file goes first and is
  erased if the row fails; on delete the row goes first and the file **after
  the commit** — an orphan file only costs space, a row pointing at nothing
  breaks a screen. `storage.js` confines every path under the root by
  checking the **resolved** path, never the input string, separator included;
  a new photo's path is built server-side and only the extension of the
  original filename survives. HEIC conversion and video normalisation stay
  client-side (`normalizeMediaFile`).

  `PUT /api/occurrences/:id/photos/:photoId/content` **replaces** a photo's
  file while the row keeps its id and its line — that is the annotation. It
  writes a **new path**, never over the existing file: overwriting would
  destroy the original before knowing the new one writes in full, and an
  interrupted write would leave the row pointing at a truncated file. The old
  path is *returned*, and the route erases it after the commit. Side effect
  worth knowing: the url is recomputed, so annotating a row that still carries
  an absolute bucket url **moves it onto the share**.

### The front switch (started 2026-11-22)

- `client/src/services/http.js` — **pure** HTTP plumbing: url building,
  session token, error mapping. No Vite, no Supabase, so `npm run test:http`
  covers it with an injected `fetch`. Three traps it handles: a file upload
  carries **no** `Content-Type` (the browser must set the boundary itself),
  empty query params are **omitted** (`?fiscal_year=` would be read as a
  value), and an unreachable server gives a readable message instead of
  "Failed to fetch".
- `client/src/services/apiClient.js` — the wiring (base url, token, flag).
  The token comes from the **Supabase** session, which stays the authentication
  authority. That is what lets screens switch one at a time without touching
  sign-in.

  **How `requireAuth` verifies it changed on 2026-11-24, and nothing short of
  opening a screen would have shown it.** Supabase signs with **ES256** now:
  the token carries a `kid`, the private key stays with them, the public one is
  published. `jwt.verify(token, JWT_SECRET)` — a shared-secret HS256 check —
  cannot read that signature, so the API answered **401 to every real
  request**. All 552 checks were green: `verify:routes` signed its own tokens
  in HS256 with that same secret, so it proved the API accepts what it makes
  itself, never what Supabase makes. The suite now serves its **own JWKS**,
  with a keypair generated for the run, and follows exactly the production
  path; two checks assert the API really went and read it, once.

  HS256 was **removed, not kept alongside**: `server/.env` is tracked in a
  PUBLIC repository, so as long as a shared secret verified a token, anyone
  reading the repo could mint an admin one. The algorithm list comes from the
  **key**, never from the token's header — that header is what the caller
  controls, and algorithm confusion is precisely presenting an HS256 token to
  a verifier expecting a public key. A test proves it is refused.
- `client/src/services/registriesApi.js`, `revenueApi.js`, `meetingsApi.js` —
  one adapter per area; both paths return the same shape, so the screen never
  knows which one it used. **The adapters cannot be unit-tested**: they import
  the Supabase client, which needs `import.meta.env`, so they do not load under
  Node. That is why the part worth testing — url building, token, error
  mapping — lives in `http.js`, and why the adapters stay thin.
- **Three screens switched** (2026-11-22): **Référentiels**, **Revenus** (same
  page) and **Réunions**. Neither page talks to Supabase directly any more.
  With the flag on, deleting a registry entry still in use answers **409**
  instead of succeeding silently — and the screen now shows the server's
  message, where both mutations used to throw it away behind
  `t('common.error')`. `saveNotesMut` on the meetings screen did the same to
  `nothing_saved`, the check written after six months of unsaved notes.
- **Revenus** is the only area whose two paths run different server code
  (plpgsql `save_revenue_year` vs the JS service that ported it), so
  `revenueApi.js` normalises the rows **once**, before choosing — otherwise a
  grid that is "empty" on one side would not be on the other, and the
  `allowEmpty` guard would fire at different moments. Clearing a whole year is
  confirmed in the screen, which then passes `allowEmpty`. Found on the way:
  the plant list — the grid's **columns** — swallowed its read error, and
  saving, which *replaces* the year, then wiped every per-plant amount.
- **The Excel import** (2026-11-23) — `POST /api/occurrences/bulk` takes a
  batch in **one transaction**, where the screen wrote 100 rows at a time and
  a mid-import failure left nobody knowing where to resume. Lines are refused
  there on purpose (the import only creates headers).
  `insertOccurrences` chunks **by parameter count**, not by row count: SQL
  Server caps at 2 100 parameters per statement and a multi-row INSERT spends
  one per column per row, so 100 rows × ~20 columns would have been refused —
  **on SQL Server only**, invisible until the engine change. Found on the way:
  the duplicate check passed every SC number from the file in one `.in()`, so
  a few hundred rows overflowed the url and the check failed silently exactly
  when it mattered; both paths now batch, and the list takes an `sc_numbers`
  filter capped at 200.
- **Users** (2026-11-22) — ports the `user_profiles_guard_privileges` trigger
  (a non-admin may change only their **language**, even on their own profile)
  and `admin_remove_user` (delete if possible, **deactivate** if referenced;
  both paths return `'deleted'` or `'deactivated'`). Invitation, password
  reset and avatar stay on Supabase — authentication and storage, both still
  open. **`ForbiddenError` now takes an optional `code`**, passed through by
  the error handler on 4xx only, so the browser stops looking for fragments of
  a French sentence in the message (which does not translate): only
  `cannot_delete_self` and `cannot_change_own_role` carry one, and a check
  asserts that an ordinary refusal carries none.
- **Occurrences and lines** (2026-11-22) — the core, and the only area that
  **writes** business data. It also moves the **audit trail**: the server
  writes it in the same transaction as the change, so `ticketApi.update` must
  **not** call `logTicketHistory` on the API path — that would be a second
  entry for one change, and the log written by the audited party. Two fields
  stop being sent: `cost_approx` (derived from the three cost parts minus the
  supplier credit) and `sort_order` (computed inside the transaction, so two
  simultaneous adds cannot claim the same rank); the fiscal fields neither, as
  the database computes them. Creating an occurrence sends the header **and**
  its lines in one request, where three screens each wrote two inserts by
  hand. Deleting goes the other way round from the browser on purpose: records
  first, files after the commit — an orphan file costs space, a row pointing
  at nothing breaks a screen. Two addresses had to be added, both **declared
  before `/:id`** (the `/meetings/links` trap, twice more):
  `GET /api/occurrences/lines` (lines of *several* occurrences, columns chosen
  by the caller and validated against the table's own) and
  `GET /api/occurrences/:id/history`. **Photos are their own zone** (2026-11-24): the four
  screens that used to write straight into the PUBLIC bucket now go through
  `photosApi`, the 1 562 files are on the share, and only the url rewrite is
  left — it must run **from the VM** and **only against SQL Server**, never
  against Supabase, which production still reads.
- **Tableau de bord** and **jeu de données** (2026-11-22) stay **inside
  `api.js`** instead of getting their own adapter: they build on `ticketApi`
  and `fetchOccurrenceLines`, which live there, so moving them out would only
  create an import cycle. One request replaces about twelve (1 428 occurrences
  + 1 360 lines in 286 ms) and about fifteen (2 574 + 2 828 in 467 ms). The
  dashboard **scope** and the fiscal-year rule stay client-side on purpose —
  putting them in the route would be a second definition to keep in step.
  `verify:routes` reads the column lists **out of `api.js` itself**
  (`REPORT_TICKET_COLS`, `REPORT_LINE_COLS`, `LINE_AGG_COLS`) and checks the
  server returns every one of them: a missing column answers 200 just like a
  present one, and the reports engine would render it blank without a word.
- **Réunions** is the first screen where the switch **removes** requests:
  `GET /api/meetings/:id` returns the meeting, its agenda and its actions at
  once, so one query replaces two and carries one error state. It needed one
  new address, `GET /api/meetings/links` (the "already discussed on …" badge),
  **declared before `/:id`** — Express tries routes in order, so `/:id` would
  read "links" as an id and the uuid guard would answer 404 with no
  explanation. Occurrences and their lines stay on their own path: zones are
  independent, so a screen can be half on each.

### Schema conversion (done 2026-11-22)

`server/scripts/schema-sqlserver.js` converts the whole schema and has been run
against a real SQL Server 2022 with the target collation: 15 tables, 74
batches, then checked by `verify-schema-sqlserver.js`. Port 1433 is filtered
from the workstation, so the target is reproduced in a container — same engine,
same version, same codepage. See `docs/migration-azure/06-schema-sql-server.md`.

**Defaults: the 63 DEFAULT constraints were missing on DEV and QA**, found
2026-11-25 in the first minute of clicking through the write screens. Every
creation answered **500** — `Cannot insert the value NULL into column
'updated_at'`. Not one occurrence, line, meeting, report or registry entry
could be created. Repaired by
`server/src/db/migration_2026-11-25_sqlserver_defaults.sql`, generated from the
PostgreSQL catalogue and replayable (each statement applies only if the column
has no default yet).

**Its first version could not run** (sent to IT 2026-11-25, reported broken
2026-11-27): every guard contained the literal text `OBJECT_ID(Ndbo. + table +
)` — the names were never substituted — and the text defaults had lost their
quotes (`DEFAULT Ntodo`). Version 2 (same path) is regenerated from the
production dump with `defautSqlServer()` itself, and was run twice on a local
copy stripped of every default: 65/65, identical to the converter's schema,
app-style inserts pass. It adds `ticket_photos.media_type` (missed by v1) and
the `tickets_occurrence_no_seq` sequence — **`occurrence_no` is nullable**, so
without the sequence a creation raises no error, it just yields an occurrence
with no number. `test:schema` now reads the file that gets sent, not the
generator. **Applied by IT on DEV and QA on 2026-11-27: 65/65 on both**, and
the write recette then passed end to end against QA through the API: creation
answers 201 with `occurrence_no` drawn from the sequence and `updated_at`
filled, the read back comes **through the view** with the three fiscal columns
computed, and deleting the header takes the lines with it.

**Why six layers of checks all missed it, which is the part worth keeping.**
The loader supplies every column explicitly, so it never touches a default.
`verify-schema-sqlserver` inserted with `id: trx.raw('NEWID()')` — hand-written
in every probe, so it worked around the very thing that was missing. And
`verify:routes` passes on both engines because its writes are the ones that
must be **refused**: they stop before the database. Each check was correct;
none of them inserted the way the application inserts.

Two fixes, both in place. The converter now **stops** instead of reporting when
the consequence is certain: a NOT NULL column whose default cannot be
transposed, or a column whose type has no equivalent (which would leave it out
of the table entirely). "Report rather than drop silently" is the right rule
while the consequence is uncertain — it is not enough when the result is
guaranteed to be unusable, because the report is read afterwards, if at all.
Nothing is written or applied in that case. And `verify-schema-sqlserver` grew
section **7 bis**, which inserts the way the application does — no id, no
timestamps, only the columns a user fills — then checks the technical columns
came back filled. One check covers the whole family. `npm run test:schema`
pins the rule down with the fourteen default forms production actually has.

**The cause is not in the converter** (settled 2026-11-27). Re-run against the
production catalogue, the script emits **65** DEFAULT constraints — the 64
columns plus `tickets_occurrence_no_seq` — and the eleven lines that emit them
are identical in **every committed version**, back to the first (`629df09`).
No version of this script ever produced a schema without defaults. Everything
else it produces matches what IT measured on DEV and QA: 15 primary keys, 14
foreign keys, 6 of them cascading, and the computed columns (4 — three on
`tickets`, one on `monthly_revenue`; the diagnostic counts only `tickets`).
The deployed schema is this script's output **minus exactly one class of
object**.

What is still unknown is the step in between. The schema was never applied from
a workstation — 1433 is filtered — so IT carried it to the servers, and this
repository holds no record of what was sent or of what they ran. Losing the
default constraints while keeping tables, types, computed columns, keys and
cascade actions is the signature of a scripting or schema-compare tool with
defaults excluded; it is not what a hand-built schema or this script produces.
Only IT can say which tool.

**The consequence is for PRODUCTION, not for the archaeology.** Built the same
way, the production database would arrive without its defaults again, and
nothing would show it until someone tried to create something. Two cheap
guards: the read-only diagnostic now counts the default constraints, and a
restore from a `.bak` carries them by construction where a re-scripted schema
may not.

**And it corrected a conclusion that was wrong in an instructive way.** The
write recette of 2026-11-27 found QA serving `tickets_with_cost` as a frozen
TABLE, with NULL fiscal columns and no cascade — measured, and true of that
database. "DEV probably has the same defects" was written beside those
measurements, and read afterwards as one of them. It was a supposition, and it
was false: DEV had always carried the converter's schema, and the QA that had
been measured was an old data copy, since replaced by a restore from DEV. A
defect measured on one server says nothing about another.

**SQL Server refuses multiple cascade paths**, PostgreSQL does not. Deleting an
occurrence reaches `ticket_photos` twice — directly, and through
`occurrence_lines`. The server rejects the second foreign key **with an empty
error message**. So `ticket_photos_line_id_fkey` carries no action, and
`deleteLine` detaches the photos itself before deleting the line. Without that
compensation, deleting a line that carries photos would fail on the target and
nowhere else.

The three fiscal columns become **persisted computed columns** instead of a
trigger (watch out: `CONVERT(..., 23)` counts as non-deterministic and cannot be
persisted — the formula goes through `YEAR`/`MONTH`). The revenue unique key, an
expression index on `COALESCE(plant, '')` in PostgreSQL, becomes a persisted
computed column, **bounded** to `nvarchar(400)` because an index key cannot be
`nvarchar(max)`.

The two **views** are rewritten, not transposed (`views-sqlserver.js`).
`tickets_with_cost` is wrapped four times on PostgreSQL — each
`CREATE OR REPLACE VIEW` rebuilt it around the previous one — and all of that
says `COALESCE(NULLIF(SUM(ol.cost_approx), 0), t.cost_approx)`. The SQL Server
version says it once, with a subquery instead of a `GROUP BY` (which would
otherwise have to list all 46 columns). The script compares the exposed columns
on both sides and refuses to continue if they differ; `verify-schema-sqlserver`
then builds the **four shapes** a cost can take in **both** databases and
checks they agree — including the `NULLIF` subtlety, where a line sum of
exactly zero falls back to the header cost.

**SQL Server renders `uniqueidentifier` in UPPERCASE**, PostgreSQL in
lowercase — and every authorization rule compares those ids **as strings**.
`record.created_by === user.id` would simply never match, so the creator of an
occurrence could no longer edit it and nothing would say why. `db/knex.js`
lowercases uuid-shaped values coming back from mssql, at the same boundary that
decodes DATE columns. One rule, one place.

The data load (`load-sqlserver.js`) goes in **foreign-key order**, excludes
**computed columns** (writing them is an error), batches at **45 rows** because
SQL Server caps at 2100 parameters per statement, and turns `jsonb` back into
text. 20 354 rows, then compared row by row — including the fiscal columns
SQL Server **recomputes** against the ones PostgreSQL **stored**.

`--export <dir>` and `--from <dir>` split reading from writing, and that is
what makes a load possible **from the VM**: it reaches SQL Server but has **no
outbound route** to the hosted PostgreSQL — a load started there dies on
`timeout acquiring a connection` with `Client_PG` in the trace. So the export
runs from a workstation that can read the source, an archive is copied, and
the VM loads with no outbound connection and no source credential. The two
sources have the **same shape**, so the file path is not a second loader to
keep in step. The manifest carries each table's row count, so a file truncated
in transit is caught **before** anything is written.

**Timestamps were wrong, and had been from the first load.** The `pg` driver
returns a `timestamptz` as a `Date`, which only carries milliseconds — the
microseconds PostgreSQL stores were lost before anything of ours touched them.
Then tedious rounds a `Date` to **1/300 of a second**, the legacy `datetime`
inheritance, so `.026958` became `.0266667`. Timestamp columns are therefore
read **as text** (like DATE columns in `knex.js`, for the same reason) and
normalised to ISO before insertion: PostgreSQL renders
`2026-05-31 15:13:21.026958+00`, which SQL Server refuses — it wants a `T` and
an offset carrying its minutes. The error, « Conversion failed when converting
date and/or time from character string », names neither the value nor the
column. Proven by loading two databases side by side, one from the source and
one from the files, then comparing with `EXCEPT` **both ways** on every column
of all 15 tables: zero difference.

`npm run photos:download -- --dest <dir>` does the same for the bucket's files, and
writes **straight to the destination**: C: had 9.6 GB free where the share has
3.7 TB. The list comes from the DATABASE, not the bucket — what matters is
what the rows *claim*, and a row whose file is missing is something to know
before rewriting its url. Each file is written under a temporary name and
renamed, so an interruption cannot leave a half-written file that the resume
would skip as "already there".

**The API layer runs on SQL Server** (2026-11-22): the same `verify:routes`
suite passes **97 checks on both engines**, only `DB_CLIENT` and
`DATABASE_URL` change. Three things had to be fixed first, none of which
showed before trying. knex parses an `mssql://` url but leaves the **port as
text**, which tedious rejects — `buildConfig` now builds the mssql connection
itself. `tedious` returns `date` columns as `Date` objects, the same trap as
`pg`, so the same boundary turns them into `YYYY-MM-DD`; the columns are
recognised **by name** (no name is shared with another type, and
`verify:schema-sqlserver` re-checks that). And **`ilike` does not exist on
SQL Server** — knex sends it verbatim; use `whereInsensible` instead.

Design notes and the endpoint inventory live in `docs/migration-azure/`.
Target engine is **SQL Server** (see `docs/migration-azure/`). Its collation is
case-insensitive but **codepage 1252, not UTF-8** — so every text column must be
`nvarchar`, never `varchar`, or characters outside CP1252 are silently replaced.

**An UPDATE or DELETE refused by RLS raises no error — it affects zero rows.**
Always check affected rows, never just `error`; in the API a write that touches
nothing answers 404, never 200.

## Environment variables

**Client** (`client/.env.local`): `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_API_URL`, `VITE_API_AREAS`

`VITE_API_AREAS` is the **front switch**: a comma-separated list of areas that
go through the API layer, empty by default so nothing changes. Eight exist —
`registries`, `revenue`, `meetings`, `dashboard`, `dataset`, `occurrences`,
`users`, `photos` — plus `all`.

**`all` does NOT cover `photos`**, and that is deliberate. Every other area
needs only the API layer: if it answers, they work. Photos also need the files
to be really on the share and the VM to see it — so including them in `all`
would mean a routine deployment, made for something else entirely, breaks
adding a photo without anyone asking for it. They must be named:
`VITE_API_AREAS=all,photos`. `ZONES_EXPLICITES` in `http.js` is the list, and
three checks pin it down.

**The screens hold no direct Supabase call any more.** What remains is
`store/authStore.js` (the profile read at sign-in, and the language update) and
`ChangePasswordModal.jsx` (the `must_change_password` flag it clears right
after `supabase.auth.updateUser`) — all three belong to **authentication**,
which has not moved. Splitting a password change across two backends to switch
one field would buy nothing.

The many `supabase.from(...)` calls still in `api.js` are not leftovers either:
they are the **Supabase branch** of the dual-path adapters, chosen by the flag,
and they stay until the flag is permanent.

**Everything else goes through the API layer when the flag is up.** Two were
found by watching the browser's traffic on the DEV, long after the switch was
called complete, because both paths return the same shape and nothing failed:
`useTaxonomy` read `categories`/`departments` straight from the tables, and the
detail screen's **header** photos query had been missed while the per-line one
was switched. Counting calls in the source is not the same as watching which
host answers.
An area is a set of tables, not a screen: Référentiels covers two areas, and
Réunions is half on `meetings` and half still on Supabase (its occurrences and
lines belong to the area that has not switched yet). Never key the switch off `VITE_API_URL` alone — it is
already set in production, to a Railway deployment that fails on every commit.
See `docs/migration-azure/05-bascule-du-front.md`.

**Server**: `DATABASE_URL`, `DB_CLIENT`, `SUPABASE_URL`, `CORS_ORIGIN`, `PORT`, `PHOTO_STORAGE_ROOT`

`server/.env` is **no longer tracked** (removed 2026-11-24, `.gitignore`
covers it). It had been readable on public GitHub since at least September,
with the Supabase service key and the JWT secret in it. `SUPABASE_SERVICE_KEY`
now appears nowhere in the application — only `server/scripts/download-photos.js`
and `import-quality.js` read it, from a workstation.

**NOT `JWT_SECRET` any more.** Supabase signs its session tokens with a
**private** key (ES256) and publishes the matching public one, so a shared
secret verifies nothing — see `server/src/auth/jwks.js`. `SUPABASE_URL` is
what yields the address of those public keys, which is why it now carries the
whole verification; `AUTH_JWKS_URL` and `AUTH_JWT_ISSUER` override it, and
exist so a test can serve its own keys and exercise the very same code path.

The startup guard in `app.js` therefore requires `DATABASE_URL` **and** one of
`SUPABASE_URL` / `AUTH_JWKS_URL`, naming all that are missing at once. Nine
checks cover it, including one that forbids demanding `JWT_SECRET` again.

`PHOTO_STORAGE_ROOT` is the per-environment subfolder of the internal file
share where photos live (`…\checkmate\dev`, `\qa` or `\prod`). The path
itself is never written in this repository, which is public.

`npm run photos:migrate -- --source <dir>` moves the bucket onto that share:
it copies the files, then rewrites the absolute `supabase.co` urls to relative
ones. **Dry run unless `--apply`, and the closing report is the part to read.**
The ordering is the point: a file is copied *before* its row is rewritten, and
a row whose file could not be placed is **not** rewritten — it keeps the
Supabase url, which still works. That makes the script resumable and
idempotent. It also fills `mime_type`, which is NULL on all 1 569 rows: the
public bucket used to guess the type, the authenticated route cannot, and
without it the videos would not play.

**And the screens need it too.** The detail screen sorted a photo into image,
video or attachment by the URL's **extension** — which an API url does not
have. Every photo would have rendered as a generic attachment, with no error
anywhere; the migration would have introduced the defect itself. `isImageMedia`
/ `isVideoMedia` (`utils/media.js`, `npm run test:media`) read `media_type`
only for the two answers it can give on its own — `video`, and `file` — then
`mime_type`, and fall back to the extension for rows that still carry a bucket
url; both forms have to coexist during the switch. Note what they do **not**
do: `media_type === 'image'` never makes a row an image. That is why the 55
attachments, every one of them labelled `image`, already render as attachments
— the "broken thumbnail" this file and `07-photos.md` once claimed does not
exist, and running the predicates on a PDF in all three states is what settled
it.

**Three families, not two** (2026-11-27). Production carries 55 rows that are
neither image nor video — 40 PDFs, 8 xlsx, 2 Outlook emails, 2 zips, a docx,
an odt — signed quotes and supplier emails, uploaded back when the browser
wrote straight into the bucket. `validerFichier` accepted only
`^(image|video)/`, so **switching the photos zone would have removed a
capability people used 55 times**, silently. That prefix was also too wide: it
covers `image/svg+xml`, and an SVG carries script — served `inline`, it ran on
the application's **own origin**, where the session token lives in
`localStorage`. The rule is now an explicit allow-list, and `categorieMedia`
is the single place that says which family a type belongs to: the content
route serves `inline` only for images and videos and makes everything else
**download**, including rows with no `name`, which carried no
`Content-Disposition` at all and therefore displayed. When `mime_type` is
missing — all 1 584 rows today — it falls back to the path's extension, or
turning the zone on before the migration would download every photo instead of
showing it. `migration_2026-11-22_mime_type_width.sql` widened that column from 50 to 255
(the Office types need up to 73) and was **applied on 2026-11-22**, on
production and on the local SQL Server container; the script refuses to
truncate rather than write a wrong type. See `docs/migration-azure/07-photos.md`.

### Deployment

- Frontend: Vercel (auto-deploy from `main`) — `client/vercel.json` configures SPA routing
- Backend: Railway
- Database + Storage + Auth: Supabase (project `kbunsdmpesivntujvuzi`)
- Container: `docker-compose.yml` (project `ai_checkmate`) runs a `web` service built from `client/Dockerfile` (Vite build → nginx; `client/nginx.conf` does the SPA fallback and caching that `vercel.json` does on Vercel), published on 15105. IT gave this app the ports 15105–15109 on the Azure VMs; publish nothing else. `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY` are **build args** whose compose defaults are the public values of `client/.env.local` (update both together if the keys change), so the servers need no `.env`; a root `.env` overrides them and `WEB_PORT` (template: `.env.example`). Supabase stays hosted. `client/package-lock.json` must stay committed (`npm ci`).

  Since 2026-11-22 the stack also has an **`api`** service (`server/Dockerfile`)
  carrying the API layer, which nginx proxies at `/api`. It publishes **no**
  port — only nginx is reachable, so the app still uses one of the five ports
  IT allocated. It sits behind the compose **profile `api`**, off by default,
  so the pipeline's `docker compose -p ai_checkmate up --build -d` keeps
  working with no `.env`. The pipeline passes `--profile api` since
  2026-11-23, and the DEV runs the API layer against SQL Server since
  2026-11-24.

  Turning it on needs `DATABASE_URL` and `DB_CLIENT=mssql`, and **nothing
  else**. Not `JWT_SECRET` — tokens are verified against the project's public
  keys, whose address comes from `SUPABASE_URL` (its compose default is
  already the public project url). And not `SUPABASE_SERVICE_KEY`: the six
  routes that used it were **removed on 2026-11-24**, once the front was
  entirely switched.

  Those six — `/api/auth`, `/api/tickets`, `/api/tickets/:id/photos`,
  `/api/legacy/meetings`, `/api/import`, `/api/admin` — spoke to Supabase with
  the SERVICE KEY, therefore outside RLS. Keeping them meant exposing a
  complete authorization bypass for code the browser no longer called, and
  requiring that key on every VM. Invitation and password reset go through
  Supabase **edge functions**, not through these routes, so nothing of that
  moved. Only two migration scripts still read the key, and they run from a
  workstation.

  That is also what finally let `server/.env` leave the repository: the
  application needs none of its secrets any more. **Removing it from git does
  not rotate the keys** — anything ever committed stays in the history, so the
  Supabase service key and the old JWT secret must be rotated to be actually
  revoked.

  **A trap paid for twice.** `WEB_PORT=8080` shipped UNCOMMENTED in
  `.env.example`, the one uncommented line in a file where everything else is
  commented: anyone building their `.env` from the template inherited it,
  nginx published outside the five allocated ports, and the application became
  unreachable while every container reported healthy and the deployment
  reported success. And a Windows UNC path in `PHOTO_STORAGE_PATH` makes the
  WHOLE compose project invalid (`refers to undefined volume` — a source
  starting with neither `/` nor `./` is read as a NAMED volume), so nothing
  starts, nginx included — and the port gate does not see it, since it renders
  the file without the `api` profile, where everything is valid. The VMs are
  **Linux**: reproduce their configuration, not a workstation's.

  **The nginx upstream goes through a variable on purpose** — `set
  $api_upstream` + `proxy_pass $api_upstream$request_uri`. A hard-coded name
  is resolved at startup, so nginx would refuse to start whenever the `api`
  container is absent, which is the default. With a variable it resolves per
  request: nginx always starts and `/api` answers 502 while the API is off.
  Also `client_max_body_size 50m` — nginx caps at 1 MB and answers 413
  **without the application ever seeing the request**.
- Azure DevOps repo `AI_CheckMate` = git remote `azure`. A push to its `dev` or `qa` branch **is a deployment** (DEV / QA servers): ask the user before each one. Its history starts with a template README commit unrelated to ours, so the Azure line is the local branch `azure-dev`: to sync, merge `main` into `azure-dev`, then `git push azure azure-dev:dev` (or `:qa`). Never push `azure-dev` to `origin` (public GitHub).

  **`main` on that remote is PRODUCTION** (confirmed by IT 2026-11-25: same
  convention as the other app, and the pipeline is already wired to it). It
  still points at the template README, so production has never been deployed —
  one push would put 405 commits on a VM that has never run this app, and the
  PROD database and `.env` are not ready. **Never push to `azure main` without
  the user asking for a production deployment in those words.**

  Three different things are called `main`, which is how an accident happens:
  the local branch (our development line), `origin/main` (public GitHub →
  **Vercel**, the production users actually use today), and `azure/main` (the
  Azure PROD VM). `git push azure main` looks harmless and deploys production.
