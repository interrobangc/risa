/** A word as the shell reads it back: bare when plain, else single-quoted. */
export const shellWord = (w: string) =>
  /^[A-Za-z0-9_@%+=:,./-]+$/.test(w) ? w : `'${w.replace(/'/g, `'\\''`)}'`;

/** The words saying to run a lost job's command again, as it was typed. */
export function rerunWords(record: { cmd?: string[]; shown?: string[] }) {
  const words = (record.shown ?? record.cmd ?? []).map(shellWord).join(" ");
  return words ? `rerun it (risa job run -- ${words})` : "rerun it";
}
