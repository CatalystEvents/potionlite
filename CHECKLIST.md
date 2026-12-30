# Parity checklist

Every participant and staff action in [Potion at 381dfb3](https://github.com/CatalystEvents/Potion/tree/381dfb31ebef7bb2ff8bca100f63b71ad6c8d21b), taken from its screens, policies and roles. Potion Lite owns all records. Money is taken by one of three backends, chosen under Admin → Ticketing: Potion Lite Tickets (all of it here), TicketBrew (a temporary service for payment, transfer and refund screens) or Simple Stripe (a reduced set, listed below).

**Home:** `Lite` is Potion Lite. `Lite → Brew` means that with the TicketBrew backend it starts in Potion Lite and finishes on a TicketBrew page; with Potion Lite Tickets it stays in Potion Lite. **State:** what was true before this work (`have`, or `gap`). **Proof** says how the row was checked: `Test` is an automated test, `Browser` means it was driven in a browser with both applications running locally (payments against a stand-in for Stripe, not Stripe itself), and `Page loads` means the screen rendered but the action was not repeated this time.

## Participants

### Account

| Action                                                              | Home | State | Proof                      |
| ------------------------------------------------------------------- | ---- | ----- | -------------------------- |
| Register with legal name, preferred name, birthday, email, password | Lite | have  | Test (auth)                |
| Sign in, remember me, sign out                                      | Lite | have  | Test (auth)                |
| Verify email, forgot and reset password                             | Lite | have  | Test (auth)                |
| Change password and email                                           | Lite | have  | Test (auth)                |
| View account details, edit preferred name                           | Lite | have  | Test (profile); page loads |
| Delete own account                                                  | Lite | have  | Browser                    |
| Switch between events                                               | Lite | have  | Test; page loads           |
| Read notifications                                                  | Lite | have  | Page loads                 |

### Home and information

| Action                                            | Home       | State | Proof               |
| ------------------------------------------------- | ---------- | ----- | ------------------- |
| Event dashboard content                           | Lite       | have  | Page loads          |
| Alerts for reserved tickets and pending transfers | Lite       | have  | Test                |
| Staff "Edit Content" shortcut on the dashboard    | Lite       | gap   | Page loads          |
| "How does ticketing work?" explanation            | Lite, Brew | gap   | Browser (Brew page) |
| Privacy policy and terms                          | Lite       | have  | Page loads          |

### Buying tickets

| Action                                                              | Home        | State | Proof                          |
| ------------------------------------------------------------------- | ----------- | ----- | ------------------------------ |
| "Purchase Tickets" link, only while the event is active             | Lite        | gap   | Browser                        |
| Closed during ticket lockdown, lockdown or after the event          | Lite        | gap   | Test                           |
| Sign the event waiver before buying                                 | Lite        | gap   | Browser, test                  |
| Purchase page text, "no tickets" and "on sale from" messages        | Lite → Brew | gap   | Browser; messages in test      |
| Choose quantities; per-sale limit, stock and per-person limit       | Lite → Brew | gap   | Browser; limits in test        |
| Add-ons                                                             | Lite → Brew | gap   | Test                           |
| Buy a reserved ticket, including from a "Purchase" link             | Lite → Brew | gap   | Browser, test                  |
| Ticket-type rules enforced atomically, tickets held during checkout | Lite        | gap   | Test                           |
| Sales tax and processing fee shown before payment                   | Lite → Brew | gap   | Browser, test                  |
| Pay with Stripe                                                     | Lite → Brew | gap   | Browser (stand-in Stripe)      |
| Cancel an order, resume an unfinished checkout                      | Lite → Brew | gap   | Browser, test                  |
| Checkout and checkout-complete page text                            | Lite → Brew | gap   | Browser                        |
| Return to Potion Lite, still signed in, with tickets issued         | Lite → Brew | gap   | Browser                        |
| Tickets issued even if the buyer closes the tab after paying        | Brew, Lite  | gap   | Browser, test                  |
| Order confirmation email and notice                                 | Lite        | gap   | Test; browser showed the order |
| Claim a free reserved ticket                                        | Lite        | have  | Test                           |

### My tickets, transfers, waivers, orders

| Action                                                                   | Home        | State                          | Proof                  |
| ------------------------------------------------------------------------ | ----------- | ------------------------------ | ---------------------- |
| List purchased and reserved tickets                                      | Lite        | have                           | Browser                |
| Show and download the QR code, gated on a signed waiver                  | Lite        | have                           | Test                   |
| Start a transfer of purchased or reserved tickets, with the warning      | Lite → Brew | have (native form, no warning) | Browser, test          |
| Accept a transfer, after signing the waiver if required                  | Lite        | have                           | Browser, test          |
| Cancel a pending transfer                                                | Lite        | have                           | Test                   |
| Recipient without an account is emailed and can accept after registering | Lite        | have                           | Test                   |
| Sign a waiver, view and download signed waivers                          | Lite        | have                           | Browser (waiver), test |
| View orders and order details                                            | Lite        | have                           | Page loads, test       |

### Volunteering and art grants

| Action                                                              | Home | State | Proof            |
| ------------------------------------------------------------------- | ---- | ----- | ---------------- |
| Browse teams and positions, filter shifts by date                   | Lite | have  | Page loads, test |
| Sign up and cancel, with ticket, capacity, window and overlap rules | Lite | have  | Test             |
| See own shifts                                                      | Lite | have  | Page loads, test |
| Browse art projects and details, vote once                          | Lite | have  | Page loads, test |

## Staff

### Dashboard, events, waivers

| Action                                                                | Home | State | Proof            |
| --------------------------------------------------------------------- | ---- | ----- | ---------------- |
| Revenue, profit, tickets sold, chart; filter by dates, event, refunds | Lite | have  | Page loads, test |
| Volunteer stats                                                       | Lite | have  | Page loads       |
| Create, edit, delete, restore, permanently delete events              | Lite | have  | Test             |
| Activate and deactivate events, select the working event              | Lite | have  | Test             |
| Edit page content                                                     | Lite | have  | Page loads, test |
| Create, edit, delete the waiver (until signed)                        | Lite | have  | Test             |
| List signed waivers                                                   | Lite | have  | Page loads       |
| Delete signed waivers, singly or in bulk                              | Lite | gap   | Test             |

### Ticketing

| Action                                                                   | Home        | State                  | Proof                  |
| ------------------------------------------------------------------------ | ----------- | ---------------------- | ---------------------- |
| Create, edit, delete, restore ticket types; public, transferable, add-on | Lite        | have                   | Browser (create), test |
| Reserve tickets: create, count, expiry, note; email sent                 | Lite        | have                   | Test                   |
| Import reserved tickets                                                  | Lite        | have                   | Test                   |
| Change reservation expiry in bulk, delete reservations                   | Lite        | have                   | Test                   |
| List and view purchased tickets                                          | Lite        | have                   | Page loads, test       |
| Void, restore and permanently delete a person's ticket                   | Lite        | gap                    | Browser, test          |
| List, view, delete pending transfers                                     | Lite        | have                   | Test                   |
| List and view orders                                                     | Lite        | have                   | Browser, test          |
| Refund an order; tickets voided and buyer told                           | Lite → Brew | gap (free orders only) | Browser, test          |
| Delete a person's orders                                                 | Lite        | gap                    | Test                   |
| List and view carts                                                      | Lite        | have                   | Page loads             |
| Complete a stuck (expired) cart without payment                          | Lite        | gap                    | Test                   |
| Delete carts                                                             | Lite        | gap                    | Test                   |
| A person's Stripe checkout sessions and payment intents                  | Lite → Brew | gap                    | Browser, test          |
| Monthly tax report email                                                 | Lite        | have                   | Test                   |

### Users and access

| Action                                                                                    | Home | State                | Proof                  |
| ----------------------------------------------------------------------------------------- | ---- | -------------------- | ---------------------- |
| Search and filter users (role, has or lacks ticket, many transferable)                    | Lite | have                 | Test                   |
| Create and edit users, roles, verified flag                                               | Lite | have                 | Test                   |
| Ban, unban, delete, restore, permanently delete                                           | Lite | have                 | Test                   |
| Permanently delete users in bulk                                                          | Lite | gap                  | Test                   |
| Email selected users                                                                      | Lite | have                 | Test                   |
| User tabs: waivers, orders, carts, transfers, tickets, reservations, shifts, scans, audit | Lite | have (actions above) | Page loads             |
| Ban list and ban by email                                                                 | Lite | have                 | Page loads, test       |
| Lockdown and banner                                                                       | Lite | have                 | Test                   |
| Audit log and restore old values                                                          | Lite | have                 | Test                   |
| Staff roles limit what each person can see and change                                     | Lite | have                 | Test                   |
| Create an admin from the command line                                                     | Lite | have                 | Script run into SQLite |

### Volunteering and art grants

| Action                                                   | Home | State                | Proof            |
| -------------------------------------------------------- | ---- | -------------------- | ---------------- |
| Teams, shift types and shifts: create, edit, delete      | Lite | have                 | Test             |
| Shift calendar, create from the calendar, new shift type | Lite | have                 | Page loads, test |
| Move a shift on the calendar, quietly or with notice     | Lite | gap (edit form only) | Browser, test    |
| Add and remove volunteers; notify on change or delete    | Lite | have                 | Test             |
| Import shifts, export volunteers                         | Lite | have                 | Test             |
| Art projects: create, edit, delete, restore, import      | Lite | have                 | Test             |
| Bulk funding and status adjustments                      | Lite | have                 | Test             |
| Delete art projects in bulk                              | Lite | gap                  | Test             |
| Funding status emails to artists                         | Lite | have                 | Test             |

### Gate

| Action                                                                  | Home | State             | Proof |
| ----------------------------------------------------------------------- | ---- | ----------------- | ----- |
| Scan a QR code or search by name, email, wristband                      | Lite | have              | Test  |
| Check in, record and change wristband; banned and similar-name warnings | Lite | have              | Test  |
| Sign a waiver at the gate, record a paper waiver                        | Lite | have              | Test  |
| Transfer a ticket at the gate, creating the user if needed              | Lite | have              | Test  |
| Create a user                                                           | Lite | have              | Test  |
| Create a free ticket with the gate admin password                       | Lite | gap (admins only) | Test  |
| Scan history and stats                                                  | Lite | have              | Test  |

## Backends

| Action                                                  | Proof                               |
| ------------------------------------------------------- | ----------------------------------- |
| Administrator picks a backend; unready ones are refused | Test, browser                       |
| Paste a Stripe key; webhook is set up and key encrypted | Test, browser, Spin                 |
| Potion Lite Tickets: cart, pay, empty cart, refund      | Test, browser; a purchase on Spin   |
| Simple Stripe: buy, free ticket, dashboard refund       | Test, browser (free ticket in test) |
| TicketBrew: buy, refund, open transfer                  | Test, browser                       |
| Switching off mid-sale finishes the payment in progress | Test                                |

Simple Stripe leaves out reservations, add-ons, transfers, tax, processing fees and refunds from the admin panel.

## Deliberate differences

These differ from the original on purpose. Say if any should change.

- Payment uses Stripe's hosted page. The original embeds Stripe's form in its own page.
- Refunding stays limited to administrators, and is unavailable if a ticket has moved to someone else (as in the original).
- Orders that still hold money (paid and not refunded) cannot be deleted. The original allows it, which loses the payment record.
- A ticket which belongs to an order or has been transferred can be voided, but not permanently deleted.
- Order confirmation is a one-line email. The original's also explains that each person needs an account and links to transfers.
- Only expired carts without an order can be deleted.
- The original's order "create" button and purchased-ticket "edit" screens are disabled by its own policies, so they are not ported.
- Shift length is changed in the edit form. The original can also drag a shift's edge on the calendar.
- The original's JSON API is switched off upstream and is not ported.
- QR codes issued by an existing Potion installation work at the gate when `APP_KEY` is set and users keep their IDs.
