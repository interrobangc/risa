// hand-over-send.ts <main> <session>: hand-over.ts's child: sends the coordinator SESSION's
// request, the text on stdin. Exits 0 once it is sent or queued, else 1 with why.
import { readFileSync } from "node:fs";
import { sendResultHere } from "../commands/message-send.ts";
import { loadConfig, storeNameOf, toolCmd } from "../config/config.ts";

const [main = "", session = ""] = process.argv.slice(2);
try {
  const { line } = await sendResultHere({
    main,
    project: storeNameOf(loadConfig().config),
    text: readFileSync(0, "utf8"),
    session,
    to: "coordinator",
  });
  console.log(line);
} catch (e) {
  console.error(`${toolCmd.prd}: ${(e instanceof Error ? e.message : String(e)).replace(/\n/g, "; ")}`);
  process.exitCode = 1;
}
