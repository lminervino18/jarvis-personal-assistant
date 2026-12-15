// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "JarvisScan",
    platforms: [.iOS(.v18), .macOS(.v15)],
    products: [
        .library(name: "JarvisScan", targets: ["JarvisScan"]),
    ],
    targets: [
        .target(
            name: "JarvisScan",
            swiftSettings: [.swiftLanguageMode(.v5)]
        ),
        .testTarget(
            name: "JarvisScanTests",
            dependencies: ["JarvisScan"],
            swiftSettings: [.swiftLanguageMode(.v5)]
        ),
    ]
)
