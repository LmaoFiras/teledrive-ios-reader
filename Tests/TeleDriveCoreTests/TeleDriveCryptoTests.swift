import XCTest
import Crypto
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

    func testDecryptsTeleDriveAuthenticatedFrame() throws {
        let keyData = Data((0..<32).map(UInt8.init))
        let salt = Data((40..<48).map(UInt8.init))
        let plaintext = Data("TeleDrive frame compatibility".utf8)
        let index: UInt32 = 3

        var nonceData = salt
        nonceData.append(contentsOf: [0, 0, 0, UInt8(index)])
        let nonce = try AES.GCM.Nonce(data: nonceData)

        let aad = Data([0, 0, 0, 1, 0, 0, 0, UInt8(index), 1])
        let sealed = try AES.GCM.seal(
            plaintext,
            using: SymmetricKey(data: keyData),
            nonce: nonce,
            authenticating: aad
        )
        let cipherAndTag = sealed.ciphertext + sealed.tag
        let marker = UInt32(cipherAndTag.count) | 0x8000_0000
        var frame = Data([
            UInt8((marker >> 24) & 0xff),
            UInt8((marker >> 16) & 0xff),
            UInt8((marker >> 8) & 0xff),
            UInt8(marker & 0xff)
        ])
        frame.append(cipherAndTag)

        let decoded = try TeleDriveCrypto.decryptFrame(
            key: keyData,
            salt: salt,
            frameIndex: index,
            frameBytes: frame
        )
        XCTAssertEqual(decoded, plaintext)
    }

    func testFrameAuthenticationRejectsTampering() throws {
        let keyData = Data(repeating: 7, count: 32)
        let salt = Data(repeating: 9, count: 8)
        let plaintext = Data("authenticated bytes".utf8)
        let index: UInt32 = 0
        let nonce = try AES.GCM.Nonce(data: salt + Data([0, 0, 0, 0]))
        let aad = Data([0, 0, 0, 1, 0, 0, 0, 0, 1])
        let sealed = try AES.GCM.seal(plaintext, using: SymmetricKey(data: keyData), nonce: nonce, authenticating: aad)
        let payload = sealed.ciphertext + sealed.tag
        let marker = UInt32(payload.count) | 0x8000_0000
        var frame = Data([
            UInt8((marker >> 24) & 0xff),
            UInt8((marker >> 16) & 0xff),
            UInt8((marker >> 8) & 0xff),
            UInt8(marker & 0xff)
        ])
        frame.append(payload)
        frame[frame.count - 1] ^= 0x01

        XCTAssertThrowsError(try TeleDriveCrypto.decryptFrame(
            key: keyData,
            salt: salt,
            frameIndex: index,
            frameBytes: frame
        ))
    }


    func testDecodesTeleDriveV2KeyBackupFixture() throws {
        let encoded = "VERLQgIBAAAnEBAREhMUFRYXGBkaGxwdHh8AB2ZpeHR1cmUgISIjJCUmJygpKismmsclT0FxHO4XHrzq8s5IaDbZ5VFhVaZn6gX8nFdro1SuxII0N9nh+aXQvVODlFQ="
        let blob = try XCTUnwrap(Data(base64Encoded: encoded))
        let restored = try TeleDriveCrypto.decodeKeyBackup(
            blob,
            passphrase: "correct horse battery staple"
        )
        XCTAssertEqual(restored.key, Data((0..<32).map(UInt8.init)))
        XCTAssertEqual(restored.info.hint, "fixture")
        XCTAssertTrue(restored.info.isOwnDriveKey)
    }

    func testRejectsWrongKeyBackupPassphrase() throws {
        let encoded = "VERLQgIBAAAnEBAREhMUFRYXGBkaGxwdHh8AB2ZpeHR1cmUgISIjJCUmJygpKismmsclT0FxHO4XHrzq8s5IaDbZ5VFhVaZn6gX8nFdro1SuxII0N9nh+aXQvVODlFQ="
        let blob = try XCTUnwrap(Data(base64Encoded: encoded))
        XCTAssertThrowsError(try TeleDriveCrypto.decodeKeyBackup(blob, passphrase: "wrong passphrase"))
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
