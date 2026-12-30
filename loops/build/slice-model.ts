// The model a slice runs on (RISA-5043): the rerun's once that is recorded, else its plan's.
import { existsSync, readFileSync } from "node:fs";
import { configPath, loadConfig } from "../config/config.ts";
import { planFileIn, planText, sliceFields } from "../planning/door.ts";
import { describe } from "../roles/door.ts";
import { redoModel } from "./redo-log.ts";
import { checkedOutAt, Failure } from "./slice-git.ts";

/** The model a slice runs on with no plan to name one. */
const sliceModel = () => describe("slice", { when: "open" }).model.claude ?? "";

/** The slice's model from DIR's plan: opus with no plan; a bad Model fails. */
function planModel(worktree: string, topic: string, n: string) {
  return planFileModel(planFileIn(worktree, topic, "plan"), n);
}

/** Slice N's model from the plan file PLAN: opus with no file; a bad Model fails. */
export const planFileModel = (plan: string, n: string) =>
  existsSync(plan) ? planTextModel(readFileSync(plan, "utf8"), n) : sliceModel();

/** Slice N's model from the plan's text; a bad Model fails. */
function planTextModel(text: string, n: string) {
  let fields: ReturnType<typeof sliceFields>;
  try {
    fields = sliceFields(text, n);
  } catch (e) {
    throw new Failure(`the plan's Model field: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (fields.errors.length) throw new Failure(`the plan's Model field: slice ${n}: ${fields.errors.at(-1)}`);
  return fields.model;
}

/**
 * The slice's model: opus once its rerun is recorded (redo-log.ts redoModel), else the
 * worktree's plan's (opus with no plan; a bad Model fails).
 */
export function modelOf(main: string, worktree: string, topic: string, n: string) {
  return redoModel(main, topic, n) ?? planModel(worktree, topic, n);
}

/** The slice's model where its plan's section can't be read: its rerun's, else that of a slice with no plan. */
export const modelUnread = (main: string, topic: string, n: string) =>
  redoModel(main, topic, n) ?? sliceModel();

/**
 * Slice N's plan model as PRD holds it: the slice worktree's plan, else PRD's checkout's,
 * else the plan's home's, a repo topic's on the branch itself (the main checkout, on the trunk, has none).
 */
export function prdPlanModel(w: { main: string; worktree: string }, prd: string, topic: string, n: string) {
  const dir = existsSync(w.worktree) ? w.worktree : checkedOutAt(w.main, prd);
  if (dir) return planModel(dir, topic, n);
  let text: string | null = null;
  try {
    const { config } = loadConfig({ path: configPath(process.env, w.main) });
    text = planText(config, w.main, topic, "plan", { ref: prd });
  } catch (e) {
    console.error(`slice-session: ${topic}'s plan can't be read: ${e instanceof Error ? e.message : e}`);
  }
  return text === null ? sliceModel() : planTextModel(text, n);
}
