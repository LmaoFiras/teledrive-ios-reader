import AVKit
import SwiftUI

struct VideoPlaybackView: View {
    let file: ReaderFile
    let session: TelegramSession

    @State private var player: AVPlayer?
    @State private var resourceLoader: TeleDriveResourceLoader?
    @State private var errorText: String?

    var body: some View {
        VStack(spacing: 12) {
            if let player {
                VideoPlayer(player: player)
                    .background(.black)
                    .onDisappear { player.pause() }
            } else {
                ProgressView("Preparing encrypted stream…")
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }

            if let errorText {
                Text(errorText)
                    .font(.footnote)
                    .foregroundStyle(.red)
                    .padding()
            }

            Text("Encrypted Telegram bytes are decrypted frame-by-frame in memory. No plaintext video file is created by this app.")
                .font(.caption)
                .foregroundStyle(.secondary)
                .padding(.horizontal)
        }
        .navigationTitle(file.name)
        .navigationBarTitleDisplayMode(.inline)
        .onAppear(perform: preparePlayer)
        .onDisappear {
            player?.pause()
            player = nil
            resourceLoader = nil
        }
    }

    private func preparePlayer() {
        guard player == nil else { return }
        guard let url = URL(string: "tdreader://stream/\(UUID().uuidString)/\(file.name.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? "video.mp4")") else {
            errorText = "Could not create the stream URL."
            return
        }
        let loader = TeleDriveResourceLoader(file: file, session: session)
        let asset = AVURLAsset(url: url)
        asset.resourceLoader.setDelegate(loader, queue: DispatchQueue(label: "com.firas.teledrive.resource-loader"))
        resourceLoader = loader
        player = AVPlayer(playerItem: AVPlayerItem(asset: asset))
    }
}
