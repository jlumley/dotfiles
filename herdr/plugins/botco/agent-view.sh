#!/bin/bash
# Sets herdr's Agent view: the agents whose `needs` token is set first (reported by
# omp/herdr-omp-task.ts while the last reply is waiting on Jeremy), then blocked, then
# finished-and-unseen, then working, then idle, and the most recent change first within
# each. herdr has no CLI for views, so this speaks the socket API directly; nc is the only
# thing it needs, and it is found by its full path because the server's PATH is whatever
# a login shell gave it. Run by the manifest's startup hook; running it by hand needs
# HERDR_SOCKET_PATH.

request='{"id":"botco-agent-view","method":"agent.view.set","params":{"source":"plugin:botco","label":"botco","sort":[{"field":{"token":"needs"}},{"field":"attention","order":"desc"},{"field":"state_change_seq","order":"desc"}]}}'

reply=$(printf '%s\n' "$request" | /usr/bin/nc -U -w 2 "${HERDR_SOCKET_PATH:?}")
case $reply in
  *'"active":true'*) echo "$reply" ;;
  *) echo "agent view not set: ${reply:-no reply from $HERDR_SOCKET_PATH}" >&2; exit 1 ;;
esac
