// The courier's service unit (realtime-chat-courier-1): one a machine (machine-unit.ts), which runs
// `<this release's bin/risa> courier run`. The watchdog makes sure of it. `risa courier off` removes it until `on`.
import { HUB_VAR, hubUrlOf } from "../config/machine.ts";
import { machineUnit } from "./machine-unit.ts";
import type { UnitAsk, UnitEnsured, UnitState, UnitText } from "./machine-unit.ts";

export const COURIER_LABEL = "com.risa.courier";
const unit = machineUnit({
  label: COURIER_LABEL,
  command: ["courier", "run"],
  description: "phone chat's courier",
  what: "the courier's unit",
  releaseVar: "RISA_COURIER_RELEASE",
  lock: "courier-unit.lock",
  offMark: "courier.off",
  log: "courier.log",
  // More than a take's own limit.
  stopSecs: 30,
});

export type CourierUnit = UnitText;
export type CourierState = UnitState;
export type CourierEnsured = UnitEnsured<"no-hub">;

export const render = unit.render;
/** Whether the user turned the courier off here. */
export const courierOff = unit.isOff;
export const courierState = unit.state;

/** Makes sure this machine's courier runs, where it has a hub: machine-unit.ts's `ensure`. */
export function ensureCourier({ env = process.env, ...ask }: UnitAsk): CourierEnsured {
  if (env.RISA_COURIER === "off") return { did: "off" };
  return unit.ensure(
    { env, ...ask },
    {
      // The hub as the unit will find it: the machine config's, as it runs with none of this shell's variables. Set
      // empty, the variable says there is none.
      refuse: (config) => (env[HUB_VAR] === "" || !hubUrlOf(config, {}) ? "no-hub" : null),
    },
  );
}

/** Stops the courier, removes its unit and keeps it away until turnCourierOn. */
export const turnCourierOff = unit.off;

/** Drops the mark and starts the courier. */
export function turnCourierOn(env: NodeJS.ProcessEnv = process.env): CourierEnsured {
  unit.on(env);
  return ensureCourier({ env });
}
