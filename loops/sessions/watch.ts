// watch [<topic>] [--json] [--wait [--timeout <s>]] [--mark <slice> nudged|replied|restarted|left|asked]
//       [--handoff <slice>]
// The watch over a topic's slices: each one's state and the orchestrator's next action, which build
// decides (build/watch-decision.ts has the states, the actions and their order). This is its front: it
// reads the arguments, hands in what other areas know and prints. It keeps this path until build's
// programs move (RISA-5043).
//
// `--wait` exits 0 with the actions once there is one, 75 at --timeout (14400 s). `--handoff <slice>`
// exits 0 with the hand-off, 1 when there is none. A second `--mark <slice> restarted` exits 1.
import { formatReading, markSlice, nextReading, readHandoffOut, reading } from "../build/door.ts";
import { watchSources as sources } from "../commands/watch-sources.ts";
import { toolCmd } from "../config/config.ts";
import { isMain } from "../shared/is-main.mjs";

function usage(why: string) {
  console.error(`watch: ${why}
usage: ${toolCmd.prd} watch [<topic>] [--json] [--wait [--timeout <s>]]
       ${toolCmd.prd} watch [<topic>] --mark <slice> nudged|replied|restarted|left|asked [--until <ISO|+30m>] [--ask <id>] [--note <text>]
       ${toolCmd.prd} watch [<topic>] --handoff <slice>`);
  process.exit(2);
}

async function main(argv: string[]) {
  const [topic, ...rest] = argv;
  if (!topic || topic.startsWith("-")) usage("name a topic");
  let json = false;
  let wait = false;
  let timeout = 14_400;
  let mark: string[] | null = null;
  let handoff: string | null = null;
  const opt: Record<string, string> = {};
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === "--json") json = true;
    else if (a === "--wait") wait = true;
    else if (a === "--timeout") timeout = Number(rest[++i]);
    else if (a === "--mark") mark = [rest[++i], rest[++i]];
    else if (a === "--handoff") handoff = rest[++i] ?? "";
    else if (["--until", "--ask", "--note"].includes(a)) opt[a.slice(2)] = rest[++i];
    else usage(`unknown argument ${a}`);
  }
  const env = process.env;
  if (!env.RISA_SESSIONS_DIR) usage("RISA_SESSIONS_DIR must be set");

  if (handoff !== null || mark) {
    let said =
      handoff !== null
        ? await readHandoffOut(topic, handoff, env)
        : await markSlice(topic, mark ?? [], opt, env);
    if (said.refused) usage(said.refused);
    for (;;) {
      process.stdout.write(said.out);
      process.stderr.write(said.err);
      if (!said.after) break;
      said = said.after();
    }
    return said.exit;
  }

  const ask = { topic, env, sources };
  const r = wait ? await nextReading({ ...ask, timeout }) : await reading(ask);
  if (!r) {
    console.error(`watch: nothing to act on in ${timeout}s`);
    return 75;
  }
  process.stdout.write(json ? `${JSON.stringify(r, null, 2)}\n` : await formatReading(r));
  return 0;
}

if (isMain(import.meta.url)) main(process.argv.slice(2)).then((code) => process.exit(code));
