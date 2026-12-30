// The state tender's recorder of every account's limits (provider-usage, RISA-6060): what the sessions' readings and
// the programs themselves say of them, told to the hub (usage's provider_usage.put). One for a tender's life.
//
// Each GATHER_MS at most it gathers every account a session here can open on or has a reading of: the listed ones,
// those a configured repo opens a role on, those a reading names, and each program's own whose home is here. A limit
// with no current figure has a problem that says why, never a 0. It is put when anything but a time of reading has
// changed, else once in PUT_MS.
//
// A program that can be asked with no session open (`account.limits`, Claude's) is asked beside that, one account at
// a time, and never awaited: at the tender's start, then ASK_MS after its last asking began (LIMITED_MS while the
// account is at its limit), and RESET_MS after a known reset, once for each. An answer's figures are dated when the
// asking began, so a session's that changed since wins. An asking that cost something is the last until the tender
// restarts.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { CONFIG_NAME, configIn } from "../config/config.ts";
import { namesOf } from "../config/names.ts";
import { accountsOf } from "../config/machine.ts";
import type { Machine } from "../config/machine.ts";
import type { Scanners } from "../fleet/door.ts";
import {
  accountChoice,
  accountEnv,
  accountKey,
  accountsProgram,
  adapters,
  isOwnAccount,
  withoutSession,
} from "../providers/door.ts";
import type { AccountFacts, LimitName, LimitsAnswer } from "../providers/door.ts";
import { countsAs } from "../roles/door.ts";
import {
  LIMIT_MINUTES,
  lastLimits,
  nextAsked,
  readAccounts,
  readReadings,
  sameReset,
  staleMsOf,
  usageFolder,
} from "../usage/door.ts";
import type { AccountLimits, Asked, LastFigure, LimitTold } from "../usage/door.ts";

const MIN_MS = 60_000;
/** The least time between two gatherings. */
const GATHER_MS = 20_000;
/** How long unchanged figures wait to be put again. */
const PUT_MS = MIN_MS;
/** How long after an account's last asking began it is asked again, and while it is at its limit. */
const ASK_MS = 30 * MIN_MS;
const LIMITED_MS = 60 * MIN_MS;
/** How long after a known reset an account is asked. */
const RESET_MS = MIN_MS;

/** How long after its last reading an account only the readings name is still told of: as long as the hub keeps one. */
const SEEN_MS = 90 * 24 * 60 * MIN_MS;

type Scan = Parameters<Scanners["usage"]>[0];
type Env = Scan["env"];
type Ask = NonNullable<AccountFacts["limits"]>;
type Figures = Partial<Record<LimitName, LastFigure>>;

/** An account as the hub is told of it. KEY tells it from every other here; DIR: its folder, where it is one the machine's program runs on (null: the default). */
type Place = {
  key: string | null;
  provider: string;
  label: string;
  account: string;
  dir: string | null;
  own: boolean;
  /** The login as the round's facts have it; null: unknown. */
  fingerprint: string | null;
  loggedIn: boolean | null;
};

/** What is kept of an account from one gathering to the next. */
type Kept = {
  /** When this login was first seen here. */
  loginAt: number;
  fingerprint: string | null;
  /** When its last asking began. */
  askedAt: number | null;
  asked: Asked | null;
  /** What the last asking answered couldn't give and why, and when it began. */
  failed: { at: number; problems: LimitsAnswer["problems"] };
  /** Its limits' resets known so far and not asked after yet. */
  resets: number[];
};

const iso = (ms: number) => new Date(ms).toISOString();
const isoOrNull = (ms: number | null) => (ms === null ? null : iso(ms));

/** DIR with `~` for the home. */
const tilde = (dir: string, home: string) =>
  dir.startsWith(`${home}/`) ? `~${dir.slice(home.length)}` : dir;

/** ENV as MAIN's own: the project config a choice of account reads is that checkout's, not this process's. */
function envOf(main: string, env: Env): Env {
  let file = join(main, CONFIG_NAME);
  try {
    file = configIn(main) ?? file;
  } catch {
    // fallback: two configs, which the round's own scan of the checkout says: the plain one
  }
  return { ...env, RISA_CONFIG: file, RISA_CONFIG_FOUND: undefined };
}

/** The folders the roles of CONFIG's repos open on, null for the default one. No hub is asked for the fleet's lock. */
function opened(config: Machine | null, env: Env): (string | null)[] {
  const pins = [...new Set(namesOf("kinds").map((kind) => countsAs(kind).login))];
  return (config?.repos ?? []).flatMap(({ path, claudeConfigDir }) => {
    const own = envOf(path, env);
    // Without a pin every role opens on the same one: each choice reads the configs again.
    return (claudeConfigDir ? pins : [undefined]).map(
      (pin) => accountChoice({ main: path, pin, env: own, lock: false })?.dir ?? null,
    );
  });
}

