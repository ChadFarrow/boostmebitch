import SwiftUI
import Capacitor

public struct CapacitorView: UIViewControllerRepresentable {
    public func makeUIViewController(context: Context) -> CAPBridgeViewController {
        AppViewController()
    }

    public func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}
}

/// `capacitorDidLoad` runs after the web view exists and before its first load.
final class AppViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        #if DEBUG
        if let webView { PhoneTest.shared.attach(to: webView) }
        #endif
    }
}
