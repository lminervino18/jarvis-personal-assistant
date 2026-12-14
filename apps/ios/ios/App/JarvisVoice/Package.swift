// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "JarvisVoice",
    platforms: [.iOS(.v18), .macOS(.v15)],
    products: [
        .library(name: "JarvisVoice", targets: ["JarvisVoice"]),
    ],
    targets: [
        .target(
            name: "JarvisVoice",
            resources: [.copy("Resources/silero-v6.bin")],
            swiftSettings: [.swiftLanguageMode(.v5)]
        ),
        .testTarget(
            name: "JarvisVoiceTests",
            dependencies: ["JarvisVoice"],
            resources: [.copy("fixtures")],
            swiftSettings: [.swiftLanguageMode(.v5)]
        ),
    ]
)
