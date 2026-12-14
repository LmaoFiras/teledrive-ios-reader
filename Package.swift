// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "TeleDriveReader",
    platforms: [.iOS(.v16), .macOS(.v13)],
    products: [.library(name: "TeleDriveCore", targets: ["TeleDriveCore"])],
    dependencies: [
        .package(url: "https://github.com/apple/swift-crypto", from: "3.0.0")
    ],
    targets: [
        .target(
            name: "TeleDriveCore",
            dependencies: [.product(name: "Crypto", package: "swift-crypto")]
        ),
        .testTarget(
            name: "TeleDriveCoreTests",
            dependencies: [
                "TeleDriveCore",
                .product(name: "Crypto", package: "swift-crypto")
            ]
        )
    ]
)
