# Risa

Risa runs [Claude Code](https://claude.com/claude-code) sessions on your repos and keeps
them out of each other's way. You write down what you want in a repo's backlog; a planner
session turns an item into a PRD and a plan in parts; one builder session per PRD builds it
whole, in its own git worktree on its own branch, with its own leases and test stack; and its
work lands on your trunk by pull request, through the repo's own checks. The other way, a
setting or a flag on the topic, is an orchestrator session that runs a loop session per slice
of the plan. A backlog session triages what comes in, and an inbox takes ideas from
your phone.

Each repo keeps its own config (`.risa/config.json`: its trunk, branch prefixes, checks,
hooks and test projects), backlog and plans. One file per machine, `~/.risa/machine.json`,
lists the repos Risa works in there and which ones may start work.

## Requirements

- A host for the sessions: a Mac or Linux (WSL too) with Claude Code; every session runs as a
  Claude Code background session, reached from Remote Control, with no terminal needed.
- Optional: `notify-send` on Linux for desktop notifications (a Mac uses `osascript`).
- For `risa autostart install` (the watchdog at login and every five minutes): launchd on
  macOS, a LaunchAgent; systemd on Linux, a user service and timer. The systemd units run
  while you are logged in; `loginctl enable-linger $USER` keeps them running after logout
  and across reboots (Risa never runs it). `RISA_HOST_AUTOSTART=launchd|systemd` forces one.
- [Claude Code](https://claude.com/claude-code), signed in.
- The GitHub CLI, `gh`, signed in to the account that opens your pull requests.
- git 2.28 or newer.
- Node 24. Risa has no runtime dependencies, so there is nothing to `npm install`.

## Install

A release is a git tag, installed in its own folder under `~/.risa/releases/`. Set `v` to
a release from the [tags](https://github.com/interrobangc/risa/tags), without its `v`,
then clone it, link the command into `~/.local/bin` (on your `PATH`) and check the machine (the check
refuses a git older than 2.28):

```sh
v=<x.y.z>
git clone --depth 1 --branch "v$v" https://github.com/interrobangc/risa.git ~/.risa/releases/v$v
ln -sf ~/.risa/releases/v$v/bin/risa ~/.local/bin/risa
node ~/.risa/releases/v$v/loops/machine.mjs check
```

Later releases install with `risa install <version> [--from <url>]`: it clones the tag
into `~/.risa/releases/v<version>` (from `--from`, else the running release's `origin`),
reuses a folder already at that tag, runs the machine check there, and prints the folder
(`install=`). Then it relinks `~/.local/bin/risa` to it when the link is missing or runs an
older installed release (a project pinning a release still runs its pin), and says so
(`link=`); a newer link or one to a dev checkout is left, with the reason. `--no-link`
leaves the link and prints the line that links it instead.

**On a new machine,** once `machine.json` is written (below), run `risa machine check` from your home folder (inside a
project the release it pins answers, and one before this command knows only `show`). It lists what is there and what
is missing, each with the line that fixes it, changes nothing, and ends in "ready" only when nothing needed is
missing. `risa machine check --try` also opens one small Claude session and closes it, which costs a little usage.
"Ready" doesn't cover what a project's own scripts need of the system.

## The machine config

`~/.risa/machine.json` lists the repos Risa works in on this machine. `path` is each
repo's main checkout (absolute); `work` says whether sessions may start work there:

```json
{
  "repos": [
    { "path": "/Users/me/git/app", "work": true },
    { "path": "/Users/me/git/site", "work": false }
  ]
}
```

Unknown keys are errors, so a typo can't hide. With no machine config, every repo may
start work. Optional keys: `flavor` (the voice of the sessions you talk to, backlog,
inbox and your hotfixes: `starfleet`, the default, or `none`), a repo's `claudeConfigDir`, `accounts` (below), `tags`
(what this machine offers beside what Risa finds by itself: `iphone`, `local-ai`, or `-ios-build` to take one off; _More than one machine_), and `hub` (the fleet hub's
database, `{ "url": "postgres://…" }`; `RISA_HUB_URL` overrides it, empty for none;
`risa db status` shows it and `risa db migrate` brings its schema up to date), and
`sessions` (`{ "permissionMode": "acceptEdits" }`: the mode every session Risa opens
starts in, `auto` by default; `"inboxModel": "sonnet"`: the model the inbox session
opens on, an alias or a full model id, `sonnet` by default; `"landerModel": "sonnet"`: the
model of a `lander` topic's orchestrator, below a project's `lander.model`, `opus` by
default; `"tenderTools": "Bash,Read,Write,Agent,ToolSearch,SendMessage,ListAgents"`:
the tender's built-in tool list, comma-separated Claude Code tool names passed as its `--tools`,
off (every tool) when unset; no other session reads it. That value, the one recommended, keeps
every tool the tender's prompt names and cut a probe session's base from 29,309 to 16,186 tokens a
turn (45%, Claude Code 2.1.347, Sonnet; research note `lean-start-spike`)), and `install` (a list of commands, run from the home folder at the end of
every `risa install` without `--no-link`, after the projects' `hooks.install` steps; a
failure only warns, so each must be safe to repeat). Set `hub`, `sessions` or `install`
only once every project on the machine pins a release that reads it: an older one refuses
the key.

`agents` runs a role on a model of your choice: `{ "skeptic": { "model": "<model>", "effort": "high" } }`,
for the roles `skeptic`, `review`, `planner`, `slice`, `orchestrator` and `topic-planner`. The program follows the model: `cli` (`claude` or `codex`) is optional, and an entry needs a `model` or a `cli` (a `codex`
entry names its model, and may name its reasoning `effort`: `low`, `medium` (the default), `high`, `xhigh`, `max` or `ultra`); the machine check (`loops/machine.mjs check`) names a model no program runs. A `--model` at a start wins over an entry, and picks its program too. An entry with no `cli` needs every project on the machine at this release or later (an older pinned release refuses the whole machine config over it): keep `cli` until then. A role left out runs on Claude as before, but the skeptics: a skeptic or a code review with nothing set runs on another program's model than its author's. Install Codex and log in
to it by hand. A Codex skeptic runs read-only; a
review job also writes the main checkout's `.loops/.lander`, and a `planner` job its `.loops`
and `.git`: a Codex planner job is refused in a worktree, so start it from the main checkout. The `slice` role builds a topic's slices on Codex, in the background, with the machine's model:
the plan's `Model:` field is not used. The `orchestrator` and `topic-planner` roles start a
topic's orchestrator and its topic planner on Codex, headless (whatever `headless` lists, never
in a tab), with the role's model; each runs on `codex app-server` through a driver: a reopen resumes its thread (a live one takes the prompt as input), a rotation starts a fresh one, its mail goes straight to the thread (a steer while a turn runs, a turn while idle), and an idle one with none wakes after `RISA_CODEX_WAKE_MS` (15 minutes). A Claude session's mail is posted to its own inbox socket by the sweep, the one path: it retries until the post lands, and no hook or `--wait` delivers it. A role on Codex starts, resumes and re-arms by Codex's own usage, any other (a hotfix too) by Claude's; with no Codex reading nothing holds. An entry changed to another program, or taken out, moves the sessions already there: an orchestrator or a planner goes to the new program, in a fresh conversation, at its next hand-over, or when it is opened again after it ended; one waiting on the old program's usage limit goes at once. One started on a `--model`, or on a model its topic's row sets, stays. `topic-planner` names the same session as
`claudeConfigDir.planner` (the topic planner); `planner` is the one-shot planner job. An older release refuses the key or these two roles: set it only once
every project on the machine pins a release that reads it.

`codexReview` says which PR types ask for a Codex review, and wait for its clean verdict to
land: `{ "topic": false, "fixTopic": true, "hotfix": true }`, each on when left out
(`fixTopic` is a standing row or any topic named `fixes-…`). A project's
own `codexReview` (the same keys in its config) wins, type by type. A type turned off lands on the
code skeptic's review instead. Set it only once every project on the machine pins a release that
reads it: an older one refuses the key.

`builder` says whether new topics and fix topics get one builder session: `{ "default": false }`
gives them an orchestrator and slices; left out, it is on. A project's own `builder.default`
wins. It is read as a topic starts and takes no mark off a row; the flag `slices` on a row keeps
that one topic on slices. Set it only once every project on the machine pins a release that
reads it: an older one refuses the key.

A builder's, a hotfix's or a lead's session on Codex runs with no sandbox, as on Claude, and so do the jobs it
starts; Codex's own reviewer judges the commands Codex flags (an `rm -f`). Every other Codex session and
job keeps its sandbox. `"builder": { "sandbox": true }` puts it back for those three, from each session's next fresh
start. What a project's Codex sessions run is on record in
`.loops/.sessions/.headless/codex-commands.jsonl` of its main checkout: each command's start and end with its
folder, time and exit, what was typed into it, and refusals by the reviewer, driver or a PreToolUse hook.
For a blocked tool call, Codex reports the hook's source, run id and reason, without the command.
Codex 0.177.4 skips Risa's untrusted hooks in driver sessions (RISA-6376), so those guards offer
no protection there. The record stays when a session is removed.

`usage` sets the dispatcher's usage lines, in percent of each plan window, the same on
every plan: at a `drain` line nothing new starts, plans or reopens; at a `stop` line the
managed lanes end. Any part left out keeps its default, shown here:

```json
{
  "usage": {
    "drain": { "fiveHour": 98, "weekly": 99 },
    "stop": { "fiveHour": 99.5, "weekly": 99.5 }
  }
}
```

Each is a number over 0, up to 100, and a drain line can't be above its window's stop line.
The dispatcher reads them every tick, so an edit counts at the next one with no restart.
`RISA_USAGE_DRAIN` and `RISA_USAGE_STOP` override them, for both windows. Like `hub`, set
it only once every project on the machine pins a release that reads it.

`usage.notice` (same shape, no default: off when unset, a window left out off) sets when your
phone rings for usage. A window takes one percent or a list, `"weekly": [90, 97]`: each rings
once per account until the window resets, and one that jumps past several rings for the highest
alone. The hub keeps what was told, so two machines don't both ring. Set a list only once every
project on the machine pins a release that reads one.

`phone` (`{ "sender": ["<command>", "<arg>", …], "devices": "<file>" }`, off when unset) lets this
machine ring your phone by itself when the hub or the console is down: `sender` is the command
line that sends one notice, `risa-console push-notice` for risa-console's, and `devices` (left
out on the console's own machine) an absolute path where the watchdog keeps the devices you
signed up. The same caveat as `hub`'s.

**The fleet folder** is `~/git/risa-fleet` (`RISA_WORKSPACE` overrides it): every project
lives in it under its configured name, the same on every machine. To move a machine's
projects in, run from the home folder, where no project's pin applies:

```sh
cd ~ && risa workspace migrate --dry-run   # every move and rewrite, and what would refuse now
cd /path/to/project && risa down --stay    # in each project; end every Claude session too
cd ~ && risa workspace migrate
```

The dry run changes nothing. The real run refuses while anything runs (a Claude process
anywhere on the machine, a dispatcher, a loaded service, a check, a project with no
stay-down mark), each line ending with the command that clears it; it stops the watchdog's
autostart job itself and installs it again at the end. It renames each checkout, repairs
its worktrees, rewrites the paths in its `.loops/` state, `machine.json` and
`services.json`, and renames Claude's history folders and trust entries. Then it prints
what is left: `risa recover` and `risa service restart <name>` in each project, your own
files that still name an old path, and the one trust prompt Claude asks in the fleet
folder. A run that stops part way keeps its journal (`~/.risa/workspace-migrate.json`):
run it again and it carries on.

`risa workspace add <git url> [--name <name>] [--yes]` adds a project: it clones into a
holding folder, prints the project's Claude hooks, and only on your yes (typed, or
`--yes`, never from inside a Claude session) puts it in the fleet folder and registers it
with `work: true`. Risa writes and owns the fleet folder's short CLAUDE.md naming the
projects; one it didn't write is left alone.

A machine can also clone a project by itself. List the checkout in `~/.risa/machine.json` with
`work: true`, and give its path a git URL in `~/.risa/clone-urls.json`:

```json
{ "/Users/pat/git/fleet/acme": "git@example.com:pat/acme.git" }
```

Those two entries are your yes: on its next sweep the machine's watchdog clones the project there, installs
its watchdog job and starts its dispatcher, asking nothing about the project's Claude hooks. A clone that
fails is reported once and tried again an hour later. It needs one project already set up on the machine
(the sweep runs from a checkout).

**Memory sync:** a project with a private store shares its Claude memory folder (the `.md`
files in it) between machines through one file in the store, never the hub or the public
repo. It syncs both ways before each session starts and after a session ends;
`RISA_MEMORY_SYNC=off` turns it off for a shell. Two machines changing one file keep both:
the other copy lands beside it as `<name>.<machine>.md` with an index line, and
`risa backlog memory status` lists those copies for a session to fold in.
Once a project has moved its entries, `risa backlog memory retire` retires its auto memory
(`--undo` turns it back). Sessions Risa launches for that project, on every machine, then
neither read nor write it; a `claude` you start yourself keeps it. Nothing is deleted: the
files stay on disk and in the store.

**Session temp files:** each session Risa starts gets its own temp folder,
`~/.risa/tmp/<session>` (`RISA_TMP_ROOT` moves the root), as its `TMPDIR` and as
Claude Code's scratchpad (`CLAUDE_CODE_TMPDIR`), and its prompt tells it to write temp
files only there. Allow that one path in your Claude settings (`~/.claude/settings.json`,
in each config folder you use), so no session waits hours on a prompt to write `/tmp`:

```json
{
  "permissions": {
    "additionalDirectories": ["~/.risa/tmp"],
    "allow": ["Read(~/.risa/tmp/**)", "Edit(~/.risa/tmp/**)", "Write(~/.risa/tmp/**)"]
  }
}
```

## A first project

In a repo with no config, `risa init --name <slug> [--trunk <branch>] [--check <command>]
[--prefix <kind>=<prefix>]...` writes `.risa/config.json` (with a check hook running
`--check`, and the branch prefixes each `--prefix` names, of `prd`, `slice`, `plan` and
`hotfix`, over the defaults `prd/`, `slice/`, `plan/`, `hotfix/`), the folder's tier data
and check plan rules, an empty backlog, inbox and archive under `plans/`, and, keeping any
already there, the skeptic brief's docs (`docs/preferences.md` (in the planning store for a
project that has one: `risa backlog prefs show`), `docs/planner.md`,
`plans/fixes-rules.md`), adds `.loops/` and `to-test/` to `.gitignore` when missing, then prints
the steps it can't guess, the machine config line to add and the commit to make:

