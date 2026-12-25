// The window app of agent-screen.
// One binary, two roles:
//   CLI  `Agents hide|unhide <pid>..`, `Agents front <pid>`, `Agents state`  -> one JSON line, exit 0
//   App  (no argument): Dock app with one WKWebView window on the wall, http://127.0.0.1:<uiPort>/
// Needs no Accessibility or Screen Recording permission and never asks for one.
import AppKit
import WebKit
import IOKit.pwr_mgt
import Darwin

let info = Bundle.main.infoDictionary ?? [:]           // build.sh writes the port and the language here
let port = Int(info["AgentScreenPort"] as? String ?? "") ?? 18790
let wallURL = URL(string: "http://127.0.0.1:\(port)/")!
let appName = info["CFBundleName"] as? String ?? "Agents"
let words: [String: String] = info["AgentScreenLang"] as? String == "uk"
    ? ["wait": "Чекаю на сервіс агентів, пробую ще раз", "show": "Показати вікно", "reload": "Оновити", "hide": "Сховати \(appName)", "close": "Закрити вікно", "quit": "Вийти"]
    : ["wait": "Waiting for agent-screen, trying again", "show": "Show Window", "reload": "Reload", "hide": "Hide \(appName)", "close": "Close Window", "quit": "Quit \(appName)"]
let ownPid = ProcessInfo.processInfo.processIdentifier

// MARK: - shared helpers

func anyInput() -> CGEventType { CGEventType(rawValue: ~0)! }
func idleSeconds(_ s: CGEventSourceStateID) -> Double { CGEventSource.secondsSinceLastEventType(s, eventType: anyInput()) }

func jsonLine(_ obj: Any) {
    if let d = try? JSONSerialization.data(withJSONObject: obj, options: [.sortedKeys]), let s = String(data: d, encoding: .utf8) { print(s) }
    else { print("{}") }
}

func procName(_ pid: pid_t) -> String {
    if let n = NSRunningApplication(processIdentifier: pid)?.localizedName { return n }
    var buf = [CChar](repeating: 0, count: Int(MAXPATHLEN))
    if proc_pidpath(pid, &buf, UInt32(MAXPATHLEN)) > 0 { return (String(cString: buf) as NSString).lastPathComponent }
    return ""
}

/// Another app has a normal-layer window covering a whole screen, menu bar included.
/// Bounds and owner pid of windows are readable without Screen Recording permission.
func fullscreenOther() -> Bool {
    guard let info = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else { return false }
    let ignore: Set<String> = ["Dock", "Finder", "Window Server", "WindowServer", "Wallpaper", "Control Center", "Notification Center", "SystemUIServer"]
    guard let mainH = NSScreen.screens.first?.frame.height else { return false }
    // CG window coordinates: origin at the top left of the main screen, y grows down
    let screens = NSScreen.screens.map { s -> CGRect in
        let f = s.frame
        return CGRect(x: f.minX, y: mainH - f.maxY, width: f.width, height: f.height)
    }
    for w in info {
        guard (w[kCGWindowLayer as String] as? Int) == 0,
              let pid = w[kCGWindowOwnerPID as String] as? Int32, pid != ownPid,
              let bd = w[kCGWindowBounds as String] as? NSDictionary,
              let r = CGRect(dictionaryRepresentation: bd) else { continue }
        let owner = (w[kCGWindowOwnerName as String] as? String) ?? ""
        if ignore.contains(owner) { continue }
        if let a = w[kCGWindowAlpha as String] as? Double, a < 0.1 { continue }
        for s in screens where r.insetBy(dx: -1, dy: -1).contains(s) { return true }
    }
    return false
}

/// Another process keeps the display awake for media (a video, a call, a presentation).
func displaySleepHeldByOther() -> Bool {
    var raw: Unmanaged<CFDictionary>?
    guard IOPMCopyAssertionsByProcess(&raw) == kIOReturnSuccess, let dict = raw?.takeRetainedValue() as? [NSNumber: [[String: Any]]] else { return false }
    let types: Set<String> = ["PreventUserIdleDisplaySleep", "NoDisplaySleepAssertion"]
    let ignoredNames: Set<String> = ["Claude", "caffeinate", "powerd"] // keep the Mac awake around the clock, nobody is watching a video
    for (pidNum, list) in dict {
        let pid = pidNum.int32Value
        if pid == ownPid { continue }
        let held = list.contains { a in
            guard let t = a["AssertType"] as? String, types.contains(t) else { return false }
            if let lvl = a["AssertLevel"] as? Int, lvl == 0 { return false }
            return true
        }
        if !held { continue }
        if ignoredNames.contains(procName(pid)) { continue }
        return true
    }
    return false
}

// MARK: - CLI

