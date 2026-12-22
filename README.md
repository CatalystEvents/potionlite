# Potion Lite

A partial TypeScript port of [CatalystEvents/Potion at 381dfb3](https://github.com/CatalystEvents/Potion/tree/381dfb31ebef7bb2ff8bca100f63b71ad6c8d21b). The upstream route provider leaves the v1 API disabled. This port follows the Filament attendee pages. It is suitable for testing with a snapshot, and cannot take orders.

## Run locally

Install Bun 1.3.10 or compatible. The repository pins moonrepo through Bun. Wrangler's local development proxy also needs a supported Node.js installation (22.19 or newer). The application itself uses Fetch APIs. Run from the repository root.

```sh
bun install --frozen-lockfile
bun run moon run potion:seed
bun run moon run potion:dev
```

Visit http://localhost:8787 and sign in with this local fixture token.

```text
0000000000000000000000000000000000000000000000000000000000000001
```

Use the exact configured origin. Signing out revokes the token. Rerun the seed task to recreate it. Never load the demo into a shared or production database. In a second terminal, run `bun run moon run potion:smoke` to check login, dashboard, ticket listing and both legal pages.

```sh
bun run moon run potion:check potion:test potion:build potion:http
bun audit
```

The Worker build runs a Wrangler dry run. The test task compiles Tailwind before running Bun's SQLite-backed tests. Rebuild styles with `bun run styles` after changing classes during development.

## Spin

With Spin 3.6.2 installed, build the WASI HTTP component and start with a fresh local SQLite database.

```sh
bun run moon run potion:spin
spin up --sqlite @migrations/0001_attendee.sql --sqlite @test/demo.sql
```

Subsequent starts reuse the database with `spin up`. Test with `bun scripts/smoke.ts http://localhost:3000`. The component has no outbound network permissions. Set the four variables in spin.toml through a Spin variable provider for other environments. Provision the default SQLite database separately on each host.

## What works

- The dashboard reads the session's event or DEFAULT_EVENT_ID, shows editable source content with restricted formatting, and reports eligible reservations and incoming transfers.
- The purchase page shows general tickets before add-ons, deducts purchased tickets and unexpired cart quantities, and handles sale windows, event end, lockdown and the next sale. Reservations with their own expiry can be available outside general sales. Pending transfers and prior purchases exclude them. Times are displayed in UTC. Inactive events are closed.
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

Replace 42 with an authorized test user's ID. The issuer writes the private token to stderr, so use a local terminal without log capture. Apply the schema, data and session SQL in that order to a fresh database. Use Wrangler D1 migrations followed by `bunx wrangler d1 execute DB --local --file=...` for each data file, or pass the files to Spin with repeated --sqlite arguments. Check row counts, deleted users, transfer ownership and inventory against the source. To preview sales for one verified event, set its tickets_locked field to 0. This is a one-time import with no live synchronization.

## Deployment targets

**Cloudflare Workers** uses a native D1 binding. Create a D1 database, set its actual ID in wrangler.jsonc, configure ORG_NAME, MAIL_FROM, APP_URL (the exact public HTTPS origin) and DEFAULT_EVENT_ID. Run `bunx wrangler d1 migrations apply DB --remote` against the intended database. Load only reviewed data. Run `bun run styles && bunx wrangler deploy` when ready for a private test. Restrict access until production identity and authorization are in place.

**Cloud Run and Lambda** have experimental Dockerfile targets named cloudrun and lambda. Each runs the same handler on Bun, with AWS Lambda Web Adapter in the Lambda image. Build with `docker build --target cloudrun .` or `docker build --target lambda .`. Supply the same four app variables plus CF_ACCOUNT_ID, D1_DATABASE_ID and a secret D1_API_TOKEN with query and session deletion access. These targets depend on the D1 HTTP API and incur a remote round trip per query. The HTTP bundle has been built locally. The images and live D1 API still need integration testing.

## Remaining migration

1. Replace test tokens with account registration, verification, recovery, role and ban checks. Add event selection and a secure migration path for existing users.
2. Port waiver signing, sale limits, atomic inventory holds, checkout, Stripe webhook idempotency, orders, ticket delivery and transfers. Test simultaneous purchases of the last ticket before accepting payments.
3. Port volunteer shifts and requirements, grant voting, admin content and event management, reporting, audits and background work.
4. Validate offline gate scanning and reconciliation independently. A local Spin database alone does not synchronize gate state.

## Festival showcase and GitHub Pages

Run `bun run moon run potion:showcase` in place of the regular dev task. It seeds an isolated local D1 store under `.wrangler/showcase` and serves the app at http://localhost:8787. Use the fixture token above. Restart the task to restore the session after signing out. The fictional Lantern Lake Festival includes arrival information, a reserved crew pass, a pending transfer, an active cart, and a sold-out ticket tier. The dates in this fixture are fixed around September 2027.

Run `bun run moon run potion:pages-dev` in another terminal and visit http://localhost:4173/potionlite/. The local server exposes only the contents of `docs/` under a project path. The marketing site does not call the app or require D1. HTML, JavaScript, licensed fonts, the illustration, and six screenshots are bundled locally. Edit `views/site.css` and run `bun run moon run potion:pages` to regenerate `docs/site.css` after changing styles or Tailwind classes.

To publish, include the entire `docs/` directory in the GitHub repository. In **Settings → Pages**, choose **Deploy from a branch**, select **main** and **/docs**, and save. Only the static tour belongs on Pages. The Worker and SQLite data stay separate. On a standard GitHub project URL, the setup section links to its hosting repository automatically.

The PNGs in `docs/screens/` are browser captures of the showcase fixture. Use an empty access-token field for login. Capture desktop at 960 CSS pixels wide and mobile at 390. The policy and terms images show the complete sample documents. Use only fictional data when refreshing these assets.
