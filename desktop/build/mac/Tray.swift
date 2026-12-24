// ==========================================
// 해곰 맥 앱 — 켜져 있다는 표시와, 켜고 끄는 메뉴 (메뉴 막대 · Dock 아이콘)
//   해곰의 본체는 런처(desktop/launcher.js)다. 이 앱은 런처를 켜고, 상태를 보여 주고, 꺼 달라고 부탁한다.
//
//   실행: 꺼져 있으면 런처를 켠다. 켜져 있으면 브라우저를 연다. (앱 아이콘을 다시 눌러도 같다)
//   종료: stop.request 파일로 부탁하고, 런처가 앱 서버 → DB 순서로 다 끌 때까지 기다렸다가 앱도 닫는다.
//         Dock 의 "종료", ⌘Q, 맥을 끌 때도 같은 길을 탄다.
//
//   빌드: build.sh 가 swiftc 로 만든다. 받은 인수(--no-open 등)는 런처에 그대로 넘긴다.
// ==========================================
import Cocoa

enum State { case off, starting, on, stopping, failed }

final class App: NSObject, NSApplicationDelegate, NSMenuDelegate {
    let program = Bundle.main.resourceURL!.appendingPathComponent("Haegom")
    let data: URL = {
        if let home = ProcessInfo.processInfo.environment["HAEGOM_HOME"], !home.isEmpty { return URL(fileURLWithPath: home) }
        return FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support/Haegom")
    }()
    let session: URLSession = {
        let c = URLSessionConfiguration.ephemeral
        c.timeoutIntervalForRequest = 1.5
        c.connectionProxyDictionary = [:]   // 이 PC 안의 주소다 — 회사 프록시를 거치지 않는다
        return URLSession(configuration: c)
    }()

    var item: NSStatusItem!
    var launcher: Process?
    var state = State.off
    var misses = 0            // 연달아 응답이 없던 횟수
    var quitting = false
    var stopDeadline = Date()

    // ------------------------------------------
    // 켜지고 꺼지는 것
    // ------------------------------------------
    func applicationDidFinishLaunching(_ note: Notification) {
        item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        if let icon = NSApp.applicationIconImage.copy() as? NSImage {
            icon.size = NSSize(width: 18, height: 18)
            item.button?.image = icon
        }
        item.button?.setAccessibilityLabel("해곰")
        let menu = NSMenu()
        menu.delegate = self      // 열 때마다 지금 상태로 다시 그린다
        menu.autoenablesItems = false
        item.menu = menu

        let main = NSMenu()
        let appItem = NSMenuItem()
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: "해곰 실행", action: #selector(run), keyEquivalent: "o").target = self
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "해곰 종료", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appItem.submenu = appMenu
        main.addItem(appItem)
        NSApp.mainMenu = main

        run()
        let timer = Timer(timeInterval: 1, repeats: true) { [weak self] _ in self?.tick() }
        RunLoop.main.add(timer, forMode: .common)
    }

    /// 앱 아이콘(Dock · 응용 프로그램 폴더)을 다시 눌렀을 때
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool {
        run()
        return false
    }

    @objc func run() {
        if quitting || state == .starting { return }   // 켜지는 중이면 다 켜졌을 때 런처가 브라우저를 연다
        if state == .on, let url = address() {
            NSWorkspace.shared.open(url)
            return
        }
        let p = Process()
        p.executableURL = program.appendingPathComponent("runtime/node")
        p.arguments = [program.appendingPathComponent("desktop/launcher.js").path, "--quiet"] + CommandLine.arguments.dropFirst().filter { $0.hasPrefix("--") }
        p.standardInput = FileHandle.nullDevice
        p.standardOutput = FileHandle.nullDevice
        p.standardError = FileHandle.nullDevice
        p.terminationHandler = { [weak self] done in
            DispatchQueue.main.async { self?.launcherEnded(done) }
        }
        misses = 0
        do {
            try p.run()
            launcher = p
            show(.starting)
        } catch {
            fail(error.localizedDescription)
        }
    }

    func launcherEnded(_ p: Process) {
        guard launcher === p else { return }
        launcher = nil
        if quitting { return finishQuit() }
        if p.terminationReason == .exit && p.terminationStatus == 0 {
            // 정상으로 끝났다: 이미 켜져 있던 해곰의 브라우저만 열었거나, 다른 곳에서 껐다 (업데이트 · --stop).
            // 어느 쪽인지는 tick 이 응답을 보고 정한다
            show(.on)
            return
        }
        fail("켜는 중에 멈췄어요.")
    }

