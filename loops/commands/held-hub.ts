// One hub connection for a command (store/hub-worker.ts's heldHub), on the machine's hub URL: a command
// that calls the hub more than once starts one thread, not a Node a call. Loaded at the first call.

/** RUN's answer, given the hub call on the kept connection, which closes as RUN ends. */
export async function onHeldHub<T>(
  run: (hub: (op: string, args?: any) => any) => T | Promise<T>,
): Promise<T> {
  // The held hub reads process.env alone: the machine config's hub.url comes by hubEnv (RISA-4662).
  const { hubEnv } = await import("../store/live-backend.ts");
  const held = (await import("../store/hub-worker.ts")).heldHub();
  try {
    let env: NodeJS.ProcessEnv | undefined;
    return await run((op, args) => held.call(op, args, { env: (env ??= hubEnv()) }));
  } finally {
    held.drop();
  }
}
