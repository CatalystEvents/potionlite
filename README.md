# Potion Lite

A partial TypeScript port of [CatalystEvents/Potion at 381dfb3](https://github.com/CatalystEvents/Potion/tree/381dfb31ebef7bb2ff8bca100f63b71ad6c8d21b). The upstream route provider leaves the v1 API disabled. This port follows the Filament attendee pages. It is suitable for testing with a snapshot, and cannot take orders.

## Run locally

Install [proto](https://moonrepo.dev/docs/proto/install) and put its shims on your PATH. Run these commands in the project root. Proto provisions Bun and the Node runtime required by Cloudflare’s CLI. Bun installs the pinned CLI, Cloudflare Vite plugin, and moonrepo.

```sh
proto install
bun install --frozen-lockfile
bun demo
```

Open http://localhost:8787, enter `jordan@example.org`, and use this **local demo token** as the password.

```text
0000000000000000000000000000000000000000000000000000000000000001
```

Use `bun demo --port 8788` for http://localhost:8788. The command updates the login origin and rejects a busy port. Use the same hostname in the browser. Signing out revokes the token. Restart the demo task to recreate it. Never load local sessions into a remote database.

For a minimal fixture, run `bun seed` then `bun dev` and use `demo@example.org` with the same local token. Both servers support `--port`. Check the running server from another terminal with `bun smoke` or `bun smoke http://localhost:8788`.

```sh
bun verify
bun audit
```

`bun verify` runs type checks, Bun’s SQLite-backed tests, the HTTP bundle and `cf build` through moon. Run `bun styles` after changing Tailwind classes. The Cloudflare CLI delegates development and builds to Vite. The app uses standard Fetch APIs.

## Spin

With Spin 3.6.2 installed, build the WASI HTTP component and start with a fresh local SQLite database.

```sh
bun spin
spin up --sqlite @migrations/0001_attendee.sql --sqlite @migrations/0002_profile.sql --sqlite @test/demo.sql
```

Subsequent starts reuse the database with `spin up`. Test with `bun scripts/smoke.ts http://localhost:3000`. The component has no outbound network permissions. Set the four variables in spin.toml through a Spin variable provider for other environments. Provision the default SQLite database separately on each host.

## What works

- The dashboard reads the session's event or DEFAULT_EVENT_ID, shows editable source content with restricted formatting, and reports eligible reservations and incoming transfers.
- The purchase page shows general tickets before add-ons, deducts purchased tickets and unexpired cart quantities, and handles sale windows, event end, lockdown and the next sale. Reservations with their own expiry can be available outside general sales. Pending transfers and prior purchases exclude them. The profile displays timestamps in the browser’s local time, with UTC fallback. Inactive events are closed.
- The read-only profile lists purchases, reservations, volunteer shifts, account details, transfers, signed waivers, and orders. The volunteer page lists shifts. New registrations, password resets, and shift signups are unavailable in this preview.
- The original legal templates and GPLv3 license are preserved. Only the three escaped Blade configuration substitutions used by those templates are supported. There is no PHP execution. Review the legal text for your organization before launch.
- Login uses pre-provisioned opaque tokens stored as SHA-256 digests. Cookies are HttpOnly and SameSite=Lax, with Secure enabled for HTTPS. This is a temporary testing mechanism. It does not import Laravel sessions, passwords, bans or roles.

## Load a snapshot

Use a private directory outside the project for exports and generated SQL. Both contain personal information. Take a consistent snapshot using raw database values. The converter expects one JSON object with an array for each table below. Supply empty arrays for tables with no rows.

```text
users, events, page_contents, ticket_types, reserved_tickets, purchased_tickets,
carts, cart_items, ticket_transfers, ticket_transfer_items
```

Use column names from [the schema](migrations/0001_attendee.sql). Include explicit nulls, calendar dates as YYYY-MM-DD, and UTC timestamps as YYYY-MM-DD HH:MM:SS. Keep original IDs, dollar prices and the reservedTicket morph alias. Additional columns are ignored. Credentials should be excluded at export. The importer requires a snapshot small enough to fit in memory. It validates inserts against a fresh SQLite schema before producing SQL and always sets tickets_locked to 1.

```sh
umask 077
bun scripts/import.ts /private/path/potion.json > /private/path/data.sql
bun scripts/session.ts 42 > /private/path/session.sql
```

Replace 42 with an authorized test user's ID. The issuer writes the private token to stderr, so use a local terminal without log capture. Apply the schema, data and session SQL in that order to a fresh database. For a fresh, isolated local D1 store, use `bunx cf d1 migrations apply "$DB_ID" --local` and `bunx cf d1 raw "$DB_ID" --local --sql="$(cat /private/path/data.sql)"` for small files. Repeat for the session SQL. For larger files, use a SQLite import tool or pass files directly to Spin with repeated `--sqlite` arguments. The converter covers the original attendee schema. The additional profile tables in migration 0002 are optional snapshot data and need a separate import. Check row counts, deleted users, transfer ownership and inventory against the source. To preview sales for one verified event, set its tickets_locked field to 0. This is a one-time import with no live synchronization.

## Deployment targets

**Cloudflare Workers** uses [cloudflare.config.ts](cloudflare.config.ts) with a native D1 binding. The production build targets the Catalyst Events preview at `potionlite.sparkatl.xyz`. Confirm the active account with `bunx cf auth whoami`. Set `DB_ID` to the target D1 UUID from the configuration. Local tasks use `--local` and never seed the hosted database. Run `bun run build` then `bunx cf deploy --prebuilt --dry-run` to check the bundle without changing the hosted app.

For an authorized release, apply pending migrations with `bunx cf d1 migrations apply "$DB_ID"` before `bunx cf deploy --prebuilt`. For an existing database created from SQL without a migration ledger, reconcile applied migrations before running that command. Only use reviewed data and separately issued access tokens. Keep production data out of the preview.

**Cloud Run and Lambda** have experimental Dockerfile targets named cloudrun and lambda. Each runs the same handler on Bun, with AWS Lambda Web Adapter in the Lambda image. Build with `docker build --target cloudrun .` or `docker build --target lambda .`. Supply the same four app variables plus CF_ACCOUNT_ID, D1_DATABASE_ID and a secret D1_API_TOKEN with query and session deletion access. These targets depend on the D1 HTTP API and incur a remote round trip per query. The HTTP bundle has been built locally. The images and live D1 API still need integration testing.

## Remaining migration

1. Replace test tokens with account registration, verification, recovery, role and ban checks. Add event selection and a secure migration path for existing users.
2. Port waiver signing, sale limits, atomic inventory holds, checkout, Stripe webhook idempotency, orders, ticket delivery and transfers. Test simultaneous purchases of the last ticket before accepting payments.
3. Port volunteer shifts and requirements, grant voting, admin content and event management, reporting, audits and background work.
4. Validate offline gate scanning and reconciliation independently. A local Spin database alone does not synchronize gate state.

## Burn showcase and GitHub Pages

The demo seeds an isolated local D1 store under `.cloudflare/showcase`. Lantern Lake is a fictional burn. The demo includes arrival information, a reserved crew pass, a pending transfer, an active cart, and a sold-out ticket tier. The dates in this fixture are fixed around September 2027.

Run `bun site` in another terminal and visit http://localhost:4173/potionlite/. The local server exposes only the contents of `docs/` under a project path. The marketing site does not call the app or require D1. HTML, JavaScript, licensed fonts, the illustration, and eight screenshots are bundled locally. Edit `views/site.css` and run `bun pages` to regenerate `docs/site.css` after changing styles or Tailwind classes.

To publish, include the entire `docs/` directory in the GitHub repository. In **Settings → Pages**, choose **Deploy from a branch**, select **main** and **/docs**, and save. Only the static tour belongs on Pages. The Worker and SQLite data stay separate. On a standard GitHub project URL, the setup section links to its hosting repository automatically.

The PNGs in `docs/screens/` are browser captures of the showcase fixture. Leave the login fields empty. Capture desktop at 1280 CSS pixels wide, legal pages at 960, and mobile at 390. The policy and terms images show the complete sample documents. Use only fictional data when refreshing these assets.
