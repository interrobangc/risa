#!/usr/bin/env node
// risa fleet (RISA-794): every project's state from the inbox store's digests
// (`<project>.status.json`, written by each project's home dispatcher: fleet-digest.ts),
// from any configured repo on any machine.
//
// The front: the usage, the verbs by name, the view (fleet-view.ts gathers it, fleet-text.ts
// renders it), `ready` (fleet's readyCli) and `help`, and the command line, which routes.ts
// starts with --main (the main checkout) and the arguments. A later verb goes in the module of
// its subject, its line in VERBS and USAGE: the records (fleet-record-verbs.ts), a console's claim
// on a push (fleet-push.ts), the rest (fleet-verbs.ts), the backlog prompt's lines (fleet-prompt-lines.ts). What they share is in
// fleet-args.ts, so no verb imports this module. A hub that can't serve what a verb reads is one
// line, exit 1.
import { ConfigError, toolCmd } from "../config/config.ts";
import { MachineConfigError } from "../config/machine.ts";
import { STATUS_SUFFIX, readyCli } from "../fleet/door.ts";
import { isMain } from "../shared/is-main.mjs";
import { StoreError } from "../store/private-store-read.ts";
import { ANSWER_FORM, DISMISS_FORM } from "./fleet-answer-forms.ts";
import { UsageError } from "./fleet-args.ts";
import type { Ctx } from "./fleet-args.ts";
import { promptLinesVerb } from "./fleet-prompt-lines.ts";
import { push } from "./fleet-push.ts";
import { accountMode, budget, prefer, prefs, rank, ranks } from "./fleet-record-verbs.ts";
import { formatFleet } from "./fleet-text.ts";
import { answer, brief, claims, digest, machines, queue } from "./fleet-verbs.ts";
import { FleetError, fleetOf, hubWhy, unserved } from "./fleet-view.ts";

/** The family's usage; a later step adds its lines. */
export const USAGE = `usage: risa fleet [--json] [--no-fetch] [<project>]
  fleet [--json] [--no-fetch]   every project's digest from the hub: machine, account, release,
                                the digest's age (stale past 45 minutes), lanes, usage and drain, open rows,
                                the next pick, the asks waiting on the user (each with its id), item counts
                                and whether it has a charter; the repos with no inbox store in one line
  fleet <project>               that project's block, with its charter's text and its item list
  fleet brief [--force] [--no-fetch]
                                the fleet brief (written by Sonnet from the digests, the ranks and the
                                ledger): written first when none is stored or something changed since
                                (--force: write one anyway), else the stored one; refused while this
                                account's usage is limited
  ${ANSWER_FORM}
  ${DISMISS_FORM}
                                answer (or, --done, dismiss) a project's ask from here: one entry on the
                                hub, applied by its home dispatcher within about a tick; refused when
                                the digest lists no such ask, shows it answered or defaulted, for a reply
                                to a report, or while another entry for it waits; from a session, a question
                                that is the user's needs what they said or a standing order of theirs (an
                                entry of the ledger), never an order on a card
  fleet push <project> <ask id> [--sent]
                                for a console, before it pushes a question to the phone: claim it on the
                                hub, so that one console alone pushes it (--sent: a phone took it); prints
                                one JSON object, {"claimed":true,"seconds":<n>}, how long the claim holds
                                unsent, or {"claimed":false,"reason":"sent"|"held"|"closed"|"waits"|"unsettled"}
                                (waits: the backlog session judged it can wait, or still may);
                                exit 1 when the hub can't serve; run it as risa --no-pin fleet push
  fleet push --notice <id> [--sent | --failed "<why>"]
                                the same for a phone notice (a ping, an alarm, its end, a usage warning):
                                claim it, or mark it sent, or given up; reason "sent"|"failed"|"held"|"closed"
  fleet push --devices          keep the devices to push to, the whole list as JSON on stdin
                                ({"devices":[…]}), for a sender on another machine; prints {"stored":<n>}
  fleet rank <project>[/<topic>] [--order <n>] [--hold | --no-hold] [--lanes <n>] --why "<text>"
             --source user|opus|fable [--hard <id>] [--cites <pref id>]
                                set a rank (one row per project and topic; a set replaces it): order
                                and hold on a topic row, lanes (0-19) and hold on a project row; lanes
                                lower the project's dispatch --cap and never raise it; raise the cap
                                with dispatch --cap <n>; refused
                                for a project or topic the digests don't list, and for a model's write
                                over a user's row; --source fable takes --hard <id>, a Fable decision
                                filed with ask --decided, its trigger and id appended to the why
  fleet rank drop <id> --source user|opus|fable
                                drop a rank (a model can't drop a user's)
  fleet ranks [--for <project>] [--json]
                                the ranks, closed ones (topic no longer open) marked
  fleet prefer "<the user's words>" [--scope <project>]
                                record the user's words about priority in the ledger, verbatim:
                                a sentence, never one bare word (refused as a mistyped command)
  fleet prefer drop <id>…       drop ledger entries (kept, marked dropped), all in one write
  fleet prefer past-rounds <id> mark an entry as the user's order that work past its review rounds may land on
                                (check-and-land --order <id>): only where its words are one
  fleet prefs [--json]          the ledger's live entries
  fleet budget [--json]         the account budgets, each with its projects' shares (their lanes ranks)
                                and running lanes from the digests
  fleet budget <account> <lanes> --why "<text>" --source user|opus|fable [--hard <id>]
                                set an account's budget (one per account; a set replaces it): the lanes
                                (1-19) its projects may run together, each project's lanes rank its
                                share; refused for an account no digest names, and for a model's write
                                over a user's budget; --source fable takes --hard <id>, as for a rank
  fleet budget <account> --drop --source user|opus|fable
                                drop an account's budget (a model can't drop a user's)
  fleet account-mode [--json]   the fleet's account mode, and the mode in force on this machine
  fleet account-mode <mode> [<account>] --why "<text>"
                                set how every machine chooses the account a session opens on, followed
                                from each one's next start: balanced (the most usage left), round-robin
                                (lanes alternate), machine-locked (each machine on its own default) or
                                fleet-locked <account> (everything on that one account, which no machine's
                                own accountMode overrides; an account some machine lists); kept on the hub
  fleet ready [<project>] [--json] [--no-fetch]
                                can each repo the machine config lists (or the one named) run a start
                                on this machine (ready.ts): every reason when not; exit 1 when any can't
  fleet machines [--json] [--no-fetch]
                                each machine's record from the hub: load, lanes (running and
                                cap), each account's percents, tags and the projects it can't run with
                                every reason; one not written for 60 minutes marked stale
  fleet machines drop <machine>
                                delete a retired machine's record from the hub; refused for one written
                                in the last 60 minutes; its claims are left
  fleet claims [--json] [--no-fetch]
                                which machine runs each topic (running or landed, its account, when
                                claimed and renewed); a running one unrenewed for 20 minutes marked stale;
                                the hub's list (the hub down: the cached one, aged)
  fleet claims drop <project>/<topic>
                                drop a topic's claim, whoever holds it (a dead machine's, say)
  fleet digest drop <project>
                                delete a retired project's digest from the hub; refused for one written
                                in the last 45 minutes; its claims are left
  fleet queue [--json]          the offered starts across projects, the one least running for its share
                                first (then the oldest offer): each with its age, needs, share and running
                                lanes, and whether this machine could run it, else why not; from the store's
                                last fetched copy (\`risa fleet\` fetches); --json one object per entry
  fleet prompt-lines            the backlog prompt's fleet rule and this project's ranks, from the store's
                                last fetched copy (nothing when the store holds no digest)
  fleet help                    this text
  --json                        the digests as JSON; --no-fetch reads the store's last fetched copy`;

