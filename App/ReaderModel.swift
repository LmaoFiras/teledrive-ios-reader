import Foundation
import SwiftUI

@MainActor
final class ReaderModel: ObservableObject {
    @Published var apiId = ""
    @Published var apiHash = ""
    @Published var phone = ""
    @Published var code = ""
    @Published var password = ""
    @Published var emailAddress = ""
    @Published var emailCode = ""
    @Published var passphrase = ""
    @Published var status = "Enter Telegram API credentials to begin."
    @Published var isReady = false
    @Published var files: [ReaderFile] = []

    private var telegram: TelegramSession?

    init() {
        apiId = ReaderKeychain.readString("telegram-api-id") ?? ""
        apiHash = ReaderKeychain.readString("telegram-api-hash") ?? ""
    }

    func connect() {
        guard telegram == nil else {
            status = "Telegram connection has already been started."
            return
        }
        guard let id = Int(apiId), id > 0, !apiHash.isEmpty else {
            status = "Enter a valid API ID and API hash."
            return
        }
        do {
            try ReaderKeychain.storeString(apiId, account: "telegram-api-id")
            try ReaderKeychain.storeString(apiHash, account: "telegram-api-hash")
        } catch {
            status = "Could not store Telegram credentials securely in Keychain."
            return
        }
        let session = TelegramSession()
        telegram = session
        session.onStatus = { [weak self] text in
            Task { @MainActor in self?.status = text }
        }
        session.onReady = { [weak self] in
            Task { @MainActor in self?.isReady = true }
        }
        session.start(apiId: id, apiHash: apiHash)
    }

    func submitPhone() {
        Task { await telegram?.submitPhone(phone) }
    }

    func submitCode() {
        let submittedCode = code
        code = ""
        Task { await telegram?.submitCode(submittedCode) }
    }

    func submitPassword() {
        let submittedPassword = password
        password = ""
        Task { await telegram?.submitPassword(submittedPassword) }
    }

    func submitEmailAddress() {
        Task { await telegram?.submitEmailAddress(emailAddress) }
    }

    func submitEmailCode() {
        let submittedCode = emailCode
        emailCode = ""
        Task { await telegram?.submitEmailCode(submittedCode) }
    }

    func scanArchive() {
        let recoveryPassphrase = passphrase
        passphrase = ""
        Task {
            do {
                files = try await telegram?.findTeleDriveVideos(passphrase: recoveryPassphrase) ?? []
                status = "Found \(files.count) encrypted video files."
            } catch {
                status = "Archive scan failed: \(error.localizedDescription)"
            }
        }
    }

    func sessionForPlayback() -> TelegramSession? { telegram }
}

struct ReaderFilePart: Identifiable, Hashable {
    let index: Int
    let plaintextOffset: Int64
    let plaintextSize: Int64
    let storedSize: Int64
    let remoteFileId: String
    var id: Int { index }
}

struct ReaderFile: Identifiable, Hashable {
    let id: String
    let messageId: Int64
    let remoteFileId: String
    let name: String
    let size: Int64
    let encrypted: Bool
    let parts: [ReaderFilePart]
    let contentKey: Data
}
