// `risa fleet push <project> <ask id> [--sent]` (RISA-5638): a console's claim on a question before it pushes it to
// the phone, and with --sent its mark that a phone took it (attention's asks.claimPush and asks.pushSent, which say
// what each answers). The hub's answer goes out as one line of JSON, exit 0 for a refusal too, its warning on stderr. A hub that can't serve
// is the front's one line, exit 1: nothing is queued, as a late claim is worthless. A console runs it with
// `--no-pin`, from its own installation: a project's older pin has no such verb.
import { defaultHub, thisMachine } from "../store/live-backend.ts";
import { UsageError, options } from "./fleet-args.ts";
import type { Ctx } from "./fleet-args.ts";

export function push({ args, env }: Ctx) {
  const { opts, rest } = options("fleet push", args, { "--sent": "flag" });
  if (rest.length !== 2) throw new UsageError("fleet push needs a project and an ask id");
  const [project, id] = rest;
  const own = env as NodeJS.ProcessEnv;
  const op = opts["--sent"] ? "asks.pushSent" : "asks.claimPush";
  const { warning, ...answer } = defaultHub(own)(op, { project, id, machine: thisMachine(own) });
  if (warning) console.error(`fleet push: ${warning}`);
  console.log(JSON.stringify(answer));
}
