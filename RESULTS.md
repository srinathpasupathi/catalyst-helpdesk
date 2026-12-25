# Test results

What happened when this example ran in a real Catalyst project.

**Not tested live: signing in, and that one real customer cannot see the tickets of another.** The full list is at the end.

## Setup

| | |
|---|---|
| Test date | 25 December 2026 |
| Catalyst environment | Development |
| Data centre | India |
| Function | Advanced I/O, `node24` |
| Data | Made up |

The project was shared with other tests at the same time, so treat timings as what was seen that day, not as a guarantee.

Two functions were deployed:

1. **`helpdesk_api`**, with the server code of this repo, for the tests without a sign-in.
2. **A test function**, not in this repo, protected by a random key. It ran the same `lib/` files and the same tables with made-up customers and agents in place of the sign-in.

## Without a sign-in

```
curl -i https://YOUR_APP_DOMAIN/server/helpdesk_api/tickets

HTTP 401
{"error":"signed_out","message":"Sign in first"}
```

Eleven requests, covering every route and an unknown path:

| Caller | Result |
|---|---|
| Nobody signed in | 401, 11 of 11 |
| Forged `x-zc-...` headers of an admin, with a forged agent role | 401, 11 of 11 |
| Only `x-zc-user-type: admin` | 401, 11 of 11 |
| A forged user token in `x-zc-...` headers | 401, 11 of 11 |
| A made-up `Authorization` header | 401 `INVALID_TOKEN`, 11 of 11, from Catalyst itself |
| The cookie of the local fake sign-in | 401, 11 of 11 |

Direct access to the tables over REST, without this app:

| Table | Read rows | Insert a row | ZCQL query |
|---|---|---|---|
| `Notes` | 401 | 401 | 401 |
| `Tickets` | 401 | 401 | 401 |
| `Replies` | 401 | 401 | 401 |
| `Changes` | 401 | 401 | 401 |

Each was tried with no headers, with forged identity headers and with a made-up `Authorization` header. The permissions of `App User` were cleared first, as in the README.

## Tickets, with made-up people

| Test | Result |
|---|---|
| Ticket with emoji, quotes, HTML and indented lines | Text kept, only spaces at the start and end removed |
| Same ticket sent again, then the same key with other text | 200, then 409 |
| Note written and ticket assigned | The customer's answer stayed the same, byte for byte |
| Another customer opens or answers the ticket | 404 |
| Another customer writes a note | 403 |
| Agent replies, customer replies | `waiting`, then `open` |
| The old agent reply sent again | 200, still `open` |
| Status change from an old page | 409, "It is now open." |
| 27 tickets, 25 a page | 25 and 2, no gaps or repeats |
| Copy in `Tickets` set back by hand | Repaired when the ticket was opened |

## Changes at the same moment

All calls ran inside one function with `Promise.all`, so that they really overlapped.

| Test | Result |
|---|---|
| 20 agents take the same ticket, 10 runs | 1 succeeded each time, and the ticket had the winner's name. The others got a 409 |
| 20 agents set one of three statuses, 6 runs | One change saved each time. Agents who wanted the winning status got a 200, the others a 409 |
| Customer replies while an agent sets the ticket to resolved, 6 runs | Reply saved, and the ticket ended `open` each time |
| 5 replies (2 runs) and 10 replies (1 run) at once | All worked |
| 20 replies at once | All 20 saved. 13 finished, 7 got a 503 "Please try again" |

In the later runs the shared project was busy, and Catalyst refused 5 of these calls with a 429 `TOO_MANY_REQUESTS`. The app answers 500 in that case, and trying again is safe.

A conditional UPDATE is not a lock; use an insert into a unique column, as this example does.

## The page

The page files were served by the test function on the project's own domain. They loaded, asked Catalyst who is signed in, and showed the sign-in button.

This found a bug: the page did not call `zcAuth.init()`. On a first visit it asked for a project called `undefined`, got a 404 and showed an error. Later visits worked, because the browser had stored the project ID. It is fixed, and the local fake now fails in the same way.

## Local tests

```
npm run setup
npm test

pass 49
fail 0
```

Run on Node 24. To check that the tests notice mistakes, two rules were broken on purpose: a losing change that thinks it won, and notes sent to customers. Three and five tests failed. The code was then restored.

In a browser with the local fake, a customer raised a ticket and replied, and an agent assigned it and changed its status.

## Not tested

- Signing in, signing up and roles
- Isolation between two real customers
- Whether the tables refuse a signed-in customer. Only callers without a sign-in were tried
- The list of agents from Catalyst Authentication
- The page on web client hosting, and `catalyst deploy` for the whole project at once
- Production environment and other data centres
