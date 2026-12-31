// The preview server's service unit (preview-server, RISA-6280): one a machine (machine-unit.ts), which runs
// `<this release's bin/risa> preview serve`. The watchdog makes sure of it. `risa preview off` removes it until `on`.
import { tailscaleBin } from "../config/tailnet.ts";
import { machineUnit } from "./machine-unit.ts";
import type { UnitAsk, UnitEnsured } from "./machine-unit.ts";

export const PREVIEW_LABEL = "com.risa.preview";
const unit = machineUnit({
  label: PREVIEW_LABEL,
  command: ["preview", "serve"],
  description: "the previews agents show",
  what: "the preview server's unit",
  releaseVar: "RISA_PREVIEW_RELEASE",
  lock: "preview-unit.lock",
  offMark: "preview.off",
  log: "preview.log",
  stopSecs: 10,
});

export type PreviewEnsured = UnitEnsured<"no-tailscale">;

export const render = unit.render;
export const previewState = unit.state;

/** Makes sure this machine's preview server runs, where it has Tailscale: machine-unit.ts's `ensure`. */
export function ensurePreview({ env = process.env, ...ask }: UnitAsk): PreviewEnsured {
  const tailscale = tailscaleBin(env);
  return unit.ensure(
    { env, ...ask },
    {
      refuse: () => (tailscale ? null : "no-tailscale"),
      // Its own PATH may not have the program's folder.
      vars: tailscale ? { RISA_TAILSCALE: tailscale } : {},
    },
  );
}

/** Stops the preview server, removes its unit and keeps it away until turnPreviewOn. */
export const turnPreviewOff = unit.off;

/** Drops the mark and starts the preview server. */
export function turnPreviewOn(env: NodeJS.ProcessEnv = process.env): PreviewEnsured {
  unit.on(env);
  return ensurePreview({ env });
}
