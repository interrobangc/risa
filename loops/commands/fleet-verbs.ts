// The other verbs of `risa fleet`. `brief`: the fleet brief (fleet-brief.ts). `answer`: an answer to a
// project's ask, through the store (attention's addAnswer). `machines`: each machine's record, and
// `machines drop` (with `digest drop`) deletes one hub row by name, refusing a kind not on the hub, a hub
// that can't serve, no such row and one written inside its stale limit. `claims`: the claims
// (scheduling's), a stale one marked, and `claims drop` (one store write); once the claims live on the
// hub (live-backend.ts), both go to the hub, the view falling back to the dispatcher's cached list (its
// age said) when the hub can't serve. `queue`: the offered starts across projects in placement's order,
// each with this machine's verdict (scheduling's), from the store's last fetched copy.
//
// Once the marker lists `digests` (fleet-state-2-2), the view, the brief and `answer` read the digests
// from the hub (hub-records.ts listRecords), a status file left in the store ignored. Once it lists
// `answers`, `answer` files one there (answers.add) after addAnswer's checks against the digest and the
// hub's list; a hub that can't serve them is one line saying nothing was filed, exit 1, and a hub's
// refusal (AnswerRefused) is the refusal.
import { BacklogError } from "../../backlog/door.ts";
import {
  AnswerError,
  KEEP_MS,
  addAnswer,
  answersFileFor,
  onHubAnswers,
  isUsers,
  noOrderOnCard,
  parseAnswers,
  renderAnswers,
  resolveReply,
  wordAsked,
} from "../attention/door.ts";
import type { Ask, Entry, Word } from "../attention/door.ts";
import { ConfigError, storeNameOf, toolCmd } from "../config/config.ts";
import {
  DigestError,
  MACHINE_STALE_MS,
  MACHINE_SUFFIX,
  MachineRecordError,
  digestAsk,
  machineFileFor,
  parseDigest,
  parseMachineRecord,
  statusFileFor,
} from "../fleet/door.ts";
import {
  ClaimsError,
  RecordError,
  cacheNote,
  claimsListed,
  dropIn,
  formatClaims,
  formatQueue,
  queueNow,
} from "../scheduling/door.ts";
import { byHere, callerIdentity } from "../sessions/door.ts";
import type { ProjectSession } from "../sessions/door.ts";
import { span } from "../shared/span.ts";
import type { By } from "../shared/written-by.ts";
import { HubDown, HubOld } from "../store/hub-db.ts";
import { dropRecord, listRecords } from "../store/hub-records.ts";
import { hubConfigured } from "../store/hub-outage.ts";
import { defaultHub, liveBackend } from "../store/live-backend.ts";
import { storeFor } from "../store/private-store-write.ts";
import { AwayRefusal, awayMarks } from "./away-answer.ts";
import type { AwayMarks } from "./away-answer.ts";
import { WordRefusal, checkOrder, wordIn } from "./answer-word.ts";
import { UsageError, options, recordsStore, viewOptions, viewStore } from "./fleet-args.ts";
import type { Ctx, Env } from "./fleet-args.ts";
import { writeBrief } from "./fleet-brief.ts";
import { STALE_MS, ago, formatMachines } from "./fleet-text.ts";
import type { MachineFile } from "./fleet-text.ts";
import {
  FleetError,
  configAt,
  fleetOf,
  hubDigests,
  hubLog,
  hubWhy,
  storeRepoFor,
  unserved,
} from "./fleet-view.ts";
import { runClaude } from "./fleet-writer.ts";

/**
 * The brief: `[--force] [--no-fetch]`. Its text, led by one line; exit 1 when it couldn't
 * be written (the stored text, if any, still printed under the line saying so).
 */
export function brief({ main, args, env }: Ctx) {
  let force = false;
  let fetch = true;
  for (const a of args) {
    if (a === "--force") force = true;
    else if (a === "--no-fetch") fetch = false;
    else throw new UsageError(`fleet brief: unexpected ${a}`);
  }
  const fleet = fleetOf({ main, env, fetch });
  if (!fleet.store)
    throw new FleetError(
      `no inbox store: no repo in the machine config has an \`inbox\` group (\`${toolCmd.backlog} inbox to-repo <git url>\`)`,
    );
  const r = writeBrief({ fleet, main, env, force, run: (prompt) => runClaude(prompt, { env, main }) });
  console.log(r.line);
  if (r.text !== null) console.log(`\n${r.text.replace(/\n+$/, "")}`);
  if (!r.ok) process.exitCode = 1;
}

