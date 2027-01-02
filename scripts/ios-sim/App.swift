// The browser of scripts/ios-sim.mjs: one WKWebView that asks the script what to run, and answers.
// A press that the script makes counts as the listener's, as in Safari: sound still needs one.
import UIKit
import WebKit

let control = ProcessInfo.processInfo.environment["CONTROL"]!

@main class App: UIResponder, UIApplicationDelegate {
  func application(_ a: UIApplication, configurationForConnecting s: UISceneSession, options o: UIScene.ConnectionOptions) -> UISceneConfiguration {
    let c = UISceneConfiguration(name: nil, sessionRole: s.role)
    c.delegateClass = Scene.self
    return c
  }
}

class Scene: UIResponder, UIWindowSceneDelegate {
  var window: UIWindow?
  var web: WKWebView!

  func scene(_ s: UIScene, willConnectTo ss: UISceneSession, options o: UIScene.ConnectionOptions) {
    let c = WKWebViewConfiguration()
    c.allowsInlineMediaPlayback = true
    let w = UIWindow(windowScene: s as! UIWindowScene)
    web = WKWebView(frame: w.bounds, configuration: c)
    web.customUserAgent = ProcessInfo.processInfo.environment["AGENT"]
    let vc = UIViewController()
    vc.view = web
    w.rootViewController = vc
    w.makeKeyAndVisible()
    window = w
    Task { await run() }
  }

  /// The page stays awake behind another app, as one in Safari does while it gives sound.
  func sceneDidEnterBackground(_ s: UIScene) {
    var id = UIBackgroundTaskIdentifier.invalid
    id = UIApplication.shared.beginBackgroundTask { UIApplication.shared.endBackgroundTask(id) }
  }

  func post(_ path: String, _ body: [String: Any]) async throws -> [String: Any] {
    var r = URLRequest(url: URL(string: control + path)!)
    r.httpMethod = "POST"
    r.timeoutInterval = 3600
    r.httpBody = try JSONSerialization.data(withJSONObject: body)
    let (d, _) = try await URLSession.shared.data(for: r)
    return try JSONSerialization.jsonObject(with: d) as! [String: Any]
  }

  @MainActor func run() async {
    var last: [String: Any] = [:]
    while true {
      guard let m = try? await post("/next", last) else { exit(0) }
      last = ["id": m["id"]!]
      if let src = m["source"] as? String {
        web.configuration.userContentController.removeAllUserScripts()
        web.configuration.userContentController.addUserScript(WKUserScript(source: src, injectionTime: .atDocumentStart, forMainFrameOnly: true))
      } else if let url = m["url"] as? String {
        web.load(URLRequest(url: URL(string: url)!))
      } else if let js = m["js"] as? String {
        // Not awaited: a press that starts a long task must not hold the next step up.
        let id = m["id"]!
        web.callAsyncJavaScript("return JSON.stringify(await (\(js)))", arguments: [:], in: nil, in: .page) { r in
          var a: [String: Any] = ["id": id, "js": true]
          switch r { case .success(let v): a["value"] = v as? String ?? NSNull(); case .failure(let e): a["error"] = "\((e as NSError).userInfo["WKJavaScriptExceptionMessage"] ?? e.localizedDescription)" }
          Task { _ = try? await self.post("/answer", a) }
        }
      }
    }
  }
}
