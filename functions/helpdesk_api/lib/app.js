'use strict';
const rules = require('./rules');
const { createTickets } = require('./tickets');
const { AppError } = require('./errors');

const MAX_BODY_BYTES = 32 * 1024;

function createHandler({ connect, config, now, log = console }) {
  return async (req, res) => {
    try {
      const url = new URL(req.url, 'http://local');
      const parts = url.pathname.split('/').filter(Boolean);
      const catalyst = connect(req);
      // Every route needs a signed-in user. There is no public route.
      const user = await catalyst.getUser();
      const route = `${req.method} /${parts.map((p, i) => (parts[0] === 'tickets' && i === 1 ? ':key' : p)).join('/')}`;
      const key = parts[1];

      if (route === 'GET /me') {
        return send(res, 200, { id: user.id, name: user.name, isAgent: rules.isAgent(user, config), urgencies: rules.URGENCIES });
      }

      const tickets = createTickets({ store: await catalyst.getStore(), config, now });
      switch (route) {
        case 'GET /tickets':
          return send(res, 200, await tickets.list(user, Object.fromEntries(url.searchParams)));
        case 'POST /tickets':
          return sendSaved(res, await tickets.create(user, await readJson(req)), 'ticket');
        case 'GET /tickets/:key':
          return send(res, 200, await tickets.get(user, key));
        case 'POST /tickets/:key/replies':
          return sendSaved(res, await tickets.reply(user, key, await readJson(req)), 'reply');
        case 'POST /tickets/:key/notes':
          return sendSaved(res, await tickets.note(user, key, await readJson(req)), 'note');
        case 'POST /tickets/:key/status':
          return send(res, 200, await tickets.setStatus(user, key, await readJson(req)));
        case 'POST /tickets/:key/assignee':
          return send(res, 200, await tickets.assign(user, key, await readJson(req)));
        case 'GET /agents':
          return send(res, 200, await tickets.agents(user));
        default:
          throw new AppError(404, 'not_found', 'No such route');
      }
    } catch (err) {
      if (err instanceof AppError) return send(res, err.status, { error: err.code, message: err.message });
      // The SDK rejects with plain objects, so there may be no stack. Never send this to the caller.
      log.error(`helpdesk_api failed: ${err && (err.statusCode || '')} ${err && (err.code || '')} ${err && err.message}`);
      return send(res, 500, { error: 'server_error', message: 'Something went wrong. It is safe to try again.' });
    }
  };
}

async function readJson(req) {
  // A form on another site cannot send this content type without a CORS preflight.
  if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) {
    throw new AppError(415, 'not_json', 'Send Content-Type: application/json');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size <= MAX_BODY_BYTES) chunks.push(chunk);
  }
  if (size > MAX_BODY_BYTES) throw new AppError(413, 'too_large', 'Body is too large');
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new AppError(400, 'invalid_json', 'Body is not valid JSON');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new AppError(400, 'invalid_json', 'Body must be a JSON object');
  return body;
}

// 201 the first time, 200 when the same request had already been saved.
const sendSaved = (res, result, name) => send(res, result.created ? 201 : 200, result[name]);

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

module.exports = { createHandler };
