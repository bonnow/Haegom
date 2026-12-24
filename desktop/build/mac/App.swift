// ==========================================
// 해곰 맥 앱 — 해곰 화면을 보여 주는 창과, 켜고 끄는 메뉴 (메뉴 막대 · Dock 아이콘)
//   해곰의 본체는 런처(desktop/launcher.js)다. 이 앱은 런처를 켜고, 화면을 자기 창에 띄우고, 꺼 달라고 부탁한다.
//
//   열기: 꺼져 있으면 런처를 켜고 창을 띄운다. 켜져 있으면 창만 앞으로 가져온다. (앱 아이콘을 다시 눌러도 같다)
//   창을 닫아도 해곰은 계속 켜져 있다 — 다른 사람이 쓰고 있을 수 있고, 예약한 일도 돌아야 한다.
//   종료: stop.request 파일로 부탁하고, 런처가 앱 서버 → DB 순서로 다 끌 때까지 기다렸다가 앱도 닫는다.
//         Dock 의 "종료", ⌘Q, 맥을 끌 때도 같은 길을 탄다.
//
//   바깥 링크는 브라우저로 연다. Google 로그인도 그렇다 (앱 안의 창을 Google 이 막는다) — 끝나면
//   haegom://return 주소로 이 앱에 돌아온다 (backend/auth/appReturn.js).
//
//   빌드: build.sh 가 swiftc 로 만든다.
// ==========================================
import Cocoa
import WebKit

enum State { case off, starting, on, stopping, failed }

