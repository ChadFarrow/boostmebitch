import UIKit
import WebKit
import AVFoundation

// The phone test of docs/ios.md ("The phone test, 2026-12"). DEBUG builds only.
//
// 1. A log file. The questions are about a locked phone with no cable, so
//    nothing can watch the console. The page's media events, the audio-session
//    signals, lock and unlock, and every gap in which iOS froze the app go to
//    Library/Caches/phone-test.log, which `devicectl device copy from` reads
//    afterwards. No title, no address and no account goes in it.
// 2. A native resume after a phone call, OFF until a launch with
//    `--native-resume on` (kept in UserDefaults until `off`). WebKit has its
//    own resume, so the web player is measured alone first.
#if DEBUG
final class PhoneTest: NSObject, WKScriptMessageHandler {
    static let shared = PhoneTest()

    private static let flagKey = "phoneTestNativeResume"
    private static let world = WKContentWorld.world(name: "phoneTest")
    /// WebKit gets this long to resume by itself before the native part acts.
    private static let webKitHeadStart: TimeInterval = 2

    private weak var webView: WKWebView?
    private var lastBeat = Date()
    private var heartbeat: Timer?
    private var playing = false
    private var pausedAt = Date.distantPast
    private var interruptedWhilePlaying = false
    private var nativeResume: Bool { UserDefaults.standard.bool(forKey: Self.flagKey) }

