# shellcheck shell=bash
# prompts/recover.sh: prompt.sh recover, the recovery agent in the main
# checkout (prd recover opens it). Its words are recover.md. Sourced by prompt.sh
# after shared.sh; it exits.
fill bye_checks "$(role_doc recovery)"
section bye
print_prompt recover
exit 0
