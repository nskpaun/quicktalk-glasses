// swift-tools-version: 6.0
import PackageDescription

// The parts of QuickTalk that do not need a phone or glasses: the conversation
// state machine, gesture recording, the API client and the glasses screen model.
let package = Package(
    name: "QuickTalkKit",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [
        .library(name: "QuickTalkKit", targets: ["QuickTalkKit"]),
    ],
    targets: [
        .target(name: "QuickTalkKit"),
        .testTarget(name: "QuickTalkKitTests", dependencies: ["QuickTalkKit"]),
    ],
    swiftLanguageModes: [.v6]
)
