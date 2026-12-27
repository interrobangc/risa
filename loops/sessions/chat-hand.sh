#!/bin/sh
# The hand (realtime-chat-courier-1): the hook that takes phone chat's messages into a session, in every
# Claude launch's settings (providers' `withHand`).
#
#   sh chat-hand.sh prompt|ask|tool|stop|cut     (stdin: the hook's input)
#
# It runs after every tool call, so it starts no node when there is nothing to do: the launch is bound, no
# question is open and no mail waits (the marker files are chat-run.ts's). A prompt and a Stop always go
# on, as they open and end the turn. A tool call also ends a row of Stops that went on. chat-hand.ts does the
# rest, through the release `risa` links to now (context-link.sh). It never fails the call.
#
# Text that chat-hand.ts prints is out only once context-link.sh has passed it on: its token is in the file
# RISA_CHAT_GIVING names, which gets its other name here, last.
[ -n "${RISA_SESSION_NAME:-}" ] && [ -n "${RISA_SESSIONS_DIR:-}" ] || exit 0
launch=${RISA_SESSION_PID:-${RISA_SESSION_ID:-}}
[ -n "$launch" ] || exit 0
run="${RISA_SESSIONS_DIR%/*}/.chat/$RISA_SESSION_NAME/$launch"
if [ "${1:-}" = tool ]; then
  [ ! -e "$run.stops" ] || unlink "$run.stops"
  if [ -e "$run.bound" ] && [ ! -e "$run.asking" ] && [ ! -e "${run%/*}/mail" ]; then exit 0; fi
fi
here=${0%/*}
export RISA_CHAT_GIVING="$run.$$.giving"
sh "$here/context-link.sh" "$here/chat-hand.ts" hook "${1:-}" || exit 0
[ ! -e "$RISA_CHAT_GIVING" ] || mv -f "$RISA_CHAT_GIVING" "$run.$$.given"
exit 0