func runCLI(_ args: [String]) -> Bool {
    guard args.count > 1 else { return false }
    let cmd = args[1], pids = args.dropFirst(2).compactMap { Int32($0) }
    func app(_ p: Int32) -> NSRunningApplication? { NSRunningApplication(processIdentifier: p) }
    switch cmd {
    case "hide":
        var r: [String: Bool] = [:]; for p in pids { r[String(p)] = app(p)?.hide() ?? false }
        jsonLine(["ok": true, "hide": r])
    case "unhide":
        var r: [String: Bool] = [:]; for p in pids { r[String(p)] = app(p)?.unhide() ?? false }
        jsonLine(["ok": true, "unhide": r])
    case "front":
        guard let p = pids.first, let a = app(p) else { jsonLine(["ok": false, "error": "no such process"]); return true }
        _ = a.unhide()
        jsonLine(["ok": a.activate(options: [.activateAllWindows]), "pid": p])
    case "state":
        let f = NSWorkspace.shared.frontmostApplication
        let chromes = NSWorkspace.shared.runningApplications.filter { $0.bundleIdentifier == "com.google.Chrome" }
            .map { ["pid": Int($0.processIdentifier), "hidden": $0.isHidden, "active": $0.isActive] as [String: Any] }
        jsonLine([
            "frontPid": Int(f?.processIdentifier ?? 0),
            "frontName": f?.localizedName ?? "",
            "idleHid": Int(idleSeconds(.hidSystemState)),
            "idleAny": Int(idleSeconds(.combinedSessionState)),
            "chromes": chromes,
            "fullscreenOther": fullscreenOther(),
        ])
    default:
        return false
    }
    return true
}

// MARK: - App

let pageBackground = NSColor(name: nil) { ap in
    ap.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
        ? NSColor(srgbRed: 0x13 / 255.0, green: 0x13 / 255.0, blue: 0x15 / 255.0, alpha: 1)
        : NSColor(srgbRed: 0xf2 / 255.0, green: 0xf2 / 255.0, blue: 0xf0 / 255.0, alpha: 1)
}

final class Wall: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate {
    var window: NSWindow!
    var web: WKWebView!
    var note: NSTextField!
    var retry: Timer?
    var tick: Timer?
    var raised = false
    var raisedAt = Date.distantPast
    var knownVNC = Set<String>()
    var raiseWhenIdle: Bool { UserDefaults.standard.object(forKey: "raiseWhenIdle") as? Bool ?? true }

    func applicationDidFinishLaunching(_ n: Notification) {
        UserDefaults.standard.register(defaults: ["raiseWhenIdle": true])
        buildMenu()
        let frame = (NSScreen.main ?? NSScreen.screens[0]).visibleFrame
        window = NSWindow(contentRect: frame, styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        window.title = appName
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.backgroundColor = pageBackground
        window.isReleasedWhenClosed = false
        window.delegate = self
        window.setFrame(frame, display: false)
        window.setFrameAutosaveName("AgentsWall")

        let cfg = WKWebViewConfiguration()
        cfg.suppressesIncrementalRendering = true
        web = WKWebView(frame: window.contentView!.bounds, configuration: cfg)
        web.autoresizingMask = [.width, .height]
        web.setValue(false, forKey: "drawsBackground") // no white flash before the page paints
        web.underPageBackgroundColor = pageBackground
        web.navigationDelegate = self
        web.uiDelegate = self
        web.allowsBackForwardNavigationGestures = false

        note = NSTextField(labelWithString: words["wait"]!)
        note.font = .systemFont(ofSize: 22)
        note.textColor = .secondaryLabelColor
        note.alignment = .center
        note.translatesAutoresizingMaskIntoConstraints = false
        note.isHidden = true

        let root = window.contentView!
        root.addSubview(web)
        root.addSubview(note)
        NSLayoutConstraint.activate([note.centerXAnchor.constraint(equalTo: root.centerXAnchor), note.centerYAnchor.constraint(equalTo: root.centerYAnchor)])

        load()
        window.makeKeyAndOrderFront(nil)
        NSApp.activate()
        tick = Timer.scheduledTimer(withTimeInterval: 5, repeats: true) { [weak self] _ in self?.check() }
        tick?.tolerance = 1
        _ = vncConnections().map { knownVNC.insert($0) } // connections open at launch do not raise
        // The Dock's Chrome icon belongs to whichever of the many Chromes macOS picks, often one without a window. Tell the
        // daemon that a person has just clicked or typed and a Chrome came forward; it answers with the main Chrome.
        NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main) { n in
            guard let a = n.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication, a.bundleIdentifier == "com.google.Chrome" else { return }
            let s = CGEventSourceStateID.combinedSessionState
            let touch = min(CGEventSource.secondsSinceLastEventType(s, eventType: .leftMouseUp), CGEventSource.secondsSinceLastEventType(s, eventType: .leftMouseDown), CGEventSource.secondsSinceLastEventType(s, eventType: .keyDown))
            guard touch < 2 else { return }
            var q = URLRequest(url: wallURL.appendingPathComponent("api/front"), timeoutInterval: 3)
            q.httpMethod = "POST"; q.setValue("1", forHTTPHeaderField: "x-wall"); q.httpBody = Data("{\"pid\":\(a.processIdentifier)}".utf8)
            URLSession.shared.dataTask(with: q).resume()
        }
    }