/**
 * Every account to tell of, once each: the listed ones, those a role opens on, each program's own whose home is
 * here, and those SEEN, by a reading not older than the hub keeps one.
 */
function placesOf({ config, facts, env }: Scan, seen: Iterable<string | null>): Place[] {
  const home = env.HOME || homedir();
  const { id: provider, label, account: its } = accountsProgram();
  const logins = new Map((facts ?? []).flatMap((f) => (f.kind === "account" ? [[f.key, f.fact]] : [])));
  const places = new Map<string | null, Place>();
  const add = (key: string | null, place: Partial<Place> & { account: string }) => {
    if (places.has(key)) return;
    const base = { key, provider, label, dir: key, own: false, fingerprint: null, loggedIn: null };
    places.set(key, { ...base, ...place });
  };
  const listed = accountsOf(config);
  for (const { name, dir } of listed) {
    const { fingerprint = null, loggedIn = null } = logins.get(name) ?? {};
    add(accountKey(dir, env), { account: name, fingerprint, loggedIn });
  }
  const standard = its.home(accountEnv(env, null));
  /** The account KEY, not a listed one: by a name no listed one has, as the hub knows it by that. */
  const unlisted = (key: string | null) => {
    const [name, whole] = key === null ? ["default", standard] : [tilde(key, home), key];
    add(key, { account: listed.some((a) => a.name === name) ? whole : name });
  };
  for (const dir of opened(config, env)) unlisted(dir);
  if (existsSync(standard)) unlisted(null);
  const others = adapters().filter((a) => !a.can.accounts && a.can.ownUsage);
  const own = (key: string) => {
    const program = others.find((a) => key.startsWith(`${a.id}:`));
    if (!program) return;
    const dir = key.slice(key.indexOf(":") + 1);
    add(key, { provider: program.id, label: program.label, account: tilde(dir, home), dir, own: true });
  };
  for (const { account } of others) if (existsSync(account.home(env))) own(String(account.key(env)));
  for (const key of seen)
    if (isOwnAccount(key)) own(key);
    else unlisted(key);
  return [...places.values()];
}

/** Whether FIGURE of the limit NAME is of a window not over yet: its reset ahead or, with none given, no older than the window is long. */
const holds = (figure: LastFigure, name: LimitName, now: number) =>
  figure.resetsAt === null ? now - figure.at < LIMIT_MINUTES[name] * MIN_MS : figure.resetsAt > now;

/** Whether an account with FIGURES is at a limit of its own, not of one model's alone. */
const spent = (figures: Figures, now: number) =>
  (["five_hour", "weekly"] as const).some((name) => {
    const f = figures[name];
    return f !== undefined && f.percent >= 100 && f.resetsAt !== null && f.resetsAt > now;
  });

/** KNOWN with the resets of FIGURES, two of one window as the later one, less those an asking has followed. */
function resetsAfter(known: number[], figures: Figures, askedAt: number | null): number[] {
  const out: number[] = [];
  const all = [...known, ...Object.values(figures).flatMap((f) => (f.resetsAt === null ? [] : [f.resetsAt]))];
  for (const reset of all.sort((a, b) => b - a))
    if (!out.some((r) => sameReset(r, reset)) && (askedAt === null || askedAt < reset + RESET_MS))
      out.push(reset);
  return out;
}

