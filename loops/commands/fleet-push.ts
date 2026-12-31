// `risa fleet push` (RISA-5638), for a console that pushes to the phone:
//   <project> <ask id> [--sent]           its claim on a question before it pushes it, and with --sent its mark that a
//                                         phone took it (attention's asks.claimPush and asks.pushSent)
//   --notice <id> [--sent | --failed <why>]  the same for a phone notice (phone.claim, phone.sent, phone.failed)
//   --devices                             the devices signed up for pushes, the whole list each time as JSON on stdin,
//                                         kept as they come (the hub's `phone-devices` record)
// Attention's operations say what each answers. The hub's answer goes out as one line of JSON, exit 0 for a refusal
// too, its warning on stderr. A hub that can't serve is the front's one line, exit 1: nothing is queued, as a late
// claim is worthless. Wrong words or a list that doesn't read: exit 2, the usage on stderr. A console runs it with
// `--no-pin`, from its own installation: a project's older pin has no such verb.
import { readFileSync } from "node:fs";
import { PHONE_DEVICES } from "../attention/door.ts";
import { putHubRecord } from "../store/hub-kinds.ts";
import { defaultHub, thisMachine } from "../store/live-backend.ts";
import { UsageError, options } from "./fleet-args.ts";
import type { Ctx } from "./fleet-args.ts";

const say = (answer: unknown) => console.log(JSON.stringify(answer));

/** The devices on stdin, or a UsageError. */
function devicesIn(text: string): unknown[] {
  let given: any;
  try {
    given = JSON.parse(text);
  } catch {
    // fallback: refused just below. The parser's words may quote a device's keys, so they aren't printed.
  }
  if (!Array.isArray(given?.devices))
    throw new UsageError('fleet push --devices takes {"devices":[…]} as JSON on stdin');
  return given.devices;
}

export function push({ args, env }: Ctx) {
  const { opts, rest } = options("fleet push", args, {
    "--sent": "flag",
    "--devices": "flag",
    "--notice": "value",
    "--failed": "value",
  });
  const own = env as NodeJS.ProcessEnv;
  const machine = thisMachine(own);
  const { "--sent": sent, "--failed": why, "--notice": notice } = opts;
  if (opts["--devices"]) {
    if (rest.length || Object.keys(opts).length > 1)
      throw new UsageError("fleet push --devices stands alone");
    const devices = devicesIn(readFileSync(0, "utf8"));
    putHubRecord({ ...PHONE_DEVICES, record: { devices }, env: own });
    return say({ stored: devices.length });
  }
  if (sent && why !== undefined) throw new UsageError("fleet push takes --sent or --failed, not both");
  if (notice !== undefined) {
    if (rest.length || !notice) throw new UsageError("fleet push --notice takes one id");
    if (why !== undefined && !why.trim()) throw new UsageError("fleet push --failed needs a reason");
    const op = sent ? "phone.sent" : why === undefined ? "phone.claim" : "phone.failed";
    return say(defaultHub(own)(op, { id: notice, machine, why }));
  }
  if (why !== undefined) throw new UsageError("fleet push --failed needs --notice");
  if (rest.length !== 2) throw new UsageError("fleet push needs a project and an ask id");
  const [project, id] = rest;
  const op = sent ? "asks.pushSent" : "asks.claimPush";
  const { warning, ...answer } = defaultHub(own)(op, { project, id, machine });
  if (warning) console.error(`fleet push: ${warning}`);
  say(answer);
}
