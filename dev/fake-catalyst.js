'use strict';
// A small in-memory stand-in for the Catalyst REST calls that lib/store.js makes.
// It lets the real @zcatalyst packages run in tests and in `npm run dev`.
// It copies the behaviour the code relies on: unique columns, LIMIT that counts from 1,
// numbers returned as text, and no table access for app users. A conditional UPDATE is not a
// lock here, so that no test can rely on it. It is not proof of how the real service behaves.
const http = require('node:http');

function createFakeCatalyst({ tables, users = {} }) {
  const fake = {
    users,
    rows: {},
    log: [],
    // Tests can set this to break things: return 'drop' to do the work and lose
    // the answer, or { status, code } to refuse. May be async.
    intercept: async () => undefined,
  };
  let nextId = 1000;
  for (const name of Object.keys(tables)) fake.rows[name] = [];

  const fail = (status, code, message) => Object.assign(new Error(message), { status, code });

  function checkRow(table, row, self) {
    for (const [column, value] of Object.entries(row)) {
      const spec = tables[table][column];
      if (!spec) throw fail(400, 'INVALID_COLUMN', `No column ${column} in ${table}`);
      if (spec.max && String(value).length > spec.max) throw fail(400, 'INVALID_INPUT', `${column} is too long`);
      if (spec.number && !/^-?\d+$/.test(String(value))) throw fail(400, 'INVALID_INPUT', `${column} must be a number`);
      if (spec.unique && fake.rows[table].some((r) => r !== self && r[column] === String(value))) {
        throw fail(409, 'DUPLICATE_VALUE', 'The value already exists');
      }
    }
  }
  const asText = (row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, v === null || v === '' ? null : String(v)]));
  const isNumber = (table, column) => column === 'ROWID' || tables[table][column].number;
  const sortable = (table, column, value) => (isNumber(table, column) ? Number(value) : value);

  function matching(table, where) {
    let rows = fake.rows[table];
    for (const part of where ? where.split(' AND ') : []) {
      const c = /^(\w+) (?:(=|<) (?:'([^']*)'|(\d+))|IN \(('[^']*'(?:,'[^']*')*)\))$/.exec(part);
      if (!c || !tables[table][c[1]]) throw fail(400, 'ZCQL_ERROR', `The fake cannot run: ${part}`);
      const [, column, operator, string, number, list] = c;
      if (list) rows = rows.filter((r) => list.slice(1, -1).split("','").includes(r[column]));
      else if (operator === '=') rows = rows.filter((r) => r[column] === (string ?? number));
      else rows = rows.filter((r) => sortable(table, column, r[column]) < sortable(table, column, string ?? number));
    }
    return [...rows];
  }

  async function query(sql) {
    const update = /^UPDATE (\w+) SET (.+) WHERE (.+)$/.exec(sql);
    if (update && fake.rows[update[1]]) {
      const [, table, set, where] = update;
      const change = {};
      for (const part of set.split(', ')) {
        const s = /^(\w+) = (?:'([^']*)'|(\d+))$/.exec(part);
        if (!s) throw fail(400, 'ZCQL_ERROR', `The fake cannot run: ${part}`);
        change[s[1]] = s[2] ?? s[3];
      }
      const found = matching(table, where);
      await new Promise((resolve) => { setTimeout(resolve, 5); });
      return found.map((row) => {
        checkRow(table, change, row);
        return { [table]: { ...Object.assign(row, change) } };
      });
    }
    const m = /^SELECT \* FROM (\w+)(?: WHERE (.+?))?(?: ORDER BY (.+?))?(?: LIMIT (\d+),(\d+))?$/.exec(sql);
    if (!m || !fake.rows[m[1]]) throw fail(400, 'ZCQL_ERROR', `The fake cannot run: ${sql}`);
    const [, table, where, orderBy, first = '1', limit = '300'] = m;
    if (Number(limit) > 300) throw fail(400, 'ZCQL_ERROR', 'ZCQL CANNOT HAVE MORE THAN 300 ROWS in LIMIT');
    const start = Math.max(Number(first), 1) - 1; // the real service counts from 1 and treats 0 as 1
    const order = orderBy ? orderBy.split(', ').map((o) => o.split(' ')) : [];
    const rows = matching(table, where).sort((a, b) => {
      for (const [column, direction] of order) {
        const [x, y] = [a, b].map((r) => sortable(table, column, r[column]));
        if (x !== y) return (x < y ? -1 : 1) * (direction === 'DESC' ? -1 : 1);
      }
      return 0;
    });
    return rows.slice(start, start + Number(limit)).map((r) => ({ [table]: { ...r } }));
  }

  function run(method, path, body, auth) {
    // A page that skips zcAuth.init() asks for the project "undefined" on the first visit.
    if (path.startsWith('/baas/')) throw fail(404, 'INVALID_ID', 'No such project');
    if (path === '/project-user/current') {
      // An admin token has no current app user.
      const user = users[(auth.match(/^Zoho-oauthtoken user:(.+)$/) || [])[1]];
      if (!user) throw fail(401, 'NO_ACCESS', 'Not signed in');
      return user;
    }
    // Everything else needs the admin scope: table permissions are off for app users.
    if (auth !== 'Zoho-oauthtoken admin') throw fail(401, 'NO_ACCESS', 'No permission');
    if (path === '/project-user') return Object.values(users);
    if (path === '/query' && method === 'POST') return query(body.query);
    const [, table, what] = /^\/table\/(\w+)\/(row|column)$/.exec(path) || [];
    if (!fake.rows[table]) throw fail(404, 'INVALID_ID', `The fake does not know ${method} ${path}`);
    if (what === 'column' && method === 'GET') {
      return Object.entries(tables[table]).map(([column_name, s]) => ({ column_name, is_unique: Boolean(s.unique) }));
    }
    if (what === 'row' && method === 'POST') {
      return body.map((row) => {
        checkRow(table, row);
        const saved = { ...asText(row), ROWID: String(nextId++) };
        fake.rows[table].push(saved);
        return saved;
      });
    }
    throw fail(400, 'BAD_REQUEST', `The fake does not know ${method} ${path}`);
  }

  fake.handle = async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined;
    const path = new URL(req.url, 'http://local').pathname.replace(/^\/baas\/v1\/project\/1(?=\/)/, '');
    const auth = req.headers.authorization || '';
    const call = { method: req.method, path, body, auth };
    fake.log.push(call);
    let status = 200;
    let answer;
    const verdict = await fake.intercept(call);
    try {
      if (verdict && verdict.status) throw fail(verdict.status, verdict.code, 'Injected failure');
      answer = { status: 'success', data: await run(req.method, path, body, auth) };
    } catch (err) {
      status = err.status || 500;
      answer = { status: 'failure', data: { error_code: err.code, message: err.message } };
    }
    if (verdict === 'drop') return req.socket.destroy();
    res.writeHead(status, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify(answer));
  };

  fake.start = async () => {
    fake.server = http.createServer(fake.handle);
    await new Promise((resolve) => fake.server.listen(0, '127.0.0.1', resolve));
    // The SDK reads its API address from this variable.
    process.env.X_ZOHO_CATALYST_CONSOLE_URL = `http://127.0.0.1:${fake.server.address().port}`;
  };
  fake.stop = () => new Promise((resolve) => {
    fake.server.closeAllConnections();
    fake.server.close(resolve);
  });
  return fake;
}

// The headers that Catalyst adds to a request before the function sees it.
function catalystHeaders(userKey) {
  return {
    'x-zc-projectid': '1',
    'x-zc-project-key': '1',
    'x-zc-environment': 'Development',
    'x-zc-project-domain': 'example.test',
    'x-zc-admin-cred-type': 'token',
    'x-zc-admin-cred-token': 'admin',
    ...(userKey
      ? { 'x-zc-user-type': 'user', 'x-zc-user-cred-type': 'token', 'x-zc-user-cred-token': `user:${userKey}` }
      : { 'x-zc-user-type': 'admin' }),
  };
}

module.exports = { createFakeCatalyst, catalystHeaders };
