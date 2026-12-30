# Potion Lite

A TypeScript port of [CatalystEvents/Potion at 381dfb3](https://github.com/CatalystEvents/Potion/tree/381dfb31ebef7bb2ff8bca100f63b71ad6c8d21b), covering its participant, admin and gate panels. The upstream route provider leaves the v1 API disabled, so the API is not ported. Potion Lite keeps every ticket and order. It can sell tickets [three ways](#sell-tickets), or not at all.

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

Sign in as `admin@example.org` with the same token ending in `2` to use the admin panel at `/admin` and the gate panel at `/gate`.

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
args=()
for f in migrations/*.sql test/demo.sql; do args+=(--sqlite "@$f"); done
spin up "${args[@]}"
```

Subsequent starts reuse the database with `spin up`. Test with `bun scripts/smoke.ts http://localhost:3000`. The component may only call Stripe, Resend and the ticket service named in `ticketbrew_url`. Set the variables in spin.toml through a Spin variable provider for other environments. Only the Workers target has scheduled jobs. Elsewhere, failed mail is retried on the next successful form submission and monthly tax reports are not sent.

The built-in SQLite file suits a single server with a persistent local disk and backups. Each additional server would get its own separate file and could oversell tickets, so use a shared [libSQL](#libsql) database for more than one. Create it, then pass a runtime configuration file kept outside the repository.

```toml
[sqlite_database.default]
type = "libsql"
url = "https://your-database.example.com"
token = "your token"
```

```sh
spin up --runtime-config-file /private/path/libsql.toml
```

## libSQL

Spin can share a libSQL database between servers, and Cloud Run and Lambda require one. Use a hosted libSQL database from Turso, or run [libsql-server](https://github.com/tursodatabase/libsql/tree/main/libsql-server) v0.24.33 with token authentication, behind TLS. Keep it in the same region as the app, since each query is a round trip.

```sh
export LIBSQL_URL=https://your-database.example.com
read -rs LIBSQL_TOKEN && export LIBSQL_TOKEN
bun scripts/migrate.ts
```

To host it yourself, pin the tested image instead of using `latest`. GitHub’s releases page stops at v0.24.32. Newer versions are published only as images.

```text
ghcr.io/tursodatabase/libsql-server:v0.24.33@sha256:f8ca0134cdded747793888e48591aece07647d9d598d3ac229aabfa93159ca88
```

Give the server an Ed25519 public key with `--auth-jwt-key-file`, and use a JWT signed with the matching private key as `LIBSQL_TOKEN`. Without a key, anyone who can reach the server can read and change the database.

Run it again after upgrading to apply new migrations. SQL files given as arguments are loaded afterwards, such as the output of `scripts/user.ts`. Migrations are written for SQLite, D1 and libSQL. The libSQL server’s parser is stricter than SQLite’s, so test new SQL against it.

## What works

- **Participants** can register, verify an email address, recover a password, sign waivers, view and transfer tickets, sign up for shifts, vote on art grants, and manage their profile.
- **Admins** can manage events, waivers, page content, ticket types, reservations, purchased tickets, transfers, orders, carts, users, bans, lockdown, art projects, teams, shifts and the shift calendar. The dashboard charts ticket sales, and the audit log can restore earlier values.
- **Gate staff** can scan or look up tickets, check people in, search by wristband, view history and stats, and create users and tickets at the gate. Scanning needs a connection to the server.
- Staff roles are event-manager, box-office, art-grant-reviewer, accountant, volunteer-coordinator and team-lead. A user may hold several. Admin and gate access are separate flags.
- Times are stored in UTC and staff pages show them in the event’s timezone.
- The original legal templates and GPLv3 license are preserved. Review the legal text for your organization before launch.

## Create an admin

This prints SQL that creates the account, or resets the password and access of an existing one with that email. The generated password goes to stderr, so use a private terminal.

```sh
umask 077
bun scripts/user.ts you@example.org --name "Legal Name" --admin --gate > /private/path/admin.sql
```

Apply the SQL to the target database, sign in, and change the password. Use `--role box-office,accountant` instead of `--admin` for limited access. Rerunning replaces the account’s admin, gate and role settings with the flags you pass.

## Sell tickets

Sales are off until an administrator picks a backend under **Admin → Ticketing**.

| Backend             | Use it for                                                                                                      |
| ------------------- | --------------------------------------------------------------------------------------------------------------- |
| Simple Stripe       | Ticket types with a price and quantity, paid on Stripe's page. Refunds are made in the Stripe dashboard.        |
| Potion Lite Tickets | Everything: carts, reservations, add-ons, transfers, tax and processing fees, and refunds from the admin panel. |
| TicketBrew          | Everything, with payment, transfer and refund screens on a separate [TicketBrew service](TICKETING.md).         |

Simple Stripe has no reservations, add-ons, transfers, tax or fees. All backends share one inventory and keep their tickets and orders here. Switching does not move existing orders, and each refund goes back the way the order was paid.

**Connect Stripe** (for the first two). Set `APP_KEY` once, to a long random value, when you install. An administrator then pastes a Stripe key on the Ticketing page. Potion Lite creates the webhook and stores the key and signing secret encrypted with `APP_KEY`. A restricted key needs write access to Checkout Sessions, Webhook Endpoints and Refunds, and read access to PaymentIntents and Charges. Stripe can only reach a public HTTPS address. You can instead set `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` on the server, which take precedence; the webhook is then `/stripe/webhook` with the events `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired` and `charge.refunded`.

`SALES_TAX_RATE`, `STRIPE_FEE_PERCENTAGE` and `STRIPE_FEE_FLAT` (cents) set the charges added by Potion Lite Tickets. All prices are in US dollars. A full refund made in Stripe voids every ticket in that order, including any that were transferred.

## Optional services

Each service stays off until its settings are present. On Cloudflare, store keys with `bunx cf workers secrets`. On other hosts, use environment or Spin variables of the same name.

| Setting               | Purpose                                                                                                |
| --------------------- | ------------------------------------------------------------------------------------------------------ |
| `RESEND_API_KEY`      | Email, including registration and password recovery. `MAIL_FROM` must be a verified sender.            |
| `APP_KEY`             | Encrypts a Stripe key saved in the admin panel. Accepts QR codes from an existing Potion installation. |
| `TICKETBREW_URL`      | Origin of the [ticket service](TICKETING.md) for the TicketBrew backend.                               |
| `TICKETBREW_SECRET`   | Secret of at least 32 characters shared with that service. Required with the URL.                      |
| `GATE_ADMIN_PASSWORD` | Lets gate staff who are not administrators create a free ticket.                                       |

`TICKETBREW_URL` on Cloudflare is read from the environment when building. Store the secret with `bunx cf workers secrets`.

On Cloudflare, an hourly trigger retries queued mail and queues the tax report on the first of each month.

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

Replace 42 with an authorized test user's ID. The issuer writes the private token to stderr, so use a local terminal without log capture. Apply the schema, data and session SQL in that order to a fresh database. For a fresh, isolated local D1 store, use `bunx cf d1 migrations apply "$DB_ID" --local` and `bunx cf d1 raw "$DB_ID" --local --sql="$(cat /private/path/data.sql)"` for small files. Repeat for the session SQL. For larger files, use a SQLite import tool or pass files directly to Spin with repeated `--sqlite` arguments. The converter covers only the tables in migration 0001. Orders, waivers, volunteer and art data, gate scans and staff roles need a separate import, and imported users must reset their passwords. Check row counts, deleted users, transfer ownership and inventory against the source. To preview sales for one verified event, set its tickets_locked field to 0. This is a one-time import with no live synchronization.

## Deployment targets

**Cloudflare Workers** uses [cloudflare.config.ts](cloudflare.config.ts) with a native D1 binding. The production build targets the Catalyst Events preview at `potionlite.sparkatl.xyz`. Confirm the active account with `bunx cf auth whoami`. Set `DB_ID` to the target D1 UUID from the configuration. Local tasks use `--local` and never seed the hosted database. Run `bun run build` then `bunx cf deploy --prebuilt --dry-run` to check the bundle without changing the hosted app.

For an authorized release, apply pending migrations with `bunx cf d1 migrations apply "$DB_ID"` before `bunx cf deploy --prebuilt`. For an existing database created from SQL without a migration ledger, reconcile applied migrations before running that command. Only use reviewed data and separately issued access tokens. Keep production data out of the preview.

**Cloud Run and Lambda** have experimental Dockerfile targets named cloudrun and lambda. Each runs the same handler on Bun, with AWS Lambda Web Adapter in the Lambda image. Build with `docker build --target cloudrun .` or `docker build --target lambda .`. Supply `ORG_NAME`, `MAIL_FROM`, `APP_URL`, `DEFAULT_EVENT_ID` and any optional settings, plus `LIBSQL_URL` and a secret `LIBSQL_TOKEN` for a [libSQL](#libsql) database. The HTTP bundle has been tested with a local libSQL server. The container images still need integration testing.

## Before a live event

1. Send real email through Resend.
2. With the backend you chose, make, cancel and refund a purchase in Stripe test mode.
3. Rehearse gate check-in on the devices and network you will use.
4. Import and check the records the snapshot converter leaves out.
5. Integration-test the Cloud Run and Lambda images if you plan to use them.

## Burn showcase and GitHub Pages

The demo seeds an isolated local D1 store under `.cloudflare/showcase`. Lantern Lake is a fictional burn. The demo includes arrival information, a reserved crew pass, a pending transfer, and a sold-out ticket tier. The dates in this fixture are fixed around September 2027.

Run `bun site` in another terminal and visit http://localhost:4173/potionlite/. The local server exposes only the contents of `docs/` under a project path. The marketing site does not call the app or require D1. HTML, JavaScript, licensed fonts, the illustration, and eight screenshots are bundled locally. Edit `views/site.css` and run `bun pages` to regenerate `docs/site.css` after changing styles or Tailwind classes.

GitHub Pages serves the `docs/` folder of `main` at https://catalystevents.github.io/potionlite/, so a push to `main` updates it. In a fork, open **Settings → Pages**, choose **Deploy from a branch**, then select **main** and **/docs**. Only the static tour belongs on Pages. The Worker and SQLite data stay separate. On a standard GitHub project URL, the setup section links to its hosting repository automatically.

The PNGs in `docs/screens/` are browser captures of the showcase fixture. Retake them when the interface changes. Capture desktop at 1280 CSS pixels wide and mobile at 390. Use only fictional data when refreshing these assets.
