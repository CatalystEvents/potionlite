# Ticket service protocol

This is the protocol for the TicketBrew backend, one of [three](README.md#sell-tickets).
Potion Lite owns every account, ticket, order and permission. A separate service (TicketBrew) shows the cart, Stripe checkout, transfer, refund and Stripe
lookup screens, then sends the person back. The service is temporary and keeps no records of record,
so it can be removed once you sell with Potion Lite Tickets.
New sales and transfers go to it only while it is selected under Admin → Ticketing.

## Settings

| Setting             | Purpose                                                             |
| ------------------- | ------------------------------------------------------------------- |
| `TICKETBREW_URL`    | The service's origin, with no path.                                 |
| `TICKETBREW_SECRET` | A random secret of at least 32 characters, shared with the service. |

With either one missing, TicketBrew cannot be selected and the API returns 404. On Spin, set the `ticketbrew_url` and `ticketbrew_secret`
variables; the URL also controls which host the component may call.

## Signing

Requests in both directions carry `X-Ticketing-Signature: t=<unix time>,v1=<signature>`, where the
signature is the hex HMAC-SHA256 of `<t>.<METHOD>.<path>.<body>` using the shared secret. The time
must be within five minutes. Bodies and replies are JSON, and money is in integer cents.

## Leaving Potion Lite

A signed-in person opens `/tickets/buy` (optionally `?reserved=<id>`), `/tickets/transfer`
(`?purchased=<id>` or `?reserved=<id>`), Refund order on an order, or a user's Stripe Data tab.
Potion Lite records a two-hour handoff and calls `POST <service>/api/sessions` with:

`handoff`, `purpose` (`purchase`, `transfer`, `refund` or `stripe`), `subject` (a reservation, ticket
(negative for a reserved ticket), order or user ID), `org`, `user.name`, `user.email`, `event.name`,
`return_url` and `cancel_url`.

The service replies `{"url": …}` with a single-use link on its own origin, and the browser is sent
there. The Potion Lite session cookie is `SameSite=Lax`, so the person is still signed in on return.

## Calls to Potion Lite

`POST /api/ticketing/<operation>`. A `handoff` identifies the visit and limits it to its purpose,
person and event. Its owner must still be active and not banned.

| Operation      | Body                                                                                                 | Reply                                              |
| -------------- | ---------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `catalog`      | `handoff`                                                                                            | Sale state, offers, page content and any held cart |
| `hold`         | `handoff`, `items[{id,reservation,quantity}]`, `subtotal_cents`, `tax_cents`, `fees_cents`           | `cart`, held for 10 minutes                        |
| `checkout`     | `handoff`, `cart_id`, `stripe_checkout_id`                                                           | Extends the hold while payment is open             |
| `release`      | `cart_id`, `stripe_checkout_id` if payment started                                                   | Frees the tickets                                  |
| `complete`     | `cart_id`, `stripe_checkout_id`, `payment_intent`, `paid_cents`; a free cart instead needs `handoff` | `order_id`                                         |
| `tickets`      | `handoff`                                                                                            | Transferable tickets and the preselected one       |
| `transfer`     | `handoff`, `recipient_email`, `tickets[{kind,id}]`                                                   | Starts a transfer                                  |
| `refund-quote` | `handoff`                                                                                            | The order, amount, payment intent and any block    |
| `refunded`     | `order_id`, `payment_intent`, `handoff`                                                              | Marks the order refunded and voids its tickets     |
| `payments`     | `handoff` (administrator)                                                                            | The person's Stripe checkout session IDs           |

`release`, `complete` and `refunded` also work after a visit expires, so that a late webhook or retry
can finish. `complete` and `refunded` are safe to repeat. These three also keep working after another backend
is selected. A cart with an open payment stays held until
the service completes or releases it.

Errors are `{"message": …}`: 401 bad signature, 403 not permitted, 404, 409 no longer possible,
410 visit expired, 413, 422 invalid input, 423 transfers closed or another backend selected, 503 try again.

## Trust

Anyone holding the secret can issue tickets for a held cart and mark a paid order refunded. Potion
Lite cannot check with Stripe that money moved. Keep the secret only in the two deployments, and
rotate it in both if it may have leaked.
