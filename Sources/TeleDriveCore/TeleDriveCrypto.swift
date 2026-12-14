import Foundation
import CryptoKit
import CommonCrypto

public enum TeleDriveFormatError: Error, Equatable {
    case invalidHeader, unsupportedVersion, malformedData, authenticationFailed
    case invalidKey, invalidFrame, invalidPassphraseOrBackup
}

public enum TeleDriveCrypto {
    public static let chunkSize = 1_048_576
    private static let streamMagic = Data([0x54, 0x44, 0x45, 0x31])
    private static let backupMagic = Data([0x54, 0x44, 0x4B, 0x42])
    private static let streamHeaderSize = 13
    private static let finalFlag: UInt32 = 0x8000_0000

    public struct BackupInfo: Equatable {
        public let hint: String?
        public let isOwnDriveKey: Bool
    }

    public static func decryptFrame(key: Data, salt: Data, frameIndex: UInt32, frameBytes: Data) throws -> Data {
        guard key.count == 32, salt.count == 8, frameBytes.count >= 20 else {
            throw TeleDriveFormatError.invalidFrame
        }
        let marker = readUInt32BE(frameBytes, at: 0)
        let isFinal = (marker & finalFlag) != 0
        let sealedLength = Int(marker & ~finalFlag)
        guard sealedLength >= 16, sealedLength <= chunkSize + 16,
              frameBytes.count >= 4 + sealedLength else { throw TeleDriveFormatError.invalidFrame }

        var nonceData = salt
        appendUInt32BE(frameIndex, to: &nonceData)
        let nonce = try AES.GCM.Nonce(data: nonceData)
        let sealed = frameBytes.subdata(in: 4..<(4 + sealedLength))
        let ciphertext = sealed.dropLast(16)
        let tag = sealed.suffix(16)
        var aad = Data()
        appendUInt32BE(1, to: &aad)
        appendUInt32BE(frameIndex, to: &aad)
        aad.append(isFinal ? 1 : 0)

        do {
            let box = try AES.GCM.SealedBox(nonce: nonce, ciphertext: Data(ciphertext), tag: Data(tag))
            return try AES.GCM.open(box, using: SymmetricKey(data: key), authenticating: aad)
        } catch { throw TeleDriveFormatError.authenticationFailed }
    }

    public static func encryptedFrameOffset(_ frameIndex: UInt32) -> UInt64 {
        UInt64(streamHeaderSize) + UInt64(frameIndex) * UInt64(4 + chunkSize + 16)
    }

    public static func frameIndex(forPlaintextOffset offset: UInt64) -> UInt32 {
        UInt32(offset / UInt64(chunkSize))
    }

    public static func streamSalt(fromHeader header: Data) throws -> Data {
        guard header.count >= streamHeaderSize, header.prefix(4) == streamMagic, header[4] == 1 else {
            throw TeleDriveFormatError.invalidHeader
        }
        return header.subdata(in: 5..<13)
    }

    public static func decryptBlob(key: Data, blob: Data) throws -> Data {
        guard key.count == 32, blob.count > 28 else { throw TeleDriveFormatError.malformedData }
        do {
            let nonce = try AES.GCM.Nonce(data: blob.prefix(12))
            var combined = Data(nonce)
            combined.append(blob.dropFirst(12))
            let box = try AES.GCM.SealedBox(combined: combined)
            return try AES.GCM.open(box, using: SymmetricKey(data: key))
        } catch { throw TeleDriveFormatError.authenticationFailed }
    }

    public static func decodeKeyBackup(_ blob: Data, passphrase: String) throws -> (key: Data, info: BackupInfo) {
        guard blob.count >= 4 + 1 + 4 + 16 + 2 + 28, blob.prefix(4) == backupMagic else {
            throw TeleDriveFormatError.malformedData
        }
        var cursor = 4
        let version = blob[cursor]; cursor += 1
        let scope: UInt8
        if version == 1 { scope = 0 }
        else if version == 2 {
            guard cursor < blob.count else { throw TeleDriveFormatError.malformedData }
            scope = blob[cursor]; cursor += 1
        } else { throw TeleDriveFormatError.unsupportedVersion }

        guard cursor + 22 <= blob.count else { throw TeleDriveFormatError.malformedData }
        let iterations = Int(readUInt32BE(blob, at: cursor)); cursor += 4
        guard (10_000...10_000_000).contains(iterations) else { throw TeleDriveFormatError.malformedData }
        let salt = blob.subdata(in: cursor..<(cursor + 16)); cursor += 16
        let hintLength = Int(readUInt16BE(blob, at: cursor)); cursor += 2
        guard hintLength <= 512, cursor + hintLength <= blob.count else { throw TeleDriveFormatError.malformedData }
        let hintData = blob.subdata(in: cursor..<(cursor + hintLength)); cursor += hintLength
        let hint = String(data: hintData, encoding: .utf8).flatMap { $0.isEmpty ? nil : $0 }
        let derived = try pbkdf2SHA256(password: passphrase, salt: salt, iterations: iterations, keyLength: 32)
        do {
            let key = try decryptBlob(key: derived, blob: Data(blob.suffix(from: cursor)))
            return (key, BackupInfo(hint: hint, isOwnDriveKey: scope == 1))
        } catch { throw TeleDriveFormatError.invalidPassphraseOrBackup }
    }

    private static func pbkdf2SHA256(password: String, salt: Data, iterations: Int, keyLength: Int) throws -> Data {
        var output = Data(count: keyLength)
        let passwordBytes = Array(password.utf8CString)
        let status = output.withUnsafeMutableBytes { out in
            salt.withUnsafeBytes { saltBytes in
                passwordBytes.withUnsafeBufferPointer { pass in
                    CCKeyDerivationPBKDF(
                        CCPBKDFAlgorithm(kCCPBKDF2),
                        pass.baseAddress,
                        passwordBytes.count - 1,
                        saltBytes.bindMemory(to: UInt8.self).baseAddress!,
                        salt.count,
                        CCPseudoRandomAlgorithm(kCCPRFHmacAlgSHA256),
                        UInt32(iterations),
                        out.bindMemory(to: UInt8.self).baseAddress!,
                        keyLength
                    )
                }
            }
        }
        guard status == kCCSuccess else { throw TeleDriveFormatError.invalidPassphraseOrBackup }
        return output
    }

    private static func readUInt16BE(_ data: Data, at offset: Int) -> UInt16 {
        (UInt16(data[offset]) << 8) | UInt16(data[offset + 1])
    }

    private static func readUInt32BE(_ data: Data, at offset: Int) -> UInt32 {
        (UInt32(data[offset]) << 24) | (UInt32(data[offset + 1]) << 16) |
        (UInt32(data[offset + 2]) << 8) | UInt32(data[offset + 3])
    }

    private static func appendUInt32BE(_ value: UInt32, to data: inout Data) {
        data.append(UInt8((value >> 24) & 0xff))
        data.append(UInt8((value >> 16) & 0xff))
        data.append(UInt8((value >> 8) & 0xff))
        data.append(UInt8(value & 0xff))
    }
}