```sh
cd ~/git/app
risa init --name app --trunk main --check "npm test" --prefix prd=feature/
# add the repos line it prints to ~/.risa/machine.json, then make the commit it prints
risa config check
risa backlog add feature "Export a month of entries as CSV"
risa plan export --open APP-1
```

`risa config check` checks the config of the repo you are in and names the file it
checked (`config ok: <file>`). `risa backlog add <type> <title…>` files an item (types
`bug`, `change`, `feature`, `plan`, `question`, `chore`) and prints its id (the
config's `backlog.idPrefix`, from `--name`: `APP-1`);
`risa plan <topic> --open [<id> …]` opens a planning session that writes the PRD and
plan for those items in a docs-only worktree and lands them. A repo with a `risa.json`
moves to the folder with `risa config migrate` (`--dry-run` first): it stages the moves
and commits nothing.

## Versions and pins

A project picks the release it runs with `risaVersion` in its config (`"risaVersion":
"0.3.0"`). Run from a release, `risa` in that project runs `~/.risa/releases/v<pin>`,
whatever `~/.local/bin/risa` links to, so one machine can run projects on different
releases. When the pinned release isn't installed, it refuses (exit 2):

```text
risa: this project pins v0.3.0 (risaVersion) but it isn't installed: risa install 0.3.0
```

Run the line it names, or bump the pin. `risa ask` and `risa asks` still run, so a
project can hear about a new release. With no pin, or run from a checkout, `risa` runs
the code it was started from. A release that breaks a project's config or commands says so
in `CHANGELOG.md`.

## The role docs

Each session reads its role's doc: `risa doc <role> [section]` prints it (the roles:
`backlog`, `coordinator`, `hotfix`, `hub`, `inbox`, `loop`, `machinery`, `orchestration`,
`orchestrator`, `planner`, `principles`, `project-config`, `recovery`, `services`, `ship`; `risa doc` with no role lists them).
They live in `loops/docs/`; a project extends one with its config's
`roles.<role>.additions`. `risa doc project-config` covers the config itself.

