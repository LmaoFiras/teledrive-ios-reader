# TeleDrive iOS Reader

An iOS reader for an existing TeleDrive archive. The goal is to read encrypted Telegram files without creating plaintext video files on disk.

## Status

Early implementation. This repository currently contains the format/crypto compatibility layer only. It is NOT yet a usable Telegram client. Telegram authentication, manifest discovery, multipart mapping, and real-device playback still need implementation and testing.

## Compatibility target

Based on upstream TeleDrive source: TDE1 independently authenticated AES-256-GCM media frames; TDKB passphrase key-backup container (legacy v1 and scoped v2); td1:, tde1:, and tdk1: caption prefixes; PBKDF2-HMAC-SHA256 key derivation.

Upstream: https://github.com/Mahmud0808/TeleDrive and https://github.com/tdlib/td

## Privacy requirements

- Passphrase is entered only in the app and stored only in iOS Keychain if the user opts in.
- Never send the passphrase, derived key, or decrypted media to a server.
- Telegram receives only TeleDrive's already-encrypted payloads and ordinary Telegram protocol metadata.
- Playback must request encrypted byte ranges and decrypt authenticated frames in memory.
- Do not export or cache plaintext media files.
- Treat TDLib local database/cache as sensitive even though media payloads remain encrypted.

## Build

Open the package in Xcode on macOS, or run swift test on a recent macOS Swift toolchain.

## Next milestones

1. Verify crypto against real TeleDrive-generated fixtures.
2. Implement Telegram TDLib access and private-channel discovery.
3. Decode/group manifests and parts, restore the correct drive key, and resolve Telegram file IDs.
4. Implement an AVFoundation resource loader that fetches encrypted ranges and decrypts frames in memory.
5. Test seek, backgrounding, interrupted network, and memory/cache behavior on device.
