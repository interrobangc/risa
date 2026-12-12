#!/usr/bin/env node
// An installed release runs `loops/machine.mjs check` in the release it installs
// (loops/landing/install.mjs, and the ship's smoke); the module is loops/config/machine.mjs.
import { main } from "./config/machine.mjs";
import { isMain } from "./shared/is-main.mjs";

if (isMain(import.meta.url)) main(process.argv.slice(2));
