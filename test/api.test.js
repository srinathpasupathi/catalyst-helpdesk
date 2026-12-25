'use strict';
// The real handler and the real @zcatalyst packages, against a fake Catalyst API.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { createFakeCatalyst, catalystHeaders } = require('../dev/fake-catalyst');
const { TABLES, USERS } = require('../dev/fixtures');
const { createHandler } = require('../functions/helpdesk_api/lib/app');
const { readConfig } = require('../functions/helpdesk_api/lib/rules');

const LIB = path.join(__dirname, '../functions/helpdesk_api/lib');
const STORE = require.resolve('../functions/helpdesk_api/lib/store');
const HOUR = 3600 * 1000;
const START = Date.UTC(2026, 11, 25, 10);
const SECRET = 'SECRET-NOTE-TEXT';
const logged = [];
let clock;
let fake;
let server;
let base;

async function startApi() {
  delete require.cache[STORE]; // forget that the unique columns were checked
  const handler = createHandler({
    connect: require(STORE).connect,
    config: readConfig({ AGENT_ROLES: 'Agent', REPLY_HOURS: 'high=4,normal=24,low=72' }),
    now: () => clock++,
    log: { error: (line) => logged.push(line) },
  });
  server = http.createServer((req, res) => {
    Object.assign(req.headers, catalystHeaders(req.headers['x-test-user']));
    handler(req, res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
}
const stopApi = () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); });

before(async () => {
  fake = createFakeCatalyst({ tables: structuredClone(TABLES), users: {} });
  await fake.start();
  await startApi();
});
after(async () => { await stopApi(); await fake.stop(); });
beforeEach(() => {
  for (const rows of Object.values(fake.rows)) rows.length = 0;
  for (const key of Object.keys(fake.users)) delete fake.users[key];
  Object.assign(fake.users, structuredClone(USERS));
  fake.log.length = 0;
  fake.intercept = async () => undefined;
  logged.length = 0;
  clock = START;
});

