// Seats on a test's hub (lead-handover): a launch that sits in one, and one replaced in it by another machine's.
import { hubCallHere } from "../store/hub.ts";

type Sitter = { role: string; machine: string; launch: string; project?: string };

/** SITTER takes its seat on the hub at URL; throws when it is refused. Its number. */
export async function sit(url: string, { project = "bakery", ...s }: Sitter): Promise<number> {
  const r = await hubCallHere("seats.take", { project, ...s }, { env: { RISA_HUB_URL: url } });
  if (r.refused) throw new Error(`${s.machine} got no seat: ${JSON.stringify(r.refused)}`);
  return r.seat.number;
}

/** Whoever sits in BY's role is replaced by BY. */
export async function replace(url: string, by: Sitter): Promise<number> {
  const { project = "bakery", role } = by;
  await hubCallHere("seats.retire", { project, role }, { env: { RISA_HUB_URL: url } });
  return sit(url, by);
}
