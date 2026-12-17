// The hub's read views, read (RISA-1912): a project's code logged in as `fleet_read`
// (loops/docs/hub.md, "Reading the hub") makes a reader from its own query function and calls
// one function per view, each resolving to that view's rows as JSON values (the row types in
// hub-read.d.mts). Each function runs one statement with no parameters, `row_to_json` of the
// view's rows in a fixed order (its key columns), so a timestamp arrives as a string and a
// numeric as a number whatever the driver. The query function may resolve to an array of rows
// (postgres.js's `sql.unsafe`) or to `{ rows }` (PGlite's `query`). It imports nothing, so it
// runs from a linked folder with no dependency of its own.

/**
 * A reader over QUERY, with one function per `fleet_read` view.
 * @param {import("./hub-read.mjs").HubQuery} query
 * @returns {import("./hub-read.mjs").HubReader}
 */
export function createReader(query) {
  /** The view's rows, ordered by ORDER (its key columns). @param {string} view @param {string} order */
  const rows = async (view, order) => {
    const got = await query(`select row_to_json(v) as row from fleet_read.${view} v order by ${order}`);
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
    console_sends: () => rows("console_sends", "v.seq"),
    console_delivery: () => rows("console_delivery", "v.seq"),
    asks_needs_user: () => rows("asks_needs_user", "v.project, v.asked_at, v.id"),
    console_activity: () => rows("console_activity", "v.machine, v.key"),
    session_tails: () => rows("session_tails", "v.machine, v.key"),
    session_turns: () => rows("session_turns", "v.seq"),
    session_drafts: () => rows("session_drafts", "v.project, v.session, v.machine"),
    session_list: () => rows("session_list", "v.machine, v.key"),
  };
}