/**
 * The view: `[--json] [--no-fetch] [<project>]`.
 */
function view({ main, args, env }: Ctx) {
  let json = false;
  let fetch = true;
  const rest: string[] = [];
  for (const a of args) {
    if (a === "--json") json = true;
    else if (a === "--no-fetch") fetch = false;
    else if (a.startsWith("--")) throw new UsageError(`unknown option ${a}`);
    else rest.push(a);
  }
  if (rest.length > 1) throw new UsageError(`unexpected ${rest.slice(1).join(" ")}`);
  const project = rest[0] ?? null;
  const fleet = fleetOf({ main, env, fetch });
  if (!fleet.store)
    throw new FleetError(
      `no inbox store: no repo in the machine config has an \`inbox\` group (\`${toolCmd.backlog} inbox to-repo <git url>\`)`,
    );
  if (project && !fleet.projects[project]) {
    const bad = fleet.problems.find((p) => p.startsWith(`${project}${STATUS_SUFFIX}:`));
    const known = Object.keys(fleet.projects).sort();
    throw new FleetError(
      bad
        ? `${project}'s digest can't be read: ${bad}`
        : `no digest for ${project} on the hub${known.length ? ` (known: ${known.join(", ")})` : ""}`,
    );
  }
  if (json) {
    for (const p of fleet.problems) process.stderr.write(`unreadable: ${p}\n`);
    console.log(JSON.stringify(project ? fleet.projects[project] : fleet.projects, null, 2));
    return;
  }
  console.log(formatFleet(fleet, { now: Date.now(), project }));
}

/** The verbs after `fleet`, by name; the view takes any other first argument. */
export const VERBS = {
  "account-mode": accountMode,
  answer,
  brief,
  budget,
  claims,
  digest,
  machines,
  prefer,
  prefs,
  "prompt-lines": promptLinesVerb,
  push,
  queue,
  rank,
  ranks,
  ready: ({ args, env }) => {
    const r = readyCli(args, { env });
    for (const line of r.out) console.log(line);
    for (const line of r.err) console.error(line);
    process.exitCode = r.code;
  },
  help: ({ args }) => {
    if (args.length) throw new UsageError(`fleet help takes no arguments`);
    console.log(USAGE);
  },
} as Record<
  string,
  (ctx: { main: string; args: string[]; env: Record<string, string | undefined> }) => void | Promise<void>
>;

if (isMain(import.meta.url)) {
  const argv = process.argv.slice(2);
  const i = argv.indexOf("--main");
  const main = i >= 0 ? argv[i + 1] : undefined;
  const args = i >= 0 ? [...argv.slice(0, i), ...argv.slice(i + 2)] : argv;
  const fail = (msg: string, code = 1) => {
    console.error(`${toolCmd.prd}: fleet: ${msg.replace(/\n/g, "; ")}`);
    process.exit(code);
  };
  try {
    if (!main) throw new UsageError(`--main <main checkout> is required (run this through ${toolCmd.prd})`);
    const verb = args[0] !== undefined && Object.hasOwn(VERBS, args[0]) ? VERBS[args[0]] : null;
    if (verb) await verb({ main, args: args.slice(1), env: process.env });
    else view({ main, args, env: process.env });
  } catch (e) {
    if (e instanceof UsageError) {
      console.error(`${toolCmd.prd}: fleet: ${e.message}\n${USAGE}`);
      process.exit(2);
    }
    if (
      e instanceof FleetError ||
      e instanceof StoreError ||
      e instanceof MachineConfigError ||
      e instanceof ConfigError
    )
      fail((e as Error).message);
    if (unserved(e)) fail(`the hub is down or too old (${hubWhy(e)})`);
    throw e;
  }
}
