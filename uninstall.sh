#!/bin/zsh
# Removes agent-screen. Your Chrome profiles (the "userDataDir" folders) and config.json stay.
D=~/.local/share/agent-screen; L=~/Library/LaunchAgents; G=gui/$(id -u); C=$D/config.json
[[ -f $C ]] || { print "agent-screen is not installed"; exit 1; }
N=$(/usr/bin/plutil -extract ProgramArguments.0 raw -o - $L/*.agent-screen.plist(N[1]) 2>/dev/null); [[ -x $N ]] || N=$(command -v node)
get() { $N -e 'const c=JSON.parse(require("fs").readFileSync(process.argv[1]));console.log(eval(process.argv[2]))' $C $1; }
P=$(get 'c.prefix||"io.github.vokaplok"').agent-screen; PORT=$(get 'c.uiPort||18790'); NAME=$(get 'c.appName||"Agents"')
stop() { launchctl bootout $G/$1 2>/dev/null; for i in {1..80}; do launchctl print $G/$1 >/dev/null 2>&1 || return 0; sleep 0.1; done }

stop $P-wall; stop $P
# Your own jobs go back to their old ports, ours go away. Chrome gets a normal quit, so logins are saved.
for n in $(get 'c.profiles.filter(p=>p.label).map(p=>p.name).join("\n")'); do $N $D/switch.mjs $n --back --force; done
for n in $(get 'c.profiles.filter(p=>!p.label&&p.managed!==false).map(p=>p.name+":"+(p.inner??p.port+10000)).join("\n")'); do
  $N -e 'const u=`http://127.0.0.1:${process.argv[1]}`;fetch(u+"/json/version").then(r=>r.json()).then(v=>{const w=new WebSocket(v.webSocketDebuggerUrl);w.onopen=()=>w.send(JSON.stringify({id:1,method:"Browser.close"}));w.onclose=()=>process.exit()},()=>{});setTimeout(()=>process.exit(),5000).unref()' ${n#*:}
  sleep 1; stop $P.chrome.${n%:*}; rm -f $L/$P.chrome.${n%:*}.plist
done
rm -f $L/$P.plist $L/$P-wall.plist ~/.local/bin/agent-screen $D/{agentscreen.mjs,wall.html,jobs.mjs,switch.mjs,helper,memory.json}
A=~/Applications/$NAME.app; [[ $(/usr/bin/plutil -extract CFBundleIdentifier raw -o - $A/Contents/Info.plist 2>/dev/null) = $P ]] && rm -rf $A
print "Removed. Left in place: $C and the Chrome profiles it names."
