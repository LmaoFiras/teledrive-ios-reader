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
}
