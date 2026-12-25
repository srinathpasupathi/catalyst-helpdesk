'use strict';
const crypto = require('node:crypto');
const rules = require('./rules');
const { AppError } = require('./errors');

const PAGE = 25;
const ATTEMPTS = 10;
const AGENT_VIEWS = ['active', 'mine', 'overdue', 'all'];

function createTickets({ store, config, now = Date.now }) {
  // Somebody else's ticket and a missing ticket give the same answer, so keys cannot be probed.
  const notFound = () => new AppError(404, 'not_found', 'No such ticket');
  const agentsOnly = (user) => {
    if (!rules.isAgent(user, config)) throw new AppError(403, 'agents_only', 'Only agents can do this');
  };

  async function load(user, rawKey) {
    const ticket = await store.findTicket(rules.key(rawKey));
    if (!ticket || (!rules.isAgent(user, config) && ticket.requesterId !== user.id)) throw notFound();
    return settle(ticket);
  }

  // The newest row in Changes is the truth, and the ticket has a copy of it so that lists
  // can filter. If the copy is behind, for example after a crash, copy it again.
  async function settle(ticket) {
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
      const newest = await store.newestChange(ticket.key);
      if (!newest || newest.revision <= ticket.revision) return ticket;
      await store.copyToTicket(newest);
      ticket = await store.findTicket(ticket.key);
    }
    throw new AppError(503, 'busy', 'This ticket is changing a lot right now. Please try again.');
  }

  // Every change of status, assignee or due time goes through here. `decide` looks at the
  // ticket and returns the new values, returns nothing if there is nothing to do, or throws.
  // Inserting the next revision is what decides who was first. Whoever loses looks again.
  async function change(user, key, decide, replyKey) {
    const id = crypto.randomUUID();
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
      const ticket = await load(user, key);
      const values = await decide(ticket);
      if (!values) return ticket;
      const revision = ticket.revision + 1;
      const { status, assigneeId, dueAt } = { ...ticket, ...values };
      try {
        await store.insertChange({ id, ticketKey: ticket.key, revision, status, assigneeId, dueAt, replyKey, userId: user.id, at: now() });
      } catch (err) {
        if (!err || err.code !== 'DUPLICATE_VALUE') throw err;
      }
      // A duplicate can be our own row, sent twice by the SDK, so look whose it is.
      const saved = await store.findChange(ticket.key, revision);
      if (saved && saved.id === id) return load(user, key);
    }
    throw new AppError(503, 'busy', 'This ticket is changing a lot right now. Please try again.');
  }

  // What a customer may see. New fields stay hidden until somebody adds them here.
  const customerView = (t) => ({
    key: t.key, subject: t.subject, body: t.body, urgency: t.urgency, status: t.status, createdAt: t.createdAt,
  });
  const agentView = (t) => ({
    ...customerView(t),
    requester: { name: t.requesterName, email: t.requesterEmail },
    assigneeId: t.assigneeId,
    dueAt: t.dueAt,
    overdue: rules.isOverdue(t, now()),
    next: rules.NEXT[t.status],
  });
  const view = (user, t) => (rules.isAgent(user, config) ? agentView(t) : customerView(t));
  const messageView = (m) => ({ key: m.key, by: m.authorName, fromAgent: m.fromAgent, body: m.body, at: m.createdAt });

  // One insert into a table with a unique key. The same request sent again, by the
  // browser or by the SDK after a lost connection, finds the first row.
  async function insertOnce(insert, find, same) {
    try {
      await insert();
      return { created: true, row: await find() };
    } catch (err) {
      if (!err || err.code !== 'DUPLICATE_VALUE') throw err;
      const row = await find();
      if (!row || !same(row)) throw new AppError(409, 'key_used', 'This key was already used for something else');
      return { created: false, row };
    }
  }
  const hash = (...parts) => crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex');

  return {
    async create(user, body) {
      if (rules.isAgent(user, config)) throw new AppError(403, 'customers_only', 'Agents answer tickets, customers raise them');
      const input = rules.newTicket(body);
      await store.assertUniqueColumns();
      const at = now();
      const requestHash = hash(user.id, input.subject, input.body, input.urgency);
      const { created, row } = await insertOnce(
        () => store.insertTicket({ ...input, user, requestHash, at, dueAt: rules.dueAt(input.urgency, at, config) }),
        () => store.findTicket(input.key),
        (t) => t.requestHash === requestHash,
      );
      return { created, ticket: view(user, row) };
    },

    async list(user, query) {
      const offset = rules.offset(query.offset);
      let filter = { requesterId: user.id };
      if (rules.isAgent(user, config)) {
        const name = query.view || 'active';
        if (!AGENT_VIEWS.includes(name)) throw new AppError(400, 'invalid_input', `view must be one of ${AGENT_VIEWS.join(', ')}`);
        filter = { active: { active: true }, mine: { active: true, assigneeId: user.id }, overdue: { overdueAt: now() }, all: {} }[name];
      }
      const rows = await store.listTickets(filter, offset, PAGE + 1);
      return { items: rows.slice(0, PAGE).map((t) => view(user, t)), nextOffset: rows.length > PAGE ? offset + PAGE : null };
    },

    async get(user, key) {
      const ticket = await load(user, key);
      const result = { ...view(user, ticket), replies: (await store.listReplies(ticket.key)).map(messageView) };
      // Notes live in their own table, and this is the only place that reads it for display.
      if (rules.isAgent(user, config)) result.notes = (await store.listNotes(ticket.key)).map(messageView);
      return result;
    },

    async reply(user, key, body) {
      const ticket = await load(user, key);
      const input = rules.newMessage(body);
      if (ticket.status === 'closed') throw new AppError(409, 'closed', 'This ticket is closed. Please open a new one.');
      await store.assertUniqueColumns();
      const fromAgent = rules.isAgent(user, config);
      const requestHash = hash(user.id, ticket.key, input.body);
      const { created, row } = await insertOnce(
        () => store.insertReply({ ...input, ticketKey: ticket.key, user, fromAgent, requestHash, at: now() }),
        () => store.findReply(input.key),
        (r) => r.requestHash === requestHash,
      );
      // A second write, without a transaction. If it fails the caller tries again with
      // the same key, the reply is found, and this runs again with the original time.
      await change(user, ticket.key, async (t) => {
        if (await store.hasChangeFor(row.key)) return undefined; // done before, so do not undo what happened since
        if (fromAgent) return t.status === 'open' ? { status: 'waiting' } : {};
        return ['waiting', 'resolved'].includes(t.status) ? { status: 'open', dueAt: rules.dueAt(t.urgency, row.createdAt, config) } : {};
      }, row.key);
      return { created, reply: messageView(row) };
    },

    async note(user, key, body) {
      agentsOnly(user);
      const ticket = await load(user, key);
      const input = rules.newMessage(body);
      await store.assertUniqueColumns();
      const requestHash = hash(user.id, ticket.key, input.body);
      const { created, row } = await insertOnce(
        () => store.insertNote({ ...input, ticketKey: ticket.key, user, requestHash, at: now() }),
        () => store.findNote(input.key),
        (n) => n.requestHash === requestHash,
      );
      return { created, note: messageView(row) };
    },

    // Both changes say what the agent saw. If a colleague was faster, nothing is overwritten.
    async setStatus(user, key, body) {
      agentsOnly(user);
      await load(user, key);
      const { from, to } = rules.statusChange(body);
      return agentView(await change(user, key, (t) => {
        if (t.status === to) return undefined;
        if (t.status !== from) throw new AppError(409, 'changed', `Someone changed this ticket. It is now ${t.status}.`);
        return { status: to, ...(to === 'open' && { dueAt: rules.dueAt(t.urgency, now(), config) }) };
      }));
    },

    async assign(user, key, body) {
      agentsOnly(user);
      await load(user, key);
      const { from, to } = rules.assignment(body);
      if (to !== null && !(await this.agents(user)).some((a) => a.id === to)) throw new AppError(400, 'invalid_input', 'That person is not an active agent');
      return agentView(await change(user, key, (t) => {
        if (t.assigneeId === to) return undefined;
        if (t.assigneeId !== from) throw new AppError(409, 'changed', 'Someone else changed who this ticket is assigned to.');
        return { assigneeId: to };
      }));
    },

    async agents(user) {
      agentsOnly(user);
      return (await store.listUsers())
        .filter((u) => u.active && rules.isAgent(u, config))
        .map((u) => ({ id: u.id, name: u.name }));
    },
  };
}

module.exports = { createTickets };
