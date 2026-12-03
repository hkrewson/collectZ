import AppKit
import SwiftUI
import WebKit
import CollectZConnection

@main
struct CollectZMacApp: App {
    @StateObject private var connections = ConnectionStore()
    @StateObject private var browser = BrowserSession()

    var body: some Scene {
        Window("CollectZ", id: "main") {
            ContentView(connections: connections, browser: browser)
                .frame(minWidth: 900, minHeight: 600)
        }
        .defaultSize(width: 1280, height: 850)
        .commands {
            CommandGroup(after: .toolbar) {
                Button("Reload Server") { browser.reload() }
                    .keyboardShortcut("r", modifiers: .command)
                    .disabled(connections.selected == nil)
            }
        }
    }
}

private struct ContentView: View {
    @ObservedObject var connections: ConnectionStore
    @ObservedObject var browser: BrowserSession
    @State private var adding = false
    @State private var removing: ServerProfile?
    @State private var resetting = false

    var body: some View {
        NavigationSplitView {
            List(selection: $connections.selectedID) {
                Section("Servers") {
                    ForEach(connections.profiles) { profile in
                        Label(profile.name, systemImage: "server.rack")
                            .tag(profile.id)
                            .help(profile.address)
                            .accessibilityLabel("\(profile.name) server")
                            .accessibilityValue(profile.address)
                            .contextMenu {
                                Button("Remove Connection…", role: .destructive) { removing = profile }
                            }
                    }
                }
            }
            .accessibilityIdentifier("serverList")
            .navigationSplitViewColumnWidth(min: 180, ideal: 220, max: 320)
            .safeAreaInset(edge: .bottom) {
                VStack(alignment: .leading, spacing: 10) {
                    Button { adding = true } label: { Label("Add Server", systemImage: "plus") }
                        .buttonStyle(.borderless)
                        .accessibilityIdentifier("addServer")
                    Text("Your collection stays on its server.")
                        .font(.caption).foregroundStyle(.secondary)
                }.frame(maxWidth: .infinity, alignment: .leading).padding()
            }
        } detail: {
            VStack(spacing: 0) {
                if let message = browser.message ?? connections.storageError {
                    HStack(alignment: .top) {
                        Image(systemName: "exclamationmark.triangle")
                        Text(message).textSelection(.enabled)
                        Spacer()
                        if connections.selected != nil {
                            Button("Retry") { browser.reload() }
                        }
                        Button {
                            browser.message = nil
                            connections.storageError = nil
                        } label: { Image(systemName: "xmark") }
                        .buttonStyle(.borderless).accessibilityLabel("Dismiss message")
                    }
                    .padding().background(.yellow.opacity(0.12))
                    .accessibilityElement(children: .combine)
                    .accessibilityLabel("Connection status: \(message)")
                }
                if let webView = browser.webView {
                    WebContent(webView: webView)
                        .id(ObjectIdentifier(webView))
                } else {
                    ContentUnavailableView {
                        Label("Connect to CollectZ", systemImage: "square.stack.3d.up")
                    } description: {
                        Text("Add your CollectZ server to open your collection in this app.")
                    } actions: {
                        Button("Add Server") { adding = true }.buttonStyle(.borderedProminent)
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
            .overlay(alignment: .top) {
                if browser.loading { ProgressView().controlSize(.small).padding(8).background(.regularMaterial, in: Capsule()) }
            }
            .navigationTitle(connections.selected?.name ?? "CollectZ")
            .navigationSubtitle(connections.selected?.address ?? "Server-connected preview")
            .toolbar {
                ToolbarItemGroup {
                    Button { browser.webView?.goBack() } label: { Image(systemName: "chevron.left") }
                        .disabled(!browser.canGoBack).help("Back").accessibilityLabel("Back")
                        .accessibilityIdentifier("backServer")
                    Button { browser.webView?.goForward() } label: { Image(systemName: "chevron.right") }
                        .disabled(!browser.canGoForward).help("Forward").accessibilityLabel("Forward")
                        .accessibilityIdentifier("forwardServer")
                    Button { browser.reload() } label: { Image(systemName: "arrow.clockwise") }
                        .disabled(connections.selected == nil).help("Reload server").accessibilityLabel("Reload server")
                        .accessibilityIdentifier("reloadServer")
                    Menu {
                        Button("Clear Session…", role: .destructive) { resetting = true }
                        Button("Remove Connection…", role: .destructive) { removing = connections.selected }
                    } label: { Image(systemName: "ellipsis.circle") }
                    .disabled(connections.selected == nil).accessibilityLabel("Connection options")
                    .accessibilityIdentifier("connectionOptions")
                }
            }
        }
        .onAppear { browser.connect(connections.selected) }
        .onChange(of: connections.selectedID) { _, _ in browser.connect(connections.selected) }
        .sheet(isPresented: $adding) {
            AddServerView { profile in connections.add(profile) }
        }
        .confirmationDialog("Clear this connection's session?", isPresented: $resetting, titleVisibility: .visible) {
            Button("Clear Session", role: .destructive) { Task { await browser.clearSession() } }
        } message: {
            Text("This signs you out and removes this connection's cached website data. Your collection stays on the server.")
        }
        .confirmationDialog("Remove this connection?", isPresented: Binding(
            get: { removing != nil }, set: { if !$0 { removing = nil } }
        ), titleVisibility: .visible) {
            if let profile = removing {
                Button("Remove Connection", role: .destructive) {
                    if connections.selectedID == profile.id { browser.connect(nil) }
                    connections.remove(profile)
                    removing = nil
                    Task { await browser.removeData(for: profile.id) }
                }
            }
        } message: {
            Text("The saved connection and its browser session will be removed. Nothing is deleted from your server.")
        }
    }
}

private struct AddServerView: View {
    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var address = ""
    @State private var error: String?
    let onAdd: (ServerProfile) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            Text("Add CollectZ Server").font(.title2.bold())
            Form {
                TextField("Name", text: $name, prompt: Text("Home collection"))
                    .accessibilityIdentifier("serverName")
                TextField("Server URL", text: $address, prompt: Text("https://collectz.example.com"))
                    .accessibilityIdentifier("serverURL")
            }
            Text("Use the address you normally open in your browser. Sign in on the server's login page after connecting.")
                .font(.callout).foregroundStyle(.secondary)
            Text("Local development: http://localhost:3201")
                .font(.caption).foregroundStyle(.secondary).textSelection(.enabled)
            if let error { Text(error).foregroundStyle(.red).fixedSize(horizontal: false, vertical: true) }
            HStack {
                Spacer()
                Button("Cancel") { dismiss() }.keyboardShortcut(.cancelAction)
                Button("Connect") {
                    do {
                        onAdd(try ServerProfile(name: name, address: address))
                        dismiss()
                    } catch { self.error = error.localizedDescription }
                }
                .keyboardShortcut(.defaultAction).buttonStyle(.borderedProminent)
                .accessibilityIdentifier("connectServer")
            }
        }.padding(24).frame(width: 460)
    }
}

private struct WebContent: NSViewRepresentable {
    let webView: WKWebView
    func makeNSView(context: Context) -> WKWebView {
        webView.setAccessibilityLabel("CollectZ server content")
        return webView
    }
    func updateNSView(_ nsView: WKWebView, context: Context) {}
}
