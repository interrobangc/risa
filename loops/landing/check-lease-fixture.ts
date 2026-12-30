// A check lease as queueing's listLeases answers one, for the tests that hand machineBusy its holders.
import type { Lease } from "../queueing/door.ts";

export const checkLease = (over: Partial<Lease> = {}): Lease => ({
  role: "holder",
  kind: "check",
  slot: 1,
  path: "/l/check/1",
  old: false,
  recorded: true,
  worktree: "fixture-3",
  project: null,
  label: "pnpm check",
  pid: 4242,
  started: 1,
  expect: null,
  group: null,
  from: null,
  order: null,
  priority: false,
  taking: false,
  loadRun: false,
  near: null,
  alive: true,
  ...over,
});
