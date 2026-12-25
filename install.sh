#!/bin/zsh
# Installs or updates agent-screen for the current user.   ./install.sh [--no-app]
#   --no-app   only the service; open the wall in any browser
# Needs macOS 14, Google Chrome, Node 22 and the Xcode command line tools. No sudo, nothing outside your home folder.
set -e
cd ${0:A:h}
D=~/.local/share/agent-screen; L=~/Library/LaunchAgents; G=gui/$(id -u); B=~/.local/bin
die() { print -u2 -- "$*"; exit 1; }

# ---- what we need ----
[[ $(uname) = Darwin ]] || die "This is for macOS."
(( $(sw_vers -productVersion | cut -d. -f1) >= 14 )) || die "Needs macOS 14 or newer."
NODE_BIN=${NODE_BIN:-$(command -v node || true)}; [[ -n $NODE_BIN ]] || die "Node 22 or newer is needed: brew install node"
export NODE_BIN; (( $($NODE_BIN -p 'process.versions.node.split(".")[0]') >= 22 )) || die "Node 22 or newer is needed, $NODE_BIN is $($NODE_BIN -v)"
xcrun -f swiftc >/dev/null 2>&1 || die "The Xcode command line tools are needed: xcode-select --install"
launchctl print $G >/dev/null 2>&1 || die "Log in on the Mac itself first: agent-screen lives in the desktop session."

# ---- files ----
mkdir -p $D $B ~/Applications ~/Library/Logs $L
[[ -f $D/config.json ]] || { cp config.example.json $D/config.json; print "Created $D/config.json from the example"; }
get() { $NODE_BIN -e 'const c=JSON.parse(require("fs").readFileSync(process.argv[1]));console.log(c[process.argv[2]]??process.argv[3])' $D/config.json $1 $2; }
PREFIX=$(get prefix io.github.vokaplok); LNG=$(get lang en); PORT=$(get uiPort 18790); NAME=$(get appName Agents); APP=~/Applications/$NAME.app
[[ -d "$(get chromePath '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' | sed 's#/Contents/.*##')" ]] || die "Google Chrome is not in /Applications."

ours() { [[ $(/usr/bin/plutil -extract CFBundleIdentifier raw -o - $1/Contents/Info.plist 2>/dev/null) = $PREFIX.agent-screen ]]; }
[[ ! -d $APP ]] || ours $APP || die "$APP belongs to something else. Set another \"appName\" in $D/config.json"

T=$(mktemp -d); trap 'rm -rf $T' EXIT
print "Building the app"
APP_NAME=$NAME BUNDLE_ID=$PREFIX.agent-screen UI_PORT=$PORT APP_LANG=$LNG app/build.sh $T >/dev/null
cp agentscreen.mjs wall.html jobs.mjs switch.mjs $D/; cp agent-screen $B/agent-screen; chmod 755 $B/agent-screen
# The service hides and shows Chrome windows with the same code as a bare file: run from inside the app it would add a Dock icon per call.
cp $T/$NAME.app/Contents/MacOS/Agents $D/helper.new; codesign --force --sign - $D/helper.new 2>/dev/null; mv $D/helper.new $D/helper
[[ $1 = --no-app ]] || { rm -rf $APP; ditto $T/$NAME.app $APP; }

# ---- jobs ----
JOBS=$($NODE_BIN $D/jobs.mjs $([[ $1 = --no-app ]] || print -- --app "$APP")) || exit 1
stop() { launchctl bootout $G/$1 2>/dev/null || true; for i in {1..80}; do launchctl print $G/$1 >/dev/null 2>&1 || return 0; sleep 0.1; done }
print -r -- $JOBS | while read kind label state; do
  [[ $kind = chrome && $state = changed ]] || continue
  # A Chrome that runs keeps its old flags until it sleeps. Ask for that; agents at work are not disturbed.
  curl -s -o /dev/null -m 20 -X POST -H 'x-wall: 1' http://127.0.0.1:$PORT/api/profile/${label##*.}/sleep || true
  if launchctl print $G/$label 2>/dev/null | grep -q 'state = running'; then print "${label##*.}: busy, new settings apply after: launchctl bootout $G/$label"; else stop $label; fi
done
for p in $($NODE_BIN -e 'for(const p of JSON.parse(require("fs").readFileSync(process.argv[1])).profiles)if(p.managed!==false)console.log(p.port)' $D/config.json); do
  pid=$(lsof -nP -iTCP:$p -sTCP:LISTEN -t | head -1); [[ -z $pid ]] || ps -ww -o command= -p $pid | grep -q agentscreen.mjs \
    || print "Port $p is used by $(ps -o comm= -p $pid). agent-screen takes it over as soon as that program quits."
done
print -r -- $JOBS | while read kind label state; do
  [[ $kind = chrome ]] && continue
  if [[ $state = same ]] && launchctl print $G/$label >/dev/null 2>&1; then launchctl kickstart -k $G/$label >/dev/null
  else stop $label; launchctl bootstrap $G $L/$label.plist; fi
done
sleep 0.3; for i in {1..50}; do curl -s -o /dev/null -m 1 http://127.0.0.1:$PORT/api/state && break; sleep 0.1; done
print "\nagent-screen runs. The wall: http://127.0.0.1:$PORT   Settings: $D/config.json (run install.sh again after a change)\n"
$B/agent-screen list
