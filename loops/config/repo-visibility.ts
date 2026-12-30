// Whether a repo is private, as gh says: asked before anything private is written to one.
import { gh } from "./host.ts";

/**
 * What gh is asked about: an SSH URL as its https form, an https one without its
 * .git, else the URL as given.
 */
export const ghTarget = (url: string) => {
  const ssh = /^(?:ssh:\/\/)?[^@/]+@([^:/]+)[:/](.+?)(?:\.git)?\/?$/.exec(url);
  if (ssh) return `https://${ssh[1]}/${ssh[2]}`;
  return /^https?:\/\//.test(url) ? url.replace(/\.git\/?$/, "") : url;
};

/** Why REPO can't be WHAT ("an inbox store"), which must be private, or null when gh says it is. */
export function notPrivate(repo: string, what: string): string | null {
  const view = gh(["repo", "view", ghTarget(repo), "--json", "visibility"]);
  if (!view.ok) return `gh can't find ${repo} (or isn't signed in); nothing was written`;
  let visibility = "";
  try {
    visibility = String(JSON.parse(view.out).visibility ?? "");
  } catch {
    // fallback: an answer gh never gives: not private, as the line returned says
  }
  return visibility.toUpperCase() === "PRIVATE"
    ? null
    : `${repo} is ${visibility.toLowerCase() || "not known to be private"}: ${what} must be a private repo; nothing was written`;
}
