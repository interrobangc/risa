// A door (mjs-to-ts): Claude's status line and stop hook run this path with plain node
// (context-settings.json); under node_modules it loads Risa's ts hook. It starts the front,
// loops/commands/usage-front.ts, and exports nothing.
import { isMain } from "../shared/is-main.mjs";

if (import.meta.url.includes("/node_modules/")) await import("../commands/ts-hook.mjs");
if (isMain(import.meta.url)) (await import("../commands/usage-front.ts")).main(process.argv.slice(2));
