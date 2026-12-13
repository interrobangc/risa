// What dispatch-place.test.mjs and dispatch-start-fail.test.mjs share: ticks run in the test's
// own process, so each needs the dispatcher loaded and leaves the process as it found it.
import { afterEach, beforeAll, beforeEach } from "vitest";
import { main, scripts } from "./dispatch-fixture.mjs";

/** The fixture repo's dispatcher, imported in a beforeAll so no case pays its load (2 s on a busy machine). */
export const loadDispatch = () => import(scripts("dispatch.mjs"));

/** In a describe after useDispatchRepo(): each case runs in the main checkout; cwd and environment restored after it. */
export function useTickProcess(): void {
  let saved: NodeJS.ProcessEnv;
  let cwd: string;
  beforeAll(loadDispatch);
  beforeEach(() => {
    saved = { ...process.env };
    cwd = process.cwd();
    process.chdir(main);
  });
  afterEach(() => {
    process.chdir(cwd);
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  });
}
