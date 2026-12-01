// `risa db state` (state-tender): the fleet's machines, sessions and accounts from the hub's
// facts (facts.list rows, loops/state-facts.mjs), and what is wrong with them. Pure.
//
// - stateView(rows, now): { machines, logins, problems }.
//   - machines, by name: { name, tender, sessions, accounts }; `tender` is the tender fact
//     with its `seenAt` and `ageSec` (NOW less seenAt), null when the machine has facts but
//     no tender row; `sessions` and `accounts` are the facts, by key.
//   - logins: one per fingerprint seen on more than one machine or under more than one
//     account name: { fingerprint, holders: [{ machine, name }], fiveHour, sevenDay }, each
//     window the fullest among the holders' readings (the latest reset, then the highest
//     percent), null when none has one.
//   - problems: { kind, ... } with a `text` line each: `two-logins` (one account name with
//     two fingerprints: name, fingerprints, machines), `shared-login` (one fingerprint under
//     two names: fingerprint, names, machines), `logged-out` (an account fact with loggedIn
//     false: machine, name).
// - renderState(view): the text: a block per machine, then the logins, then a line per
//   problem or `no problems`; with no machines at all, that no tender is publishing.

/** @typedef {{ percent: number | null, resetsAt: string | null } | null} Window */
/**
 * @typedef {{ machine: string, kind: string, key: string, fact: any, seenAt: string,
 *   expiresAt?: string }} FactRow
 */

const ms = (/** @type {any} */ t) =>
  typeof t === "number" ? t : t instanceof Date ? t.getTime() : Date.parse(t);
const uniq = (/** @type {string[]} */ xs) => [...new Set(xs)].sort();

/**
 * The fuller of two windows: the later reset, then the higher percent; a null loses.
 * @param {Window} a @param {Window} b @returns {Window}
 */
function fuller(a, b) {
  if (!a) return b ?? null;
  if (!b) return a;
  const ra = a.resetsAt ? Date.parse(a.resetsAt) : -Infinity;
  const rb = b.resetsAt ? Date.parse(b.resetsAt) : -Infinity;
  if (ra !== rb) return rb > ra ? b : a;
  return (b.percent ?? -Infinity) > (a.percent ?? -Infinity) ? b : a;
}

/**
 * The view of ROWS at NOW (ms, a Date or an ISO time).
 * @param {FactRow[]} rows @param {number | string | Date} now
 */
export function stateView(rows, now) {
  const at = ms(now);
  /** @type {Map<string, { name: string, tender: any, sessions: any[], accounts: any[] }>} */
  const byName = new Map();
  for (const r of rows) {
    let m = byName.get(r.machine);
    if (!m) byName.set(r.machine, (m = { name: r.machine, tender: null, sessions: [], accounts: [] }));
    if (r.kind === "tender")
      m.tender = {
        ...r.fact,
        seenAt: r.seenAt,
        ageSec: Math.max(0, Math.round((at - Date.parse(r.seenAt)) / 1000)),
      };
    else if (r.kind === "session") m.sessions.push({ ...r.fact, key: r.key });
    else if (r.kind === "account") m.accounts.push({ ...r.fact, key: r.key });
  }
  const byKey = (/** @type {any} */ a, /** @type {any} */ b) =>
    a.key.localeCompare(b.key, undefined, { numeric: true });
  const machines = [...byName.values()]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((m) => ({
      ...m,
      sessions: m.sessions.sort(byKey).map(({ key: _, ...f }) => f),
      accounts: m.accounts.sort(byKey).map(({ key, ...f }) => ({ ...f, name: f.name ?? key })),
    }));

  const held = machines.flatMap((m) => m.accounts.map((a) => ({ machine: m.name, account: a })));
  /** @type {Map<string, typeof held>} */
  const byPrint = new Map();
  /** @type {Map<string, typeof held>} */
  const byAccount = new Map();
  for (const h of held) {
    const fp = h.account.fingerprint;
    if (fp) byPrint.set(fp, [...(byPrint.get(fp) ?? []), h]);
    byAccount.set(h.account.name, [...(byAccount.get(h.account.name) ?? []), h]);
  }

  const logins = [];
  /** @type {any[]} */
  const problems = [];
  for (const [fingerprint, hs] of [...byPrint].sort(([a], [b]) => a.localeCompare(b))) {
    const machinesOf = uniq(hs.map((h) => h.machine));
    const names = uniq(hs.map((h) => h.account.name));
    if (machinesOf.length > 1 || names.length > 1)
      logins.push({
        fingerprint,
        holders: hs.map((h) => ({ machine: h.machine, name: h.account.name })),
        fiveHour: hs.reduce((w, h) => fuller(w, h.account.fiveHour ?? null), /** @type {Window} */ (null)),
        sevenDay: hs.reduce((w, h) => fuller(w, h.account.sevenDay ?? null), /** @type {Window} */ (null)),
      });
    if (names.length > 1)
      problems.push({
        kind: "shared-login",
        fingerprint,
        names,
        machines: machinesOf,
        text: `shared-login: login ${fingerprint} is under ${names.length} names: ${names.join(", ")} (on ${machinesOf.join(", ")})`,
      });
  }
  for (const [name, hs] of [...byAccount].sort(([a], [b]) => a.localeCompare(b))) {
    const fingerprints = uniq(hs.flatMap((h) => (h.account.fingerprint ? [h.account.fingerprint] : [])));
    if (fingerprints.length < 2) continue;
    const where = fingerprints.map(
      (fp) =>
        `${fp} on ${uniq(hs.filter((h) => h.account.fingerprint === fp).map((h) => h.machine)).join(", ")}`,
    );
    problems.push({
      kind: "two-logins",
      name,
      fingerprints,
      machines: uniq(hs.map((h) => h.machine)),
      text: `two-logins: account ${name} holds ${fingerprints.length} logins: ${where.join("; ")}`,
    });
  }
  for (const h of held)
    if (h.account.loggedIn === false)
      problems.push({
        kind: "logged-out",
        machine: h.machine,
        name: h.account.name,
        text: `logged-out: account ${h.account.name} on ${h.machine} is logged out`,
      });
  return { machines, logins, problems };
}