async function call(user, method, url, body, headers = {}) {
  const response = await fetch(base + url, {
    method,
    headers: { ...(user && { 'x-test-user': user }), ...(body !== undefined && { 'Content-Type': 'application/json' }), ...headers },
    body: typeof body === 'string' ? body : body && JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}
const post = (user, url, body) => call(user, 'POST', url, body);
const get = (user, url) => call(user, 'GET', url);
const uuid = () => crypto.randomUUID();
const draft = (change) => ({ key: uuid(), subject: "O'Brien; <b>hi</b>", body: 'It broke', urgency: 'normal', ...change });
async function raise(user = 'carla', change) {
  const body = draft(change);
  assert.equal((await post(user, '/tickets', body)).status, 201);
  return body.key;
}
// Loses the answer to the first matching call after the work is done. The SDK then sends it again.
function dropOnce(matches) {
  let done = false;
  fake.intercept = async (request) => {
    if (done || !matches(request)) return undefined;
    done = true;
    return 'drop';
  };
}
// Holds matching calls until `count` of them have arrived.
function holdUntil(count, matches) {
  let release;
  let waiting = 0;
  const gate = new Promise((resolve) => { release = resolve; });
  fake.intercept = async (request) => {
    if (!matches(request)) return undefined;
    if (++waiting === count) release();
    return gate;
  };
}
const isInsert = (table) => (r) => r.path === `/table/${table}/row`;
const isCopy = (r) => r.path === '/query' && r.body.query.startsWith('UPDATE Tickets');

// Every route that names a ticket, with a body that would work for an agent.
const ticketRoutes = (key) => [
  ['GET', `/tickets/${key}`],
  ['POST', `/tickets/${key}/replies`, { key: uuid(), body: 'x' }],
  ['POST', `/tickets/${key}/notes`, { key: uuid(), body: 'x' }],
  ['POST', `/tickets/${key}/status`, { from: 'open', to: 'closed' }],
  ['POST', `/tickets/${key}/assignee`, { from: null, to: '201' }],
];

test('signed-out visitors get 401 on every route and no table is touched', async () => {
  for (const [method, url, body] of [['GET', '/me'], ['GET', '/tickets'], ['POST', '/tickets', draft()], ['GET', '/agents'], ['GET', '/nope'], ...ticketRoutes(uuid())]) {
    assert.equal((await call(undefined, method, url, body)).status, 401, `${method} ${url}`);
  }
  assert.deepEqual(fake.log, []);
});

test('an account that is not active is refused', async () => {
  fake.users.carla.status = 'DISABLED';
  assert.equal((await get('carla', '/tickets')).status, 403);
});

test('a customer raises a ticket and sees it exactly as typed', async () => {
  const key = await raise();
  const { status, body } = await get('carla', `/tickets/${key}`);
  assert.equal(status, 200);
  assert.deepEqual(body, { key, subject: "O'Brien; <b>hi</b>", body: 'It broke', urgency: 'normal', status: 'open', createdAt: START, replies: [] });
});

test("customers get the same 404 for another customer's ticket as for a missing one, on every route", async () => {
  const key = await raise('carla');
  const before = structuredClone(fake.rows);
  const missing = await get('omar', `/tickets/${uuid()}`);
  assert.equal(missing.status, 404);
  for (const [method, url, body] of ticketRoutes(key).slice(0, 2)) {
    assert.deepEqual(await call('omar', method, url, body), missing, `${method} ${url}`);
  }
  for (const [method, url, body] of ticketRoutes(key).slice(2)) {
    assert.equal((await call('omar', method, url, body)).status, 403, `${method} ${url}`);
  }
  assert.deepEqual(fake.rows, before);
});

test('a customer list has only their own tickets, whatever the query says', async () => {
  const mine = await raise('omar');
  await raise('carla');
  for (const query of ['', '?view=all', '?view=overdue', '?requesterId=101', '?requester_id=101']) {
    const { body } = await get('omar', `/tickets${query}`);
    assert.deepEqual(body.items.map((t) => t.key), [mine], query);
  }
});

test('customers never see internal notes, not even that one exists', async () => {
  const key = await raise('carla');
  await post('asha', `/tickets/${key}/replies`, { key: uuid(), body: 'We are looking' });
  const seen = async () => [await get('carla', `/tickets/${key}`), await get('carla', '/tickets')];
  const before = await seen();
  fake.log.length = 0;
  assert.equal((await post('asha', `/tickets/${key}/notes`, { key: uuid(), body: SECRET })).status, 201);
  await post('ben', `/tickets/${key}/assignee`, { from: null, to: '202' });

  // Byte for byte the same answers as before the note and the assignment.
  assert.deepEqual(await seen(), before);
  assert.equal((await get('asha', `/tickets/${key}`)).body.notes[0].body, SECRET);
});

test('the Notes table is not even read for a customer', async () => {
  const key = await raise('carla');
  await post('asha', `/tickets/${key}/notes`, { key: uuid(), body: SECRET });
  fake.log.length = 0;
  await get('carla', '/tickets');
  await get('carla', `/tickets/${key}`);
  assert.ok(fake.log.length > 0);
  assert.equal(fake.log.some((r) => JSON.stringify(r).includes('Notes')), false);
});

test('no answer a customer can get contains note text, for every route', async () => {
  const key = await raise('carla');
  const noteKey = uuid();
  await post('asha', `/tickets/${key}/notes`, { key: noteKey, body: SECRET });
  const routes = [['GET', '/me'], ['GET', '/agents'], ['GET', '/tickets?view=all'], ...ticketRoutes(key),
    ['POST', `/tickets/${key}/replies`, { key: noteKey, body: 'x' }], ['POST', '/tickets', draft({ key: noteKey })]];
  for (const user of ['carla', 'omar']) {
    for (const [method, url, body] of routes) {
      assert.equal(JSON.stringify(await call(user, method, url, body)).includes(SECRET), false, `${user} ${method} ${url}`);
    }
  }
});

test('customers cannot use agent actions on their own ticket', async () => {
  const key = await raise('carla');
  for (const [method, url, body] of ticketRoutes(key).slice(2)) {
    assert.equal((await call('carla', method, url, body)).status, 403, url);
  }
  assert.equal((await get('carla', '/agents')).status, 403);
  assert.equal(fake.rows.Notes.length, 0);
  assert.equal(fake.rows.Tickets[0].ticket_status, 'open');
});

test('role and identity in the request are ignored', async () => {
  const key = await raise('carla');
  const forged = { role: 'Agent', isAgent: true, user_id: '201', requesterId: '102' };
  assert.equal((await call('omar', 'GET', `/tickets/${key}?role=Agent`, undefined, { 'x-role': 'Agent', 'x-user-id': '101' })).status, 404);
  const mine = draft();
  await post('omar', '/tickets', { ...mine, ...forged });
  assert.equal(fake.rows.Tickets.find((t) => t.ticket_key === mine.key).requester_id, '102');
  assert.equal((await get('omar', '/me')).body.isAgent, false);
});

test('losing the agent role takes effect on the next request', async () => {
  const key = await raise('carla');
  assert.equal((await get('ben', `/tickets/${key}`)).status, 200);
  fake.users.ben.role_details.role_name = 'App User';
  assert.equal((await get('ben', `/tickets/${key}`)).status, 404);
});

test('replies change who has to act next, and customers do not see agent fields', async () => {
  const key = await raise('carla');
  await post('asha', `/tickets/${key}/replies`, { key: uuid(), body: 'Which version?' });
  let ticket = (await get('asha', `/tickets/${key}`)).body;
  assert.equal(ticket.status, 'waiting');
  clock = START + 100 * HOUR;
  await post('carla', `/tickets/${key}/replies`, { key: uuid(), body: 'Version 2' });
  ticket = (await get('asha', `/tickets/${key}`)).body;
  assert.equal(ticket.status, 'open');
  assert.equal(Math.round((ticket.dueAt - START) / HOUR), 124);
  assert.deepEqual(ticket.replies.map((r) => [r.by, r.fromAgent]), [['Asha Example', true], ['Carla Example', false]]);
  const own = (await get('carla', `/tickets/${key}`)).body;
  for (const hidden of ['notes', 'assigneeId', 'dueAt', 'overdue', 'requester', 'next', 'requestHash']) assert.equal(hidden in own, false, hidden);
});

test('a customer reply reopens a resolved ticket but not a closed one', async () => {
  const key = await raise('carla');
  await post('asha', `/tickets/${key}/status`, { from: 'open', to: 'resolved' });
  await post('carla', `/tickets/${key}/replies`, { key: uuid(), body: 'Still broken' });
  assert.equal(fake.rows.Tickets[0].ticket_status, 'open');
  await post('asha', `/tickets/${key}/status`, { from: 'open', to: 'closed' });
  assert.equal((await post('carla', `/tickets/${key}/replies`, { key: uuid(), body: 'Hello?' })).status, 409);
  assert.equal(fake.rows.Replies.length, 1);
});

test('the overdue view has only late open tickets, the latest first', async () => {
  const low = await raise('carla', { urgency: 'low' });
  const normal = await raise('omar', { urgency: 'normal' });
  const high = await raise('carla', { urgency: 'high' });
  const answered = await raise('carla', { urgency: 'high' });
  await post('asha', `/tickets/${answered}/replies`, { key: uuid(), body: 'Done?' });
  const overdue = async () => (await get('ben', '/tickets?view=overdue')).body.items.map((t) => t.key);
  assert.deepEqual(await overdue(), []);
  clock = START + 25 * HOUR;
  assert.deepEqual(await overdue(), [high, normal]);
  clock = START + 73 * HOUR;
  assert.deepEqual(await overdue(), [high, normal, low]);
});

test('agent views: active, mine, all, and an unknown one', async () => {
  const a = await raise('carla');
  const b = await raise('omar');
  await post('asha', `/tickets/${a}/assignee`, { from: null, to: '201' });
  await post('asha', `/tickets/${b}/status`, { from: 'open', to: 'closed' });
  const keys = async (view) => (await get('asha', `/tickets?view=${view}`)).body.items.map((t) => t.key);
  assert.deepEqual(await keys('active'), [a]);
  assert.deepEqual(await keys('mine'), [a]);
  assert.deepEqual(await keys('all'), [b, a]);
  assert.equal((await get('asha', '/tickets?view=constructor')).status, 400);
});

test('lists are paged without gaps or repeats', async () => {
  const keys = [];
  for (let i = 0; i < 30; i++) keys.unshift(await raise());
  const first = (await get('carla', '/tickets')).body;
  const second = (await get('carla', `/tickets?offset=${first.nextOffset}`)).body;
  assert.equal(first.items.length, 25);
  assert.equal(second.nextOffset, null);
  assert.deepEqual([...first.items, ...second.items].map((t) => t.key), keys);
});

test('a ticket with more than 300 replies is read completely', async () => {
  const key = await raise();
  for (let i = 0; i < 305; i++) {
    fake.rows.Replies.push({ ROWID: String(i), reply_key: uuid(), ticket_key: key, author_name: 'x', author_kind: 'customer', body: String(i), created_at: String(i) });
  }
  const { replies } = (await get('carla', `/tickets/${key}`)).body;
  assert.deepEqual(replies.map((r) => Number(r.body)), Array.from({ length: 305 }, (_, i) => i));
});

test('tickets can be assigned to active agents only', async () => {
  const key = await raise();
  const assign = (to) => post('asha', `/tickets/${key}/assignee`, { from: null, to });
  assert.equal((await assign('101')).status, 400);
  assert.equal((await assign('999')).status, 400);
  fake.users.ben.status = 'DISABLED';
  assert.equal((await assign('202')).status, 400);
  assert.equal((await assign('201')).body.assigneeId, '201');
  assert.deepEqual((await get('asha', '/agents')).body, [{ id: '201', name: 'Asha Example' }]);
});

test('when 20 agents take a ticket at the same moment, one gets it and the others are told', async () => {
  const people = Array.from({ length: 20 }, (_, i) => `agent${i}`);
  people.forEach((name, i) => { fake.users[name] = { ...structuredClone(USERS.asha), user_id: String(300 + i) }; });
  for (let round = 0; round < 3; round++) {
    const key = await raise();
    holdUntil(20, isInsert('Changes'));
    const results = await Promise.all(people.map((name, i) => post(name, `/tickets/${key}/assignee`, { from: null, to: String(300 + i) })));
    assert.equal(results.filter((r) => r.status === 200).length, 1);
    assert.equal(results.filter((r) => r.status === 409).length, 19);
    const winner = String(300 + results.findIndex((r) => r.status === 200));
    assert.equal((await get('asha', `/tickets/${key}`)).body.assigneeId, winner);
    assert.equal(fake.rows.Tickets.find((t) => t.ticket_key === key).assignee_id, winner);
  }
});

test('in the fake a conditional UPDATE is not a lock, so no test can rely on it', async () => {
  const key = await raise();
  const claim = (id) => fetch(`${process.env.X_ZOHO_CATALYST_CONSOLE_URL}/baas/v1/project/1/query`, {
    method: 'POST', headers: { authorization: 'Zoho-oauthtoken admin' },
    body: JSON.stringify({ query: `UPDATE Tickets SET assignee_id = '${id}' WHERE ticket_key = '${key}' AND assignee_id = 'none'` }),
  }).then((r) => r.json());
  const answers = await Promise.all(['1', '2', '3'].map(claim));
  assert.deepEqual(answers.map((a) => a.data.length), [1, 1, 1]);
});

test('two different changes at the same moment are both kept', async () => {
  const key = await raise();
  holdUntil(2, isInsert('Changes'));
  const results = await Promise.all([
    post('asha', `/tickets/${key}/assignee`, { from: null, to: '202' }),
    post('ben', `/tickets/${key}/status`, { from: 'open', to: 'resolved' }),
  ]);
  assert.deepEqual(results.map((r) => r.status), [200, 200]);
  const { status, assigneeId } = (await get('asha', `/tickets/${key}`)).body;
  assert.deepEqual([status, assigneeId], ['resolved', '202']);
});

test('a customer reply is not lost when an agent resolves the ticket at the same moment', async () => {
  for (let round = 0; round < 5; round++) {
    const key = await raise();
    await post('asha', `/tickets/${key}/replies`, { key: uuid(), body: 'Which version?' });
    holdUntil(2, isInsert('Changes'));
    const [reply, resolve] = await Promise.all([
      post('carla', `/tickets/${key}/replies`, { key: uuid(), body: 'Version 2' }),
      post('asha', `/tickets/${key}/status`, { from: 'waiting', to: 'resolved' }),
    ]);
    assert.equal(reply.status, 201);
    assert.ok([200, 409].includes(resolve.status));
    assert.equal((await get('asha', `/tickets/${key}`)).body.status, 'open');
  }
});

test('a change that was saved but not copied to the ticket is copied on the next look', async () => {
  const key = await raise();
  fake.intercept = async (r) => (isCopy(r) ? { status: 500, code: 'INTERNAL' } : undefined);
  assert.equal((await post('asha', `/tickets/${key}/status`, { from: 'open', to: 'closed' })).status, 500);
  assert.equal(fake.rows.Tickets[0].ticket_status, 'open');
  fake.intercept = async () => undefined;
  assert.equal((await get('carla', `/tickets/${key}`)).body.status, 'closed');
  assert.equal(fake.rows.Tickets[0].ticket_status, 'closed');
});

test('a status change based on an old page is refused', async () => {
  const key = await raise();
  await post('asha', `/tickets/${key}/status`, { from: 'open', to: 'closed' });
  const late = await post('ben', `/tickets/${key}/status`, { from: 'open', to: 'resolved' });
  assert.equal(late.status, 409);
  assert.match(late.body.message, /now closed/);
  assert.equal(fake.rows.Tickets[0].ticket_status, 'closed');
});

for (const [name, table, url, user] of [
  ['ticket', 'Tickets', () => '/tickets', 'carla'],
  ['reply', 'Replies', (key) => `/tickets/${key}/replies`, 'carla'],
  ['note', 'Notes', (key) => `/tickets/${key}/notes`, 'asha'],
]) {
  test(`a ${name} is saved once when the SDK sends the insert again after a lost connection`, async () => {
    const key = table === 'Tickets' ? undefined : await raise();
    fake.log.length = 0;
    dropOnce(isInsert(table));
    const result = await post(user, url(key), draft());
    assert.equal(fake.log.filter(isInsert(table)).length, 2, 'the SDK did send it twice');
    assert.equal(result.status, 200);
    assert.equal(fake.rows[table].length, 1);
  });

  test(`a ${name} sent twice by the browser is saved once, also at the same moment`, async () => {
    const key = table === 'Tickets' ? undefined : await raise();
    const body = draft();
    holdUntil(2, isInsert(table));
    const both = await Promise.all([post(user, url(key), body), post(user, url(key), body)]);
    assert.deepEqual(both.map((r) => r.status).sort(), [200, 201]);
    assert.deepEqual(both[0].body, both[1].body);
    assert.equal(fake.rows[table].length, 1);
    fake.intercept = async () => undefined;
    assert.equal((await post(user, url(key), { ...body, body: 'something else' })).status, 409);
    assert.equal(fake.rows[table].length, 1);
  });
}

test("another customer's key cannot be used to read or replace a ticket", async () => {
  const body = draft();
  await post('carla', '/tickets', body);
  const stolen = await post('omar', '/tickets', body);
  assert.equal(stolen.status, 409);
  assert.equal(JSON.stringify(stolen).includes('It broke'), false);
  assert.equal(fake.rows.Tickets[0].requester_id, '101');
});

test('status and assignee changes succeed when the first answer is lost', async () => {
  const key = await raise();
  dropOnce(isInsert('Changes'));
  assert.equal((await post('asha', `/tickets/${key}/status`, { from: 'open', to: 'resolved' })).body.status, 'resolved');
  dropOnce(isCopy);
  assert.equal((await post('asha', `/tickets/${key}/assignee`, { from: null, to: '202' })).body.assigneeId, '202');
});

test('a reply whose second write failed is repaired by sending it again', async () => {
  const key = await raise();
  const body = { key: uuid(), body: 'Which version?' };
  fake.intercept = async (r) => (isInsert('Changes')(r) ? { status: 500, code: 'INTERNAL' } : undefined);
  assert.equal((await post('asha', `/tickets/${key}/replies`, body)).status, 500);
  assert.equal(fake.rows.Tickets[0].ticket_status, 'open');
  fake.intercept = async () => undefined;
  assert.equal((await post('asha', `/tickets/${key}/replies`, body)).status, 200);
  assert.equal(fake.rows.Tickets[0].ticket_status, 'waiting');
  assert.equal(fake.rows.Replies.length, 1);
});

test('sending an old reply again does not undo what happened since', async () => {
  const key = await raise();
  const old = { key: uuid(), body: 'Which version?' };
  await post('asha', `/tickets/${key}/replies`, old);
  await post('carla', `/tickets/${key}/replies`, { key: uuid(), body: 'Version 2' });
  assert.equal((await post('asha', `/tickets/${key}/replies`, old)).status, 200);
  assert.equal(fake.rows.Tickets[0].ticket_status, 'open');
});

test('nothing is written while a key column is not unique', async () => {
  for (const [table, column] of [['Tickets', 'ticket_key'], ['Replies', 'reply_key'], ['Notes', 'note_key'], ['Changes', 'change_key']]) {
    await stopApi();
    await startApi();
    const tables = structuredClone(TABLES);
    tables[table][column].unique = false;
    const broken = createFakeCatalyst({ tables, users: structuredClone(USERS) });
    const working = process.env.X_ZOHO_CATALYST_CONSOLE_URL;
    await broken.start();
    try {
      assert.equal((await post('carla', '/tickets', draft())).status, 500, table);
      assert.equal(broken.rows.Tickets.length, 0);
      assert.match(logged.at(-1), new RegExp(`${table}.${column} must exist and have "Is Unique" ticked`));
    } finally {
      process.env.X_ZOHO_CATALYST_CONSOLE_URL = working;
      await broken.stop();
    }
  }
});

test('bad requests are refused before anything is saved', async () => {
  const key = await raise();
  const count = () => Object.values(fake.rows).flat().length;
  const saved = count();
  for (const body of ['{', '[]', 'null', '"x"', '{}']) assert.equal((await post('carla', '/tickets', body)).status, 400, body);
  assert.equal((await call('carla', 'POST', '/tickets', JSON.stringify(draft()), { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await post('carla', '/tickets', draft({ body: 'x'.repeat(40000) }))).status, 413);
  for (const bad of ["x' OR '1'='1", '%27', '*', key.toUpperCase()]) {
    assert.ok([400, 404].includes((await get('asha', `/tickets/${encodeURIComponent(bad)}`)).status), bad);
  }
  assert.equal((await get('carla', '/tickets?offset=1;')).status, 400);
  assert.equal((await post('asha', '/tickets', draft())).status, 403);
  assert.equal((await get('carla', '/nope')).status, 404);
  assert.equal((await call('carla', 'DELETE', `/tickets/${key}`)).status, 404);
  assert.equal(count(), saved);
});

test('free text never reaches a ZCQL query', async () => {
  const text = 'FREE-TEXT-9';
  fake.users.carla.first_name = text;
  const key = await raise('carla', { subject: text, body: text });
  await post('carla', `/tickets/${key}/replies`, { key: uuid(), body: text });
  await post('asha', `/tickets/${key}/notes`, { key: uuid(), body: text });
  await get('asha', `/tickets/${key}`);
  const queries = fake.log.filter((r) => r.path === '/query').map((r) => r.body.query);
  assert.ok(queries.length > 5);
  assert.equal(queries.some((q) => q.includes(text)), false);
});

test('a Catalyst failure is a plain 500 without details', async () => {
  fake.intercept = async (r) => (r.path === '/query' ? { status: 500, code: 'INTERNAL_DETAIL' } : undefined);
  const { status, body } = await get('carla', '/tickets');
  assert.equal(status, 500);
  assert.equal(JSON.stringify(body).includes('INTERNAL_DETAIL'), false);
  assert.match(logged[0], /INTERNAL_DETAIL/);
});

test('the fake knows only its own project, so a page without zcAuth.init() fails', async () => {
  const { status } = await fetch(`${process.env.X_ZOHO_CATALYST_CONSOLE_URL}/baas/v1/project/undefined/project-user/current`);
  assert.equal(status, 404);
});

test('the page loads the project ID before it asks who is signed in', () => {
  const source = fs.readFileSync(path.join(__dirname, '../client/app.js'), 'utf8');
  assert.match(source, /await zcAuth\.init\(\);[\s\S]*zcAuth\.isUserAuthenticated\(\)/);
});

test('every Catalyst service class gets the app, and every init names its scope', () => {
  let found = 0;
  for (const file of fs.readdirSync(LIB)) {
    const source = fs.readFileSync(path.join(LIB, file), 'utf8');
    const names = [...source.matchAll(/const \{([^}]+)\} = require\('@zcatalyst\/[^']+'\)/g)].flatMap((m) => m[1].split(',').map((s) => s.trim()));
    assert.ok(file === 'store.js' || names.length === 0, `${file} must not use the SDK`);
    for (const name of names.filter((n) => /^[A-Z]/.test(n))) {
      for (const [, args] of source.matchAll(new RegExp(`new ${name}\\(([^)]*)\\)`, 'g'))) {
        found++;
        assert.equal(args, 'app', `new ${name}(${args}) in ${file}`);
      }
    }
    for (const [, options] of source.matchAll(/zcAuth\.init\(req([^)]*)\)/g)) assert.match(options, /scope: '(user|admin)'/);
  }
  assert.equal(found, 3);
});

test('identity is asked for with the token of the caller, also with many people at once', async () => {
  const people = Array.from({ length: 40 }, (_, i) => ['carla', 'omar', 'asha', 'ben'][i % 4]);
  const answers = await Promise.all(people.map((user) => get(user, '/me')));
  assert.deepEqual(answers.map((a) => a.body.id), people.map((user) => USERS[user].user_id));
  const asked = fake.log.filter((r) => r.path === '/project-user/current');
  assert.equal(asked.length, 40);
  assert.ok(asked.every((r) => r.auth.startsWith('Zoho-oauthtoken user:')));
});
