// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "CollectZApple",
    platforms: [.macOS(.v14)],
    products: [.executable(name: "CollectZMac", targets: ["CollectZMac"])],
    targets: [
        .target(name: "CollectZConnection"),
        .executableTarget(name: "CollectZMac", dependencies: ["CollectZConnection"]),
        .testTarget(name: "CollectZConnectionTests", dependencies: ["CollectZConnection"])
    ]
)
