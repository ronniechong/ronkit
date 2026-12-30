#!/bin/sh
# Starts one of the factory's hooks, but only where the factory is at work. Everywhere else it ends at once, so that a
# computer without a working Node still has a working Claude Code in all other projects.
#
# Usage: hook.sh <hook> <file or folder in .ronkit> [...]   The hook starts when one of these exists.
name=$1
shift
top=${CLAUDE_PROJECT_DIR:-$PWD}
while [ -n "$top" ]; do
  for file do
    if [ -e "$top/.ronkit/$file" ]; then
      exec node "${0%/*}/../scripts/factory.mjs" hook "$name" "$top"
    fi
  done
  case $top in
    */*) top=${top%/*} ;;
    *) top= ;;
  esac
done
exit 0