/**
 * The answer: `<project> <ask id> <option number or text…> [--said "<words>" | --order <p-id>] | --done`. One store
 * write whose edit runs addAnswer on the tip's copy, with the project's digest read first. A session's answer to the
 * user's question needs their word (wordLacks).
 */
export async function answer({ main, args: argv, env }: Ctx) {
  const { word, args } = wordOf(argv);
  const done = args.includes("--done");
  const bad = args.find((a) => a.startsWith("--") && a !== "--done");
  if (bad) throw new UsageError(`fleet answer: unknown option ${bad}`);
  const [project, id, ...words] = args.filter((a) => a !== "--done");
  if (!project || !id) throw new UsageError("fleet answer needs a project and an ask id");
  if (done && word) throw new UsageError("fleet answer --done takes neither --said nor --order");
  if (done && words.length) throw new UsageError("fleet answer takes a reply or --done, not both");
  if (!done && !words.length) throw new UsageError("fleet answer needs an option number or text, or --done");
  let config: Record<string, any> | null = null;
  try {
    config = configAt(main, env);
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
  }
  const repo = storeRepoFor(config, env);
  if (!repo)
    throw new FleetError(
      `no inbox store: no repo in the machine config has an \`inbox\` group (\`${toolCmd.backlog} inbox to-repo <git url>\`)`,
    );
  const store = storeFor(repo, { env });
  const statusFile = statusFileFor(project);
  let digest: Record<string, any> | null;
  // Fetched first, as the store read below does, so the marker is the tip's.
  const text = store.read(statusFile);
  const onHub = hubDigests(store, env);
  if (onHub) {
    const bad = onHub.problems.find((p) => p.startsWith(`${statusFile}:`));
    if (bad) throw new FleetError(`not filed: ${project}'s digest can't be read: ${bad}`);
    digest = onHub.digests[project] ?? null;
  } else {
    try {
      digest = text === null ? null : parseDigest(text, statusFile);
    } catch (e) {
      if (!(e instanceof DigestError)) throw e;
      throw new FleetError(`not filed: ${project}'s digest can't be read: ${e.message}`);
    }
  }
  const caller = answering(main, env);
  // By the name found: a session known only by its launch or its pid is named too.
  const named = caller === null ? env : { ...env, RISA_SESSION_NAME: caller };
  let by = byHere(named, config ? storeNameOf(config) : null);
  const kind = done ? "done" : ("answer" as "answer" | "done");
  const reply = words.join(" ");
  let ask = digest?.asks?.find((a: any) => a.id === id);
  // A digest is up to a tick old, a new project has none, and an older release's doesn't say what is a card: the hub does.
  const onlyHub = !digest;
  // An older release's says of no question whose it is, and its dispatcher drops the word.
  const keepsWord = Boolean(digest?.asks?.some((a: any) => typeof a.users === "boolean"));
  if (!ask || typeof ask.card !== "boolean") {
    const found = askOnHub(project, id, env);
    // Of another time, it is another ask under the same id: the digest's was renumbered as it moved to the hub.
    if (found && (!ask || ask.askedAt === found.askedAt)) {
      ask = found;
      digest = { ...digest, asks: [...(digest?.asks ?? []).filter((a: any) => a.id !== id), found] };
    }
  }
  let marks: AwayMarks = {};
  if (!done && ask)
    try {
      marks = awayMarks({
        main,
        env: env as NodeJS.ProcessEnv,
        // An older release's digest doesn't say.
        card: typeof ask.card === "boolean" ? ask.card : null,
        answer: resolveReply(ask.options, reply.trim()),
      });
    } catch (e) {
      if (e instanceof AwayRefusal) throw new FleetError(`not filed: ${e.message}`);
      throw e;
    }
  // A report, or a question answered already, is refused as what it is (addAnswer).
  if (!done && ask && ask.kind !== "report" && !ask.answer) {
    const why = wordLacks(`${project} ${id}`, ask, {
      session: caller,
      word,
      accepted: !!marks.acceptedBy,
      keepsWord,
    });
    if (why) throw new FleetError(`not filed: ${why}`);
    await orderHolds(word, project);
  }
  // With no digest only a card's acceptance is filed, for the dispatcher the project will have.
  if (onlyHub && !marks.acceptedBy) digest = null;
  // The session's own project, whichever checkout it ran this in.
  const session = marks.acceptedBy ?? marks.awayBy;
  if (session) by = { ...by, ...session };
  // Said of a session alone, or where one was given: an entry with none is the user's own.
  const given = done || (caller === null && !word) ? {} : { word };
  const n = fileEntry({ store, env, project, digest, id, kind, reply, by, marks: { ...marks, ...given } });
  const what = done ? "a dismiss" : `the answer "${resolveReply(ask?.options, reply.trim())}"`;
  console.log(
    `filed ${what} for ${project} ${id} (entry ${n}): its home dispatcher (${digest?.machine ?? "?"}) applies it within about a tick; ${toolCmd.prd} fleet ${project} shows it until then`,
  );
}

