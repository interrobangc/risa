// The phone's part of the leader's watchdog tick, after the incident's (incident.ts): this machine stands in for the
// console that sends the hub's notices, and says what would leave the phone silent. With the hub down only the daily
// check runs. Each act fails alone, one line on OUT.
//
// - An alarm, or the end of one, that nobody sent for UNSENT_SEC is claimed, sent by this machine's sender and marked.
//   One no phone took keeps its claim until that lapses, so a later tick, or another machine, tries again.
// - The devices signed up on the hub are kept in the machine config's `phone.devices`, mode 600.
// - Once a day the sender is asked whether it could send, which sends nothing. A failure files one report until it can.
// - A project this machine leads, with an open question and no ranking on the hub for UNRANKED_TICKS ticks: a console
//   pushes no question of it, so one report says so, and none more until it is ranked again.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  PHONE_DEVICES,
  asksDirOf,
  awaitsAnswer,
  checkSender,
  fileRang,
  keepPhone,
  listStored,
  phoneKept,
  sendNotice,
} from "../attention/door.ts";
import type { PhoneNotice, RingBy, Sent } from "../attention/door.ts";
import { configIn, loadConfig, storeNameOf } from "../config/config.ts";
import { loadMachineConfig, phoneOf } from "../config/machine.ts";
import type { MachinePhone } from "../config/machine.ts";
import { hubConfigured, hubReading } from "../store/hub-outage.ts";
import { defaultHub, thisMachine } from "../store/live-backend.ts";
import { defaultRun, file } from "./incident.ts";
import type { Run } from "./incident.ts";

/** How long the hub's console has to send an alarm by itself. */
const UNSENT_SEC = 120;
const DAY_MS = 24 * 3_600_000;
/** Three ticks in a row: 10 minutes. */
export const UNRANKED_TICKS = 3;

type Watch = {
  phone: MachinePhone | null;
  env: NodeJS.ProcessEnv;
  now: number;
  hub: (op: string, args?: any) => any;
  send: NonNullable<RingBy["send"]>;
  check: (phone: MachinePhone | null) => Sent;
  out: (line: string) => void;
  /** Files a report; whether it is filed. */
  report: (text: string) => Promise<boolean>;
};

/** Sends NOTICE under a claim of the watchdog's own: the console on this machine claims by its name, and may again. */
function sendOne(notice: PhoneNotice, { phone, env, hub, send, out }: Watch) {
  const { id, kind, title } = notice;
  const claim = hub("phone.claim", { id, machine: `${thisMachine(env)} watchdog` });
  if (!claim.claimed) return;
  const sent = send(notice, phone);
  if (sent.taken === false) return out(`phone: ${kind} ${id} wasn't sent: ${sent.why}`);
  hub("phone.sent", { id });
  out(`phone: sent ${kind} ${id} (${title}), which no console had`);
}

