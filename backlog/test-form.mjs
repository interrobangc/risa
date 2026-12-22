// The form of the config the tests run on (loops/test-support/config-fixture.mjs), for a test that calls a parser.
import { loadConfig } from "../loops/config/config.ts";
import { formOf } from "./form.ts";

export const FORM = formOf(loadConfig().config);
