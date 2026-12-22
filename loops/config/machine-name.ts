// This machine's name, as every store file and message that names a machine writes it.
import { hostname } from "node:os";

/** RISA_MACHINE_NAME (tests), else the short host name. */
export const machineName = (env: Record<string, string | undefined> = process.env): string =>
  env.RISA_MACHINE_NAME || hostname().split(".")[0] || "unknown";