/** ARGV's word and the rest; a misuse is the command's. */
function wordOf(argv: string[]): { word: Word | null; args: string[] } {
  try {
    const { word, rest } = wordIn(argv);
    return { word, args: rest };
  } catch (e) {
    if (e instanceof WordRefusal) throw new UsageError(`fleet answer: ${e.message}`);
    throw e;
  }
}

/** The session that answers, or null: the user's own terminal or the console. Not told, nothing is filed. */
function answering(main: string, env: Env): string | null {
  try {
    return callerIdentity(main, env);
  } catch (e) {
    throw new FleetError(`not filed: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** Refuses WORD, before anything is filed, when it is an order that doesn't hold for PROJECT now. */
async function orderHolds(word: Word | null, project: string) {
  try {
    await checkOrder(word, project);
  } catch (e) {
    if (e instanceof WordRefusal) throw new FleetError(`not filed: ${e.message}`);
    throw e;
  }
}

/**
 * Why an answer to ASK (NAME), as a digest holds it, lacks the user's word, or null. KEEPSWORD: whether its project's
 * dispatcher is known to keep one; else an order would be recorded there as the user's own answer.
 */
function wordLacks(
  name: string,
  ask: Record<string, any>,
  {
    session,
    word,
    accepted,
    keepsWord,
  }: { session: string | null; word: Word | null; accepted: boolean; keepsWord: boolean },
): string | null {
  const order = word !== null && "order" in word;
  if (order && ask.card === true) return noOrderOnCard(name);
  const older = `${name}'s digest doesn't say whose its questions are, as its project's release is older or it listed none`;
  if (order && !keepsWord)
    return `${older}: an order isn't enough there; give the user's words, --said "<what they said>"`;
  if (session === null || word || accepted || ask.users === false) return null;
  return ask.users === true && keepsWord
    ? wordAsked(name, ask.card === true)
    : `${older}: give the user's words, --said "<what they said>", or relay the question to them`;
}

/** PROJECT's open ask ID as a digest holds it, from the hub; undefined: none there, or no hub that serves. */
function askOnHub(project: string, id: string, env: Env): Record<string, any> | undefined {
  if (!hubConfigured(env as NodeJS.ProcessEnv)) return undefined;
  try {
    const row = defaultHub(env as NodeJS.ProcessEnv)("asks.get", { project, id });
    return row && !row.archived && !row.ask.doneAt
      ? digestAsk({ ...row.ask, users: isUsers(row.ask) })
      : undefined;
  } catch (e) {
    if (!unserved(e)) throw e;
    console.error(`${project}'s asks can't be read on the hub (${hubWhy(e)}): only its digest is looked at`);
    return undefined;
  }
}

/** What an entry is filed from: PROJECT's DIGEST that lists ask ID, and the answer. */
type Filing = {
  store: ReturnType<typeof storeFor>;
  env: Env;
  project: string;
  digest: Record<string, any> | null;
  id: string;
  kind: "answer" | "done";
  reply: string;
  by: By;
  marks: AwayMarks & Pick<Entry, "word">;
};

/** Files one entry, on the hub or in the store as its marker says: its n. A FleetError says why it wasn't. */
function fileEntry(filing: Filing): number | null {
  const { store, project, digest, id, kind, reply, by, marks } = filing;
  if (liveBackend(store, "answers") === "hub") return answerOnHub(filing);
  const file = answersFileFor(project);
  let n: number | null = null;
  try {
    store.write(
      file,
      (t) => {
        const entry = { id, kind, reply, by, project, now: Date.now(), ...marks };
        const next = addAnswer(parseAnswers(t, file), digest, entry);
        n = next.seq;
        return renderAnswers(next);
      },
      `fleet: ${kind === "done" ? "dismiss" : "answer"} ${project} ${id} from ${by.machine}`,
      { log: () => {} },
    );
  } catch (e) {
    if (e instanceof AnswerError) throw new FleetError(`not filed: ${e.message}`);
    throw e;
  }
  return n;
}

/**
 * Card ASK, MAIN's own or that of OTHER, a project that shares its backlog chat, accepted by the session ACCEPTEDBY
 * with REPLY: filed as `fleet answer` files one, so that an answer the user filed first and no tick has applied yet
 * stands. WORD: what of the user's was given with it, if any. The entry's n; null: no inbox store, so none can wait.
 */
export function fileAcceptance(
  { main, env }: Pick<Ctx, "main" | "env">,
  ask: Ask,
  reply: string,
  { acceptedBy, word, other }: { acceptedBy: ProjectSession; word: Word | null; other: string | null },
): number | null {
  const config = configAt(main, env);
  const repo = storeRepoFor(config, env);
  if (!repo) return null;
  const store = storeFor(repo, { env });
  // Fetched, so the marker is the tip's.
  const own = storeNameOf(config);
  const project = other ?? own;
  store.read(statusFileFor(project));
  const digest = { project, asks: [digestAsk(ask)] };
  const by = { ...byHere(env, own), ...acceptedBy };
  return fileEntry({
    store,
    env,
    project,
    digest,
    id: ask.id,
    kind: "answer",
    reply,
    by,
    marks: { acceptedBy, word },
  });
}

/**
 * An answer filed on the hub: addAnswer's checks against DIGEST and the hub's list of
 * PROJECT's answers, then answers.add with the new entry. Returns its n. A refusal, the
 * hub's too, is a FleetError "not filed: …"; a hub that can't serve, one saying it is down
 * and nothing was filed.
 */
function answerOnHub({ env, project, digest, id, kind, reply, by, marks }: Filing) {
  const opts = { env: env as NodeJS.ProcessEnv, log: hubLog };
  try {
    const listed = onHubAnswers("answers.list", { project }, opts)[project] ?? parseAnswers(null);
    let next;
    try {
      next = addAnswer(listed, digest, { id, kind, reply, by, project, now: Date.now(), ...marks });
    } catch (e) {
      if (e instanceof AnswerError) throw new FleetError(`not filed: ${e.message}`);
      throw e;
    }
    const entry = next.answers.at(-1) as Entry;
    return onHubAnswers("answers.add", { project, entry, keepMs: KEEP_MS }, opts).n;
  } catch (e) {
    if (unserved(e))
      throw new FleetError(`the hub is down, and nothing was filed: answers are filed on it (${hubWhy(e)})`);
    if ((e as any)?.name === "AnswerRefused") throw new FleetError(`not filed: ${(e as Error).message}`);
    throw e;
  }
}

/** The store reads the views make: the names and one file's text. */
type ViewStore = {
  names: (o?: { fetch?: boolean }) => string[];
  read: (f: string, o?: { fetch?: boolean }) => string | null;
};

/**
 * Every machine record, read or with its problem, by file name: before the cutover the
 * store's files (FETCH: fetch first); with `machines` in the marker the hub's rows, each
 * under the file name it would have. A hub that can't serve is a FleetError naming it.
 * OPTS inject the hub call, its env and log (hub-records.ts).
 */
export function machineFiles(
  store: ViewStore,
  fetch: boolean,
  opts: {
    hub?: (op: string, args?: any) => any;
    env?: NodeJS.ProcessEnv;
    log?: (line: string) => void;
    fresh?: number;
  } = {},
): MachineFile[] {
  const names = store.names({ fetch });
  let listed: ReturnType<typeof listRecords>;
  try {
    listed = listRecords({
      store,
      markerKind: "machines",
      kind: "machine",
      ...Object.fromEntries(Object.entries(opts).filter(([, v]) => v !== undefined)),
    });
  } catch (e) {
    if (e instanceof HubDown || e instanceof HubOld || ["HubDown", "HubOld"].includes((e as any)?.name))
      throw new FleetError(
        `the hub is down, and the machine records are read from it (${e instanceof Error ? e.message : e})`,
      );
    throw e;
  }
  const texts: { file: string; text: string | null }[] =
    "rows" in listed
      ? listed.rows.map((r) => ({ file: machineFileFor(r.key), text: JSON.stringify(r.record) }))
      : names
          .filter((n) => n.endsWith(MACHINE_SUFFIX))
          .map((file) => ({ file, text: store.read(file, { fetch: false }) }));
  const out: MachineFile[] = [];
  for (const { file, text } of texts) {
    if (text === null) continue;
    try {
      out.push({ file, record: parseMachineRecord(text, file), problem: null });
    } catch (e) {
      if (!(e instanceof MachineRecordError)) throw e;
      out.push({ file, record: null, problem: e.message });
    }
  }
  return out;
}

/**
 * `machines drop <machine>` and `digest drop <project>`: one hub row of KIND deleted by
 * NAME, after the refusals in order: MARKERKIND not on the hub (the record is a store
 * file), the hub can't serve it, no such row, a row written inside STALE (a live writer's),
 * and a row rewritten between that check and the delete (the delete takes the time checked).
 * Each refusal is one FleetError line; the success line says what is left.
 */
function dropRow(
  { main, args, env }: Ctx,
  {
    verb,
    word,
    markerKind,
    kind,
    stale,
    noun,
    what,
  }: {
    verb: string;
    word: string;
    markerKind: string;
    kind: string;
    stale: number;
    noun: string;
    what: (name: string) => string;
  },
) {
  const { rest } = options(verb, args, {});
  if (rest.length !== 1) throw new UsageError(`${verb} needs one <${word}>`);
  const name = rest[0];
  const again = `\`${toolCmd.prd} ${verb} ${name}\``;
  const store = viewStore(main, env);
  store.names({ fetch: true });
  if (liveBackend(store, markerKind) !== "hub")
    throw new FleetError(
      `nothing dropped: ${markerKind} are not on the hub, so ${what(name)} is a store file, which this command doesn't delete`,
    );
  const opts = { store, markerKind, kind, env: env as NodeJS.ProcessEnv, log: hubLog };
  const down = (e: unknown) =>
    new FleetError(
      `the hub can't serve the ${markerKind} (${hubWhy(e)}): nothing dropped; see \`${toolCmd.prd} db status\`, then run ${again} again`,
    );
  let row;
  try {
    const listed = listRecords({ ...opts, fresh: 0 });
    row = "rows" in listed ? listed.rows.find((r) => r.key === name) : undefined;
  } catch (e) {
    if (unserved(e)) throw down(e);
    throw e;
  }
  if (!row) throw new FleetError(`nothing dropped: the hub holds no ${noun} for ${name}`);
  const age = ago(row.record?.at, Date.now());
  if (age !== null && age <= stale)
    throw new FleetError(
      `nothing dropped: ${what(name)} was written ${span(Math.max(age, 0))} ago, inside its ${stale / 60_000}-minute stale limit, so something still writes it; stop that dispatcher, then run ${again} after ${stale / 60_000} minutes`,
    );
  let r;
  try {
    r = dropRecord({ ...opts, key: name, ...(age === null ? {} : { notAfter: row.record.at }) });
  } catch (e) {
    if (unserved(e)) throw down(e);
    throw e;
  }
  if ("newer" in r)
    throw new FleetError(
      `nothing dropped: ${what(name)} was rewritten since; not dropped, so something still writes it; stop that dispatcher, then run ${again} after ${stale / 60_000} minutes`,
    );
  if (!("deleted" in r) || r.deleted === null)
    throw new FleetError(`nothing dropped: the hub holds no ${noun} for ${name}`);
  console.log(`dropped ${what(name)}; its claims and other rows are left (${toolCmd.prd} fleet claims)`);
}

/** `digest drop <project>`. */
export function digest(ctx: Ctx) {
  if (ctx.args[0] !== "drop") throw new UsageError("fleet digest takes only drop <project>");
  dropRow(
    { ...ctx, args: ctx.args.slice(1) },
    {
      verb: "fleet digest drop",
      word: "project",
      markerKind: "digests",
      kind: "digest",
      stale: STALE_MS,
      noun: "digest",
      what: (name) => `${name}'s digest`,
    },
  );
}

/** `machines [--json] [--no-fetch]` and `machines drop <machine>`. */
export function machines({ main, args, env }: Ctx) {
  if (args[0] === "drop")
    return dropRow(
      { main, args: args.slice(1), env },
      {
        verb: "fleet machines drop",
        word: "machine",
        markerKind: "machines",
        kind: "machine",
        stale: MACHINE_STALE_MS,
        noun: "machine record",
        what: (name) => `${name}'s machine record`,
      },
    );
  const { json, fetch, rest } = viewOptions("fleet machines", args);
  if (rest.length) throw new UsageError(`fleet machines: unexpected ${rest.join(" ")}`);
  const files = machineFiles(viewStore(main, env), fetch, { env });
  if (json)
    console.log(
      JSON.stringify(
        files.flatMap((f) => (f.record ? [f.record] : [])),
        null,
        2,
      ),
    );
  else console.log(formatMachines(files, { now: Date.now() }));
}

/**
 * `claims [--json] [--no-fetch]` and `claims drop <project>/<topic>`, one store write (or
 * one hub edit after the cutover).
 */
export function claims({ main, args, env }: Ctx) {
  if (args[0] === "drop") {
    const { rest } = options("fleet claims drop", args.slice(1), {});
    const m = rest.length === 1 ? /^([^/\s]+)\/([^/\s]+)$/.exec(rest[0]) : null;
    if (!m) throw new UsageError("fleet claims drop needs one <project>/<topic>");
    const { store, by } = recordsStore(main, env);
    store.names({ fetch: true });
    let r;
    try {
      r = dropIn(store, { project: m[1], topic: m[2], by: by.machine ?? undefined }, { env, log: () => {} });
    } catch (e) {
      if (e instanceof ClaimsError) throw new FleetError(e.message);
      throw e;
    }
    if (r.written === false)
      throw new FleetError(
        `the claims live on the hub and it can't serve them: nothing dropped; see \`${toolCmd.prd} db status\`, then run \`${toolCmd.prd} fleet claims drop ${rest[0]}\` again`,
      );
    if (!r.holder) throw new FleetError(`no claim on ${rest[0]}`);
    console.log(`dropped the claim on ${rest[0]} (${r.holder.state} on ${r.holder.machine})`);
    return;
  }
  const { json, fetch, rest } = viewOptions("fleet claims", args);
  if (rest.length) throw new UsageError(`fleet claims: unexpected ${rest.join(" ")}`);
  let listed;
  try {
    listed = claimsListed(viewStore(main, env), { fetch, env });
  } catch (e) {
    if (e instanceof ClaimsError) throw new FleetError(e.message);
    throw e;
  }
  const now = Date.now();
  const note = cacheNote(listed, { now });
  if (json) {
    if (note) console.error(note);
    console.log(JSON.stringify(listed.claims.claims, null, 2));
  } else
    console.log(
      note ? `${note}\n${formatClaims(listed.claims, { now })}` : formatClaims(listed.claims, { now }),
    );
}

/**
 * `queue [--json]`: each project's lead, what its dispatcher picks next and its running claims by
 * machine, from the store's last fetched copy and the hub.
 */
export function queue({ main, args, env }: Ctx) {
  const { opts, rest } = options("fleet queue", args, { "--json": "flag" });
  if (rest.length) throw new UsageError(`fleet queue: unexpected ${rest.join(" ")}`);
  const store = viewStore(main, env);
  const now = Date.now();
  let got;
  try {
    got = queueNow({ store, env, now, log: hubLog });
  } catch (e) {
    if (e instanceof ClaimsError || e instanceof RecordError || e instanceof BacklogError)
      throw new FleetError(e.message);
    throw e;
  }
  if (opts["--json"]) console.log(JSON.stringify(got.queue, null, 2));
  else console.log(formatQueue(got.queue, { now }));
}
