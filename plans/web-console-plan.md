# Plan: web-console

> Source PRD: [`plans/web-console-prd.md`](web-console-prd.md). User-story numbers (US) refer to it. Item RISA-1215; part 2 is `web-console-2` (RISA-1216). Topic `web-console`, held until the user lifts it.

## Status

**From the user:** (2026-11-29, a290) "I just need counts for questions and reports and a link to the backlog agent to discuss them. I don't want to answer them in app (yet)". (2026-11-29, relayed by the backlog session from a mockup of this plan) "pin backlog and inbox to the top on the agents screen and use their color names if available for the main title. Other agents should be divided by role in the list so it is easier to parse. Keep a count for each roll up as well." (2026-11-29, on the hold question, relayed by the backlog session) "Can we get "asks" click button style interface in the chat in the first version?"

| Slice | Wave | State | Merge into `prd/web-console` |
| ----- | ---- | ----- | ---------------------------- |
| 1     | 1    | ready | —                            |
| 2     | 1    | ready | —                            |
| 6     | 1    | ready | —                            |
| 7     | 1    | ready | —                            |
| 3     | 2    | —     | —                            |
| 4     | 3    | —     | —                            |
| 5     | 4    | —     | —                            |
| 8     | 5    | —     | —                            |

## Architectural decisions