## More than one machine

No machine is a project's home, and none leads it. Each thing a project has one of has a **seat** of its own on
the hub: the coordinator, the tender, the backlog chat, and the dispatcher's once-per-project chores (the release
cycle, the word of a new Risa release, tag proposals, the digest, old mail). Any machine that can do the work takes
an empty seat, so they may sit on different machines. A machine that stops loses its seats after ten minutes; one
whose account is at its limit or logged out gives its session's seat up after five. Each takeover has a higher number:
what the machine before sends, lands or ships from then on is refused, its session there is closed, and its unread
mail goes to the new one. `risa seats` lists them; `risa seats retire <role>` frees one by hand. The `inbox` session
has a lease of its own (`risa lead`; `risa lead take inbox` moves it here). A machine with a project's work switched
off takes none of its seats.

Every machine with the work switch on takes topics: its dispatcher fetches origin's trunk (a checkout that
is behind is fast-forwarded; one that is dirty, ahead, diverged or off the trunk takes no new work and says
so, and nothing is repaired for you), writes the topic's claim on the hub, and only then starts it, cut from
origin's trunk. Two machines picking one topic: one claim wins, the other picks again. Mail for a topic goes to
the machine that holds its claim; mail for the backlog, coordinator or tender goes to the machine in that seat.
A project with no hub has no seats: keep it on one machine.

