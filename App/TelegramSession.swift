import Foundation
import TDLibKit

@MainActor
final class TelegramSession {
    var onStatus: ((String) -> Void)?
    var onReady: (() -> Void)?

    private let manager = TDLibClientManager()
    private var client: TDLibClient?
    private var api: TdApi?
    private var pendingApiId = 0
    private var pendingApiHash = ""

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
                    databaseEncryptionKey: nil,
                    deviceModel: "iPhone",
                    filesDirectory: files.path,
                    systemLanguageCode: Locale.current.identifier,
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
                onStatus?("Telegram connected. Searching for the TeleDrive channel.")
                onReady?()
            case .authorizationStateWaitEmailAddress:
                onStatus?("Telegram requires an email address; this sign-in step is not yet supported in this build.")
            case .authorizationStateWaitEmailCode:
                onStatus?("Telegram requires an email code; this sign-in step is not yet supported in this build.")
            case .authorizationStateWaitOtherDeviceConfirmation:
                onStatus?("Telegram QR sign-in is not yet supported in this build.")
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

    func findTeleDriveVideos(passphrase: String) async throws -> [ReaderFile] {
        // Archive discovery is intentionally gated until channel ownership and key-backup parsing
        // are verified against the actual TDLib session. Never guess a matching channel by title.
        throw NSError(domain: "TeleDriveReader", code: 1001, userInfo: [
            NSLocalizedDescriptionKey: "Telegram sign-in works, but TeleDrive channel discovery and streaming are not complete yet."
        ])
    }
}
