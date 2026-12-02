import XCTest
@testable import CollectZConnection

final class ServerAddressTests: XCTestCase {
    func testEntryRestoresSessionsThroughProtectedDashboard() throws {
        for origin in ["https://collectz.example.com", "http://localhost:3201"] {
            let address = try ServerAddress(origin)
            XCTAssertEqual(address.entryURL.path, "/dashboard")
            XCTAssertTrue(address.contains(address.entryURL))
            XCTAssertNil(address.entryURL.query)
            XCTAssertNil(address.entryURL.fragment)
        }
    }

    func testNormalizesOriginAndDefaultPort() throws {
        XCTAssertEqual(try ServerAddress("  HTTPS://COLLECTZ.example.com:443  ").url.absoluteString,
                       "https://collectz.example.com/")
        XCTAssertTrue(try ServerAddress("https://collectz.example.com").contains(
            URL(string: "https://collectz.example.com:443/library?view=grid")!))
    }

    func testRejectsEmbeddedSecretsAndNonOrigins() {
        for value in ["https://fixture:\(UUID().uuidString)@example.com", "https://example.com/?token=value",
                      "https://example.com/#token", "https://example.com/library", "file:///tmp/test",
                      "javascript:alert(1)", "example.com", "https://example.com:0", "https://example.com:65536",
                      "https://example.com/\npath"] {
            XCTAssertThrowsError(try ServerAddress(value))
        }
    }

    func testHTTPIsLoopbackOnly() throws {
        for value in ["http://localhost:3201", "http://127.0.0.1:3201", "http://[::1]:3201"] {
            XCTAssertNoThrow(try ServerAddress(value))
        }
        for value in ["http://10.0.0.2:3201", "http://collectz.local", "http://localhost.example.com",
                      "http://127.0.0.1.example.com"] {
            XCTAssertThrowsError(try ServerAddress(value))
        }
    }

    func testNavigationCannotCrossOriginOrDowngrade() throws {
        let address = try ServerAddress("https://collectz.example.com")
        for value in ["https://collectz.example.com.evil.test", "http://collectz.example.com",
                      "https://collectz.example.com:8443", "https://fixture:\(UUID().uuidString)@collectz.example.com",
                      "file:///tmp/index.html", "javascript:alert(1)"] {
            XCTAssertFalse(address.contains(URL(string: value)!))
        }
        XCTAssertTrue(address.contains(URL(string: "https://collectz.example.com/api/auth/login")!))
    }

    func testProfilesHaveIndependentPartitionIDsAndRoundTrip() throws {
        let first = try ServerProfile(name: " Home ", address: "https://collectz.example.com")
        let second = try ServerProfile(name: "Other account", address: first.address)
        XCTAssertNotEqual(first.id, second.id)
        XCTAssertEqual(first.name, "Home")
        XCTAssertEqual(try JSONDecoder().decode(ServerProfile.self, from: JSONEncoder().encode(first)), first)
        XCTAssertThrowsError(try ServerProfile(name: " ", address: first.address))
        XCTAssertThrowsError(try ServerProfile(name: String(repeating: "a", count: 81), address: first.address))
    }

    func testPersistedProfilesAreRevalidated() throws {
        let invalid = """
        {"id":"00000000-0000-0000-0000-000000000001","name":"Unsafe","address":"https://fixture:\(UUID().uuidString)@example.com"}
        """
        XCTAssertThrowsError(try JSONDecoder().decode(ServerProfile.self, from: Data(invalid.utf8)))
    }
}