Before a new machine takes work, run `risa machine check` there (_Install_): it also names the fleet's projects that
aren't on it.

Each dispatcher pushes its lanes' `prd/` and `slice/` branches to origin within a tick of a commit or a
merge, never forced, so a machine that is lost takes little work with it; a branch origin has moved past is
reported once and left for you. A topic whose row has the flag `hold-pushes` has none of its branches pushed,
and while the rows can't be read (the hub down) no branch is. Nothing resumes a lost machine's topic elsewhere by itself: its claim
stays until that machine returns. A worktree made for a branch that is on origin and not on the machine
starts from origin's branch.

**Work only some machines can do:** mark its topic's row with what it needs, and only a machine that offers it
starts the topic, by itself or by hand. A topic no machine covers waits, and `risa backlog prd list` says what
for; an unmarked one starts anywhere.

| Flag on the row   | What it needs        | How a machine offers it                       |
| ----------------- | -------------------- | --------------------------------------------- |
| `needs-ios-build` | native iPhone builds | found: an Xcode app                           |
| `needs-iphone`    | your phone           | `"tags": ["iphone"]` in its machine config    |
| `needs-safari`    | Safari checks        | found: Safari's driver                        |
| `needs-android`   | an Android emulator  | found: the emulator in the SDK's usual folder |
| `needs-local-ai`  | local AI models      | `"tags": ["local-ai"]` in its machine config  |

