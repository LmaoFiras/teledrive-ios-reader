import Foundation
import TDLibKit

private actor AsyncRangeLock {
    private var isLocked = false
    private var waiters: [CheckedContinuation<Void, Never>] = []

    func acquire() async {
        if !isLocked {
            isLocked = true
            return
        }
        await withCheckedContinuation { continuation in
            waiters.append(continuation)
        }
    }

    func release() {
        if waiters.isEmpty {
            isLocked = false
        } else {
            waiters.removeFirst().resume()
        }
    }
}

@MainActor
final class TelegramSession {
    var onStatus: ((String) -> Void)?
    var onReady: (() -> Void)?

    private let manager = TDLibClientManager()
    private var client: TDLibClient?
    private var api: TdApi?
    private var pendingApiId = 0
    private var pendingApiHash = ""
    private var resolvedFileIds: [String: Int] = [:]
    private var rangeLocks: [String: AsyncRangeLock] = [:]

    func start(apiId: Int, apiHash: String) {
        pendingApiId = apiId
        pendingApiHash = apiHash
        let client = manager.createClient { [weak self] data, client in
            guard let update = try? client.decoder.decode(Update.self, from: data) else { return }
            if case .updateAuthorizationState(let updateState) = update {
                Task { @MainActor in await self?.handle(updateState.authorizationState) }
            }
        }
        self.client = client
        self.api = TdApi(client: client)
        onStatus?("Starting secure Telegram connection…")
    }

    private func handle(_ state: AuthorizationState) async {
        guard let api else { return }
        do {
            switch state {
            case .authorizationStateWaitTdlibParameters:
                let root = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
                    .appendingPathComponent("TeleDriveReader", isDirectory: true)
                let db = root.appendingPathComponent("db", isDirectory: true)
                let files = root.appendingPathComponent("files", isDirectory: true)
                try FileManager.default.createDirectory(at: db, withIntermediateDirectories: true)
                try FileManager.default.createDirectory(at: files, withIntermediateDirectories: true)
                try await api.setTdlibParameters(
                    apiHash: pendingApiHash,
                    apiId: pendingApiId,
                    applicationVersion: "1.0",
                    databaseDirectory: db.path,
                    databaseEncryptionKey: try ReaderKeychain.tdlibDatabaseKey(),
                    deviceModel: "iPhone",
                    filesDirectory: files.path,
                    systemLanguageCode: Locale.current.language.languageCode?.identifier ?? "en",
                    systemVersion: ProcessInfo.processInfo.operatingSystemVersionString,
                    useChatInfoDatabase: true,
                    useFileDatabase: true,
                    useMessageDatabase: true,
                    useSecretChats: false,
                    useTestDc: false
                )
                onStatus?("Telegram initialized. Enter your phone number.")
            case .authorizationStateWaitPhoneNumber:
                onStatus?("Enter your Telegram phone number.")
            case .authorizationStateWaitCode:
                onStatus?("Enter the Telegram login code.")
            case .authorizationStateWaitPassword:
                onStatus?("Enter your Telegram two-step verification password.")
            case .authorizationStateReady:
                onStatus?("Telegram connected. Ready to scan your private TeleDrive channel.")
                onReady?()
            case .authorizationStateWaitEmailAddress:
                onStatus?("Enter the email address requested by Telegram.")
            case .authorizationStateWaitEmailCode:
                onStatus?("Enter the Telegram code sent to your email address.")
            case .authorizationStateWaitOtherDeviceConfirmation:
                onStatus?("Telegram QR sign-in is not yet supported.")
            case .authorizationStateWaitRegistration:
                onStatus?("This Telegram account needs registration before it can continue.")
            case .authorizationStateClosing, .authorizationStateClosed:
                onStatus?("Telegram connection closed.")
            case .authorizationStateLoggingOut:
                onStatus?("Telegram is signing out.")
            case .authorizationStateWaitPremiumPurchase:
                onStatus?("Telegram requires a Premium purchase to continue.")
            }
        } catch {
            onStatus?("Telegram error: \(error.localizedDescription)")
        }
    }

    func submitPhone(_ phone: String) async {
        do { try await api?.setAuthenticationPhoneNumber(phoneNumber: phone, settings: nil) }
        catch { onStatus?("Phone sign-in error: \(error.localizedDescription)") }
    }

    func submitCode(_ code: String) async {
        do { try await api?.checkAuthenticationCode(code: code) }
        catch { onStatus?("Code error: \(error.localizedDescription)") }
    }

    func submitPassword(_ password: String) async {
        do { try await api?.checkAuthenticationPassword(password: password) }
        catch { onStatus?("Password error: \(error.localizedDescription)") }
    }

    func submitEmailAddress(_ email: String) async {
        do { try await api?.setAuthenticationEmailAddress(emailAddress: email) }
        catch { onStatus?("Email sign-in error: \(error.localizedDescription)") }
    }

