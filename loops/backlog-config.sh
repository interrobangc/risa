#!/usr/bin/env bash
# The backlog's config for the shell callers (lib.sh's backlog_run, land.sh, new.sh), so a
# loop script's backlog call reads the file `risa backlog` would: the launch chooses it
# by the same rule in its own process (commands/backlog-config.ts, RISA-4555).
# Source it after shared/lib.sh, whose functions it calls; don't run it. Both settings it
# needs come from there, so a call starts no Node while the machine config is unchanged
# (RISA-5671): machine_repo_to (cached; Node on a miss) and config_in (looked at each time).
#
# backlog_config ROOT → exports RISA_CONFIG as the main checkout's config (.risa/config.json
# or risa.json), never a worktree's (the backlog is the main
# checkout's), when the machine config lists the repo the current directory is in,
# and RISA_CONFIG is unset or the found mark
# (RISA_CONFIG_FOUND, lib.sh's find_repo); any other RISA_CONFIG is a pin and stays.
# ROOT is the tool's folder (config.ts is under its loops/). Unlisted, or no
# machine config: RISA_CONFIG is left as it is. Returns 2 on a machine config that
# doesn't load (machine.ts prints why), or a main checkout with no config or both
# forms (config.ts where names them).
backlog_config() {
  local main_at rc=0
  if [[ -z ${RISA_CONFIG:-} || ${RISA_CONFIG} == "${RISA_CONFIG_FOUND:-}" ]] && [[ -n $machine_file && -f $machine_file ]]; then
    machine_repo_to "$PWD" || rc=$?
    case $rc in
      0)
        main_at=${machine_repo_out%%$'\n'*}
        if ! config_in "$main_at"; then
          node "$1/loops/config/config.ts" where "$main_at" > /dev/null || true
          return 2
        fi
        if [[ -z $config_in_file ]]; then
          echo "risa: no project config in $main_at" >&2
          return 2
        fi
        # Unmarked: the main checkout's config is chosen, not found from the current
        # directory, so config.ts's ownConfigElsewhere (RISA-1356) never trades it
        # for a worktree's own.
        export RISA_CONFIG=$config_in_file
        unset RISA_CONFIG_FOUND
        ;;
      1) ;;
      "$ts_node_old")
        old_node_line
        return 2
        ;;
      *) return 2 ;;
    esac
  fi
}