final class App: NSObject, NSApplicationDelegate, NSMenuDelegate, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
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
    var window: NSWindow!
    var web: WKWebView!
    var cover: NSView!            // 켜지는 동안 창에 보이는 안내
    var coverText: NSTextField!
    var spinner: NSProgressIndicator!
    var coverWhy: NSTextField!    // 켜지 못한 까닭
    var coverButtons: NSStackView!
    var quitButton: NSButton!     // 창 제목 줄 오른쪽의 "해곰 종료"

    var launcher: Process?
    var state = State.off
    var misses = 0            // 연달아 응답이 없던 횟수
    var quitting = false
    var stopDeadline = Date()
    var base: URL?            // 해곰 주소 (http://localhost:포트/) — 런처가 알려 준다
    var pending: String?      // 켜지기 전에 받은, 돌아갈 경로
    var reason: String?       // 런처가 알려 준, 켜지 못한 까닭

    // ------------------------------------------
    // 켜지고 꺼지는 것
    // ------------------------------------------
    func applicationDidFinishLaunching(_ note: Notification) {
        // 설치 디스크(.dmg)에서 바로 열면, 디스크를 꺼내는 순간 돌던 해곰이 망가진다 (2026-12-24)
        if (try? Bundle.main.bundleURL.resourceValues(forKeys: [.volumeIsReadOnlyKey]))?.volumeIsReadOnly == true {
            let a = NSAlert()
            a.messageText = "해곰을 응용 프로그램 폴더로 옮긴 뒤 열어 주세요"
            a.informativeText = "설치 창에서 해곰 아이콘을 옆의 Applications 폴더로 끌어다 놓고, 그 폴더에서 해곰을 열면 돼요."
            NSApp.activate(ignoringOtherApps: true)
            a.runModal()
            NSApp.terminate(nil)
            return
        }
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

        buildMainMenu()
        buildWindow()
        run()
        let timer = Timer(timeInterval: 1, repeats: true) { [weak self] _ in self?.tick() }
        RunLoop.main.add(timer, forMode: .common)
    }

    /// 앱 아이콘(Dock · 응용 프로그램 폴더)을 다시 눌렀을 때
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool {
        run()
        return false
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

    @objc func run() {
        if quitting { return }
        showWindow()
        if state == .on || state == .starting { return }
        let p = Process()
        p.executableURL = program.appendingPathComponent("runtime/node")
        p.arguments = [program.appendingPathComponent("desktop/launcher.js").path, "--quiet", "--app"]
        let out = Pipe()
        p.standardInput = FileHandle.nullDevice
        p.standardOutput = out
        p.standardError = FileHandle.nullDevice
        var text = Data()
        out.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let chunk = handle.availableData
            if chunk.isEmpty { handle.readabilityHandler = nil; return }
            text.append(chunk)
            while let end = text.firstIndex(of: 10) {
                let line = String(decoding: text[text.startIndex..<end], as: UTF8.self)
                text = Data(text[text.index(after: end)...])
                DispatchQueue.main.async { self?.heard(line) }
            }
        }
        p.terminationHandler = { [weak self] done in
            DispatchQueue.main.async { self?.launcherEnded(done) }
        }
        misses = 0
        reason = nil
        do {
            try p.run()
            launcher = p
            show(.starting)
        } catch {
            fail(error.localizedDescription)
        }
    }

    /// 런처의 한 줄: HAEGOM_READY {"url": …} — 다 켜졌다, HAEGOM_FAILED {"reason": …} — 켜지 못했다
    func heard(_ line: String) {
        let failed = "HAEGOM_FAILED "
        if line.hasPrefix(failed) {
            reason = (try? JSONSerialization.jsonObject(with: Data(line.dropFirst(failed.count).utf8)) as? [String: Any])?["reason"] as? String
            return
        }
        let mark = "HAEGOM_READY "
        guard !quitting, line.hasPrefix(mark),
              let json = try? JSONSerialization.jsonObject(with: Data(line.dropFirst(mark.count).utf8)) as? [String: Any],
              let text = json["url"] as? String, let url = URL(string: text) else { return }
        base = URL(string: "/", relativeTo: url)?.absoluteURL
        show(.on)
        let next = pending.flatMap { URL(string: $0, relativeTo: base) } ?? url
        pending = nil
        web.load(URLRequest(url: next))
    }

    func launcherEnded(_ p: Process) {
        guard launcher === p else { return }
        launcher = nil
        if quitting { return finishQuit() }
        if p.terminationReason == .exit && p.terminationStatus == 0 {
            // 정상으로 끝났다: 이미 켜져 있던 해곰의 주소만 알려 줬거나, 다른 곳에서 껐다 (업데이트 · --stop).
            // 어느 쪽인지는 tick 이 응답을 보고 정한다
            show(.on)
            return
        }
        // 까닭을 적은 줄이 끝났다는 소식보다 조금 늦게 올 수 있다
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { [weak self] in
            guard let self = self, self.launcher == nil, !self.quitting else { return }
            self.fail(self.reason ?? "켜는 중에 멈췄어요.")
        }
    }

    /// 1초마다: 해곰이 응답하는지 본다
    func tick() {
        if quitting {
            // 런처를 이 앱이 켠 것이 아니면 끝난 것을 stop.request 가 사라진 것으로 안다
            let ended = launcher.map { !$0.isRunning } ?? !FileManager.default.fileExists(atPath: stopFile.path)
            if ended { return finishQuit() }
            if Date() > stopDeadline { cannotStop() }
            return
        }
        guard state == .on else { return }
        guard let url = base?.appendingPathComponent("healthz") else { return missed() }
        session.dataTask(with: url) { [weak self] _, response, _ in
            let ok = (response as? HTTPURLResponse)?.statusCode == 200
            DispatchQueue.main.async {
                guard let self = self, !self.quitting, self.state == .on else { return }
                if ok { self.misses = 0 } else { self.missed() }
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

    /// 창의 "해곰 종료" — 잘못 누르면 같이 쓰는 사람도 끊기므로 한 번 묻는다
    @objc func askQuit() {
        if state != .on { return NSApp.terminate(nil) }
        if window.attachedSheet != nil { return }
        let a = NSAlert()
        a.messageText = "해곰을 끌까요?"
        a.informativeText = "다시 켤 때까지 다른 사람도 해곰을 쓸 수 없고, 예약한 일도 돌지 않아요."
        a.addButton(withTitle: "종료")
        a.addButton(withTitle: "취소")
        a.beginSheetModal(for: window) { if $0 == .alertFirstButtonReturn { NSApp.terminate(nil) } }
    }

    func finishQuit() { NSApp.reply(toApplicationShouldTerminate: true) }

    func cannotStop() {
        quitting = false
        show(.on)
        NSApp.reply(toApplicationShouldTerminate: false)
        alert("해곰이 아직 꺼지지 않았어요", "잠시 뒤에 다시 종료해 주세요.")
    }

    // ------------------------------------------
    // 창
    // ------------------------------------------
    func buildWindow() {
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1200, height: 800),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        window.title = "해곰"
        window.minSize = NSSize(width: 420, height: 480)
        window.isReleasedWhenClosed = false   // 닫아도 없애지 않는다 — 다시 열면 보던 화면 그대로
        window.center()
        window.setFrameAutosaveName("main")
        let content = window.contentView!

        // 끄는 단추는 늘 보이는 곳에 — 창을 닫는 것은 끄는 것이 아니라서, 어디서 끄는지 보여야 한다
        quitButton = NSButton(title: "해곰 종료", target: self, action: #selector(askQuit))
        quitButton.image = NSImage(systemSymbolName: "power", accessibilityDescription: nil)
        quitButton.imagePosition = .imageLeading
        quitButton.bezelStyle = .rounded
        quitButton.controlSize = .small
        quitButton.toolTip = "해곰을 완전히 꺼요"
        quitButton.sizeToFit()
        let holder = NSView(frame: NSRect(x: 0, y: 0, width: quitButton.frame.width + 10, height: 28))
        quitButton.setFrameOrigin(NSPoint(x: 0, y: (28 - quitButton.frame.height) / 2))
        quitButton.autoresizingMask = [.minYMargin, .maxYMargin]
        holder.addSubview(quitButton)
        let bar = NSTitlebarAccessoryViewController()
        bar.layoutAttribute = .trailing
        bar.view = holder
        window.addTitlebarAccessoryViewController(bar)

        let config = WKWebViewConfiguration()
        config.applicationNameForUserAgent = "HaegomApp/1"   // 서버가 앱 창인 것을 안다 (appReturn.js)
        web = WKWebView(frame: content.bounds, configuration: config)
        web.autoresizingMask = [.width, .height]
        web.navigationDelegate = self
        web.uiDelegate = self
        web.allowsBackForwardNavigationGestures = true
        content.addSubview(web)

        cover = NSVisualEffectView(frame: content.bounds)
        cover.autoresizingMask = [.width, .height]
        spinner = NSProgressIndicator()
        spinner.style = .spinning
        coverText = NSTextField(labelWithString: "")
        coverText.font = .systemFont(ofSize: 15)
        coverText.textColor = .secondaryLabelColor
        let icon = NSImageView(image: NSApp.applicationIconImage)
        icon.widthAnchor.constraint(equalToConstant: 96).isActive = true
        icon.heightAnchor.constraint(equalToConstant: 96).isActive = true
        coverWhy = NSTextField(wrappingLabelWithString: "")
        coverWhy.alignment = .center
        coverWhy.isSelectable = true
        coverWhy.widthAnchor.constraint(lessThanOrEqualToConstant: 380).isActive = true
        let again = NSButton(title: "다시 실행", target: self, action: #selector(run))
        again.keyEquivalent = "\r"
        coverButtons = NSStackView(views: [NSButton(title: "기록 보기", target: self, action: #selector(openLogs)), again])
        let stack = NSStackView(views: [icon, coverText, spinner, coverWhy, coverButtons])
        stack.orientation = .vertical
        stack.spacing = 16
        stack.translatesAutoresizingMaskIntoConstraints = false
        cover.addSubview(stack)
        stack.centerXAnchor.constraint(equalTo: cover.centerXAnchor).isActive = true
        stack.centerYAnchor.constraint(equalTo: cover.centerYAnchor).isActive = true
        content.addSubview(cover)
    }

    func showWindow() {
        if window.isMiniaturized { window.deminiaturize(nil) }
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    func openOutside(_ url: URL) {
        guard let scheme = url.scheme?.lowercased(), ["http", "https", "mailto", "tel"].contains(scheme) else { return }
        NSWorkspace.shared.open(url)
    }

    func isMine(_ url: URL?) -> Bool {
        guard let url = url, let base = base else { return false }
        return url.scheme == base.scheme && url.host == base.host && url.port == base.port
    }

    /// 브라우저에서 로그인을 마치고 돌아왔다: haegom://return?to=/api/…/callback?…
    func application(_ application: NSApplication, open urls: [URL]) {
        for url in urls where url.scheme == "haegom" && url.host == "return" {
            let to = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "to" }?.value ?? ""
            // 로그인을 마치는 두 주소만 받는다 — 아무 웹페이지나 이 앱을 다른 화면으로 보내지 못하게
            guard to.range(of: "^/api/(account/google|auth/oidc/[A-Za-z0-9_.-]+)/callback\\?[^#\\s]*$", options: .regularExpression) != nil else { continue }
            if state == .on, let next = URL(string: to, relativeTo: base) {
                showWindow()
                web.load(URLRequest(url: next))
            } else {
                pending = to
            }
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if action.shouldPerformDownload { return decisionHandler(.download) }
        let url = action.request.url
        if action.targetFrame?.isMainFrame == true, !isMine(url), let url = url {
            // Google 은 앱 안의 창에서 로그인하지 못하게 한다. 회사 로그인(SSO)은 앱 창에서 그대로 한다
            if url.host?.lowercased() == "accounts.google.com" || ["mailto", "tel"].contains(url.scheme?.lowercased() ?? "") {
                openOutside(url)
                return decisionHandler(.cancel)
            }
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        let disposition = (response.response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Disposition") ?? ""
        decisionHandler(!response.canShowMIMEType || disposition.lowercased().hasPrefix("attachment") ? .download : .allow)
    }

    /// 새 창으로 여는 링크는 브라우저로
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url { openOutside(url) }
        return nil
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        let e = error as NSError
        guard e.domain == NSURLErrorDomain, e.code != NSURLErrorCancelled, state == .on else { return }
        // 앱 서버가 다시 켜지는 중일 수 있다 — 잠시 뒤에 다시
        let failed = (e.userInfo[NSURLErrorFailingURLErrorKey] as? URL) ?? base
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { [weak self] in
            guard let self = self, self.state == .on, let base = self.base, !self.web.isLoading else { return }
            self.web.load(URLRequest(url: self.isMine(failed) ? failed! : base))
        }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { webView.reload() }

    // 화면이 띄우는 확인 창 · 파일 고르기 · 마이크 (WKWebView 는 앱이 직접 해 줘야 한다)
    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let a = NSAlert()
        a.messageText = message
        a.beginSheetModal(for: window) { _ in completionHandler() }
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let a = NSAlert()
        a.messageText = message
        a.addButton(withTitle: "확인")
        a.addButton(withTitle: "취소")
        a.beginSheetModal(for: window) { completionHandler($0 == .alertFirstButtonReturn) }
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.beginSheetModal(for: window) { completionHandler($0 == .OK ? panel.urls : nil) }
    }

    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType, decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        // 마이크만, 해곰 화면에만. macOS 가 처음 한 번 따로 묻는다
        decisionHandler(type == .microphone && frame.isMainFrame && origin.host == base?.host && origin.port == base?.port ?? 0 ? .grant : .deny)
    }

    // 받기
    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { download.delegate = self }
    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) { download.delegate = self }
    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        let panel = NSSavePanel()
        panel.nameFieldStringValue = suggestedFilename
        panel.beginSheetModal(for: window) { answer in
            guard answer == .OK, let url = panel.url else { return completionHandler(nil) }
            try? FileManager.default.removeItem(at: url)   // 덮어쓸지는 저장 창이 이미 물었다
            completionHandler(url)
        }
    }
    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        if (error as NSError).code != NSURLErrorCancelled { alert("파일을 받지 못했어요", error.localizedDescription) }
    }

    // ------------------------------------------
    // 메뉴
    // ------------------------------------------
    func buildMainMenu() {
        let main = NSMenu()
        func add(_ title: String, _ build: (NSMenu) -> Void) {
            let top = NSMenuItem()
            top.submenu = NSMenu(title: title)
            build(top.submenu!)
            main.addItem(top)
        }
        add("해곰") { m in
            m.addItem(withTitle: "브라우저로 열기", action: #selector(openInBrowser), keyEquivalent: "").target = self
            m.addItem(.separator())
            m.addItem(withTitle: "해곰 가리기", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
            m.addItem(.separator())
            m.addItem(withTitle: "해곰 종료", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        }
        // 복사 · 붙여넣기 단축키는 이 메뉴가 있어야 듣는다
        add("편집") { m in
            m.addItem(withTitle: "실행 취소", action: Selector(("undo:")), keyEquivalent: "z")
            m.addItem(withTitle: "다시 실행", action: Selector(("redo:")), keyEquivalent: "Z")
            m.addItem(.separator())
            m.addItem(withTitle: "잘라내기", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
            m.addItem(withTitle: "복사", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
            m.addItem(withTitle: "붙여넣기", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
            m.addItem(withTitle: "모두 선택", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        }
        add("보기") { m in
            m.addItem(withTitle: "처음 화면", action: #selector(goHome), keyEquivalent: "H").target = self
            m.addItem(withTitle: "뒤로", action: #selector(WKWebView.goBack(_:)), keyEquivalent: "[")
            m.addItem(withTitle: "새로 고침", action: #selector(WKWebView.reload(_:)), keyEquivalent: "r")
            m.addItem(.separator())
            m.addItem(withTitle: "크게", action: #selector(zoomIn), keyEquivalent: "+").target = self
            m.addItem(withTitle: "작게", action: #selector(zoomOut), keyEquivalent: "-").target = self
            m.addItem(withTitle: "원래 크기", action: #selector(zoomReset), keyEquivalent: "0").target = self
        }
        add("윈도우") { m in
            m.addItem(withTitle: "최소화", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
            m.addItem(withTitle: "닫기", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        }
        NSApp.mainMenu = main
    }

    @objc func goHome() { if state == .on, let base = base { web.load(URLRequest(url: base)) } }
    @objc func zoomIn() { web.pageZoom = min(web.pageZoom + 0.1, 2.5) }
    @objc func zoomOut() { web.pageZoom = max(web.pageZoom - 0.1, 0.5) }
    @objc func zoomReset() { web.pageZoom = 1 }
    @objc func openInBrowser() { if state == .on, let base = base { NSWorkspace.shared.open(base) } }

    func menuNeedsUpdate(_ menu: NSMenu) {
        menu.removeAllItems()
        menu.addItem(withTitle: label, action: nil, keyEquivalent: "").isEnabled = false
        menu.addItem(.separator())
        let start = menu.addItem(withTitle: state == .off || state == .failed ? "실행" : "열기", action: #selector(run), keyEquivalent: "")
        start.target = self
        start.isEnabled = state != .stopping
        let browser = menu.addItem(withTitle: "브라우저로 열기", action: #selector(openInBrowser), keyEquivalent: "")
        browser.target = self
        browser.isEnabled = state == .on
        if state == .failed { menu.addItem(withTitle: "기록 보기", action: #selector(openLogs), keyEquivalent: "").target = self }
        menu.addItem(.separator())
        let quit = menu.addItem(withTitle: "종료", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "")
        quit.isEnabled = state != .stopping
    }

    @objc func openLogs() { NSWorkspace.shared.open(data.appendingPathComponent("logs")) }

    // ------------------------------------------
    // 상태 보여 주기
    // ------------------------------------------
    func show(_ next: State) {
        state = next
        item.button?.appearsDisabled = next != .on
        item.button?.toolTip = label
        coverText.stringValue = label
        cover.isHidden = next == .on
        if next == .starting || next == .stopping { spinner.startAnimation(nil) } else { spinner.stopAnimation(nil) }
        spinner.isHidden = next == .off || next == .failed
        quitButton.isEnabled = next != .stopping
        coverWhy.isHidden = next != .failed
        coverButtons.isHidden = next != .failed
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

    func fail(_ why: String) {
        coverWhy.stringValue = why
        show(.failed)
        showWindow()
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