    func submitEmailCode(_ code: String) async {
        let authentication = EmailAddressAuthentication.emailAddressAuthenticationCode(
            EmailAddressAuthenticationCode(code: code)
        )
        do { try await api?.checkAuthenticationEmailCode(code: authentication) }
        catch { onStatus?("Email code error: \(error.localizedDescription)") }
    }

    func findTeleDriveVideos(passphrase: String) async throws -> [ReaderFile] {
        guard let api else { throw readerError("Telegram is not connected.") }
        guard !passphrase.isEmpty else { throw readerError("Enter the TeleDrive recovery passphrase.") }

        onStatus?("Locating the existing private TeleDrive channel…")
        var candidateIds = Set<Int64>()
        if let found = try? await api.searchChatsOnServer(query: "TeleDrive", limit: 50, typeFilter: nil) {
            candidateIds.formUnion(found.chatIds)
        }
        if let found = try? await api.searchChats(query: "TeleDrive", limit: 50) {
            candidateIds.formUnion(found.chatIds)
        }
        for list in [ChatList.chatListMain, ChatList.chatListArchive] {
            _ = try? await api.loadChats(chatList: list, limit: 100)
            if let chats = try? await api.getChats(chatList: list, limit: 1000) {
                candidateIds.formUnion(chats.chatIds)
            }
        }

        var storageChatId: Int64?
        for chatId in candidateIds {
            guard let chat = try? await api.getChat(chatId: chatId),
                  case .chatTypeSupergroup(let group) = chat.type,
                  group.isChannel else { continue }
            guard chat.title == "TeleDrive" || chat.title.hasPrefix("TeleDrive ") else { continue }
            guard let fullInfo = try? await api.getSupergroupFullInfo(supergroupId: group.supergroupId),
                  fullInfo.description.contains("#teledrive-storage"),
                  case .chatMemberStatusCreator = fullInfo.status,
                  fullInfo.usernames?.activeUsernames.isEmpty ?? true else { continue }
            storageChatId = chatId
            break
        }
        guard let chatId = storageChatId else {
            throw readerError("I couldn't verify a private TeleDrive channel with its official storage marker. No channel or archive was changed.")
        }

        onStatus?("Reading the encrypted archive index…")
        var history: [Message] = []
        var seenMessageIds = Set<Int64>()
        var fromId: Int64 = 0
        for _ in 0..<100 {
            let page = try await api.getChatHistory(
                chatId: chatId,
                fromMessageId: fromId,
                limit: 100,
                offset: 0,
                onlyLocal: false
            )
            let batch = page.messages ?? []
            if batch.isEmpty { break }
            history.append(contentsOf: batch.filter { seenMessageIds.insert($0.id).inserted })
            let oldest = batch.map(\.id).min() ?? 0
            if oldest == 0 || oldest == fromId { break }
            fromId = oldest
            if history.count >= 10_000 { break }
        }

        onStatus?("Restoring the local decryption key…")
        var backupRemoteId: String?
        for message in history {
            guard case .messageDocument(let documentMessage) = message.content else { continue }
            if documentMessage.caption.text.contains("#teledrive-keybackup") {
                backupRemoteId = documentMessage.document.document.remote.id
                break
            }
        }
        guard let backupRemoteId, !backupRemoteId.isEmpty else {
            throw readerError("The TeleDrive key-backup message wasn't found in the verified channel.")
        }

        let remoteBackup = try await api.getRemoteFile(fileType: nil, remoteFileId: backupRemoteId)
        let downloadedBackup = try await api.downloadFile(
            fileId: remoteBackup.id,
            priority: 32,
            offset: 0,
            limit: 0,
            synchronous: true
        )
        let backupPath = downloadedBackup.local.path
        guard !backupPath.isEmpty else { throw readerError("Telegram did not provide the small key-backup file.") }
        let backupData = try Data(contentsOf: URL(fileURLWithPath: backupPath))
        let restored = try await Task.detached(priority: .userInitiated) {
            try TeleDriveCrypto.decodeKeyBackup(backupData, passphrase: passphrase)
        }.value
        guard restored.key.count == 32 else {
            throw readerError("The recovered TeleDrive key has an unexpected length.")
        }
        let ownDriveKey = restored.info.isOwnDriveKey ? restored.key : nil
        let sharedKey = restored.info.isOwnDriveKey ? nil : restored.key

        onStatus?("Decrypting file names and building the video list…")
        var grouped: [String: (TeleDriveManifest, [ReaderFilePart])] = [:]
        for message in history {
            let caption: String
            let remoteId: String
            let fileName: String
            let mimeType: String
            let storedSize: Int64
            switch message.content {
            case .messageDocument(let value):
                caption = value.caption.text
                remoteId = value.document.document.remote.id
                fileName = value.document.fileName
                mimeType = value.document.mimeType
                storedSize = value.document.document.size > 0 ? value.document.document.size : value.document.document.expectedSize
            case .messageVideo(let value):
                caption = value.caption.text
                remoteId = value.video.video.remote.id
                fileName = value.video.fileName
                mimeType = value.video.mimeType
                storedSize = value.video.video.size > 0 ? value.video.video.size : value.video.video.expectedSize
            default:
                continue
            }
            guard !remoteId.isEmpty else { continue }
            guard let manifest = try? TeleDriveManifestCodec.decode(
                caption: caption,
                sharedKey: sharedKey,
                ownDriveKey: ownDriveKey
            ) else { continue }

            let isVideo = manifest.mimeType.lowercased().hasPrefix("video/") ||
                fileName.lowercased().hasSuffix(".mp4") ||
                fileName.lowercased().hasSuffix(".mov") ||
                mimeType.lowercased().hasPrefix("video/")
            guard isVideo, manifest.encrypted else { continue }
            let partSize = manifest.partSize > 0 ? manifest.partSize : manifest.sizeBytes
            let part = ReaderFilePart(
                index: manifest.partIndex,
                plaintextOffset: manifest.partOffset,
                plaintextSize: partSize,
                storedSize: storedSize,
                remoteFileId: remoteId
            )
            if var existing = grouped[manifest.fileId] {
                existing.1.append(part)
                grouped[manifest.fileId] = existing
            } else {
                grouped[manifest.fileId] = (manifest, [part])
            }
        }

        let files = grouped.values.compactMap { manifest, parts -> ReaderFile? in
            let sorted = parts.sorted { $0.index < $1.index }
            guard !sorted.isEmpty else { return nil }
            let expected = manifest.partCount > 0 ? manifest.partCount : 1
            guard sorted.count == expected,
                  sorted.map(\.index) == Array(0..<expected) else { return nil }
            var expectedOffset: Int64 = 0
            for part in sorted {
                guard part.plaintextOffset == expectedOffset else { return nil }
                expectedOffset += part.plaintextSize
            }
            guard expectedOffset == manifest.sizeBytes else { return nil }
            return ReaderFile(
                id: manifest.fileId,
                messageId: 0,
                remoteFileId: sorted[0].remoteFileId,
                name: manifest.name,
                size: manifest.sizeBytes,
                encrypted: manifest.encrypted,
                parts: sorted,
                contentKey: restored.key
            )
        }
        .sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }

