// A door (mjs-to-ts): `pnpm test:tooling` runs this path, in CT from node_modules, where Node
// strips no types; it loads Risa's ts hook there, then loops/tooling-tests.ts.
import { isMain } from "./shared/is-main.mjs";

if (import.meta.url.includes("/node_modules/")) await import("./commands/ts-hook.mjs");
const m = await import("./tooling-tests.ts");

if (isMain(import.meta.url)) m.main(process.argv.slice(2));
