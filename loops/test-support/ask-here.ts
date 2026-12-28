// The asks' own work in a test's process (in-process.ts), ended as ask-front.ts ends it.
import { AskError } from "../attention/door.ts";
import { SkepticError } from "../review/door.ts";
import { inProcess } from "./in-process.ts";

/** CALL, a command of the asks queue, under ENV in CWD: a refusal of the queue's or the skeptic's ends it with status 1. */
export const askHere = (
  call: () => unknown,
  { env, cwd }: { env: Record<string, string | undefined>; cwd: string },
) => inProcess(call, { env, cwd, refused: (e) => e instanceof AskError || e instanceof SkepticError });
