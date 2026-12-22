/**
 * An unknown option's refusal in a `risa job` command: `--timeout` names `job run` and `job wait`,
 * the subcommands that take it (RISA-1466); any other gives USAGE.
 */
export function unknownOption(option: string, usage: string) {
  if (option === "--timeout")
    return `unknown option --timeout: --timeout belongs to job run and job wait <id>`;
  return `unknown option ${option}; ${usage}`;
}
