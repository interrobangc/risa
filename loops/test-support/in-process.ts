// A command's work done in the test's own process, as the command run by itself would do it: most of a
// short command's time is Node starting (RISA-5657). What only the process has, a kill, how the command
// itself ends a refusal, stays with a case that runs the command.
// - actAs: this process takes a command's environment and folder until leave() gives its own back;
//   what is printed meanwhile is in `out`.
// - inProcess: CALL run so, with process.exit and a refusal ending it: its result, as spawnSync's.
import { format } from "node:util";

type Env = Record<string, string | undefined>;
export type Printed = { stdout: string; stderr: string };

/** This process's environment is ENV alone; one that is undefined is left out, as a process started with it has none. */
const become = (env: Env) => {
  for (const k of Object.keys(process.env)) if (env[k] === undefined) delete process.env[k];
  for (const [k, v] of Object.entries(env)) if (v !== undefined && process.env[k] !== v) process.env[k] = v;
};

/** This process under ENV alone, in CWD (its own when unset), its printing kept in `out` until leave(). */
export function actAs({ env, cwd }: { env: Env; cwd?: string }): { out: Printed; leave: () => void } {
  const out: Printed = { stdout: "", stderr: "" };
  const was = { env: { ...process.env }, cwd: process.cwd(), log: console.log, error: console.error };
  const writes = { stdout: process.stdout.write, stderr: process.stderr.write };
  const leave = () => {
    Object.assign(console, { log: was.log, error: was.error });
    for (const to of ["stdout", "stderr"] as const) process[to].write = writes[to];
    process.chdir(was.cwd);
    become(was.env);
  };
  try {
    become(env);
    if (cwd !== undefined) process.chdir(cwd);
  } catch (e) {
    leave();
    throw e;
  }
  console.log = (...words) => void (out.stdout += `${format(...words)}\n`);
  console.error = (...words) => void (out.stderr += `${format(...words)}\n`);
  for (const to of ["stdout", "stderr"] as const)
    process[to].write = (text: string | Uint8Array, ...rest: unknown[]) => {
      out[to] += typeof text === "string" ? text : Buffer.from(text).toString("utf8");
      const done = rest.at(-1);
      if (typeof done === "function") done();
      return true;
    };
  return { out, leave };
}

/**
 * CALL in this process as actAs puts it: what it printed and its status, a number it returns or the one
 * process.exit was given, else 0. An error REFUSED knows ends it as the commands end one: its message on
 * stderr, status 1. Any other is thrown.
 */
export async function inProcess(
  call: () => unknown,
  { env, cwd, refused = () => false }: { env: Env; cwd?: string; refused?: (e: unknown) => boolean },
): Promise<Printed & { status: number }> {
  const exit = process.exit;
  const ended = new Error("process.exit");
  let status = 0;
  const { out, leave } = actAs({ env, cwd });
  process.exit = (code?: number | string | null): never => {
    status = Number(code ?? 0);
    throw ended;
  };
  try {
    const said = await call();
    if (typeof said === "number") status = said;
  } catch (e) {
    if (e !== ended) {
      if (!refused(e)) throw e;
      status = 1;
      out.stderr += `${(e as Error).message}\n`;
    }
  } finally {
    process.exit = exit;
    leave();
  }
  return { status, ...out };
}
