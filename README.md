# Helpdesk on Catalyst by Zoho

A small helpdesk on Catalyst by Zoho: customers raise tickets and reply, agents assign them, answer, write internal notes and see what is overdue.

I work on Catalyst at Zoho. This is my own example, not an official Zoho product.

**About Catalyst by Zoho:** it is an [agent-ready, full-stack cloud](https://catalyst.zoho.com/). One project brings front-end hosting, functions, app hosting, databases, file storage, sign-in, jobs, events and AI services. Coding agents can work with it through [agent skills](https://catalyst.zoho.com/catalyst-agent-skills.html), an [MCP server](https://docs.catalyst.zoho.com/en/ai-toolkit/catalyst-mcp-server/overview/) and a [CLI mode without prompts](https://docs.catalyst.zoho.com/en/ai-toolkit/ni-cli/motivation/).

**Not tested live: signing in, and that one real customer cannot see the tickets of another.** Both were tested only with made-up people. Do the check at the end of [step 4](#4-deploy) before you use this with real customers.

- Customers see their own tickets and nothing else. Somebody else's ticket gives the same "No such ticket" as one that does not exist.
- Internal notes are in their own table, and the code for customers never reads it. Tests compare what a customer gets before and after a note is written.
- Identity and role come from Catalyst Authentication on every request, never from the browser.
- When two agents change the same ticket, the second one is told instead of overwriting the first.
- Sending twice because of a slow connection saves one ticket, reply or note.

```
browser (client/)                       Catalyst web client hosting
   |  @zcatalyst/auth: sign in, sign out
   |  fetch /server/helpdesk_api/...
   v
helpdesk_api (functions/)               Advanced I/O function, Node 24
   |  user scope:  who is calling, which role
   |  admin scope: read and write rows, list agents
   v
Tickets, Replies, Notes, Changes        Data Store tables
```

## Status

Tested on 25 December 2026. Details are in [RESULTS.md](RESULTS.md).

- **Live, in the Development environment (India):** every route refuses anonymous visitors and forged identity headers. All four tables, internal notes included, refuse direct access without a sign-in. The page loads and shows the sign-in button.
- **Live, but without a real sign-in:** tickets, replies, notes, paging, and 20 agents taking one ticket at once. These ran through a separate test function with made-up people.
- **Not tested live:** signing in, roles, isolation between real customers, whether a signed-in customer is refused by the tables, and the page on web client hosting.
- **Locally:** 49 automated tests with the real function and the real `@zcatalyst` packages against a small fake (`dev/fake-catalyst.js`).

## Quickest way

Give [PROMPT.md](PROMPT.md) to your coding agent.

## Try it without Catalyst

You need Node 22 or later.

```bash
npm run setup
npm test
npm run dev
```

`npm run dev` serves the app on `http://127.0.0.1:3000` with a fake sign-in and data in memory. Carla and Omar are customers, Asha and Ben are agents.

## Set it up yourself

### 1. Sign-in and roles

In the Catalyst console, open your project and go to Authentication.

1. Set up [hosted authentication](https://docs.catalyst.zoho.com/en/cloud-scale/help/authentication/native-catalyst-authentication/hosted-authentication-type/introduction/). Turn on public signup only if anybody may raise tickets.
2. Under User Management, open Roles and [add a role](https://docs.catalyst.zoho.com/en/cloud-scale/help/authentication/user-management/roles/implementation/) named exactly `Agent`. Keep `App User` as the default role. Everyone who is not an agent is a customer.
3. Add your agents and give them the `Agent` role.

### 2. Tables

Create four tables in Data Store. Tick Is Unique on the four key columns when you create them: it [cannot be changed later](https://docs.catalyst.zoho.com/en/cloud-scale/help/data-store/columns/).

`Tickets`

| Column | Type | Settings |
|---|---|---|
| `ticket_key` | VarChar, 36 | **Is Unique**, mandatory |
| `requester_id` | VarChar, 50 | |
| `requester_name` | VarChar, 255 | |
| `requester_email` | VarChar, 255 | |
| `subject` | VarChar, 200 | |
| `body` | Text | |
| `urgency` | VarChar, 10 | `low`, `normal` or `high` |
| `ticket_status` | VarChar, 10 | `open`, `waiting`, `resolved` or `closed` |
| `assignee_id` | VarChar, 50 | a user ID, or `none` |
| `request_hash` | VarChar, 64 | |
| `created_at` | BigInt | milliseconds since 1970, like all times here |
| `due_at` | BigInt | |
| `revision` | Int | number of the newest change in this row |

`Replies`

| Column | Type | Settings |
|---|---|---|
| `reply_key` | VarChar, 36 | **Is Unique**, mandatory |
| `ticket_key` | VarChar, 36 | |
| `author_id` | VarChar, 50 | |
| `author_name` | VarChar, 255 | |
| `author_kind` | VarChar, 10 | `customer` or `agent` |
| `body` | Text | |
| `request_hash` | VarChar, 64 | |
| `created_at` | BigInt | |

`Notes`

| Column | Type | Settings |
|---|---|---|
| `note_key` | VarChar, 36 | **Is Unique**, mandatory |
| `ticket_key` | VarChar, 36 | |
| `author_id` | VarChar, 50 | |
| `author_name` | VarChar, 255 | |
| `body` | Text | |
| `request_hash` | VarChar, 64 | |
| `created_at` | BigInt | |

`Changes`

| Column | Type | Settings |
|---|---|---|
| `change_key` | VarChar, 50 | **Is Unique**, mandatory |
| `change_id` | VarChar, 36 | |
| `ticket_key` | VarChar, 36 | |
| `revision` | Int | |
| `ticket_status` | VarChar, 10 | |
| `assignee_id` | VarChar, 50 | |
| `due_at` | BigInt | |
| `reply_key` | VarChar, 36 | the reply that caused the change, or `none` |
| `changed_by` | VarChar, 50 | |
| `created_at` | BigInt | |

For all four tables, open [Scopes & Permissions](https://docs.catalyst.zoho.com/en/cloud-scale/help/data-store/scopes-and-permissions/) and clear every permission for `App User` and `Agent`. This matters most. New tables give `App User` the Select permission. With Select left on, a signed-in customer can read the table from the browser, internal notes included, and skip every check in this app.

### 3. Settings

In `functions/helpdesk_api/catalyst-config.json`:

| Variable | Meaning | Default |
|---|---|---|
| `AGENT_ROLES` | Role names that are agents, separated by commas | `Agent` |
| `REPLY_HOURS` | Hours until an open ticket is overdue, by urgency | `high=4,normal=24,low=72` |

### 4. Deploy

The project ID is in the [General settings](https://docs.catalyst.zoho.com/en/getting-started/set-up-a-catalyst-project/general-settings/) of your project, and the org ID is part of the [console URL](https://docs.catalyst.zoho.com/en/getting-started/catalyst-organizations/).

```bash
npm install -g zcatalyst-cli
catalyst login
npm run setup
catalyst init --org YOUR_ORG_ID -p YOUR_PROJECT_ID -ni
catalyst deploy
```

Check afterwards that the content of `catalyst.json` is unchanged. The deploy builds `client/auth.bundle.js` first and prints the address of the app, which ends in `/app/index.html`.

A project has one web client, and it keeps its first name. If yours already has one, this deploy replaces that page. If the deploy stops because the name is different, put the existing name in `client/client-package.json`.

Then check with two customers and one agent: write an internal note, and make sure that neither customer sees it and that the second customer does not see the ticket of the first.

## API

All paths start with `/server/helpdesk_api`. Every route needs a signed-in user. To try them with curl, run `npm run dev` and use its fake session:

```bash
API=http://127.0.0.1:3000/server/helpdesk_api
KEY=$(node -p 'crypto.randomUUID()')
NOTE=$(node -p 'crypto.randomUUID()')

curl -b dev_user=carla -H 'Content-Type: application/json' $API/tickets \
  -d "{\"key\":\"$KEY\",\"subject\":\"Cannot export\",\"body\":\"The button does nothing\",\"urgency\":\"high\"}"

curl -b dev_user=asha -H 'Content-Type: application/json' $API/tickets/$KEY/assignee \
  -d '{"from":null,"to":"201"}'

curl -b dev_user=asha -H 'Content-Type: application/json' $API/tickets/$KEY/notes \
  -d "{\"key\":\"$NOTE\",\"body\":\"Looks like the export bug\"}"

# The agent gets the note, the customer does not, and another customer gets a 404
curl -b dev_user=asha $API/tickets/$KEY
curl -b dev_user=carla $API/tickets/$KEY
curl -b dev_user=omar $API/tickets/$KEY
```

| Route | Who | Result |
|---|---|---|
| `GET /me` | anyone signed in | name, whether they are an agent |
| `GET /tickets?offset=0` | customers | their own tickets, 25 a page |
| `GET /tickets?view=active&offset=0` | agents | `active`, `mine`, `overdue` or `all` |
| `GET /tickets/KEY` | requester, agents | one ticket with replies, and notes for agents |
| `POST /tickets` | customers | 201, or 200 if this key was already saved |
| `POST /tickets/KEY/replies` | requester, agents | 201 or 200, or 409 if the ticket is closed |
| `POST /tickets/KEY/notes` | agents | 201 or 200 |
| `POST /tickets/KEY/status` | agents | send `from` and `to`; 409 if it changed meanwhile |
| `POST /tickets/KEY/assignee` | agents | send `from` and `to`; 409 if it changed meanwhile |
| `GET /agents` | agents | people a ticket can be assigned to |

## How it works

**Status.** A new ticket is `open`. An agent's reply makes it `waiting`, a customer's reply makes it `open` again and restarts the clock. Only open tickets become overdue. Closed is final.

**Two agents at once.** A change says what the agent saw, for example `{"from":null,"to":"201"}`. It is saved as a new row in `Changes` with the next revision number of the ticket, and `change_key` (ticket and revision) is unique. So only one change can become revision 5. Whoever loses looks at the ticket again: if it still is as they saw it, their change becomes revision 6, otherwise they get a 409.

The newest row in `Changes` is the truth. `Tickets` has a copy so that lists can filter. If the function stops between the two writes, the next person who opens the ticket repairs the copy.

A conditional UPDATE is not a lock; use an insert into a unique column.

**Sending twice.** The page creates a key for each ticket, reply and note, and the [unique columns](https://docs.catalyst.zoho.com/en/cloud-scale/help/data-store/columns/) refuse a second row. This also covers the SDK, which repeats a write by itself when the connection breaks.

## Things that can catch you out

- **Pass the app.** Always pass the app to the service class, as in `new Datastore(app)`, so calls run with the scope you chose. A test checks it.
- **Old SDK versions on Node 20.** `@zcatalyst/*` 1.x needs Node 22 or later. On Node 20, `npm install @zcatalyst/auth` without a version quietly installs 0.0.4. The versions here are pinned; keep them pinned.
- **A forgotten Is Unique.** The function checks the four key columns before its first write and refuses to save anything if one is not unique. The reason is in the function log.
- **A reply is two writes.** The reply is saved first, then the change of status. There is no transaction. If the second write fails, the sender gets an error, and sending again repairs it without a second reply. If they never do, the reply is there but the status is old.
- **Call `zcAuth.init()` first in the browser.** Without it, the first visit asks for a project called `undefined` and the page does not load. Later visits can work, because the browser has stored the project ID, so test in a private window.
- **Many replies to one ticket in the same second** can answer 503 "Please try again". The reply is saved, and sending it again finishes the job. Live, 10 at once all worked, and of 20 at once 7 got this answer.
- **Lists can be behind for a moment.** They read the copy in `Tickets`. Opening the ticket always shows the newest change.
- **A reply can cross with closing.** If an agent closes a ticket at the moment a customer replies, the reply can be saved on the closed ticket. Agents see it there, but the ticket does not reopen.
- **Agents see every ticket.** There are no teams or departments.
- **Customers see the names of agents who reply.** Use a shared display name if you do not want that.
- **Role names are compared exactly.** `agent` is not `Agent`. With `AGENT_ROLES` empty, everyone is a customer.
- **Pages can shift.** Lists use an offset, so a ticket raised while you page can make one appear twice.
- **There are no emails or attachments.** `Changes` keeps the history of status and assignee, but the page does not show it. Agents have to look at the list. Overdue is worked out when somebody looks, nothing is sent.
- **Overdue counts all hours**, nights and weekends included.

## When not to use this

If you need email or chat channels, business hours, reports or many teams, use a finished helpdesk product. Use this when you want a small ticket flow inside your own app, or a pattern for keeping private rows away from the people they are about.

## Limits

Limits of Catalyst itself that this repo mentions are defaults or what one test project showed, not fixed ceilings. Catalyst support can raise soft limits on request: write to support@zohocatalyst.com with your project, the limit and the number you need. See [Catalyst limits and how to raise them](https://github.com/srinathpasupathi/catalyst-examples/blob/main/limits.md).

## Related examples

- [catalyst-expense-approvals](https://github.com/srinathpasupathi/catalyst-expense-approvals): submit, approve and reject expenses with an audit trail
- [catalyst-appointment-booking](https://github.com/srinathpasupathi/catalyst-appointment-booking): take bookings without double booking
- [catalyst-feedback-board](https://github.com/srinathpasupathi/catalyst-feedback-board): collect ideas and votes from visitors
- [catalyst-saas-starter](https://github.com/srinathpasupathi/catalyst-saas-starter): start a multi-tenant web app with workspaces and roles

All examples, sorted by what you want to build: [catalyst-examples](https://github.com/srinathpasupathi/catalyst-examples).

## License

MIT. `npm run build` puts parts of the Apache-2.0 licensed `@zcatalyst` packages into `client/auth.bundle.js`.
