import { zcAuth } from './auth.bundle.js';

const API = '/server/helpdesk_api';
const HOME = '/app/index.html';
const STATUS = { open: 'Open', waiting: 'Waiting for customer', resolved: 'Resolved', closed: 'Closed' };
const $ = (id) => document.getElementById(id);
let me;
let agents = [];
let current;

// Everything from the server is added as text, never as HTML.
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}
const time = (ms) => new Date(ms).toLocaleString();

function notice(message, isBad = false) {
  $('notice').textContent = message;
  $('notice').classList.toggle('bad', isBad);
}

async function api(path, body) {
  const response = await fetch(API + path, {
    method: body ? 'POST' : 'GET',
    credentials: 'include',
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body && JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({ message: 'The server sent an unexpected answer.' }));
  if (!response.ok) throw Object.assign(new Error(data.message), { status: response.status });
  return data;
}

async function busy(container, action) {
  const controls = container.querySelectorAll('button, select');
  controls.forEach((c) => { c.disabled = true; });
  try {
    await action();
  } catch (err) {
    notice(err.message, true);
  } finally {
    controls.forEach((c) => { c.disabled = false; });
  }
}

const agentName = (id) => (agents.find((a) => a.id === id) || { name: 'someone who is no longer an agent' }).name;

function row(t) {
  const facts = [STATUS[t.status], `${t.urgency} urgency`, time(t.createdAt)];
  if (me.isAgent) facts.unshift(t.requester.name);
  if (me.isAgent) facts.push(t.assigneeId ? `assigned to ${agentName(t.assigneeId)}` : 'not assigned');
  return el('li', {},
    el('button', { type: 'button', className: 'link', textContent: t.subject, onclick: () => busy($('list'), () => open(t.key)) }),
    el('p', { className: 'small', textContent: facts.join(', ') }),
    t.overdue ? el('p', { className: 'late', textContent: `Overdue since ${time(t.dueAt)}` }) : '');
}

async function showList(offset = 0) {
  const { items, nextOffset } = await api(`/tickets?view=${$('view').value}&offset=${offset}`);
  if (!offset) $('tickets').replaceChildren();
  $('tickets').append(...items.map(row));
  if (!$('tickets').children.length) $('tickets').append(el('li', { textContent: 'Nothing here.' }));
  $('more').hidden = nextOffset === null;
  $('more').onclick = () => busy($('list'), () => showList(nextOffset));
  current = null;
  $('ticket').hidden = true;
  $('list').hidden = false;
  $('new').hidden = me.isAgent;
}

async function open(key) {
  const t = await api(`/tickets/${key}`);
  const isNew = !current || current.key !== key;
  current = t;
  $('subject').textContent = t.subject;
  $('facts').textContent = [
    STATUS[t.status], `${t.urgency} urgency`, `opened ${time(t.createdAt)}`,
    ...(me.isAgent ? [`from ${t.requester.name} (${t.requester.email})`] : []),
    ...(me.isAgent && t.status === 'open' ? [`${t.overdue ? 'overdue since' : 'answer by'} ${time(t.dueAt)}`] : []),
  ].join(', ');
  $('facts').classList.toggle('late', Boolean(t.overdue));

  const message = (m, kind, label) => el('article', { className: `message ${kind}` },
    el('p', { className: 'small', textContent: `${label}, ${time(m.at)}` }), el('p', { textContent: m.body }));
  const all = [
    ...t.replies.map((m) => [m.at, message(m, m.fromAgent ? 'agent' : '', m.by)]),
    ...(t.notes || []).map((m) => [m.at, message(m, 'note', `Internal note by ${m.by}`)]),
  ].sort((a, b) => a[0] - b[0]).map((x) => x[1]);
  $('messages').replaceChildren(el('p', { className: 'text', textContent: t.body }), ...all);

  $('agent-tools').hidden = !me.isAgent;
  $('note-form').hidden = !me.isAgent;
  $('reply-form').hidden = t.status === 'closed';
  if (me.isAgent) {
    const options = [new Option('Nobody', ''), ...agents.map((a) => new Option(a.name, a.id))];
    if (t.assigneeId && !agents.some((a) => a.id === t.assigneeId)) options.push(new Option(agentName(t.assigneeId), t.assigneeId));
    $('assignee').replaceChildren(...options);
    $('assignee').value = t.assigneeId || '';
    $('status-buttons').replaceChildren(...t.next.map((to) => el('button', {
      type: 'button', className: 'plain', textContent: `Set to ${STATUS[to].toLowerCase()}`, onclick: () => change('status', { from: t.status, to }),
    })));
  }
  $('list').hidden = true;
  $('new').hidden = true;
  $('ticket').hidden = false;
  if (isNew) {
    notice('');
    $('reply-form').reset();
    $('note-form').reset();
    $('subject').focus();
  }
}

// Sends what the agent saw, so a colleague's change is never overwritten unseen.
function change(what, body) {
  const { key } = current;
  return busy($('agent-tools'), async () => {
    try {
      await api(`/tickets/${key}/${what}`, body);
      notice('Saved.');
    } catch (err) {
      notice(err.message, true);
    }
    await open(key);
  });
}
$('assignee').onchange = () => change('assignee', { from: current.assigneeId, to: $('assignee').value || null });

// A form keeps its key until the server has saved it, so sending again after a lost
// answer cannot save it twice. Changed text gets a new key.
function onSend(form, send) {
  let key;
  let sent;
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const fields = Object.fromEntries(new FormData(form));
    const content = JSON.stringify([current && current.key, fields]);
    if (content !== sent) [key, sent] = [crypto.randomUUID(), content];
    busy(form, async () => {
      await send({ ...fields, key });
      sent = undefined;
      form.reset();
    });
  });
}
onSend($('new-form'), async (body) => { await api('/tickets', body); await showList(); notice('Ticket sent.'); });
onSend($('reply-form'), async (body) => { const { key } = current; await api(`/tickets/${key}/replies`, body); await open(key); notice('Reply sent.'); });
onSend($('note-form'), async (body) => { const { key } = current; await api(`/tickets/${key}/notes`, body); await open(key); notice('Note saved.'); });

$('view').onchange = () => busy($('list'), () => showList());
$('back').onclick = () => busy($('ticket'), async () => { await showList(); notice(''); });
$('sign-in').onclick = () => zcAuth.hostedSignIn(HOME);
$('sign-out').onclick = () => zcAuth.signOut(HOME);

async function start() {
  await zcAuth.init(); // loads the project ID, and must come first
  const user = await zcAuth.isUserAuthenticated().catch((err) => {
    if (err.statusCode === 401) return false;
    throw err;
  });
  if (!user) {
    $('signed-out').hidden = false;
    return;
  }
  me = await api('/me');
  if (me.isAgent) agents = await api('/agents');
  $('name').textContent = me.name;
  $('who').hidden = false;
  $('view-label').hidden = !me.isAgent;
  $('new-form').elements.urgency.append(...me.urgencies.map((u) => new Option(u, u, u === 'normal', u === 'normal')));
  await showList();
}

start().catch((err) => notice(`Could not load the page: ${err.message}`, true));
