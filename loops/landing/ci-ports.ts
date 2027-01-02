// What the CI client is handed where a notice may be raised or a verdict recorded (testing's
// realIo, ci/ci-io.mjs): the notice board, the writer of a run-log event, and whether the caller was replaced. A caller that only
// reads runs hands in neither.
import { createNotice, listNotices, withdrawNotice, noticesDirOf } from "../attention/door.ts";
import { seatLost } from "../fleet/door.ts";
import { type CiIo, ciFiling } from "../testing/door.ts";
import { appendEvent, runLogPath } from "./run-log.ts";

/** A CI notice lives a day. */
const NOTICE_MINUTES = 24 * 60;

/**
 * The ports, the first two given the main checkout: `board`, its notices (RISA_NOTICES_DIR's when set),
 * a posted one from the session `ci`; `record`, one event in its run log, whether it was written; `seatLost`, why the
 * caller was replaced in its seat (fleet's), or null.
 */
export const ciPorts = () => ({
  board: (main: string) => {
    const dir = noticesDirOf(main);
    return {
      list: () => listNotices(dir),
      post: (text: string) => void createNotice(dir, { text, session: "ci", minutes: NOTICE_MINUTES }),
      withdraw: (id: string) => void withdrawNotice(dir, id),
    };
  },
  record: (main: string, kind: string, fields: Record<string, unknown>) =>
    appendEvent(runLogPath(process.env, main), kind, fields),
  seatLost: () => seatLost()?.why ?? null,
});

/**
 * The sweep `risa status` hands the CI client's status lines: it withdraws the brake notices a trunk
 * verdict cleared, by IO's board and the backlog's calls, and says whether it could read both.
 */
export async function trunkSweep(io: CiIo): Promise<(verdict: unknown) => boolean> {
  const { sweepFixedNotices } = await import("../../ci/brake-notice.mjs");
  const { backlogCalls } = await ciFiling();
  const joined = { ...io, ...backlogCalls() };
  return (verdict) => sweepFixedNotices(joined, verdict).swept;
}
