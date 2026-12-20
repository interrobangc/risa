// hand-over-send.ts <main>: hand-over.ts's child, run while a coordinator is live, its request
// (hand-over.ts Request, JSON) on stdin. Exits NOT_HANDED when the caller isn't a backlog
// session, 0 once the request is sent or queued, 1 with why when it wasn't.
import { readFileSync } from "node:fs";
import { callerSession, sendResultHere } from "../asks/message.ts";
import { loadConfig, storeNameOf, toolCmd } from "../config/config.ts";
import { NOT_HANDED } from "./hand-over.ts";
import type { Request } from "./hand-over.ts";
import { readRecord } from "./sessions.ts";

async function send(main: string, request: Request): Promise<number> {
  const env = process.env;
  const session = callerSession(main, env);
  const record = session ? readRecord(String(env.RISA_SESSIONS_DIR), session) : null;
  if (record?.kind !== "backlog" || record.role === "task") return NOT_HANDED;
  if (request.refusal) {
    console.error(`${toolCmd.prd}: ${request.refusal}`);
    return 1;
  }
  const { line } = await sendResultHere({
    main,
    project: storeNameOf(loadConfig().config),
    text: request.text,
    session,
    to: "coordinator",
  });
  console.log(
    `Handed to the live coordinator: ${request.what}. Nothing was done here; it does it and answers you.\n${line}`,
  );
  return 0;
}

try {
  process.exitCode = await send(String(process.argv[2]), JSON.parse(readFileSync(0, "utf8")));
} catch (e) {
  console.error(`${toolCmd.prd}: ${(e instanceof Error ? e.message : String(e)).replace(/\n/g, "; ")}`);
  process.exitCode = 1;
}
