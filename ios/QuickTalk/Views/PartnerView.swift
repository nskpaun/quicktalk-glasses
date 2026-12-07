import QuickTalkKit
import SwiftUI

/// The phone's screen, which faces the person the wearer is talking with. It
/// only shows whose turn it is. The suggested replies are private to the
/// wearer and never appear here.
struct PartnerView: View {
    let model: AppModel
    @State private var showingSettings = false

    var body: some View {
        VStack(spacing: 0) {
            if let conversation = model.conversation {
                TurnSign(conversation: conversation, name: model.settings.persona.name)
                #if DEBUG
                if model.glasses.isSimulated {
                    DebugPanel(model: model, conversation: conversation)
                }
                #endif
                controls(conversation)
            } else {
                SetupNeeded(message: model.configProblem ?? "")
            }
        }
        .sheet(isPresented: $showingSettings) {
            SettingsView(model: model)
        }
        #if DEBUG
        .onAppear { if DebugOptions.showSettings { showingSettings = true } }
        #endif
    }

    private func controls(_ conversation: Conversation) -> some View {
        VStack(spacing: 8) {
            if let notice = conversation.notice ?? model.glasses.problem {
                Label(notice, systemImage: "exclamationmark.circle")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            HStack(spacing: 12) {
                Button {
                    if model.isOn { model.pause() } else { model.start() }
                } label: {
                    Label(model.isOn ? "Pause" : "Start", systemImage: model.isOn ? "pause.fill" : "play.fill")
                        .font(.headline)
                        .frame(maxWidth: .infinity, minHeight: 32)
                }
                .buttonStyle(.borderedProminent)

                Button {
                    showingSettings = true
                } label: {
                    Image(systemName: "gearshape.fill").frame(minHeight: 32)
                }
                .buttonStyle(.bordered)
                .accessibilityLabel("Settings")
            }
            Label(glassesStatus, systemImage: "eyeglasses")
                .font(.caption)
                .foregroundStyle(.secondary)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
    }

    private var glassesStatus: String {
        let link = model.glasses
        if link.isShowing { return link.isSimulated ? "Simulated glasses connected" : "Glasses connected" }
        if !link.isRegistered { return "Glasses not set up" }
        return model.isOn ? "Looking for glasses" : "Glasses ready"
    }
}

/// A large sign the partner can read at a glance.
private struct TurnSign: View {
    let conversation: Conversation
    let name: String

    var body: some View {
        VStack(spacing: 18) {
            Image(systemName: symbol)
                .font(.system(size: 64, weight: .semibold))
                .symbolEffect(.pulse, isActive: conversation.phase == .listening && canHear)
            Text(headline)
                .font(.system(.largeTitle, design: .rounded, weight: .bold))
                .multilineTextAlignment(.center)
            if let detail {
                Text(detail)
                    .font(conversation.phase == .speaking ? .system(.title, design: .rounded, weight: .semibold) : .title3)
                    .multilineTextAlignment(.center)
                    .opacity(conversation.phase == .speaking ? 1 : 0.85)
                    .minimumScaleFactor(0.6)
            }
        }
        .foregroundStyle(.white)
        .padding(28)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(colour.gradient)
        .animation(.easeInOut(duration: 0.25), value: conversation.phase)
        .accessibilityElement(children: .combine)
    }

    /// False while the phone is meant to be listening but cannot hear.
    private var canHear: Bool { conversation.hearingProblem == nil }

    private var symbol: String {
        switch conversation.phase {
        case .off: "pause.circle"
        case .listening: canHear ? "ear" : "mic.slash"
        case .findingReplies, .choosing, .checkingIntent, .hold: "ellipsis.bubble"
        case .speaking: "speaker.wave.2.fill"
        }
    }

    private var headline: String {
        switch conversation.phase {
        case .off: "Paused"
        case .listening: canHear ? "I'm listening" : "I can't hear you right now"
        case .findingReplies, .choosing, .checkingIntent, .hold: "\(name) is choosing a reply"
        case .speaking: "\(name) says"
        }
    }

    private var detail: String? {
        switch conversation.phase {
        case .off:
            "Press Start to talk with \(name)."
        case .listening:
            if let problem = conversation.hearingProblem {
                problem
            } else {
                conversation.heardDraft.isEmpty ? "Go ahead and talk to \(name)." : conversation.heardDraft
            }
        case .findingReplies, .choosing, .checkingIntent:
            "One moment, please."
        case .hold:
            // The partner is only asked for patience. Why is the wearer's business.
            "Please give \(name) a little time."
        case .speaking:
            conversation.spoken
        }
    }

    private var colour: Color {
        switch conversation.phase {
        case .off: Color(.systemGray)
        case .listening: canHear ? Color(red: 0.10, green: 0.50, blue: 0.36) : Color(.systemGray)
        case .findingReplies, .choosing, .checkingIntent, .hold: Color(red: 0.20, green: 0.36, blue: 0.62)
        case .speaking: Color(red: 0.42, green: 0.26, blue: 0.62)
        }
    }
}

/// Shown instead of the conversation when the build has no server settings.
private struct SetupNeeded: View {
    let message: String

    var body: some View {
        VStack(spacing: 16) {
            Image(systemName: "wrench.and.screwdriver")
                .font(.system(size: 48))
                .foregroundStyle(.secondary)
            Text("QuickTalk is not set up")
                .font(.title2.bold())
            Text(message)
                .multilineTextAlignment(.center)
                .foregroundStyle(.secondary)
        }
        .padding(32)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}
