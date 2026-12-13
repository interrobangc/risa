// The Node entry to lease.sh's machine-wide leases, for the core's Node tools
// (a project's code uses the config's lease command instead, hooks.lease): `takeLease(kind)`
// holds one through a `lease.sh hold` child until `release()`, this process's exit or its
// pid's end. It lives in tooling-run.mjs, which a shell-started module reaches without a
// .ts file (RISA-3674); this keeps the entry's path for its importers.
//
//   import { takeLease } from "<repo>/loops/checks/lease.ts";
//   const lease = await takeLease("browser", { label: "my-tool" });
//   try { … } finally { await lease.release(); }
export { LEASE_SH, takeLease } from "../tooling-run.mjs";
