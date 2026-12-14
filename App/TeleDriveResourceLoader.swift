import AVFoundation
import Foundation
import UniformTypeIdentifiers

final class TeleDriveResourceLoader: NSObject, AVAssetResourceLoaderDelegate {
    private let file: ReaderFile
    private let session: TelegramSession
    private var salts: [String: Data] = [:]
    private let saltQueue = DispatchQueue(label: "com.firas.teledrive.salt-cache")

    init(file: ReaderFile, session: TelegramSession) {
        self.file = file
        self.session = session
    }

    func resourceLoader(
        _ resourceLoader: AVAssetResourceLoader,
        shouldWaitForLoadingOfRequestedResource loadingRequest: AVAssetResourceLoadingRequest
    ) -> Bool {
        Task {
            do {
                if let info = loadingRequest.contentInformationRequest {
                    info.contentType = UTType(filenameExtension: URL(fileURLWithPath: file.name).pathExtension)?.identifier
                        ?? UTType.movie.identifier
                    info.contentLength = file.size
                    info.isByteRangeAccessSupported = true
                }

                if let request = loadingRequest.dataRequest {
                    let offset = request.currentOffset > 0 ? request.currentOffset : request.requestedOffset
                    let remaining = request.requestsAllDataToEndOfResource
                        ? max(0, file.size - offset)
                        : Int64(request.requestedLength)
                    var cursor = offset
                    let end = offset + remaining
                    while cursor < end {
                        let sliceCount = min(Int64(TeleDriveCrypto.chunkSize), end - cursor)
                        let bytes = try await readPlaintext(offset: cursor, count: sliceCount)
                        guard !bytes.isEmpty else { throw loaderError("The encrypted stream ended before the requested range.") }
                        request.respond(with: bytes)
                        cursor += Int64(bytes.count)
                    }
                }
                loadingRequest.finishLoading()
            } catch {
                loadingRequest.finishLoading(with: error)
            }
        }
        return true
    }

    private func readPlaintext(offset: Int64, count: Int64) async throws -> Data {
        guard file.encrypted else {
            throw loaderError("This archive item is not encrypted; refusing to stream it in this private reader.")
        }
        guard offset >= 0, count >= 0, offset + count <= file.size else {
            throw loaderError("The player requested an invalid byte range.")
        }

        var output = Data()
        output.reserveCapacity(Int(count))
        var cursor = offset
        let end = offset + count

        while cursor < end {
            guard let part = file.parts.first(where: {
                cursor >= $0.plaintextOffset && cursor < $0.plaintextOffset + $0.plaintextSize
            }) else {
                throw loaderError("The archive is missing a part required for this seek.")
            }

            let withinPart = cursor - part.plaintextOffset
            let frameIndex = UInt32(withinPart / Int64(TeleDriveCrypto.chunkSize))
            let framePlainStart = Int64(frameIndex) * Int64(TeleDriveCrypto.chunkSize)
            let frameOffset = withinPart - framePlainStart
            let frameStart = Int64(TeleDriveCrypto.encryptedFrameOffset(frameIndex))

            let salt: Data
            if let cached = saltQueue.sync(execute: { salts[part.remoteFileId] }) {
                salt = cached
            } else {
                let header = try await session.readRemoteRange(remoteFileId: part.remoteFileId, offset: 0, count: 13)
                salt = try TeleDriveCrypto.streamSalt(fromHeader: header)
                saltQueue.sync { salts[part.remoteFileId] = salt }
            }

            let maximumStoredFrame = Int64(4 + TeleDriveCrypto.chunkSize + 16)
            let frameSpan = min(maximumStoredFrame, part.storedSize - frameStart)
            guard frameSpan >= 20 else { throw loaderError("Encrypted frame is outside the stored part.") }
            let frameBytes = try await session.readRemoteRange(
                remoteFileId: part.remoteFileId,
                offset: frameStart,
                count: frameSpan
            )
            let marker = frameBytes.prefix(4).reduce(UInt32(0)) { ($0 << 8) | UInt32($1) }
            let sealedLength = Int64(marker & 0x7fff_ffff)
            guard sealedLength >= 16,
                  sealedLength <= Int64(TeleDriveCrypto.chunkSize + 16),
                  Int64(frameBytes.count) >= 4 + sealedLength else {
                throw loaderError("Invalid encrypted frame length.")
            }
            let authenticatedFrame = Data(frameBytes.prefix(Int(4 + sealedLength)))

            let plaintext = try TeleDriveCrypto.decryptFrame(
                key: file.contentKey,
                salt: salt,
                frameIndex: frameIndex,
                frameBytes: authenticatedFrame
            )
            guard frameOffset < Int64(plaintext.count) else {
                throw loaderError("Encrypted frame does not contain the requested byte.")
            }
            let available = Int64(plaintext.count) - frameOffset
            let partRemaining = part.plaintextSize - withinPart
            let take = min(end - cursor, min(available, partRemaining))
            guard take > 0 else { throw loaderError("The encrypted stream ended unexpectedly.") }
            output.append(plaintext.subdata(in: Int(frameOffset)..<Int(frameOffset + take)))
            cursor += take
        }
        return output
    }

    private func loaderError(_ message: String) -> NSError {
        NSError(domain: "TeleDriveReader.Stream", code: 2, userInfo: [NSLocalizedDescriptionKey: message])
    }
}