`"tags": ["-ios-build"]` takes off what a machine was found to offer. `risa start <topic> --on <machine>` keeps a
topic for one machine, which starts it in its turn. A plan whose slices read `Stack: yes` needs the tag `stack`,
and waits only while another machine that is ready has it.

## Accounts

The machine config's `accounts` names the Claude accounts sessions may open on: at least
two `{ "name", "dir" }`, each `dir` a Claude Code config folder (absolute or `~/…`;
`~/.claude` is Claude Code's default), the first the main one. Sessions open on the current
account's folder unless `RISA_CLAUDE_CONFIG_DIR` or the repo's own `claudeConfigDir` names
another; `~/.risa/account.json` keeps which is current (missing: the first).
`risa account` (`status`, `--json`) shows the account mode in force and whose setting it is, each
account, the current one, its plan and usage, its running lanes across the fleet (this machine's and the
other machines' claims; unread while the hub can't serve), and the repos pinned to a folder. With no
`accounts`, nothing changes.

Away mode is one switch for the whole fleet, for when nobody is there to answer: `risa away on [--why "<text>"]
[--cards <session>]`, `risa away off`, and `risa away` to see it. While it is on, every session files its
questions with `risa ask`, and they wait. Topics' cards wait too, unless `--cards` names a session, which may
accept them and nothing else; an accepted card shows who accepted it. Turning it on lists the sessions already
stopped on an open dialog, which it can't close. No session opens a question dialog at other times either: a
hook refuses each, in every project, as the console can't show one and its session takes no message until it is
answered. By day a question comes as text, and is filed after 30 seconds' silence. Away mode never turns itself
on or off, and it changes nothing about what always waits for you (releases, going live, money, data, holds). It
doesn't cover a Claude you open outside Risa; a machine that can't reach the hub goes by the last setting it
saw. Tell the backlog session that you go or are back: the coordinator turns it on and off. You can also do it with
one tap in risa-console, and Risa then messages the live backlog sessions and coordinators.

The account mode says how a start's account is chosen. `risa fleet account-mode <mode> --why "<text>"`
sets it for the whole fleet (one row on the hub; every machine follows it from its next start), and the
machine config's optional `accountMode` sets it for one machine, which wins over the fleet's unless the
fleet is locked. With neither, it is `balanced`. `risa fleet account-mode` shows both.

- `balanced`: orchestrators open on the account with the most headroom; an idle one counts at its last
  reading on any machine until that resets, then as unused.
- `round-robin`: orchestrators alternate, each opening on the account with the fewest running lanes across
  the fleet (a tie: the one started on longest ago). Planners and hotfixes keep the usual account.
- `machine-locked`: every start opens on the machine's current account, and `risa account use <name>`
  moves new starts there; live sessions stay.
- `fleet-locked <account>` (the fleet's alone, refused in `accountMode`): every session on every machine,
  planners and hotfixes included, opens on that one account, whatever a repo's `claudeConfigDir` or the
  current account says; only `RISA_CLAUDE_CONFIG_DIR` and a running session's own account come first. Lanes
  already running elsewhere stay until they end or hand off (the fresh session opens on the locked account),
  and one whose account runs out moves only onto the locked account. A machine that doesn't list the account starts nothing. When the locked account runs out or is
  logged out, nothing starts on any machine until it resets or the mode is set again: the lock never lifts
  itself. A machine on an older release ignores it.

In every mode an account that is logged out, stalled, at its drain line or at its budget's lanes is passed
over, and a start with no usable account is held on that machine (unclaimed, so another machine may take it)
rather than opened anyway; a `machine-locked` machine's start is held so too. An account's budget
(`risa fleet budget`) counts its lanes on every machine, from the claims. While the hub can't be read, no
lane changes account and no orchestrator starts.

The dispatcher reads every account's login (`claude auth status`, and `codex login status` when
a role runs on Codex) at most every five minutes. Nothing starts on a logged-out one, its
orchestrators and planners move to a logged-in account (with none, they wait), and one question
a machine gives the command that logs it in; it closes itself once that has worked. A
background launch on a logged-out account is refused with the same command. Four days before a Claude
login runs out, and again a day and a half before, a question gives that command too.
`RISA_LOGIN_CHECK=off` turns this off.

To add a backup account, list it in `accounts`, sign in once with `CLAUDE_CONFIG_DIR` set
to its folder (that makes the folder: setup refuses a missing one), then run
`risa account setup <name>` (it links the main folder's shared settings, skills, commands
and memory into the backup's; a real file there is reported, never replaced). `risa account swap [<name>] [--why <text>]` makes another account
current (no name: the other one with the lowest usage reading); the current one is
refused. Nothing is ended: new sessions and each rotation open on the new account, and
each orchestrator, planner, backlog and inbox session still on the old one is told once,
at its next tool call, how to hand off. The backlog session runs the swap on the user's
word, from the phone too. `risa account use <name>` makes another account current with no
swap step: running sessions stay where they are; it prints how to verify one new session's
login and folder (`risa account status`, a fresh session's `/status`), and that sessions on
different accounts can't message each other (rotate the backlog session with the inbox).

The dispatcher swaps by itself when the current account's 5-hour or weekly window reaches
the swap line, `RISA_USAGE_SWAP` (99%), and another account is usable: under its own drain
line, no rate-limit stall, and not one an automatic swap left before its reset. It leaves a
logged-out current account the same way.

## License

[MIT](LICENSE).

## Layout

- `loops/`: the orchestration: `commands/cli.ts` (the front door, below), the
  sessions, worktrees, leases, landing and the dispatcher; `loops/docs/` holds the
  generic role docs, which a project's own additions extend
- `backlog/`: the backlog and the PRD registry (`risa backlog`, through `loops/commands/backlog-front.ts`)
- `ci/`: the CI parts a project's workflow calls (gates, verdicts, promotion)
- `loops/sample-project/`, `loops/fixture-project/`: the configs the tests run on
- `bin/risa`: the one command. It looks the command up in the route table
  (`loops/commands/routes.ts`): a front command (`risa backlog …`, among others) starts its
  file directly; any other `risa …` goes to the front door, `loops/commands/cli.ts` (the setup, `--help`, the flag check, the notice
  board, then the start: a pass-through file, or a `ts` command's function in
  `loops/commands/commands.ts`, its glue `loops/commands/arms.ts` and `loops/commands/arms-checkout.ts` over
  `loops/commands/arms-base.ts`, plan, inbox and hotfix in `loops/commands/start-arms.ts` and
  `loops/commands/hotfix-arm.ts`; where it
  runs is `loops/commands/here.ts`, the help text `loops/commands/usage.ts`)

## Develop

Node 24 and pnpm 12.21.0. `pnpm install`, then `pnpm check` (prettier, eslint, the
docs budget and headings, the line limit, the new-modules check, the type check, the
context check and the tests). `pnpm test:browser-harness` runs the browser gate's test.
There are no runtime dependencies.

Code is `.mjs`, or TypeScript Node 24 runs unbuilt (`loops/commands/routes.ts`, `loops/commands/route.ts`, `loops/commands/cli.ts`):
erasable syntax only (no `enum`, `namespace` or parameter property), a `.ts` import
names its extension, a type comes in by `import type`; tests stay `.test.mjs`. Node
strips no types under `node_modules` (a git dependency): a `.ts` start there preloads `loops/commands/ts-hook.mjs`
(`bin/risa`, `session.sh`, the hub child, a job's tab), and a `.mjs` a project reaches imports no `.ts`.
