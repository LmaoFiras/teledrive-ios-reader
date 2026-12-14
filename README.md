# TeleDrive iOS Reader

An experimental native iOS reader for an existing TeleDrive archive. It is designed to fetch only encrypted Telegram byte ranges, authenticate/decrypt TeleDrive frames in memory, and hand plaintext bytes to AVPlayer without writing plaintext video files.

## Current implementation

- SwiftUI iOS app shell and Telegram sign-in via TDLibKit.
- TDLib local database encryption key stored in iOS Keychain.
- Strict channel discovery: channel title must be TeleDrive, its description must contain #teledrive-storage, it must be a channel, the current account must be its creator, and it must have no public usernames.
- TD KB v1/v2 passphrase key-backup decoder using the iteration count stored in the backup.
- TeleDrive TDE1 AES-256-GCM frame decryption and manifest caption decoding.
- Multipart manifest grouping and on-demand Telegram byte-range retrieval.
- AVFoundation resource loader intended to decrypt only requested frames in memory.

## Not yet verified

This is not yet a release-ready or validated app. A successful iOS simulator build, test results against a real TeleDrive-generated fixture, Telegram account sign-in, real archive scan, and physical-iPhone playback/seek test are still required. Do not rely on this reader for the only copy of important data.

## Privacy model

- The passphrase is entered locally and is not sent to this repository or any custom server.
- The Telegram session connects directly to Telegram through TDLib.
- The app requests encrypted TeleDrive media ranges and decrypts frames locally.
- The app code does not create a plaintext video file. AVPlayer receives decrypted bytes in memory; the operating system's internal media buffering is outside this app's direct control.
- TDLib stores its own database and encrypted media cache locally. The TDLib database encryption key is kept in iOS Keychain.

## User-provided Telegram credentials

The app requires a Telegram API ID and API hash from https://my.telegram.org, plus the account's normal Telegram login code and optional two-step password. These credentials are entered in the app, not in GitHub or ChatGPT.

## Build

On macOS with Xcode and XcodeGen installed:

```sh
xcodegen generate
xcodebuild -project TeleDriveReader.xcodeproj -scheme TeleDriveReader -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO build
swift test
```

The GitHub Actions workflow attempts the same build and core tests on macOS runners.

## Upstream references

- https://github.com/Mahmud0808/TeleDrive
- https://github.com/tdlib/td
- https://github.com/Swiftgram/TDLibKit
