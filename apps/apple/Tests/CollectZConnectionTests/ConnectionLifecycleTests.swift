import XCTest
@testable import CollectZConnection

final class ConnectionLifecycleTests: XCTestCase {
    func testTLSFailuresUseOneActionableMessage() {
        let tlsCodes = [
            NSURLErrorServerCertificateUntrusted,
            NSURLErrorServerCertificateHasBadDate,
            NSURLErrorServerCertificateHasUnknownRoot,
            NSURLErrorSecureConnectionFailed,
            NSURLErrorClientCertificateRejected,
            NSURLErrorClientCertificateRequired
        ]
        for code in tlsCodes {
            XCTAssertEqual(ConnectionFailureMessage.message(forURLErrorCode: code),
                           ConnectionFailureMessage.secureConnection)
        }
    }

    func testCancellationIsSilentAndNetworkFailureIsRecoverable() {
        XCTAssertNil(ConnectionFailureMessage.message(forURLErrorCode: NSURLErrorCancelled))
        XCTAssertEqual(ConnectionFailureMessage.message(forURLErrorCode: NSURLErrorCannotConnectToHost),
                       ConnectionFailureMessage.unavailable)
    }

    func testConnectionChangeInvalidatesPendingTransferCallbacks() {
        var generation = ConnectionGeneration()
        let pendingTransfer = generation.snapshot
        XCTAssertTrue(generation.isCurrent(pendingTransfer))
        generation.invalidate()
        XCTAssertFalse(generation.isCurrent(pendingTransfer))
        XCTAssertTrue(generation.isCurrent(generation.snapshot))
    }
}
