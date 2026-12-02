import XCTest
@testable import CollectZConnection

final class DownloadDestinationTests: XCTestCase {
    private var folder: URL!

    override func setUpWithError() throws {
        folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    }

    override func tearDownWithError() throws {
        try FileManager.default.removeItem(at: folder)
    }

    func testNewFileIsAcceptedWithoutCreatingIt() throws {
        let target = folder.appendingPathComponent("download.csv")
        XCTAssertNoThrow(try DownloadDestination.validate(target))
        XCTAssertFalse(FileManager.default.fileExists(atPath: target.path))
    }

    func testExistingFileAndDirectoryAreRejectedWithoutMutation() throws {
        let target = folder.appendingPathComponent("existing.csv")
        let contents = Data("preserve this file\n".utf8)
        try contents.write(to: target)
        XCTAssertThrowsError(try DownloadDestination.validate(target))
        XCTAssertEqual(try Data(contentsOf: target), contents)
        XCTAssertThrowsError(try DownloadDestination.validate(folder))
    }

    func testDanglingSymlinkCannotBecomeDownloadDestination() throws {
        let target = folder.appendingPathComponent("missing.csv")
        let link = folder.appendingPathComponent("link.csv")
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: target)
        XCTAssertThrowsError(try DownloadDestination.validate(link))
        XCTAssertFalse(FileManager.default.fileExists(atPath: target.path))
        XCTAssertEqual(try FileManager.default.destinationOfSymbolicLink(atPath: link.path), target.path)
    }

    func testNonlocalAndMissingParentDestinationsAreRejected() {
        XCTAssertThrowsError(try DownloadDestination.validate(URL(string: "https://example.com/file.csv")!))
        XCTAssertThrowsError(try DownloadDestination.validate(folder.appendingPathComponent("missing/file.csv")))
    }
}
