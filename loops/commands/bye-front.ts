#!/usr/bin/env node
// `risa bye` (routes.ts): sessions' own sign-off (sessions/bye.ts, whose head is its help), handed what the
// other areas know of the session's work (bye-facts.ts).
import { byeCommand } from "../sessions/door.ts";
import { isMain } from "../shared/is-main.mjs";
import { byeGiven } from "./bye-facts.ts";

if (isMain(import.meta.url)) void byeCommand(process.argv.slice(2), byeGiven);
