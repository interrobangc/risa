// The hub's read views, read (RISA-1912): a project's code logged in as `fleet_read`
// (loops/docs/hub.md, "Reading the hub") makes a reader from its own query function and calls
// one function per view, each resolving to that view's rows as JSON values (the row types in
// hub-read.d.mts). Each function runs one statement with no parameters, `row_to_json` of the
// view's rows in a fixed order (its key columns), so a timestamp arrives as a string and a
// numeric as a number whatever the driver. The query function may resolve to an array of rows
// (postgres.js's `sql.unsafe`) or to `{ rows }` (PGlite's `query`). It imports nothing, so it
// runs from a linked folder with no dependency of its own. console_sends, console_delivery,
// asks_open, asks_ranked, reports_held, console_mail, run_turns, run_logs and sent_files take an optional `{ project }`: only that store's rows, filtered in
// the statement's `where` (for the console's two an index serves it, db/migrations/028); with
// none, every project's (RISA-4375, RISA-5393).

/**
 * TEXT as an SQL string literal whatever standard_conforming_strings is (as literal in
 * loops/store/hub-reader.ts; this file imports nothing): the query function takes no parameters.
 * @param {string} text
 */
const literal = (text) => {
  const s = String(text).replace(/'/g, "''");
  return s.includes("\\") ? `E'${s.replace(/\\/g, "\\\\")}'` : `'${s}'`;
};

/**
 * A reader over QUERY, with one function per `fleet_read` view.
 * @param {import("./hub-read.mjs").HubQuery} query
 * @returns {import("./hub-read.mjs").HubReader}
 */
export function createReader(query) {
  /**
   * The view's rows, ordered by ORDER (its key columns); with PROJECT, only its rows.
   * @param {string} view @param {string} order @param {string | undefined} [project]
   */
  const rows = async (view, order, project) => {
    const where = project == null ? "" : ` where v.project = ${literal(project)}`;
    const got = await query(
      `select row_to_json(v) as row from fleet_read.${view} v${where} order by ${order}`,
    );
    const list = Array.isArray(got) ? got : /** @type {{ rows: readonly any[] }} */ (got).rows;
    return list.map((/** @type {any} */ r) => (typeof r.row === "string" ? JSON.parse(r.row) : r.row));
  };
  return {
    claims: () => rows("claims", "v.project, v.topic"),
    messages: () => rows("messages", "v.id"),
    digests: () => rows("digests", "v.project"),
    machines: () => rows("machines", "v.machine"),
    answers: () => rows("answers", "v.project, v.n"),
    sessions: () => rows("sessions", "v.machine, v.pid"),
    session_records: () => rows("session_records", "v.machine, v.project, v.name"),
    jobs: () => rows("jobs", "v.machine, v.project, v.id"),
    accounts: () => rows("accounts", "v.machine, v.name"),
    console_replies: () => rows("console_replies", "v.seq"),
    console_sends: (filter) => rows("console_sends", "v.seq", filter?.project),
    console_delivery: (filter) => rows("console_delivery", "v.seq", filter?.project),
    asks_needs_user: () => rows("asks_needs_user", "v.project, v.asked_at, v.id"),
    asks_open: (filter) => rows("asks_open", "v.project, v.asked_at, v.id", filter?.project),
    asks_ranked: (filter) => rows("asks_ranked", "v.project, v.machine", filter?.project),
    reports_held: (filter) => rows("reports_held", "v.project, v.machine, v.sent_at, v.id", filter?.project),
    console_activity: () => rows("console_activity", "v.machine, v.key"),
    session_tails: () => rows("session_tails", "v.machine, v.key"),
    session_turns: () => rows("session_turns", "v.seq"),
    session_drafts: () => rows("session_drafts", "v.project, v.session, v.machine"),
    session_list: () => rows("session_list", "v.machine, v.key"),
    console_mail: (filter) => rows("console_mail", "v.queued_at, v.id", filter?.project),
    console_projects: () => rows("console_projects", "v.project"),
    couriers: () => rows("couriers", "v.machine"),
    run_turns: (filter) => rows("run_turns", "v.seq", filter?.project),
    run_logs: (filter) => rows("run_logs", "v.conversation", filter?.project),
    sent_files: (filter) => rows("sent_files", "v.at, v.entry, v.n", filter?.project),
    provider_usage: () => rows("provider_usage", "v.machine, v.provider, v.account, v.name"),
    provider_usage_history: () => rows("provider_usage_history", "v.seq"),
    away_mode: () => rows("away_mode", "v.at"),
    phone_notices: () => rows("phone_notices", "v.created_at, v.id"),
  };
}
