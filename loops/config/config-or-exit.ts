// The project config checked as a program starts: a module that can do nothing without one imports
// this first (`import "../config/config-or-exit.ts";`), and every program that loads that module
// then stops on a broken config with one line named for the command, and exit 2. A module that
// must run without a config (`risa db migrate --db`) never imports it, nor one that does.
import { commandName, loadConfigOrExit } from "./config.ts";

loadConfigOrExit(commandName("backlog"));
