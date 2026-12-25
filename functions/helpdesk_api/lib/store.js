'use strict';
// The only file that talks to Catalyst.
const { zcAuth, UserManagement } = require('@zcatalyst/auth');
const { Datastore } = require('@zcatalyst/datastore');
const { AppError } = require('./errors');

const UNIQUE = { Tickets: 'ticket_key', Replies: 'reply_key', Notes: 'note_key', Changes: 'change_key' };
const NOBODY = 'none';
const MAX_ROWS = 300; // ZCQL refuses a larger LIMIT
let uniqueColumnsChecked = false;

const connect = (req) => ({ getUser: () => getUser(req), getStore: () => getStore(req) });

// User scope: Catalyst says who is calling and which role they have. Nothing in the
// body, the query or the browser's own headers is used for that.
async function getUser(req) {
  let raw;
  try {
    const app = await zcAuth.init(req, { scope: 'user' });
    // Always pass the app to the service class, so calls run with the scope you chose.
    raw = await new UserManagement(app).getCurrentUser();
  } catch (err) {
    // init throws one of these two codes when nobody is signed in.
    const signedOut = err && (err.statusCode === 401 || ['app/AUTH_ERROR', 'app/INVALID_CREDENTIAL'].includes(err.code));
    if (!signedOut) throw err;
  }
  if (!raw || !raw.user_id) throw new AppError(401, 'signed_out', 'Sign in first');
  const user = toUser(raw);
  if (!user.active) throw new AppError(403, 'inactive', 'This account is not active');
  return user;
}

function toUser(raw) {
  return {
    id: String(raw.user_id),
    // Never fall back to the email address: customers see the names of agents.
    name: ([raw.first_name, raw.last_name].filter(Boolean).join(' ') || 'No name').slice(0, 255),
    email: String(raw.email_id || '').slice(0, 255),
    role: (raw.role_details && raw.role_details.role_name) || '',
    active: raw.status === 'ACTIVE',
  };
}

