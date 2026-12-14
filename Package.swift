// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "TeleDriveReader",
    platforms: [.iOS(.v16), .macOS(.v13)],
    products: [.library(name: "TeleDriveCore", targets: ["TeleDriveCore"])],
    targets: [
        .target(name: "TeleDriveCore"),
        .testTarget(name: "TeleDriveCoreTests", dependencies: ["TeleDriveCore"])
    ]
)
