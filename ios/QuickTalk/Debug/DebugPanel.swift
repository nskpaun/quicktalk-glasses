#if DEBUG
import QuickTalkKit
import SwiftUI

/// Stands in for the glasses and the wristband when they are simulated: a
/// picture of the glasses display, a d-pad, and a button that fidgets.
struct DebugPanel: View {
    let model: AppModel
    let conversation: Conversation
    @State private var partnerWords = ""

    var body: some View {
        VStack(spacing: 10) {
            HStack(alignment: .center, spacing: 14) {
                display
                pad
            }
            HStack {
                TextField("Partner says…", text: $partnerWords)
                    .textFieldStyle(.roundedBorder)
                    .submitLabel(.send)
                    .onSubmit(sayIt)
                Button("Say", action: sayIt)
                    .buttonStyle(.bordered)
                    .disabled(partnerWords.trimmingCharacters(in: .whitespaces).isEmpty)
            }
            if let verdict = conversation.lastVerdict {
                Text("Guard (\(verdict.source == .server ? "server" : "phone")): \(verdict.decision.rawValue), \(verdict.reason)")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityIdentifier("guard-verdict")
            }
        }
        .padding(12)
        .background(Color(.secondarySystemBackground))
    }

    /// What the mock glasses are showing, drawn by the toolkit from what was
    /// actually sent. Before the display starts, the canvas is shown instead.
    private var display: some View {
        ZStack {
            if model.glasses.isShowing {
                MockDisplay(link: model.glasses)
            } else {
                GlassesCanvas(screen: conversation.screen)
                    .scaleEffect(190 / GlassesCanvas.side)
            }
        }
        .frame(width: 190, height: 190)
        .background(.black)
        .clipShape(RoundedRectangle(cornerRadius: 14))
        .accessibilityLabel("Glasses display")
    }

    private var pad: some View {
        VStack(spacing: 6) {
            key("chevron.up", "Swipe up", .swipe(.up))
            HStack(spacing: 6) {
                key("chevron.left", "Swipe left", .swipe(.left))
                key("hand.pinch", "Pinch", .pinch)
                key("chevron.right", "Swipe right", .swipe(.right))
            }
            key("chevron.down", "Swipe down", .swipe(.down))
            HStack(spacing: 6) {
                key("arrow.uturn.backward", "Back", .back)
                key("arrow.clockwise", "Turn", .turn(clockwise: true))
            }
            Button("Fidget") {
                model.script?.enqueue { await $0.fidget() }
            }
            .buttonStyle(.borderedProminent)
            .tint(.orange)
            .font(.footnote.weight(.semibold))
            .fixedSize()
        }
    }

    private func key(_ symbol: String, _ label: String, _ gesture: HandGesture) -> some View {
        Button {
            model.script?.send(gesture)
        } label: {
            Image(systemName: symbol).frame(width: 30, height: 26)
        }
        .buttonStyle(.bordered)
        .accessibilityLabel(label)
    }

    private func sayIt() {
        let words = partnerWords.trimmingCharacters(in: .whitespaces)
        guard !words.isEmpty else { return }
        partnerWords = ""
        model.script?.enqueue { await $0.hear(words) }
    }
}

private struct MockDisplay: UIViewRepresentable {
    let link: GlassesLink

    func makeUIView(context: Context) -> UIView {
        link.makeMockDisplayView() ?? UIView()
    }

    func updateUIView(_ view: UIView, context: Context) {}
}
#endif
