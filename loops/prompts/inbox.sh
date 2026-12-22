# shellcheck shell=bash
# prompts/inbox.sh: prompt.sh inbox, the inbox agent (prd inbox), in its
# own directory outside the repository. Sourced by prompt.sh after shared.sh;
# it exits.
# Self-contained and short: the session opens outside the repository, so
# AGENTS.md and the project's memory never load, and it reads no doc.
# With an inbox store (the config's inbox group) it is the one inbox session for
# every project on this machine (prd.sh inbox opens it once): it lists the store's
# projects (inbox-store-cli.ts projects: the machine config's repos with inbox, then
# the store's other files), routes each idea to one, and writes through the store
# CLI, run by its absolute path in this tool's install: RISA_TOOL_DIR when set
# (prompts/prompt-render.ts runs a copy of loops/ in a throwaway repo with no backlog/,
# and names the install it copied), else the folder above loops/. Never the
# project root. Without one, the trunk inbox's prompt, unchanged.
(($# == 1)) || die "prompt: inbox takes no topic or options"
fill main_prd "$(in_main prd)"
fill report_cmd "$(in_main prd)"
if store_repo=$(config_get inbox.repo 2>/dev/null); then
  section store
  fill store_repo "$store_repo"
  store_cli=${RISA_TOOL_DIR:-${loops_lib_dir%/*}}/backlog/inbox/inbox-store-cli.ts
  fill store_cmd "node $(printf %q "$store_cli")"
  listed=$(node "$store_cli" projects) || die "prompt: inbox couldn't list the inbox store's projects"
  projects=""
  while IFS=$'\t' read -r p name at; do
    [[ -n $p ]] || continue
    # A subshell, so one row's sections don't reach the next.
    projects+=$(
      fill inbox_project "$p"
      [[ -z $name || $name == "$p" ]] || {
        fill other_name "$name"
        switch other-name
      }
      [[ -z $at ]] || {
        fill checkout_path "$at"
        switch checkout
      }
      fragment inbox-project
    )$'\n'
  done <<< "$listed"
  [[ -z $projects ]] || {
    fill projects "${projects%$'\n'}"
    switch listed
  }
else
  fill main_backlog "$(in_main backlog)"
fi
print_prompt inbox
exit 0