    private let file: URL = FileManager.default
        .urls(for: .cachesDirectory, in: .userDomainMask)[0]
        .appendingPathComponent("phone-test.log")
    private let stamp: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyy-MM-dd HH:mm:ss.SSS"
        return f
    }()

    func log(_ line: String) {
        NSLog("[phone-test] %@", line)
        let data = Data("\(stamp.string(from: Date())) \(line)\n".utf8)
        if let h = try? FileHandle(forWritingTo: file) {
            defer { try? h.close() }
            _ = try? h.seekToEnd()
            try? h.write(contentsOf: data)
        } else {
            // Readable while the phone is locked: the test runs behind the lock.
            FileManager.default.createFile(atPath: file.path, contents: data, attributes: [
                .protectionKey: FileProtectionType.completeUntilFirstUserAuthentication,
            ])
        }
    }

    func attach(to webView: WKWebView) {
        self.webView = webView
        let args = ProcessInfo.processInfo.arguments
        if let i = args.firstIndex(of: "--native-resume"), i + 1 < args.count {
            UserDefaults.standard.set(args[i + 1] == "on", forKey: Self.flagKey)
        }
        log("start ios=\(UIDevice.current.systemVersion) nativeResume=\(nativeResume ? "on" : "off")")

        let content = webView.configuration.userContentController
        content.add(self, contentWorld: Self.world, name: "phoneTest")
        content.addUserScript(WKUserScript(
            source: Self.pageScript, injectionTime: .atDocumentStart, forMainFrameOnly: true, in: Self.world))

        watchPhone()
        watchAudioSession()
        // A gap between beats is time in which iOS had suspended the app.
        heartbeat = Timer.scheduledTimer(withTimeInterval: 5, repeats: true) { [weak self] _ in
            guard let self else { return }
            let gap = Date().timeIntervalSince(self.lastBeat)
            if gap > 12 { self.log("frozen for \(Int(gap)) s") }
            self.lastBeat = Date()
        }
    }

    // MARK: The page

    /// Hears the media events in the capture phase, as lib/playback-log.ts does.
    /// `mediaSession.playbackState` is not in the line: WebKit sets it to `paused`
    /// when the element pauses, so it does not say who paused (Simulator, 27.2).
    private static let pageScript = """
    (() => {
      const post = (m) => { try { webkit.messageHandlers.phoneTest.postMessage(m); } catch {} };
      const say = (e, el) => post({ e, line: 'page ' + e + ' ' + state(el) });
      const state = (el) => 't=' + Math.floor(el.currentTime || 0) + ' paused=' + el.paused
        + ' rs=' + el.readyState
        + ' vis=' + document.visibilityState + ' local=' + (el.currentSrc || '').startsWith('blob:');
      let last = 0;
      const heard = (ev) => {
        const el = ev.target;
        if (!(el instanceof HTMLMediaElement) || el.hasAttribute('data-gif-tile')) return;
        if (ev.type === 'timeupdate') {
          if (Date.now() - last < 30000) return;
          last = Date.now();
        }
        say(ev.type, el);
      };
      for (const t of ['play', 'playing', 'pause', 'ended', 'error', 'stalled', 'waiting', 'timeupdate'])
        document.addEventListener(t, heard, true);
      for (const t of ['online', 'offline']) window.addEventListener(t, () => post({ e: t, line: 'page ' + t }));
      post({ e: 'load', line: 'page load online=' + navigator.onLine
        + ' serviceWorker=' + ('serviceWorker' in navigator)
        + ' controlled=' + !!navigator.serviceWorker?.controller });
    })();
    """

    func userContentController(_ c: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any], let line = body["line"] as? String else { return }
        log(line)
        switch body["e"] as? String {
        case "playing":
            playing = true
            if nativeResume { activateSession() }
        case "pause":
            playing = false
            pausedAt = Date()
        default: break
        }
    }

    // MARK: The phone

    private func watchPhone() {
        let names: [(Notification.Name, String)] = [
            (UIApplication.protectedDataWillBecomeUnavailableNotification, "phone locked"),
            (UIApplication.protectedDataDidBecomeAvailableNotification, "phone unlocked"),
            (UIApplication.didEnterBackgroundNotification, "app in background"),
            (UIApplication.willEnterForegroundNotification, "app in foreground"),
        ]
        for (name, text) in names {
            NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                self?.log(text)
            }
        }
    }

    // MARK: The audio session

    /// iOS reports an interruption only to a session that is ACTIVE, and WebKit
    /// activates its own in another process. So the native part must hold one.
    private func activateSession() {
        do {
            try AVAudioSession.sharedInstance().setActive(true)
            log("native session active")
        } catch {
            log("native session refused: \(error.localizedDescription)")
        }
    }

    private func watchAudioSession() {
        let center = NotificationCenter.default
        if #available(iOS 27.0, *) {
            center.addObserver(forName: AVAudioSession.didBecomeInactiveNotification, object: nil, queue: .main) { [weak self] n in
                let context = n.userInfo?[AVAudioSession.deactivationContextKey] as? AVAudioSession.DeactivationContext
                let interrupted = context?.interruptionContext != nil
                self?.log("signal inactive interrupted=\(interrupted)")
                if interrupted { self?.interruptionBegan() }
            }
            center.addObserver(forName: AVAudioSession.resumptionRecommendationNotification, object: nil, queue: .main) { [weak self] n in
                let context = n.userInfo?[AVAudioSession.resumptionContextKey] as? AVAudioSession.ResumptionContext
                self?.interruptionEnded(shouldResume: context?.recommendation == .shouldResume)
            }
        } else {
            center.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self] n in
                let type = (n.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt).flatMap(AVAudioSession.InterruptionType.init)
                guard type == .ended else { self?.log("signal interruption began"); self?.interruptionBegan(); return }
                let raw = n.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0
                self?.interruptionEnded(shouldResume: AVAudioSession.InterruptionOptions(rawValue: raw).contains(.shouldResume))
            }
        }
    }

    /// The page's `pause` can arrive on either side of the signal. One from well
    /// before it is the listener's own pause, which a call must not undo.
    private func interruptionBegan() {
        interruptedWhilePlaying = playing || Date().timeIntervalSince(pausedAt) < 3
    }

    private func interruptionEnded(shouldResume: Bool) {
        log("signal interruption ended shouldResume=\(shouldResume)")
        guard nativeResume, shouldResume else { return }
        guard interruptedWhilePlaying else { return log("native resume: nothing played before the interruption") }
        interruptedWhilePlaying = false
        var task = UIBackgroundTaskIdentifier.invalid
        let end = {
            guard task != .invalid else { return }
            UIApplication.shared.endBackgroundTask(task)
            task = .invalid
        }
        task = UIApplication.shared.beginBackgroundTask(withName: "resume-audio", expirationHandler: end)
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.webKitHeadStart) { [weak self] in
            guard let self, let webView = self.webView else { return end() }
            self.activateSession()
            webView.callAsyncJavaScript(Self.resumeScript, arguments: [:], in: nil, in: Self.world) { result in
                switch result {
                case .success(let answer): self.log("native resume: \(answer as? String ?? "no answer")")
                case .failure(let error): self.log("native resume failed: \(error.localizedDescription)")
                }
                end()
            }
        }
    }

    private static let resumeScript = """
    const el = [...document.querySelectorAll('audio, video')]
      .find((m) => m.currentSrc && !m.ended && !m.hasAttribute('data-gif-tile'));
    if (!el) return 'nothing loaded';
    if (!el.paused) return 'already playing: WebKit resumed by itself';
    try { await el.play(); return 'played'; } catch (e) { return 'refused ' + e.name; }
    """
}
#endif