        guard !files.isEmpty else {
            throw readerError("The channel was verified and the key restored, but no complete video manifests were found.")
        }
        return files
    }

    func readRemoteRange(remoteFileId: String, offset: Int64, count: Int64) async throws -> Data {
        let lock = rangeLocks[remoteFileId] ?? AsyncRangeLock()
        rangeLocks[remoteFileId] = lock
        await lock.acquire()
        do {
            let data = try await fetchRemoteRange(remoteFileId: remoteFileId, offset: offset, count: count)
            await lock.release()
            return data
        } catch {
            await lock.release()
            throw error
        }
    }

    private func fetchRemoteRange(remoteFileId: String, offset: Int64, count: Int64) async throws -> Data {
        guard let api else { throw readerError("Telegram is not connected.") }
        guard offset >= 0, count > 0, count <= 1_100_000 else {
            throw readerError("Invalid encrypted byte-range request.")
        }
        let fileId: Int
        if let cached = resolvedFileIds[remoteFileId] {
            fileId = cached
        } else {
            let remote = try await api.getRemoteFile(fileType: nil, remoteFileId: remoteFileId)
            fileId = remote.id
            resolvedFileIds[remoteFileId] = fileId
        }
        _ = try await api.downloadFile(
            fileId: fileId,
            priority: 32,
            offset: offset,
            limit: count,
            synchronous: false
        )

        for _ in 0..<120 {
            let current = try await api.getFile(fileId: fileId)
            let local = current.local
            let availableStart = local.downloadOffset
            let availableEnd = availableStart + local.downloadedPrefixSize
            if local.isDownloadingCompleted || (offset >= availableStart && offset + count <= availableEnd) {
                let part = try await api.readFilePart(fileId: fileId, offset: offset, count: count)
                guard Int64(part.data.count) == count else {
                    throw readerError("Telegram returned an incomplete encrypted byte range.")
                }
                return part.data
            }
            try await Task.sleep(nanoseconds: 250_000_000)
        }
        throw readerError("Timed out waiting for Telegram to buffer the encrypted byte range.")
    }

    private func readerError(_ message: String) -> NSError {
        NSError(domain: "TeleDriveReader", code: 1001, userInfo: [NSLocalizedDescriptionKey: message])
    }
}
