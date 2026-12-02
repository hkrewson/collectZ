import Foundation

public enum DownloadDestinationError: LocalizedError {
    case alreadyExists
    case invalidLocation

    public var errorDescription: String? {
        switch self {
        case .alreadyExists:
            return "A file already exists at this destination. Choose a different filename; CollectZ does not overwrite downloads."
        case .invalidLocation:
            return "Choose a local file in an existing folder."
        }
    }
}

public enum DownloadDestination {
    public static func validate(_ url: URL, fileManager: FileManager = .default) throws {
        guard url.isFileURL, !url.lastPathComponent.isEmpty else {
            throw DownloadDestinationError.invalidLocation
        }
        // attributesOfItem sees a dangling symlink too; fileExists follows its target.
        if fileManager.fileExists(atPath: url.path) ||
            (try? fileManager.attributesOfItem(atPath: url.path)) != nil {
            throw DownloadDestinationError.alreadyExists
        }
        var isDirectory: ObjCBool = false
        guard fileManager.fileExists(atPath: url.deletingLastPathComponent().path, isDirectory: &isDirectory),
              isDirectory.boolValue else { throw DownloadDestinationError.invalidLocation }
    }
}
