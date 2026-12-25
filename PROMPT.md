# Prompt

Paste this into your coding agent, in an empty folder.

```text
Set up this helpdesk in my Catalyst by Zoho project:
https://github.com/srinathpasupathi/catalyst-helpdesk

1. Clone the repo. Read AGENTS.md and README.md before you change anything.
2. Check that Node is version 22 or later, then run "npm run setup" and "npm test". Stop if a test fails.
3. Check that the Catalyst CLI is installed and that I am logged in. If not, tell me what to run. Do not ask me for passwords.
4. Show me my Catalyst projects and ask which one to use. Do not pick one yourself.
5. Walk me through README steps 1 and 2 in the console: hosted authentication, the Agent role, the four tables with every column, Is Unique on ticket_key, reply_key, note_key and change_key, and no table permissions for App User and Agent. Create these for me only if you have a tool for it, and show me the list first.
6. Ask whether anybody may sign up or only people I invite, which role names are agents, and after how many hours a ticket is overdue. Put the last two in functions/helpdesk_api/catalyst-config.json.
7. Run "catalyst init" for the project I chose. Keep the catalyst.json from the repo.
8. Show me what you are about to deploy and wait for my yes. Then run "catalyst deploy".
9. Give me the app address and the check from the end of README step 4, so I can do it with two customers and one agent.

Keep the separate Notes table, the unique columns, the Changes table, the server-side role checks and the pinned @zcatalyst versions as they are.

Changes I want: (none)
```
