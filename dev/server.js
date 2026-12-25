'use strict';
// npm run dev: the web page and the function on this computer, with a fake
// Catalyst behind them. Data is in memory and there is no real sign-in, so it
// only listens on 127.0.0.1 and must never be deployed.
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createFakeCatalyst, catalystHeaders } = require('./fake-catalyst');
const { TABLES, USERS } = require('./fixtures');

process.env.AGENT_ROLES ||= 'Agent';
process.env.REPLY_HOURS ||= 'high=4,normal=24,low=72';
const PORT = Number(process.env.PORT || 3000);
const CLIENT = path.join(__dirname, '..', 'client');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };

async function main() {
  const fake = createFakeCatalyst({ tables: TABLES, users: USERS });
  await fake.start();
  const api = require('../functions/helpdesk_api');

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://local');
    const userKey = (/(?:^|; )dev_user=(\w+)/.exec(req.headers.cookie || '') || [])[1];
    const redirect = (to, cookie) => res.writeHead(302, { Location: to, ...(cookie && { 'Set-Cookie': cookie }) }).end();

    if (url.pathname.startsWith('/server/helpdesk_api')) {
      req.url = req.url.slice('/server/helpdesk_api'.length) || '/';
      Object.assign(req.headers, catalystHeaders(userKey));
      return api(req, res);
    }
    // The three Catalyst addresses that @zcatalyst/auth uses in the browser.
    if (url.pathname === '/__catalyst/sdk/init') {
      return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        project_id: '1', zaid: '1', environment: 'Development', is_appsail: 'false', stratus_suffix: '.example.test',
        auth_domain: 'example.test', api_domain: 'example.test', project_domain: 'example.test',
      }));
    }
    if (url.pathname === '/__catalyst/auth/login') {
      if (USERS[url.searchParams.get('as')]) return redirect('/app/index.html', `dev_user=${url.searchParams.get('as')}; Path=/; HttpOnly`);
      const links = Object.entries(USERS).map(([k, u]) => `<li><a href="?as=${k}">${u.first_name} (${u.role_details.role_name})</a></li>`);
      return res.writeHead(200, { 'Content-Type': 'text/html' }).end(`<!doctype html><title>Fake sign-in</title><h1>Fake sign-in</h1><ul>${links.join('')}</ul>`);
    }
    if (url.pathname.startsWith('/accounts/p/')) return redirect('/app/index.html', 'dev_user=; Path=/; Max-Age=0');
    if (url.pathname.startsWith('/baas/')) {
      req.headers.authorization = `Zoho-oauthtoken user:${userKey}`;
      return fake.handle(req, res);
    }
    if (url.pathname === '/') return redirect('/app/index.html');

    const file = path.join(CLIENT, path.normalize(url.pathname.replace(/^\/app/, '')));
    try {
      if (!file.startsWith(CLIENT + path.sep)) throw new Error('outside client');
      const data = await fs.readFile(file);
      return res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' }).end(data);
    } catch {
      return res.writeHead(404).end('Not found');
    }
  });
  server.listen(PORT, '127.0.0.1', () => console.log(`http://127.0.0.1:${PORT}/app/index.html`));
}

main();
