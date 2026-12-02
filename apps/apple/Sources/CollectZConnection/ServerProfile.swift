import Foundation

public enum ConnectionError: LocalizedError {
    case invalidAddress
    case insecureRemote
    case invalidName

    public var errorDescription: String? {
        switch self {
        case .invalidAddress:
            return "Enter a server origin, such as https://collectz.example.com. Leave out paths, credentials, and query parameters."
        case .insecureRemote:
            return "Use HTTPS for remote servers. HTTP is allowed only for localhost, 127.0.0.1, or [::1]."
        case .invalidName:
            return "Enter a connection name of 1–80 characters."
        }
    }
}

public struct ServerAddress: Equatable, Sendable {
    public let url: URL

    // The origin root is CollectZ's explicit login page. Enter through the protected
    // dashboard so the server can restore a valid cookie or redirect to login.
    public var entryURL: URL { url.appendingPathComponent("dashboard") }

    public init(_ input: String) throws {
        let text = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.contains(where: { $0.isWhitespace || $0.isNewline }),
              var parts = URLComponents(string: text),
              let scheme = parts.scheme?.lowercased(), ["http", "https"].contains(scheme),
              let rawHost = parts.host, !rawHost.isEmpty,
              parts.user == nil, parts.password == nil,
              parts.query == nil, parts.fragment == nil,
              parts.path.isEmpty || parts.path == "/",
              parts.port == nil || (1...65535).contains(parts.port!) else {
            throw ConnectionError.invalidAddress
        }
        let host = rawHost.lowercased()
        if scheme == "http" && !["localhost", "127.0.0.1", "[::1]", "::1"].contains(host) {
            throw ConnectionError.insecureRemote
        }
        parts.scheme = scheme
        parts.host = host
        if parts.port == (scheme == "https" ? 443 : 80) { parts.port = nil }
        parts.path = "/"
        guard let url = parts.url else { throw ConnectionError.invalidAddress }
        self.url = url
    }

    public func contains(_ candidate: URL) -> Bool {
        guard candidate.user == nil, candidate.password == nil,
              candidate.scheme?.lowercased() == url.scheme?.lowercased(),
              candidate.host?.lowercased() == url.host?.lowercased() else { return false }
        func port(_ value: URL) -> Int { value.port ?? (value.scheme == "https" ? 443 : 80) }
        return port(candidate) == port(url)
    }
}

public struct ServerProfile: Identifiable, Codable, Equatable, Sendable {
    public let id: UUID
    public var name: String
    public let address: String

    public init(id: UUID = UUID(), name: String, address: String) throws {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed.count <= 80,
              !trimmed.contains(where: { $0.isNewline }) else { throw ConnectionError.invalidName }
        self.id = id
        self.name = trimmed
        self.address = try ServerAddress(address).url.absoluteString
    }

    // Decode through validation too; persisted preferences are not trusted input.
    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        try self.init(id: values.decode(UUID.self, forKey: .id),
                      name: values.decode(String.self, forKey: .name),
                      address: values.decode(String.self, forKey: .address))
    }
}
