import AppKit
import WebKit
import CollectZConnection

@MainActor
final class BrowserSession: NSObject, ObservableObject, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate, NSOpenSavePanelDelegate {
    @Published private(set) var webView: WKWebView?
    @Published private(set) var loading = false
    @Published private(set) var canGoBack = false
    @Published private(set) var canGoForward = false
    @Published var message: String?
    private var profile: ServerProfile?
    private var address: ServerAddress?
    private var observations: [NSKeyValueObservation] = []
    private var downloads: [WKDownload] = []
    private var activePanels: [NSSavePanel] = []
    private var generation = UUID()

    func connect(_ profile: ServerProfile?) {
        generation = UUID()
        activePanels.forEach { $0.cancel(nil) }
        activePanels.removeAll()
        downloads.forEach { $0.cancel { _ in } }
        downloads.removeAll()
        observations.removeAll()
        webView?.stopLoading()
        webView?.navigationDelegate = nil
        webView?.uiDelegate = nil
        webView = nil
        self.profile = profile
        address = nil
        message = nil
        loading = false
        canGoBack = false
        canGoForward = false
        guard let profile else { return }
        do {
            let address = try ServerAddress(profile.address)
            self.address = address
            let configuration = WKWebViewConfiguration()
            // Each saved connection gets a separate persistent cookie/cache/localStorage partition.
            configuration.websiteDataStore = WKWebsiteDataStore(forIdentifier: profile.id)
            configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
            let view = WKWebView(frame: .zero, configuration: configuration)
            view.navigationDelegate = self
            view.uiDelegate = self
            view.allowsBackForwardNavigationGestures = true
            observations = [
                view.observe(\.isLoading, options: [.new]) { [weak self] view, _ in
                    Task { @MainActor in
                        guard self?.webView === view else { return }
                        self?.loading = view.isLoading
                    }
                },
                view.observe(\.canGoBack, options: [.new]) { [weak self] view, _ in
                    Task { @MainActor in
                        guard self?.webView === view else { return }
                        self?.canGoBack = view.canGoBack
                    }
                },
                view.observe(\.canGoForward, options: [.new]) { [weak self] view, _ in
                    Task { @MainActor in
                        guard self?.webView === view else { return }
                        self?.canGoForward = view.canGoForward
                    }
                }
            ]
            webView = view
            view.load(URLRequest(url: address.entryURL))
        } catch { message = "This saved server address is invalid. Remove the connection and add it again." }
    }

    func reload() {
        message = nil
        if let webView, webView.url != nil { webView.reload() }
        else if let profile { connect(profile) }
    }

    func clearSession() async {
        guard let profile else { return }
        connect(nil)
        let currentGeneration = generation
        let store = WKWebsiteDataStore(forIdentifier: profile.id)
        await store.removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast)
        guard generation == currentGeneration else { return }
        connect(profile)
    }

    func removeData(for id: UUID) async {
        let store = WKWebsiteDataStore(forIdentifier: id)
        await store.removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast)
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard webView === self.webView, let url = action.request.url else { decisionHandler(.cancel); return }
        // Subframes cannot navigate the app window. WebKit retains normal subresource/CORS rules.
        if action.targetFrame?.isMainFrame == false { decisionHandler(.allow); return }
        if address?.contains(url) == true {
            if action.shouldPerformDownload { decisionHandler(.download) }
            else if action.targetFrame == nil {
                decisionHandler(.cancel)
                webView.load(action.request)
            } else { decisionHandler(.allow) }
            return
        }
        // Blob URLs are needed for same-origin CSV/template exports, never for a new app page.
        if action.shouldPerformDownload, url.scheme == "blob",
           let nested = URL(string: String(url.absoluteString.dropFirst(5))), address?.contains(nested) == true {
            decisionHandler(.download)
            return
        }
        decisionHandler(.cancel)
        if action.navigationType == .linkActivated, ["https", "http"].contains(url.scheme?.lowercased() ?? ""),
           url.user == nil, url.password == nil {
            NSWorkspace.shared.open(url)
        } else {
            message = "A page tried to leave this server. External sign-in redirects are not supported in this preview; use your browser for that workflow."
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        guard webView === self.webView else { decisionHandler(.cancel); return }
        if response.isForMainFrame, !response.canShowMIMEType { decisionHandler(.download) }
        else { decisionHandler(.allow) }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { loading = false }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        showFailure(error)
    }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { showFailure(error) }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        loading = false
        message = "The web view stopped. Reload to reconnect to your server."
    }
    private func showFailure(_ error: Error) {
        let code = (error as NSError).code
        guard code != NSURLErrorCancelled else { return }
        loading = false
        switch code {
        case NSURLErrorServerCertificateUntrusted, NSURLErrorServerCertificateHasBadDate,
             NSURLErrorServerCertificateHasUnknownRoot, NSURLErrorSecureConnectionFailed:
            message = "The server's secure connection could not be verified. Check its certificate and your Mac's trust settings."
        default:
            message = "Could not load this server. Check its address, network connection, and whether CollectZ is running, then retry."
        }
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        guard webView === self.webView else { download.cancel { _ in }; return }
        downloads.append(download)
        download.delegate = self
    }
    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        guard webView === self.webView else { download.cancel { _ in }; return }
        downloads.append(download)
        download.delegate = self
    }
    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                  suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        guard downloads.contains(where: { $0 === download }) else { completionHandler(nil); return }
        let panel = NSSavePanel()
        panel.delegate = self
        activePanels.append(panel)
        panel.nameFieldStringValue = (suggestedFilename as NSString).lastPathComponent
        panel.canCreateDirectories = true
        let currentGeneration = generation
        panel.begin { [weak self] result in
            self?.activePanels.removeAll { $0 === panel }
            guard self?.generation == currentGeneration, result == .OK, let url = panel.url else {
                completionHandler(nil)
                return
            }
            // Revalidate after the dialog too, in case the destination changed while open.
            do {
                try DownloadDestination.validate(url)
                completionHandler(url)
            } catch {
                self?.message = error.localizedDescription
                completionHandler(nil)
            }
        }
    }
    func panel(_ sender: Any, validate url: URL) throws {
        try DownloadDestination.validate(url)
    }

    func downloadDidFinish(_ download: WKDownload) { downloads.removeAll { $0 === download } }
    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        guard downloads.contains(where: { $0 === download }) else { return }
        downloads.removeAll { $0 === download }
        if (error as NSError).code != NSURLErrorCancelled { message = "Download failed. Retry the export from CollectZ." }
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        guard webView === self.webView else { completionHandler(nil); return }
        let panel = NSOpenPanel()
        activePanels.append(panel)
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.canChooseFiles = true
        let currentGeneration = generation
        panel.begin { [weak self] result in
            self?.activePanels.removeAll { $0 === panel }
            guard self?.generation == currentGeneration else { completionHandler(nil); return }
            completionHandler(result == .OK ? panel.urls : nil)
        }
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let alert = NSAlert()
        alert.messageText = "Message from CollectZ"
        alert.informativeText = message
        alert.addButton(withTitle: "OK")
        alert.runModal()
        completionHandler()
    }
    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = NSAlert()
        alert.messageText = "Confirm in CollectZ"
        alert.informativeText = message
        alert.addButton(withTitle: "Continue")
        alert.addButton(withTitle: "Cancel")
        completionHandler(alert.runModal() == .alertFirstButtonReturn)
    }
}