    func buildMenu() {
        let bar = NSMenu()
        let appItem = NSMenuItem(); bar.addItem(appItem)
        let m = NSMenu(title: appName)
        m.addItem(withTitle: words["show"]!, action: #selector(showWindow), keyEquivalent: "1")
        m.addItem(withTitle: words["reload"]!, action: #selector(reload), keyEquivalent: "r")
        m.addItem(.separator())
        m.addItem(withTitle: words["hide"]!, action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        m.addItem(withTitle: words["close"]!, action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        m.addItem(.separator())
        m.addItem(withTitle: words["quit"]!, action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appItem.submenu = m
        NSApp.mainMenu = bar
    }

    @objc func showWindow() { raised = false; window.makeKeyAndOrderFront(nil); NSApp.activate() }
    @objc func reload() { load() }

    func load() {
        retry?.invalidate(); retry = nil
        web.load(URLRequest(url: wallURL, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 5))
    }
    func failed() {
        note.isHidden = false
        web.isHidden = true
        retry?.invalidate()
        retry = Timer.scheduledTimer(withTimeInterval: 3, repeats: false) { [weak self] _ in self?.load() }
    }

    // only the local wall may load
    static func allowed(_ u: URL?) -> Bool {
        guard let u, u.scheme == "http", u.host == "127.0.0.1", u.port == port else { return false }
        return true
    }
    func webView(_ w: WKWebView, decidePolicyFor a: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        decisionHandler(Wall.allowed(a.request.url) ? .allow : .cancel)
    }
    func webView(_ w: WKWebView, createWebViewWith c: WKWebViewConfiguration, for a: WKNavigationAction, windowFeatures f: WKWindowFeatures) -> WKWebView? { nil }
    func webView(_ w: WKWebView, didFinish n: WKNavigation!) { note.isHidden = true; web.isHidden = false }
    func webView(_ w: WKWebView, didFailProvisionalNavigation n: WKNavigation!, withError e: Error) { failed() }
    func webView(_ w: WKWebView, didFail n: WKNavigation!, withError e: Error) { failed() }
    func webViewWebContentProcessDidTerminate(_ w: WKWebView) { failed() }

    // closing hides; the next idle raise brings it back
    func windowShouldClose(_ s: NSWindow) -> Bool { window.orderOut(nil); return false }
    func applicationShouldHandleReopen(_ s: NSApplication, hasVisibleWindows f: Bool) -> Bool { showWindow(); return true }
    func applicationShouldTerminateAfterLastWindowClosed(_ s: NSApplication) -> Bool { false }

    // MARK: always there
    func check() {
        let idle = idleSeconds(.combinedSessionState)
        if raised && idle < 5 { lower(); }
        var newVNC = false
        let now = Set(vncConnections())
        if !now.subtracting(knownVNC).isEmpty { newVNC = true }
        knownVNC = now
        guard raiseWhenIdle else { return }
        // Something may come on top while nobody is here (a Finder window after a system dialog): once a minute put the wall back.
        let covered = raised && idle >= 180 && Date().timeIntervalSince(raisedAt) >= 60 && !onTop()
        if newVNC || covered || (!raised && idle >= 180) {
            if fullscreenOther() || displaySleepHeldByOther() { return }
            raise()
        }
    }
    func raise() {
        raised = true; raisedAt = Date()
        // Normal level on purpose: an app that is activated later (by a person or by a GUI script that then clicks at
        // screen coordinates) must go above the wall, or those clicks would land on it.
        window.orderFrontRegardless() // no activation, no key focus
    }
    func lower() { raised = false }

    /// Is the wall the first ordinary window from the top? Owner pids need no permission.
    func onTop() -> Bool {
        let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
        let top = list.first { ($0[kCGWindowLayer as String] as? Int) == 0 }
        return (top?[kCGWindowOwnerPID as String] as? Int32) == getpid()
    }

    /// Remote ends of ESTABLISHED connections on local port 5900 (Screen Sharing).
    func vncConnections() -> [String] {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/usr/sbin/netstat")
        p.arguments = ["-an", "-p", "tcp"]
        let pipe = Pipe(); p.standardOutput = pipe; p.standardError = FileHandle.nullDevice
        do { try p.run() } catch { return [] }
        let data = pipe.fileHandleForReading.readDataToEndOfFile()
        p.waitUntilExit()
        guard let out = String(data: data, encoding: .utf8) else { return [] }
        var r: [String] = []
        for line in out.split(separator: "\n") where line.contains("ESTABLISHED") {
            let f = line.split(separator: " ", omittingEmptySubsequences: true)
            guard f.count >= 6 else { continue }
            if f[3].hasSuffix(".5900") { r.append(String(f[4])) }
        }
        return r
    }
}

// MARK: - main

if runCLI(CommandLine.arguments) { exit(0) }
if CommandLine.arguments.count > 1 && !CommandLine.arguments[1].hasPrefix("-") {
    // unknown command: still one JSON line, as the daemon expects
    jsonLine(["ok": false, "error": "usage: Agents hide|unhide <pid>.. | front <pid> | state"])
    exit(0)
}
let app = NSApplication.shared
let wall = Wall()
app.delegate = wall
app.setActivationPolicy(.regular)
app.run()
