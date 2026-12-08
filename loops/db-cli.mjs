// The old path of `risa db` (store/db-cli.ts), kept while its callers move over
// (ddd-store-context-4-2-2): every name re-exported, and `node loops/db-cli.mjs …` still
// runs it. Slice 6 deletes this file.
import { isMain } from "./is-main.mjs";
import { dbMain } from "./store/db-cli.ts";

export * from "./store/db-cli.ts";

if (isMain(import.meta.url)) process.exitCode = await dbMain(process.argv.slice(2));
