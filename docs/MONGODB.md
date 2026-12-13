# MongoDB Atlas setup

Use Node.js 22.15 or newer (production builds and runs on Node 22; see amplify.yml). Create an Atlas database user and allow the application's outbound IP in Atlas Network Access. Copy the cluster's Node.js connection string into `.env.local`, URL-encoding special password characters:

```dotenv
MONGODB_URI=mongodb+srv://USERNAME:PASSWORD@YOUR-CLUSTER.mongodb.net/?retryWrites=true&w=majority
MONGODB_DB=postif_ai
ENCRYPTION_SECRET=<stable-secret-of-at-least-32-characters>
```

Never commit the populated file. The initializer needs permission to create collections, indexes, and validators in the chosen database. The web app and worker must use the same database and media backend. Amplify uses private [S3 storage](S3_MEDIA_STORAGE.md) without a shared filesystem; local storage needs a shared persistent directory.

```sh
npm install
npm run db:init
npm run db:migrate -- --check
npm run dev
```

`db:migrate` is an alias for collection initialization; it no longer runs SQL migrations. Initialization can be repeated, preserves documents, creates missing collections/indexes, refreshes validation rules, and advances counters to at least the largest existing public ID. Run initialization before starting application processes. `--check` only pings the connection.

There is no production seeding command or runtime demo mode. The dataset in `scripts/fixtures/seed.ts` is restricted to the isolated test runner and an explicit fixture-load request. Runtime authentication requires a real session, including when a retired demo environment flag remains set. Existing database records are left untouched: audit any old demo accounts, sessions, credentials, metrics, and entitlements before cutover.

## Storage and consistency

The 22 collection definitions in `src/db/schema.ts` include TypeScript document types, defaults, BSON validators, references, and indexes. Fields use camelCase; collection names retain their former snake_case names. Public IDs remain numeric and are allocated atomically through `_counters`; MongoDB's internal `_id` never leaves the repository. Sessions have an expiry TTL index and are also checked at authentication time.

`social_credentials` stores encrypted customer-issued tokens separately from `social_accounts` metadata. It is scoped to the owning workspace/account and cascades on deletion. Publishing checkpoints are encrypted too; the jobs API does not expose them. Preserve the same stable `ENCRYPTION_SECRET` across web processes, workers, and deployments. New workspaces default to Free/BYOK, zero credits/usage, and no connected accounts.

The repository validates declared references on inserts, updates, and upserts, prevents changing referenced primary keys, and implements cascading deletion and nullable references used by the application. Reference checks participate in transactions so concurrent parent deletion cannot leave orphaned documents. MongoDB itself does not provide foreign keys: writes from external tools must preserve references. Workspace filters remain enforced in application routes. Repository writes use multi-document transactions, including batch inserts and updates, so failures roll back the entire operation. Local MongoDB must be a replica set; a standalone server cannot run these transactions.

Undefined write values are omitted so collection defaults are preserved; use `null` explicitly for nullable fields. Duplicate-ignore inserts check every declared unique key, including non-generated primary keys. Explicit numeric IDs are preserved and advance the counter, and upserts require a declared unique lookup field.

Media, publishing, and notification workers use renewable database leases. Paid provider requests and external sends run outside transaction callbacks, because the MongoDB driver can retry those callbacks. Interrupted initial generation requests and ambiguous publication requests are not automatically resubmitted. Notification delivery is at least once: a crash after sending but before acknowledgement can cause a duplicate. Leases expire after ten minutes if a process dies.

## Existing PostgreSQL data

This migration changes the application and schema initialization. It does **not** transfer existing PostgreSQL records or delete either database. Running initialization deliberately connects to the database you configure; the automated tests instead create their own temporary replica set. If existing records must be retained, export/import them in a separate controlled migration before cutover: preserve numeric IDs and dates, convert column names to camelCase, preserve JSON arrays/objects, then run initialization to synchronize counters. Existing filesystem media is not automatically transferred when selecting S3; moving those files/references is a separate controlled operation. New S3 assets persist optional provider/bucket/region/byte-size metadata in the existing collection without requiring a database migration.

Preserve `ENCRYPTION_SECRET` exactly when moving encrypted BYOK keys. If an older installation relied on the former `DATABASE_URL` encryption fallback, set `ENCRYPTION_SECRET` to that former value before migrating encrypted records. Changing the encryption secret makes existing encrypted keys unreadable. `DATABASE_URL` is no longer used by the application.

## Verification

`npm run test:db` starts an isolated temporary MongoDB replica set, tests indexes, validation, defaults, atomic batches/updates, concurrent duplicate-ignore inserts, references, rollback, concurrent credit reservations, explicit/generated IDs, cascades, nullable-reference cleanup, mocked image/video/GIF workflows, and seed idempotency. It may download a MongoDB test binary on its first run. It never uses the Atlas URI from `.env.local`.

After `npm run build`, `npm run test:db -- --http` also starts the production app on an available loopback port and checks session-only authentication, safe registration defaults, disabled simulated billing/recovery/media paths, solo/team approvals, permissions, uploads, tenant isolation, scheduling, and notification preferences. Social provider identity/publishing and AI requests are mocked; outbound notification providers are not contacted. Media uses a temporary test directory, not production storage.