// Admin scope: app users have no permission on the tables, so nobody can go around
// this function with the browser SDK. tickets.js decides who sees which row, so call
// this only after getUser has succeeded.
async function getStore(req) {
  const app = await zcAuth.init(req, { scope: 'admin' });
  const datastore = new Datastore(app);

  // SELECT and UPDATE both answer with rows wrapped as { TableName: { ... } }.
  const query = async (table, zcql) => (await datastore.executeZCQLQuery(zcql)).map((row) => row[table]);
  const findOne = async (table, column, value) => (await query(table, `SELECT * FROM ${table} WHERE ${column} = ${str(value)}`))[0];

  // LIMIT counts rows from 1, not from 0.
  async function listMessages(table, ticketKey) {
    const rows = [];
    for (;;) {
      const page = await query(table,
        `SELECT * FROM ${table} WHERE ticket_key = ${str(ticketKey)} ORDER BY created_at ASC, ROWID ASC LIMIT ${rows.length + 1},${MAX_ROWS}`);
      rows.push(...page);
      if (page.length < MAX_ROWS) return rows;
    }
  }

  return {
    // Without "Is Unique" a double click or a resend would be saved twice, so refuse to write.
    async assertUniqueColumns() {
      if (uniqueColumnsChecked) return;
      for (const [table, name] of Object.entries(UNIQUE)) {
        const column = (await datastore.table(table).getAllColumns()).find((c) => c.column_name === name);
        if (!column || String(column.is_unique) !== 'true') throw new Error(`${table}.${name} must exist and have "Is Unique" ticked`);
      }
      uniqueColumnsChecked = true;
    },

    insertTicket: (t) => datastore.table('Tickets').insertRow({
      ticket_key: t.key,
      requester_id: t.user.id,
      requester_name: t.user.name,
      requester_email: t.user.email,
      subject: t.subject,
      body: t.body,
      urgency: t.urgency,
      ticket_status: 'open',
      assignee_id: NOBODY,
      request_hash: t.requestHash,
      created_at: t.at,
      due_at: t.dueAt,
      revision: 0,
    }),
    insertReply: (r) => datastore.table('Replies').insertRow({
      reply_key: r.key,
      ticket_key: r.ticketKey,
      author_id: r.user.id,
      author_name: r.user.name,
      author_kind: r.fromAgent ? 'agent' : 'customer',
      body: r.body,
      request_hash: r.requestHash,
      created_at: r.at,
    }),
    insertNote: (n) => datastore.table('Notes').insertRow({
      note_key: n.key,
      ticket_key: n.ticketKey,
      author_id: n.user.id,
      author_name: n.user.name,
      body: n.body,
      request_hash: n.requestHash,
      created_at: n.at,
    }),

    async findTicket(key) {
      const row = await findOne('Tickets', 'ticket_key', key);
      return row && toTicket(row);
    },
    async findReply(key) {
      const row = await findOne('Replies', 'reply_key', key);
      return row && toMessage(row, row.reply_key);
    },
    async findNote(key) {
      const row = await findOne('Notes', 'note_key', key);
      return row && toMessage(row, row.note_key);
    },
    listReplies: async (key) => (await listMessages('Replies', key)).map((r) => toMessage(r, r.reply_key)),
    listNotes: async (key) => (await listMessages('Notes', key)).map((r) => toMessage(r, r.note_key)),

    async listTickets({ requesterId, assigneeId, active, overdueAt }, offset, limit) {
      const where = [];
      if (requesterId !== undefined) where.push(`requester_id = ${str(requesterId)}`);
      if (assigneeId !== undefined) where.push(`assignee_id = ${str(assigneeId)}`);
      if (active) where.push("ticket_status IN ('open','waiting')");
      if (overdueAt !== undefined) where.push("ticket_status = 'open'", `due_at < ${int(overdueAt)}`);
      const order = overdueAt === undefined ? 'created_at DESC' : 'due_at ASC';
      const rows = await query('Tickets',
        `SELECT * FROM Tickets${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY ${order}, ROWID ASC LIMIT ${int(offset + 1)},${int(limit)}`);
      return rows.map(toTicket);
    },

    // change_key is unique, so only one change can become revision 5 of a ticket.
    insertChange: (c) => datastore.table('Changes').insertRow({
      change_key: `${c.ticketKey}-${c.revision}`,
      change_id: c.id,
      ticket_key: c.ticketKey,
      revision: c.revision,
      ticket_status: c.status,
      assignee_id: c.assigneeId || NOBODY,
      due_at: c.dueAt,
      reply_key: c.replyKey || NOBODY,
      changed_by: c.userId,
      created_at: c.at,
    }),
    async newestChange(ticketKey) {
      const [row] = await query('Changes', `SELECT * FROM Changes WHERE ticket_key = ${str(ticketKey)} ORDER BY revision DESC LIMIT 1,1`);
      return row && toChange(row);
    },
    async findChange(ticketKey, revision) {
      const row = await findOne('Changes', 'change_key', `${ticketKey}-${int(revision)}`);
      return row && toChange(row);
    },
    hasChangeFor: async (replyKey) => Boolean(await findOne('Changes', 'reply_key', replyKey)),
    // Copies a change to the ticket. This is not a lock: insertChange has already decided
    // who was first, and settle() in tickets.js checks the copy.
    copyToTicket: (c) => query('Tickets',
      `UPDATE Tickets SET ticket_status = ${str(c.status)}, assignee_id = ${str(c.assigneeId || NOBODY)}, due_at = ${int(c.dueAt)}, revision = ${int(c.revision)}`
      + ` WHERE ticket_key = ${str(c.ticketKey)} AND revision < ${int(c.revision)}`),

    listUsers: async () => (await new UserManagement(app).getAllUsers()).map(toUser),
  };
}

// ZCQL has no bind parameters. Only UUIDs, user IDs and fixed words are put into a
// query, so refuse everything else instead of trying to escape it.
function str(value) {
  if (!/^[A-Za-z0-9-]{1,50}$/.test(value)) throw new Error('Unsafe text in a ZCQL query');
  return `'${value}'`;
}
function int(value) {
  if (!Number.isSafeInteger(value)) throw new Error('Unsafe number in a ZCQL query');
  return String(value);
}

// Data Store returns numbers as text, so convert them here.
const toTicket = (r) => ({
  key: r.ticket_key,
  requesterId: String(r.requester_id),
  requesterName: r.requester_name || '',
  requesterEmail: r.requester_email || '',
  subject: r.subject,
  body: r.body,
  urgency: r.urgency,
  status: r.ticket_status,
  assigneeId: r.assignee_id === NOBODY ? null : String(r.assignee_id),
  requestHash: r.request_hash,
  createdAt: Number(r.created_at),
  dueAt: Number(r.due_at),
  revision: Number(r.revision),
});
const toChange = (r) => ({
  id: r.change_id,
  ticketKey: r.ticket_key,
  revision: Number(r.revision),
  status: r.ticket_status,
  assigneeId: r.assignee_id === NOBODY ? null : String(r.assignee_id),
  dueAt: Number(r.due_at),
});
const toMessage = (r, key) => ({
  key,
  authorName: r.author_name || '',
  // Notes have no author_kind: only agents write them.
  fromAgent: r.author_kind !== 'customer',
  body: r.body,
  requestHash: r.request_hash,
  createdAt: Number(r.created_at),
});

module.exports = { connect };
