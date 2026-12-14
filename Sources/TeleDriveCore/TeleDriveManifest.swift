import Foundation

public struct TeleDriveManifest: Decodable, Equatable {
    public let version: Int
    public let fileId: String
    public let name: String
    public let folderPath: String
    public let folderId: String?
    public let mimeType: String
    public let sizeBytes: Int64
    public let contentHash: String?
    public let hidden: Bool
    public let archived: Bool
    public let favorite: Bool
    public let trashedAt: Int64?
    public let encrypted: Bool
    public let createdAt: Int64
    public let modifiedAt: Int64
    public let width: Int?
    public let height: Int?
    public let durationMs: Int64?
    public let partCount: Int
    public let partIndex: Int
    public let partOffset: Int64
    public let partSize: Int64
    public let iconFileId: String?

    enum CodingKeys: String, CodingKey {
        case version = "v", fileId = "id", name = "n", folderPath = "p"
        case folderId = "fid", mimeType = "m", sizeBytes = "s", contentHash = "h"
        case hidden = "hd", archived = "ar", favorite = "fv", trashedAt = "tr"
        case encrypted = "e", createdAt = "ct", modifiedAt = "mt"
        case width = "w", height = "ht", durationMs = "d"
        case partCount = "pc", partIndex = "pi", partOffset = "po", partSize = "ps"
        case iconFileId = "icon"
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        version = try c.decodeIfPresent(Int.self, forKey: .version) ?? 1
        fileId = try c.decode(String.self, forKey: .fileId)
        name = try c.decode(String.self, forKey: .name)
        folderPath = try c.decodeIfPresent(String.self, forKey: .folderPath) ?? ""
        folderId = try c.decodeIfPresent(String.self, forKey: .folderId)
        mimeType = try c.decodeIfPresent(String.self, forKey: .mimeType) ?? "application/octet-stream"
        sizeBytes = try c.decodeIfPresent(Int64.self, forKey: .sizeBytes) ?? 0
        contentHash = try c.decodeIfPresent(String.self, forKey: .contentHash)
        hidden = try c.decodeIfPresent(Bool.self, forKey: .hidden) ?? false
        archived = try c.decodeIfPresent(Bool.self, forKey: .archived) ?? false
        favorite = try c.decodeIfPresent(Bool.self, forKey: .favorite) ?? false
        trashedAt = try c.decodeIfPresent(Int64.self, forKey: .trashedAt)
        encrypted = try c.decodeIfPresent(Bool.self, forKey: .encrypted) ?? false
        createdAt = try c.decodeIfPresent(Int64.self, forKey: .createdAt) ?? 0
        modifiedAt = try c.decodeIfPresent(Int64.self, forKey: .modifiedAt) ?? createdAt
        width = try c.decodeIfPresent(Int.self, forKey: .width)
        height = try c.decodeIfPresent(Int.self, forKey: .height)
        durationMs = try c.decodeIfPresent(Int64.self, forKey: .durationMs)
        partCount = try c.decodeIfPresent(Int.self, forKey: .partCount) ?? 0
        partIndex = try c.decodeIfPresent(Int.self, forKey: .partIndex) ?? 0
        partOffset = try c.decodeIfPresent(Int64.self, forKey: .partOffset) ?? 0
        partSize = try c.decodeIfPresent(Int64.self, forKey: .partSize) ?? 0
        iconFileId = try c.decodeIfPresent(String.self, forKey: .iconFileId)
    }
}

public enum TeleDriveManifestCodec {
    public static func decode(caption: String, sharedKey: Data?, ownDriveKey: Data?) throws -> TeleDriveManifest {
        let payload: Data
        if caption.hasPrefix("td1:") {
            payload = Data(caption.dropFirst(4).utf8)
        } else if caption.hasPrefix("tde1:") {
            guard let sharedKey else { throw TeleDriveFormatError.invalidKey }
            payload = try TeleDriveCrypto.decryptBlob(
                key: sharedKey,
                blob: Data(base64Encoded: String(caption.dropFirst(5))) ?? Data()
            )
        } else if caption.hasPrefix("tdk1:") {
            guard let ownDriveKey else { throw TeleDriveFormatError.invalidKey }
            payload = try TeleDriveCrypto.decryptBlob(
                key: ownDriveKey,
                blob: Data(base64Encoded: String(caption.dropFirst(5))) ?? Data()
            )
        } else {
            throw TeleDriveFormatError.malformedData
        }
        do {
            return try JSONDecoder().decode(TeleDriveManifest.self, from: payload)
        } catch {
            throw TeleDriveFormatError.malformedData
        }
    }
}

public struct TeleDrivePart: Equatable {
    public let index: Int
    public let plaintextOffset: Int64
    public let plaintextSize: Int64
    public let telegramFileId: String
}

public enum TeleDriveParts {
    public static let maximumPartSize: Int64 = 512 * 1024 * 1024

    public static func partCount(for totalSize: Int64) -> Int {
        guard totalSize > 0 else { return 1 }
        return Int((totalSize + maximumPartSize - 1) / maximumPartSize)
    }

    public static func offset(for index: Int) -> Int64 {
        Int64(index) * maximumPartSize
    }

    public static func size(for index: Int, totalSize: Int64) -> Int64 {
        max(0, min(maximumPartSize, totalSize - offset(for: index)))
    }

    public static func index(forPlaintextOffset offset: Int64) -> Int {
        Int(offset / maximumPartSize)
    }
}
