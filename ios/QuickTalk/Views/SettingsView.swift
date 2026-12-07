import QuickTalkKit
import SwiftUI

struct SettingsView: View {
    let model: AppModel
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        @Bindable var settings = model.settings
        NavigationStack {
            Form {
                Section {
                    TextField("Name", text: $settings.name)
                        .textContentType(.givenName)
                    TextField("About", text: $settings.about, axis: .vertical)
                        .lineLimit(4...10)
                    Button("Reset to Luke") { settings.resetToLuke() }
                } header: {
                    Text("Wearer")
                } footer: {
                    Text("Replies are written in this person's voice. Say how they talk and what matters to them. "
                        + "\(settings.about.utf16.count) of \(ServerLimits.personaAbout) characters used.")
                }

                Section {
                    LabeledContent("Status", value: glassesStatus)
                    ForEach(model.glasses.glasses, id: \.self) { Text($0) }
                    if model.glasses.isRegistered {
                        Button("Disconnect glasses", role: .destructive) {
                            Task { await model.glasses.disconnect() }
                        }
                    } else {
                        Button("Connect glasses") {
                            Task { await model.glasses.connect() }
                        }
                    }
                    if let problem = model.glasses.problem {
                        Text(problem).font(.footnote).foregroundStyle(.secondary)
                    }
                    #if DEBUG
                    Toggle("Simulated glasses", isOn: Binding(
                        get: { model.glasses.isSimulated },
                        set: { on in
                            DebugOptions.simulatedGlasses = on
                            Task { await model.glasses.setSimulated(on) }
                        }
                    ))
                    #endif
                } header: {
                    Text("Glasses")
                } footer: {
                    Text("Connecting opens the Meta AI app, where you allow QuickTalk to use your Meta Ray-Ban Display glasses.")
                }

                if let conversation = model.conversation {
                    Section {
                        if let verdict = conversation.lastVerdict {
                            LabeledContent("Last pick", value: verdict.decision == .speak ? "Spoken" : "Held")
                            Text(verdict.reason)
                        } else {
                            Text("No picks yet.").foregroundStyle(.secondary)
                        }
                        Button("Forget this conversation") { conversation.forgetHistory() }
                            .disabled(conversation.history.isEmpty)
                    } header: {
                        Text("Intent guard")
                    } footer: {
                        Text("When gestures look unintended, QuickTalk holds the reply instead of speaking it.")
                    }
                }
            }
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
            .onChange(of: settings.name) { model.personaChanged() }
            .onChange(of: settings.about) { model.personaChanged() }
        }
    }

    private var glassesStatus: String {
        let link = model.glasses
        if link.isShowing { return link.hasGestures ? "Showing replies" : "Showing replies, no gestures" }
        return link.isRegistered ? "Set up" : "Not set up"
    }
}