    /// 1초마다: 해곰이 응답하는지 본다
    func tick() {
        if quitting {
            // 런처를 이 앱이 켠 것이 아니면 끝난 것을 stop.request 가 사라진 것으로 안다
            if launcher == nil && !FileManager.default.fileExists(atPath: stopFile.path) { return finishQuit() }
            if Date() > stopDeadline { cannotStop() }
            return
        }
        guard state == .starting || state == .on, let url = address()?.appendingPathComponent("healthz") else {
            if state == .on { missed() }
            return
        }
        session.dataTask(with: url) { [weak self] _, response, _ in
            let ok = (response as? HTTPURLResponse)?.statusCode == 200
            DispatchQueue.main.async {
                guard let self = self, !self.quitting else { return }
                if ok {
                    self.misses = 0
                    if self.state == .starting { self.show(.on) }
                } else if self.state == .on { self.missed() }
            }
        }.resume()
    }

    func missed() {
        misses += 1
        // 런처가 살아 있으면 앱 서버를 다시 켜는 중이다 — 런처까지 없으면 밖에서 끈 것이니 같이 닫는다
        if launcher == nil && misses >= 3 {
            show(.off)
            quitting = true
            NSApp.terminate(nil)
        }
    }

    // ------------------------------------------
    // 종료
    // ------------------------------------------
    var stopFile: URL { data.appendingPathComponent("stop.request") }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        if state == .stopping { return .terminateLater }
        if launcher == nil && state != .on { return .terminateNow }
        do {
            try Data().write(to: stopFile)
        } catch {
            alert("해곰을 끄지 못했어요", error.localizedDescription)
            return .terminateCancel
        }
        quitting = true
        stopDeadline = Date().addingTimeInterval(60)
        show(.stopping)
        return .terminateLater
    }

    func finishQuit() { NSApp.reply(toApplicationShouldTerminate: true) }

    func cannotStop() {
        quitting = false
        show(.on)
        NSApp.reply(toApplicationShouldTerminate: false)
        alert("해곰이 아직 꺼지지 않았어요", "잠시 뒤에 다시 종료해 주세요.")
    }

    // ------------------------------------------
    // 보여 주기
    // ------------------------------------------
    func address() -> URL? {
        guard let raw = try? Data(contentsOf: data.appendingPathComponent("config.json")),
              let json = try? JSONSerialization.jsonObject(with: raw) as? [String: Any],
              let port = json["appPort"] as? Int else { return nil }
        return URL(string: "http://localhost:\(port)/")
    }

    func show(_ next: State) {
        state = next
        item.button?.appearsDisabled = next != .on
        item.button?.toolTip = label
    }

    var label: String {
        switch state {
        case .off: return "해곰이 꺼져 있어요"
        case .starting: return "해곰을 켜는 중이에요…"
        case .on: return "해곰이 켜져 있어요"
        case .stopping: return "해곰을 끄는 중이에요…"
        case .failed: return "해곰을 켜지 못했어요"
        }
    }

    func menuNeedsUpdate(_ menu: NSMenu) {
        menu.removeAllItems()
        menu.addItem(withTitle: label, action: nil, keyEquivalent: "").isEnabled = false
        menu.addItem(.separator())
        let start = menu.addItem(withTitle: "실행", action: #selector(run), keyEquivalent: "")
        start.target = self
        start.isEnabled = state == .on || state == .off || state == .failed
        if state == .failed { menu.addItem(withTitle: "기록 보기", action: #selector(openLogs), keyEquivalent: "").target = self }
        let quit = menu.addItem(withTitle: "종료", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "")
        quit.isEnabled = state != .stopping
    }

    /// Dock 아이콘 오른쪽 클릭 — "종료" 는 맥이 넣어 준다
    func applicationDockMenu(_ sender: NSApplication) -> NSMenu? {
        let menu = NSMenu()
        menu.addItem(withTitle: "실행", action: #selector(run), keyEquivalent: "").target = self
        return menu
    }

    @objc func openLogs() { NSWorkspace.shared.open(data.appendingPathComponent("logs")) }

    func fail(_ why: String) {
        show(.failed)
        alert("해곰을 켜지 못했어요", "\(why)\n메뉴 막대의 해곰 아이콘에서 다시 실행하거나 기록을 볼 수 있어요.")
    }

    func alert(_ title: String, _ text: String) {
        // 지금 하던 일을 마친 뒤에 띄운다 (창이 떠 있는 동안 여기서 멈추지 않게)
        DispatchQueue.main.async {
            let a = NSAlert()
            a.messageText = title
            a.informativeText = text
            NSApp.activate(ignoringOtherApps: true)
            a.runModal()
        }
    }
}

let app = NSApplication.shared
let delegate = App()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