/** The recorder. ASK: a program's own answer on the account at a folder, by default Claude's. */
export function providerUsageScan({
  ask = accountsProgram().account.limits,
}: { ask?: Ask } = {}): Scanners["usage"] {
  const kept = new Map<string | null, Kept>();
  let gatheredAt = -Infinity;
  let asking = false;
  // Whether an asking cost something: none is asked then.
  let costly = false;
  // What the askings have to tell, until the next gathering does.
  let untold: string[] = [];
  let last = { text: "", at: -Infinity };

  /** What is kept of PLACE, afresh when its login is another than the last one known. */
  const keptOf = ({ key, fingerprint }: Place, now: number): Kept => {
    let k = kept.get(key);
    const another = k && fingerprint !== null && k.fingerprint !== null && k.fingerprint !== fingerprint;
    if (!k || another)
      kept.set(
        key,
        (k = {
          loginAt: now,
          fingerprint,
          askedAt: null,
          asked: null,
          failed: { at: now, problems: {} },
          resets: [],
        }),
      );
    k.fingerprint = fingerprint ?? k.fingerprint;
    return k;
  };

  const askable = (p: Place) => ask !== undefined && !p.own;
  const missing = (p: Place) => p.dir !== null && !existsSync(p.dir);

  /** Asks of the account at PLACE, its answer kept in K: not awaited. */
  const start = (place: Place, k: Kept, now: number, env: Env) => {
    asking = true;
    k.askedAt = now;
    void (ask as Ask)(place.dir, { env: withoutSession(env as NodeJS.ProcessEnv) })
      .then(({ windows, problems, cost, fault }) => {
        if (fault) untold.push(`asking ${place.label} for ${place.account}'s limits: ${fault}`);
        k.asked = nextAsked(k.asked, windows, { account: place.key, now });
        k.failed = { at: now, problems };
        if (cost === null || cost <= 0 || costly) return;
        costly = true;
        untold.push(
          `asking ${place.label} for ${place.account}'s limits cost $${cost}: no account is asked again until the state tender restarts`,
        );
      })
      .catch((e) => {
        untold.push(
          `asking ${place.label} for ${place.account}'s limits failed: ${e instanceof Error ? e.message : e}`,
        );
        const problem = "the asking failed";
        k.failed = { at: now, problems: { five_hour: problem, weekly: problem, "weekly:fable": problem } };
      })
      .finally(() => (asking = false));
  };

  const problemOf = (place: Place, k: Kept, name: LimitName, f: LastFigure | undefined, now: number) => {
    const failed = k.failed.problems[name];
    if (f && holds(f, name, now) && (failed === undefined || f.at >= k.failed.at)) return null;
    if (place.loggedIn === false) return "the account is logged out";
    if (askable(place) && missing(place)) return "the account's folder isn't on this machine";
    if (askable(place) && costly)
      return `${place.label} is no longer asked for it, as an asking cost something`;
    if (failed) return failed;
    if (f) return "not read since its reset";
    return place.own ? `no ${place.label} session has reported it on this machine` : "not read yet";
  };

  return async (o) => {
    const { machine, config, now, env, call, log } = o;
    if (now - gatheredAt < GATHER_MS) return false;
    gatheredAt = now;
    for (const line of untold) log(line);
    untold = [];
    const folders = (config?.repos ?? []).map((r) => usageFolder(r.path));
    // Read once a gathering: there is a file for every session there has been.
    const readings = new Map(folders.map((dir) => [dir, readReadings(dir)]));
    const read = (dir: string) => readings.get(dir) ?? [];
    const figuresNow = () =>
      lastLimits({
        folders,
        read,
        asked: new Map([...kept].flatMap(([key, k]) => (k.asked ? [[key, k.asked]] : []))),
      });
    const lately = [...figuresNow()].filter(([, figures]) =>
      Object.values(figures).some((f) => now - f.at < SEEN_MS),
    );
    const places = placesOf(
      o,
      lately.map(([key]) => key),
    );
    const all = places.map((place) => ({ place, k: keptOf(place, now) }));
    // Read again: what was asked of a login that has changed is gone.
    const figures = figuresNow();
    const stalls = readAccounts({
      folders,
      read,
      accounts: places.filter(askable).map((p) => p.key),
      now,
      staleMs: staleMsOf(env as NodeJS.ProcessEnv),
    });

    const due = all.filter(({ place, k }) => {
      const mine = figures.get(place.key) ?? {};
      k.resets = resetsAfter(k.resets, mine, k.askedAt);
      if (!askable(place) || costly || place.loggedIn === false || missing(place)) return false;
      if (k.askedAt === null || k.resets.some((r) => now >= r + RESET_MS)) return true;
      const limited = (stalls.get(place.key)?.stalledUntil ?? 0) > now || spent(mine, now);
      return now - k.askedAt >= (limited ? LIMITED_MS : ASK_MS);
    });
    // The one that has waited longest first, so none is passed over.
    const [next] = due.sort((a, b) => (a.k.askedAt ?? 0) - (b.k.askedAt ?? 0));
    if (next && !asking) start(next.place, next.k, now, env);

    const accounts = all.map(({ place, k }): AccountLimits => {
      const mine = figures.get(place.key) ?? {};
      const names: LimitName[] = [
        "five_hour",
        "weekly",
        ...(askable(place) ? ["weekly:fable" as const] : []),
      ];
      return {
        provider: place.provider,
        account: place.account,
        login: k.fingerprint,
        loginAt: iso(k.loginAt),
        limits: names.map((name): LimitTold => {
          const f = mine[name];
          const figure = f
            ? {
                percent: f.percent,
                resetsAt: isoOrNull(f.resetsAt),
                changedAt: iso(f.changedAt),
                readAt: iso(f.at),
              }
            : null;
          return { name, minutes: LIMIT_MINUTES[name], problem: problemOf(place, k, name, f, now), figure };
        }),
      };
    });
    const text = JSON.stringify(accounts, (key, v) => (key === "readAt" ? undefined : v));
    if (text === last.text && now - last.at < PUT_MS) return true;
    await call("provider_usage.put", { machine, accounts, now: iso(now) });
    last = { text, at: now };
    return true;
  };
}
