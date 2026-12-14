import SwiftUI

struct ContentView: View {
    @EnvironmentObject private var model: ReaderModel
    @State private var selectedFile: ReaderFile?

    var body: some View {
        NavigationStack {
            Form {
                Section("Telegram connection") {
                    TextField("API ID", text: $model.apiId)
                        .keyboardType(.numberPad)
                    SecureField("API hash", text: $model.apiHash)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    Button("Connect to Telegram", action: model.connect)
                }

                Section("Telegram sign-in") {
                    TextField("Phone number (+country code)", text: $model.phone)
                        .keyboardType(.phonePad)
                    Button("Send / continue sign-in", action: model.submitPhone)
                    TextField("Telegram login code", text: $model.code)
                        .keyboardType(.numberPad)
                    Button("Submit code", action: model.submitCode)
                    SecureField("Two-step verification password", text: $model.password)
                    Button("Submit password", action: model.submitPassword)
                    TextField("Email address (if Telegram requests it)", text: $model.emailAddress)
                        .textInputAutocapitalization(.never)
                        .keyboardType(.emailAddress)
                    Button("Submit email address", action: model.submitEmailAddress)
                    TextField("Email verification code", text: $model.emailCode)
                        .keyboardType(.numberPad)
                    Button("Submit email code", action: model.submitEmailCode)
                }

                Section("Existing TeleDrive archive") {
                    SecureField("TeleDrive recovery passphrase", text: $model.passphrase)
                    Button("Find encrypted videos", action: model.scanArchive)
                        .disabled(!model.isReady)
                    Text(model.status)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }

                if !model.files.isEmpty {
                    Section("Videos") {
                        ForEach(model.files) { file in
                            Button {
                                selectedFile = file
                            } label: {
                                HStack {
                                    VStack(alignment: .leading, spacing: 4) {
                                        Text(file.name)
                                            .foregroundStyle(.primary)
                                        Text(ByteCountFormatter.string(fromByteCount: file.size, countStyle: .file))
                                            .font(.caption)
                                            .foregroundStyle(.secondary)
                                    }
                                    Spacer()
                                    Image(systemName: "play.circle")
                                        .font(.title2)
                                }
                            }
                        }
                    }
                }
            }
            .navigationTitle("TeleDrive Reader")
            .sheet(item: $selectedFile) { file in
                NavigationStack {
                    if let session = model.sessionForPlayback() {
                        VideoPlaybackView(file: file, session: session)
                    } else {
                        Text("Telegram session is no longer available.")
                    }
                }
            }
        }
    }
}
