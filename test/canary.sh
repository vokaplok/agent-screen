#!/bin/zsh
# A separate service with one empty Chrome profile and short timeouts, next to a working installation. Runs on the Mac.
#   test/canary.sh            start, run every check, remove
#   test/canary.sh up|down    only start (then run test/playwright.mjs, test/focus.mjs by hand) or only remove
cd ${0:A:h}/..; H=$PWD/test/.canary; J=agent-screen-test.agent-screen.chrome.canary; G=gui/$(id -u); N=${NODE_BIN:-$(command -v node)}
down() {
  pkill -f "agentscreen.mjs --canary"; sleep 0.5; launchctl bootout $G/$J 2>/dev/null
  for i in {1..50}; do launchctl print $G/$J >/dev/null 2>&1 || break; sleep 0.1; done
  rm -rf ~/Library/LaunchAgents/$J.plist $H
}
up() {
  mkdir -p $H; swiftc -O -o $H/helper app/Agents.swift -framework AppKit -framework WebKit -framework IOKit || exit 1
  cat > $H/config.json <<J
{"prefix":"agent-screen-test","uiPort":18791,"helper":"$H/helper","log":"$H/log.txt","memo":"$H/memory.json",
 "activeSec":4,"tabIdleMin":0.15,"blankMin":0.05,"duplicateMin":0.05,"quitIdleMin":0.15,"reapEverySec":2,"windowsEverySec":2,"shotEverySec":3,"quick":{"quick-job":0.02},
 "profiles":[{"name":"canary","title":"Canary","note":"empty test profile","port":18999,"userDataDir":"$H/profile"}]}
J
  export AGENTSCREEN_CONFIG=$H/config.json; $N jobs.mjs --chromes >/dev/null || exit 1
  nohup $N agentscreen.mjs --canary > $H/out.txt 2>&1 &
  for i in {1..50}; do curl -s -o /dev/null http://127.0.0.1:18791/api/state && return; sleep 0.1; done; cat $H/log.txt $H/out.txt; exit 1
}
case $1 in
  up) up ;;
  down) down ;;
  *) down; up; rc=0; for t in focus life restart; do print "\n$t"; $N test/$t.mjs || rc=1; done; [[ $rc = 0 ]] || tail -20 $H/log.txt; down; exit $rc ;;
esac
