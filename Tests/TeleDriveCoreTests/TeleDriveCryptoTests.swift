import XCTest
@testable import TeleDriveCore

final class TeleDriveCryptoTests: XCTestCase {
    func testFrameOffsetAndIndex() {
        XCTAssertEqual(TeleDriveCrypto.encryptedFrameOffset(0), 13)
        XCTAssertEqual(TeleDriveCrypto.encryptedFrameOffset(1), 13 + 4 + 1_048_576 + 16)
        XCTAssertEqual(TeleDriveCrypto.frameIndex(forPlaintextOffset: 0), 0)
        XCTAssertEqual(TeleDriveCrypto.frameIndex(forPlaintextOffset: 1_048_576), 1)
        XCTAssertEqual(TeleDriveCrypto.frameIndex(forPlaintextOffset: 1_048_577), 1)
    }

    func testRejectsInvalidStreamHeader() {
        XCTAssertThrowsError(try TeleDriveCrypto.streamSalt(fromHeader: Data(repeating: 0, count: 13)))
    }

    func testRejectsMalformedBackup() {
        XCTAssertThrowsError(try TeleDriveCrypto.decodeKeyBackup(Data("not a backup".utf8), passphrase: "test"))
    }

    func testDecodesPlainManifestCaption() throws {
        let json = #"{"id":"file-1","n":"clip.mp4","p":"/","m":"video/mp4","s":1234,"ct":1,"mt":2}"#
        let manifest = try TeleDriveManifestCodec.decode(caption: "td1:" + json, sharedKey: nil, ownDriveKey: nil)
        XCTAssertEqual(manifest.fileId, "file-1")
        XCTAssertEqual(manifest.name, "clip.mp4")
        XCTAssertEqual(manifest.sizeBytes, 1234)
        XCTAssertEqual(manifest.partCount, 0)
    }

    func testPartBoundaries() {
        XCTAssertEqual(TeleDriveParts.partCount(for: 0), 1)
        XCTAssertEqual(TeleDriveParts.partCount(for: 512 * 1024 * 1024), 1)
        XCTAssertEqual(TeleDriveParts.partCount(for: 512 * 1024 * 1024 + 1), 2)
        XCTAssertEqual(TeleDriveParts.index(forPlaintextOffset: 512 * 1024 * 1024), 1)
        XCTAssertEqual(TeleDriveParts.size(for: 1, totalSize: 512 * 1024 * 1024 + 1), 1)
    }
}