/** Writes the hub's devices to the file the sender reads, where they differ. */
function keepDevices({ phone, hub, out }: Watch) {
  if (!phone?.devices) return;
  const rows: { key: string; record: { devices?: unknown[] } }[] = hub("records.list", {
    kind: PHONE_DEVICES.kind,
  });
  const devices = rows.find((r) => r.key === PHONE_DEVICES.key)?.record?.devices;
  if (!Array.isArray(devices)) return;
  const text = `${JSON.stringify({ devices })}\n`;
  let had: string | null = null;
  try {
    had = readFileSync(phone.devices, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  if (had === text) return;
  mkdirSync(dirname(phone.devices), { recursive: true });
  const temp = `${phone.devices}.${process.pid}`;
  writeFileSync(temp, text, { mode: 0o600 });
  renameSync(temp, phone.devices);
  out(`phone: kept ${devices.length} devices from the hub`);
}

/** The day's check of the sender, its failure reported once until it passes. */
async function checkDaily({ phone, env, now, check, out, report }: Watch) {
  if (!phone) return;
  const last = phoneKept(env).check;
  const age = last ? now - Date.parse(last.at) : Infinity;
  if (age >= 0 && age < DAY_MS) return;
  const could = check(phone);
  let told = false;
  if (could.taken === false) {
    out(`phone: the daily check failed: ${could.why}`);
    told =
      last?.told ||
      (await report(
        `${thisMachine(env)} can't ring your phone by itself: ${could.why}. If the hub or the console goes down, no alarm comes from there. It is checked once a day, and this is said once until it works.`,
      ));
  }
  keepPhone(env, (kept) => void (kept.check = { at: new Date(now).toISOString(), told }));
}

/** Whether PROJECT, in the checkout REPO, has a question open. */
async function hasQuestion(repo: string, project: string, { env, hub }: Watch): Promise<boolean> {
  const listed = await listStored(asksDirOf(repo, {}), {
    env,
    hub: async (op, args) => hub(op, args),
    project,
  });
  return listed.some(({ ask, archived }) => !archived && awaitsAnswer(ask));
}

/** Counts the ticks each project of REPOS that this machine leads goes unranked with a question open, and reports it once. */
async function tellUnranked(repos: string[], watch: Watch) {
  const { env, hub, report, out } = watch;
  const here = thisMachine(env);
  const { ready, leads } = hub("leads.list", {});
  const facts = hub("facts.list", { kind: "asks-ranked", machine: here });
  if (!ready || !facts.ready) return;
  const ranked = new Set(facts.rows.map((r: { fact: { project: string } }) => r.fact.project));
  const before = phoneKept(env).unranked ?? {};
  const after: typeof before = {};
  for (const repo of repos)
    try {
      const path = configIn(repo);
      if (!path) continue;
      const project = storeNameOf(loadConfig({ path, env, peer: true }).config);
      const leader = leads.find((l: { project: string }) => l.project === project)?.machine ?? here;
      if (leader !== here || ranked.has(project)) continue;
      const { ticks: had = 0, told: was = false } = before[project] ?? {};
      const ticks = (await hasQuestion(repo, project, watch)) ? had + 1 : 0;
      const due = ticks >= UNRANKED_TICKS && !was;
      const told =
        was ||
        (due &&
          (await report(
            `The questions of ${project} couldn't be ranked on ${here} for 10 minutes, so none of them rings your phone until they are. The state tender's log there (~/.risa/state-tender.log) says why.`,
          )));
      after[project] = { ticks, told };
    } catch (e) {
      out(`phone: whether ${repo} is ranked can't be told: ${e instanceof Error ? e.message : String(e)}`);
    }
  keepPhone(env, (kept) => {
    if (Object.keys(after).length) kept.unranked = after;
    else delete kept.unranked;
  });
}

/** The tick, in MAIN, the leader's checkout. HUB, SEND, CHECK and RUN: a test's. Never throws. */
export async function phoneTick({
  main,
  env = process.env,
  out = () => {},
  now = Date.now(),
  hub = defaultHub(env),
  send = sendNotice,
  check = checkSender,
  run = defaultRun,
}: { main: string; env?: NodeJS.ProcessEnv; run?: Run } & Partial<
  Pick<Watch, "out" | "now" | "hub" | "send" | "check">
>): Promise<void> {
  const tried = async (what: string, act: () => unknown) => {
    try {
      await act();
    } catch (e) {
      out(`phone: ${what} failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  await tried("this tick", async () => {
    const machine = loadMachineConfig({ env });
    const phone = phoneOf(machine);
    const report = async (text: string) =>
      (await file(main, env, run, out, ["--report", text], "phone")) !== null;
    const watch: Watch = { phone, env, now, hub, send, check, out, report };
    if (hubConfigured(env) && hubReading({ env, now }).state === "up") {
      await tried("filing what rang from here", () => fileRang({ phone, env, now, hub }));
      if (phone)
        await tried("sending what is unsent", () => {
          for (const notice of hub("phone.unsent", { seconds: UNSENT_SEC })) sendOne(notice, watch);
        });
      await tried("keeping the devices", () => keepDevices(watch));
      const repos = (machine?.repos ?? []).filter((r) => r.work === true).map((r) => r.path);
      await tried("looking for unranked questions", () => tellUnranked(repos, watch));
    }
    await tried("the daily check", () => checkDaily(watch));
  });
}