const pct = (/** @type {Window} */ w) =>
  w ? `${w.percent ?? "?"}%${w.resetsAt ? ` (resets ${w.resetsAt})` : ""}` : "unknown";
const ageOf = (/** @type {number} */ s) =>
  s < 120 ? `${s} s` : s < 7200 ? `${Math.round(s / 60)} min` : `${Math.round(s / 3600)} h`;

/** One session's line. */
function sessionLine(/** @type {any} */ s) {
  const what = s.risa
    ? [s.project, s.name, s.kind && `(${s.kind}${s.topic ? ` ${s.topic}` : ""})`].filter(Boolean).join(" ")
    : "not Risa's";
  const state = `${s.state ?? "unknown"}${s.since ? ` since ${s.since}` : ""}`;
  return `    ${s.pid ?? "?"}  ${state}  ${s.account ?? "no account"}  ${what}${s.dir ? `  ${s.dir}` : ""}`;
}

/** One account's line. */
function accountLine(/** @type {any} */ a) {
  const login =
    a.loggedIn === false ? "logged out" : a.loggedIn ? `login ${a.fingerprint ?? "?"}` : "login unknown";
  return [
    `    ${a.name}`,
    login,
    `plan ${a.plan ?? "unknown"}`,
    `5h ${pct(a.fiveHour)}`,
    `7d ${pct(a.sevenDay)}`,
    `headroom ${a.headroom ?? "unknown"}`,
    ...(a.stalledUntil ? [`stalled until ${a.stalledUntil}`] : []),
    `sessions ${a.sessions ?? 0}`,
  ].join("  ");
}

/**
 * The view as text, one string of lines.
 * @param {ReturnType<typeof stateView>} view
 */
export function renderState(view) {
  if (!view.machines.length) return "no tender is publishing: the hub holds no facts";
  const lines = [];
  for (const m of view.machines) {
    const t = m.tender;
    lines.push(
      `${m.name}: ${t ? `tender ${t.release ?? "unknown release"}, facts ${ageOf(t.ageSec)} old` : "tender missing"}`,
    );
    lines.push(`  sessions: ${m.sessions.length || "none"}`);
    for (const s of m.sessions) lines.push(sessionLine(s));
    lines.push(`  accounts: ${m.accounts.length || "none"}`);
    for (const a of m.accounts) lines.push(accountLine(a));
  }
  lines.push(`logins on more than one machine or name: ${view.logins.length || "none"}`);
  for (const l of view.logins)
    lines.push(
      `  ${l.fingerprint}  ${l.holders.map((h) => `${h.name} on ${h.machine}`).join(", ")}  5h ${pct(l.fiveHour)}  7d ${pct(l.sevenDay)}`,
    );
  if (!view.problems.length) lines.push("no problems");
  else for (const p of view.problems) lines.push(p.text);
  return lines.join("\n");
}
