import Foundation
import CollectZConnection

@MainActor
final class ConnectionStore: ObservableObject {
    @Published private(set) var profiles: [ServerProfile] = []
    @Published var selectedID: UUID? {
        didSet { defaults.set(selectedID?.uuidString, forKey: "selectedConnection") }
    }
    @Published var storageError: String?
    private let defaults: UserDefaults

    var selected: ServerProfile? { profiles.first { $0.id == selectedID } }

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        if let data = defaults.data(forKey: "serverProfiles") {
            do {
                profiles = try JSONDecoder().decode([ServerProfile].self, from: data)
                guard Set(profiles.map(\.id)).count == profiles.count else { throw ConnectionError.invalidAddress }
            } catch {
                profiles = []
                storageError = "Saved connections could not be read. Add your server again. Your server data has not changed."
            }
        }
        if let saved = defaults.string(forKey: "selectedConnection"), let id = UUID(uuidString: saved),
           profiles.contains(where: { $0.id == id }) { selectedID = id }
    }

    func add(_ profile: ServerProfile) {
        profiles.append(profile)
        persist()
        selectedID = profile.id
    }

    func remove(_ profile: ServerProfile) {
        if selectedID == profile.id { selectedID = nil }
        profiles.removeAll { $0.id == profile.id }
        persist()
    }

    private func persist() {
        // Only validated names, origins, and random profile IDs. Never app-owned passwords/tokens.
        do { defaults.set(try JSONEncoder().encode(profiles), forKey: "serverProfiles") }
        catch { storageError = "Connections could not be saved." }
    }
}
