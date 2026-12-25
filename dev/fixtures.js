'use strict';
// The tables from the README, and four people to sign in as.
const message = { author_id: { max: 50 }, author_name: { max: 255 }, body: { max: 10000 }, request_hash: { max: 64 }, created_at: { number: true }, ticket_key: { max: 36 } };
const TABLES = {
  Tickets: {
    ticket_key: { unique: true, max: 36 }, requester_id: { max: 50 }, requester_name: { max: 255 }, requester_email: { max: 255 },
    subject: { max: 200 }, body: { max: 10000 }, urgency: { max: 10 }, ticket_status: { max: 10 }, assignee_id: { max: 50 },
    request_hash: { max: 64 }, created_at: { number: true }, due_at: { number: true }, revision: { number: true },
  },
  Replies: { reply_key: { unique: true, max: 36 }, author_kind: { max: 10 }, ...message },
  Changes: {
    change_key: { unique: true, max: 50 }, change_id: { max: 36 }, ticket_key: { max: 36 }, revision: { number: true },
    ticket_status: { max: 10 }, assignee_id: { max: 50 }, due_at: { number: true }, reply_key: { max: 36 }, changed_by: { max: 50 }, created_at: { number: true },
  },
  Notes: { note_key: { unique: true, max: 36 }, ...message },
};

const person = (user_id, first_name, role_name) => ({
  user_id, first_name, last_name: 'Example', email_id: `${first_name.toLowerCase()}@example.com`, status: 'ACTIVE',
  role_details: { role_id: '1', role_name },
});
const USERS = {
  carla: person('101', 'Carla', 'App User'),
  omar: person('102', 'Omar', 'App User'),
  asha: person('201', 'Asha', 'Agent'),
  ben: person('202', 'Ben', 'Agent'),
};

module.exports = { TABLES, USERS };
