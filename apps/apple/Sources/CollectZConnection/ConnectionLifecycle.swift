import Foundation

public enum ConnectionFailureMessage {
    public static let secureConnection =
        "The server's secure connection could not be verified. Check its certificate and your Mac's trust settings."
    public static let unavailable =
        "Could not load this server. Check its address, network connection, and whether CollectZ is running, then retry."

    public static func message(forURLErrorCode code: Int) -> String? {
        if code == NSURLErrorCancelled { return nil }
        switch code {
        case NSURLErrorServerCertificateUntrusted,
             NSURLErrorServerCertificateHasBadDate,
             NSURLErrorServerCertificateHasUnknownRoot,
             NSURLErrorSecureConnectionFailed,
             NSURLErrorClientCertificateRejected,
             NSURLErrorClientCertificateRequired:
            return secureConnection
        default:
            return unavailable
        }
    }
}

public struct ConnectionGeneration: Sendable {
    private var value = UUID()

    public init() {}

    public var snapshot: UUID { value }

    @discardableResult
    public mutating func invalidate() -> UUID {
        value = UUID()
        return value
    }

    public func isCurrent(_ candidate: UUID) -> Bool { candidate == value }
}
