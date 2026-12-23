// config/config-or-exit.ts for open-front.ts, which imports this first: the opener's line on a broken
// config keeps the name the opener had, open-session.
import { commandName, loadConfigOrExit } from "../config/config.ts";

const name = commandName("backlog");
loadConfigOrExit(name === "open-front" ? "open-session" : name);
