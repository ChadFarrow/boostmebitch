import UIKit
import Capacitor
import AVFoundation

class AppDelegate: NSObject, UIApplicationDelegate {

    // Background time around a signer handoff (docs/ios.md, "Background time
    // around the Clave handoff"). When the user switches to Clave to approve a
    // NIP-46 pairing, iOS freezes this app 5–10 s later, and with it the relay
    // socket that waits for Clave's connect ack (kind:24133, ephemeral, so a
    // missed ack is gone). A background task asks iOS for up to ~30 s more.
    // UNMEASURED: whether it also keeps WKWebView's separate WebContent and
    // Networking processes awake. Measure it on the phone; remove it if not.
    private var handoffTask: UIBackgroundTaskIdentifier = .invalid

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        // Background audio (docs/ios.md, Stage 1). `.playback` is what lets the
        // WKWebView <audio> keep playing with the screen locked; the
        // `audio` entry in Info.plist's UIBackgroundModes is the other half.
        // Log both outcomes: the phone test needs to see whether this ran, and a
        // silent failure here looks exactly like "WebKit drops background audio".
        do {
            try AVAudioSession.sharedInstance().setCategory(.playback, mode: .default, policy: .longFormAudio)
            NSLog("[audio-session] category set: playback / longFormAudio")
        } catch {
            NSLog("[audio-session] setCategory failed: %@", String(describing: error))
        }

        // A scene-based (SwiftUI) app gets no applicationDidEnterBackground
        // call, but UIKit still posts these two notifications.
        let center = NotificationCenter.default
        center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
            self?.beginHandoffTask()
        }
        center.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { [weak self] _ in
            self?.endHandoffTask(reason: "foreground")
        }
        return true
    }

    private func beginHandoffTask() {
        guard handoffTask == .invalid else { return }
        handoffTask = UIApplication.shared.beginBackgroundTask(withName: "signer-handoff") { [weak self] in
            // Expiration: iOS takes the time back. End the task, or iOS kills the app.
            self?.endHandoffTask(reason: "expired")
        }
        // No backgroundTimeRemaining here: at this moment it still reads DBL_MAX.
        NSLog("[bg-task] signer-handoff begin")
    }

    private func endHandoffTask(reason: String) {
        guard handoffTask != .invalid else { return }
        UIApplication.shared.endBackgroundTask(handoffTask)
        handoffTask = .invalid
        NSLog("[bg-task] signer-handoff end: %@", reason)
    }

    func application(
        _ application: UIApplication,
        configurationForConnecting connectingSceneSession: UISceneSession,
        options: UIScene.ConnectionOptions
    ) -> UISceneConfiguration {
        let configuration = UISceneConfiguration(name: nil, sessionRole: connectingSceneSession.role)
        configuration.delegateClass = SceneDelegate.self
        return configuration
    }

    func application(
        _ application: UIApplication,
        supportedInterfaceOrientationsFor window: UIWindow?
    ) -> UIInterfaceOrientationMask {
        ApplicationDelegateProxy.shared.application(application, supportedInterfaceOrientationsFor: window)
    }
}
