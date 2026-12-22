/**
 * What to do about a lost job where running its command again isn't it: a landing (`risa land` as the
 * command itself, not a word in another's args) resumes (RISA-4407, RISA-4512), and an agent job's
 * command is its own start's, so only its starter can run it again. Null for any other.
 */
export function lostNext(record: { kind?: string; cmd?: string[]; shown?: string[] }) {
  if (record.kind === "agent") return "rerun it";
  const cmd = record.shown ?? record.cmd ?? [];
  return /(^|\/)risa$/.test(cmd[0] ?? "") && cmd[1] === "land" ? "risa land --resume" : null;
}