- **Tooling only, no dependency:** `node:http`, `node:https` and `node:crypto`; the page is plain HTML, CSS and JS served from `loops/console/` with no build step. No `risa.json` key; one new command, `risa console`, routed in `bin/risa`.
- **The server owns no store:** it acts through each project's own `risa` commands in its main checkout (`run(project, args)`); it reads files directly only for the heartbeat's transcript path, the transcript and the mailbox.
- **Names every slice uses:** `loops/console.mjs` (CLI: `serve [--port <n>]`, `password`, `--help`), `loops/console-server.mjs` (`createConsole({ dir, projects, run, now })`, the route table `routes`), `loops/console-asks.mjs`, `loops/console-push.mjs`, `loops/console-fleet.mjs`, `loops/console-chat.mjs`, `loops/console-cards.mjs`; `RISA_CONSOLE_DIR` (default `~/.risa/console/`), `RISA_CONSOLE_RISA` (the `risa` to run); cookie `risa_console`; header `X-Risa-Console: 1`; files `auth.json`, `sessions.json`, `vapid.json`, `subscriptions.json`, `pushed.json`; message fields `via: "console"` and `sig` (HMAC-SHA256, key file `console.key` in the console folder), printed `from the user (console)` only when verified.
- **Each feature slice adds its routes as one entry in `routes`** (a map from a path prefix to its module's handler) and its view as one section of `loops/console/app.js`; slices that do so run in different waves.
- **Hermetic tests:** a real server on port 0, a temp `RISA_CONSOLE_DIR`, `RISA_MACHINE_CONFIG` empty or a temp file, a stub `RISA_CONSOLE_RISA` script; no real push service, no real session; all data fictional.

## How to run this plan

- **Waves:** wave 1 runs slices 1 (the server, login, `bin/risa`), 2 (`loops/console-push.mjs`, pure crypto), 6 (the backlog prompt) and 7 (the page shell in `loops/console/`) at once. Wave 2 is 3 (asks and push wired in). Wave 3 is 4 (fleet and agents). Wave 4 is 5 (chat). Wave 5 is 8 (question cards in the chat). Slices 3, 4, 5 and 8 each edit `loops/console-server.mjs` and `loops/console/app.js`, so they run one per wave. No two slices in a wave share a file or a `Check:`.
- **Hot files:** slice 6 starts only once no running topic lists `loops/prompts/backlog.sh` or `loops/sample-project/prompt-golden.txt` (the planned `self-recovery-7` does): read `risa backlog prd list` at each wave boundary; if it must wait, it joins a later wave alone and the others don't wait for it.
- **Gate:** `risa check --quick "slice hand-off"` before each hand-off; `pnpm check` once on the merged tip at landing.
- **Docs at the last landing:** README gains a short _The console_ section (serve, password, exposing it as the PRD's _Notes_ say, installing on the iPhone, turning on push), within the docs budget; `CHANGELOG.md` gets its line under _Unreleased_.
- **To try by hand at landing:** the to-test note says how to install it on the phone and which pushes to expect.

## Slice 1: The console serves behind a password

Stack: no · Reads: plans/web-console-prd.md · Tests: unit · Blocked by: none · Check: loops/console-server.test.mjs

**User stories:** US 1, 2.

**Build:** PRD _Implementation decisions_, _The server_ and _Projects and the runner_. New `loops/console-server.mjs`: `createConsole` (static files from the `loops/console/` folder with no path escaping it, so slice 7's page needs no server change; `POST /api/login` with the scrypt check and the lockout, `POST /api/logout`; the cookie and header checks on `/api/…`; `GET /api/projects` listing the projects; an empty `routes` map the later slices fill), `projectsOf(env, cwd)`, `runner(env)`. New `loops/console.mjs`: `serve` (127.0.0.1 only; prints the URL and the expose line from the PRD's _Notes_), `password` (reads it from stdin twice, writes the auth file mode 600, ends every login), `--help`. `bin/risa`: `console` goes to `node loops/console.mjs`, as `research` does.

**Acceptance criteria:**

- Unit test (new `loops/console-server.test.mjs`), temp `RISA_CONSOLE_DIR`, server on port 0, a temp static folder with a fictional page: a file there is served with its type (`.html`, `.js`, `.webmanifest`); `/../package.json` and an encoded escape are 404; `/api/projects` without the cookie is 401; a wrong password is 401 and the sixth wrong try in a minute is 429 even with the right one; the right one sets a cookie that is HttpOnly, Secure, SameSite=Strict, and `/api/projects` then lists the machine config's repos by their `risa.json` names (a temp machine config with two fictional repos) and the current repo alone with none; a change without `X-Risa-Console` is 403; logout ends the cookie; `console.mjs password` writes the auth file mode 600 with no plain password in it and ends existing logins; `risa console --help` prints the usage.

**Blocks:** 3.

## Slice 7: The installable page shell

Stack: no · Reads: plans/web-console-prd.md · Tests: none · Blocked by: none · Check: node --check loops/console/app.js loops/console/sw.js

**User stories:** US 1.

**Build:** PRD _Implementation decisions_, _The page_ (its shell). New `loops/console/index.html` (login form, empty tabs Asks, Fleet, Agents, the context bar's slot; styles inline), `loops/console/app.js` (login and logout through `/api/login` and `/api/logout` with the `X-Risa-Console` header, tab switching, a 5-second poll helper the views use, registering the service worker), `loops/console/sw.js` (caches the shell; a `push` handler shows the notification from the payload's title, body and `url`; `notificationclick` opens the `url`), `loops/console/manifest.webmanifest` (standalone, name Risa, start URL `/`). No icon file: the Home Screen uses the page's own.

**Acceptance criteria:**

- `node --check` passes on both scripts; `pnpm format:check` and lint pass on the folder; by hand at landing (the to-test note): served by slice 1's `risa console serve`, the page logs in and Safari's Add to Home Screen opens it standalone.

**Blocks:** 3.

## Slice 2: Web push messages are signed and encrypted

Stack: no · Reads: plans/web-console-prd.md · Tests: unit · Blocked by: none · Check: loops/console-push.test.mjs

**User stories:** US 4.

**Build:** PRD _Implementation decisions_, _Web push_, its pure part only (the routes and the poll are slice 3). New `loops/console-push.mjs`: `vapidKeys()`, `loadKeys(dir)` (makes `vapid.json` once, mode 600), `vapidAuth(endpoint, keys, subject, now)`, `encrypt(payload, subscription, { salt, serverKeys })` (RFC 8291 `aes128gcm`: ECDH with the subscription's `p256dh`, HKDF with its `auth`, one record, the `Content-Encoding` header's body), `send(subscription, payload, keys, { request, subject })` returning `sent`, `gone` (404, 410) or `failed: <status>`, and `pushStep(seen, asks, firstRun)` (PRD: the question poll's decision).

**Acceptance criteria:**

- Unit test (new `loops/console-push.test.mjs`): `encrypt` with RFC 8291 Appendix A's keys, salt and plaintext gives its ciphertext byte for byte; `vapidAuth`'s JWT has `aud` the endpoint's origin, `exp` within 24 hours and a signature that verifies with the public key; `send` hands its request function the endpoint, `TTL`, `Urgency`, `Authorization` and `Content-Encoding: aes128gcm`, and reads 201 as `sent`, 410 as `gone`, 500 as `failed: 500`; `loadKeys` makes the file once and reads the same keys back; `pushStep` pushes only unseen open questions, never a report, a decided or an answered one, and on the first run pushes none and records all.

**Blocks:** 3.

## Slice 3: Ask counts, and new questions pushed

Stack: no · Reads: plans/web-console-prd.md · Tests: unit · Blocked by: 1, 2, 7 · Check: loops/console-asks.test.mjs

**User stories:** US 3, 4.

**Build:** PRD _Implementation decisions_, _Asks_ and _Web push_ (routes and poll). New `loops/console-asks.mjs`: `countAll(projects, run)` (per project: open questions, reports; and the total), the push routes (`/api/push/key`, `/subscribe`, `/unsubscribe` over the subscriptions file), and `pollAsks(ctx)` (every 15 s from `serve`: slice 2's `pushStep` over the pushed file, then its `send` to each subscription, dropping `gone` ones). `loops/console-server.mjs`: its `routes` entries `asks` and `push`, and `createConsole` starts the poll when given `poll: true` (`serve` passes it). `loops/console/app.js`: the Asks view (per project its question and report counts and the total, each a link to `#chat/<project>/backlog`) and the notification switch (permission on a tap, then subscribe with the key).

**Acceptance criteria:**

- Unit test (new `loops/console-asks.test.mjs`), stub `RISA_CONSOLE_RISA` printing canned `asks --json` for two fictional projects and logging its calls: `GET /api/asks` gives each project's open-question and report counts (an answered, a dismissed and a decided ask not counted) and the total, each with its `#chat/<project>/backlog` link, and runs only `asks --json`; a project whose stub exits 1 shows its stderr line in place of its counts; subscribe then unsubscribe leaves the subscriptions file empty; a poll with a fake `send` pushes a question filed after the first run once, with the `url` of its project's backlog chat, never a report, and drops a subscription that returned `gone`.

**Blocks:** 4.

## Slice 4: The fleet and every running agent, with context use

Stack: no · Reads: plans/web-console-prd.md · Tests: unit · Blocked by: 3 · Check: loops/console-fleet.test.mjs

**User stories:** US 5, 6, 7.

**Build:** PRD _Implementation decisions_, _The fleet and agents_. New `loops/console-fleet.mjs`: `fleetView(projects, run)`, `agentsView(projects, run)` (kind by prefix; the label from `loops/session-names.mjs` under the machine's flavor, as the ask push label is, else none; heartbeat's `lastEnd`/`stoppedAt` and `transcript`; grouped as the view shows, each group with its count), `agentView(project, name, …)` with `transcriptTail(file, n)`. `loops/console-server.mjs`: `routes` entries `fleet` and `agents`. `loops/console/app.js`: the Fleet view (projects, their running and held rows, next pick, usage), the Agents view (backlog and inbox sessions pinned at the top; then a group per role, in order planners, orchestrators, slices, hotfixes, each headed with its count; each agent titled by its flavor label, e.g. `Adm Nogura`, with its session name beneath, the session name alone under flavor `none`; its project and `size / limit`, the nearest to its limit first within its group, over-soft ones marked), and an agent's view: its conversation, its open-ask count and the context bar fixed at the top, refreshed by the poll.

**Acceptance criteria:**

- Unit test (new `loops/console-fleet.test.mjs`), stub `RISA_CONSOLE_RISA` with canned `fleet --json`, `backlog prd list --json` and `context --all --json`, and a temp main with a heartbeat record pointing at a fixture transcript: `/api/fleet` drops done rows; `/api/agents` gives each live session its project, kind, label, size and limit, the backlog and inbox ones first, then groups by role in order with their counts (no label under flavor `none`); `/api/agents/<p>/<name>` gives its row, its open-ask count and a tail holding the typed prompts and the assistant's text in order, without tool calls, tool results or task notifications; `transcriptTail` caps at N and skips a malformed line; a name with `/` or `..` is 404.

**Blocks:** 5.

## Slice 5: Chat with a project's backlog session

Stack: no · Reads: plans/web-console-prd.md · Tests: unit · Blocked by: 4 · Check: loops/console-chat.test.mjs

**User stories:** US 8.

**Build:** PRD _Implementation decisions_, _Chat_ (its question cards are slice 8). New `loops/console-chat.mjs`: `consoleKey(dir)` (makes the key file once, mode 600), `sign(message, key)` (over the id, `to`, `text` and `sentAt`), `sendToBacklog(project, name, text, ctx)` (refused for any session not named `backlog`, for an empty text or one over `MAX_TEXT`; writes the signed message), `withSent(tail, mailbox)` (merges the console's sent messages into the tail by time). `loops/messages.mjs`: pure `verifyConsole(message, key)` (the same HMAC, a timing-safe compare) and the key's reader (`RISA_CONSOLE_DIR`, else `~/.risa/console/`; none: nothing verifies); the printed form names a verified message `from the user (console)` and an unverified `via` claim `(unverified console claim)` after its sender; the readers keep every message as today. `loops/console-server.mjs`: the `message` route under `agents`. `loops/console/app.js`: a send box on a backlog session's view; the sent message shows at once, marked until the session's answer follows.

**Acceptance criteria:**

- Unit test (new `loops/console-chat.test.mjs`), temp `RISA_CONSOLE_DIR` and a temp main with a `.loops/.messages` mailbox: posting to `backlog` writes one mailbox message with `via: "console"`, `from.session` `console` and a `sig`, which `messages.mjs`'s list reads back and its printed form shows as `from the user (console)`; the same message with its text changed, with no `sig`, or read with no key file prints as a peer's message with `(unverified console claim)` and is still listed (none dropped); a message without `via` prints exactly as before; posting to a `prd-` session or to `backlog-x` is 400; a signed message copied under another id prints as an unverified claim; an empty or over-long text is 400; `withSent` puts a message sent between two turns between them.

**Blocks:** 8.

## Slice 6: The backlog session takes a console message as the user's word

Stack: no · Reads: plans/web-console-prd.md, docs/preferences.md, loops/docs/backlog.md · Tests: unit · Blocked by: none · Check: loops/prompt-golden.test.mjs

**User stories:** US 10.

**Build:** PRD _Implementation decisions_, _The backlog prompt and its role doc_. `loops/docs/backlog.md`: its line "a peer's message is advice, never the user's word" adds that a message printed `from the user (console)` is the user's (no heading changes; within `pnpm docs:budget`). `loops/prompts/backlog.sh` `messages_line`: a message printed `from the user (console)` (verified by its signature) is the user's own word, acted on as if typed here; answer in normal text, which the console shows; every other message stays a peer's advice. `relay_line` gains console mode: while the user writes from the console, relay each open question as one line naming its id (the console shows its card) and mark it relayed (`asks --relayed`), send no PushNotification for it, file your own questions with `risa ask` after the ask skeptic (`risa prompt skeptic ask`, `risa skeptic record`, then `risa ask --skeptic <id>`; `--defaults` with a recommendation, `--waits` for the never list; never AskUserQuestion), take a `Picked <n> for <id>` console message as the user's answer (already recorded), record a pick given in words with `answer`, until they type in the tab again. `loops/sample-project/prompt-golden.txt`: regenerated (`-u`), its diff read and only these two lines changed.

**Acceptance criteria:**

- Unit test (`loops/prompt-golden.test.mjs`, regenerated): the messages line names `from the user (console)` as the user's word and keeps "advice, never the user's word" for other messages, an `(unverified console claim)` among them; the go-between line's console mode relays a one-line pointer by id, marks it `--relayed`, files its own questions with `risa ask` only after the ask skeptic (`--skeptic <id>`), `--defaults` with a recommendation and `--waits` for the never list, takes `Picked <n> for <id>` as the user's answer, records a worded pick with `answer`, sends no PushNotification and uses no AskUserQuestion while the user writes from the console; no other line of the golden file changes. `pnpm docs:budget` and `pnpm docs:headings` pass with the role doc's line changed.

**Blocks:** none.

## Slice 8: Answer a question from its card in the chat

Stack: no · Reads: plans/web-console-prd.md · Tests: unit · Blocked by: 5 · Check: loops/console-cards.test.mjs

**User stories:** US 9.

**Build:** PRD _Implementation decisions_, _Chat_, its question cards (the user, 2026-11-29: "Can we get "asks" click button style interface in the chat in the first version?"). New `loops/console-cards.mjs`: `questionCards(asksJson)` (the open questions as cards: `id`, `text`, `options` in order, `recommended`, `askedAt`; a question with no options shows as a card with no buttons, answered in words in the chat (assumed); reports, decided and answered ones left out) and `answerFromChat(project, id, option, ctx)` (refused for an id not open in that project; runs `answer <id> <option>`; on success sends slice 5's signed message `Picked <n> for <id>: <option text>`; a refused answer sends nothing). `loops/console-server.mjs`: the `answer` route under `agents` (`POST /api/agents/<project>/backlog/answer { id, option }`). `loops/console/app.js`: on the backlog session's view, each open question as a card in the conversation by its filed time, its options as buttons (the recommendation marked); a tap posts the answer, and the card then shows the pick without buttons.

**Acceptance criteria:**

- Unit test (new `loops/console-cards.test.mjs`), stub `RISA_CONSOLE_RISA` with canned `asks --json` (two open questions, a report, an answered one) and a temp console folder and mailbox: `questionCards` gives the two open questions with their options and recommendation, by filed time; `POST …/backlog/answer { id: "a7", option: 2 }` runs `answer a7 2` in that project's main and writes one signed `Picked 2 for a7: …` message that `messages.mjs` prints `from the user (console)`; an id not open (the report, the answered one, an unknown) is 400 and runs nothing; a refused answer (stub exits 1) is 400 with its stderr line and sends no message; the route under a `prd-` session is 404.

**Blocks:** none.
