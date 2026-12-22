// Jobs' commands as a process of their own (command.ts), and the runner's (`supervise <id>`, runner.ts),
// which the tick and `runnerCmdOf` know by this file's name. Nothing imports it.
import { jobCommand, runToExit } from "./command.ts";
import { supervise } from "./runner.ts";

const argv = process.argv.slice(2);
if (argv[0] === "supervise" && argv[1]) supervise(argv[1], process.env);
else runToExit(() => jobCommand(argv));
