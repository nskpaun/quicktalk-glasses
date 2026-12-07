import QuickTalkKit
import SwiftUI

/// Draws a `GlassesScreen` the way the wearer sees it. The same view is turned
/// into the bitmap sent to the glasses and shown as the preview on the phone.
///
/// The display adds light to the world, so black is see-through. Everything is
/// drawn light on black, and the four replies never move: up, right, down, left.
struct GlassesCanvas: View {
    /// The display is 600 by 600 pixels.
    static let side: CGFloat = 600

    let screen: GlassesScreen

    var body: some View {
        ZStack {
            Color.black
            if screen.slots.isEmpty {
                message
            } else {
                slot(.up).frame(width: 372, height: 150).position(x: 300, y: 83)
                slot(.down).frame(width: 372, height: 150).position(x: 300, y: 517)
                slot(.left).frame(width: 184, height: 252).position(x: 100, y: 300)
                slot(.right).frame(width: 184, height: 252).position(x: 500, y: 300)
                centre.frame(width: 196, height: 252).position(x: 300, y: 300)
            }
        }
        .frame(width: Self.side, height: Self.side)
        .environment(\.colorScheme, .dark)
    }

    /// Renders the screen as a bitmap for the glasses.
    @MainActor
    static func bitmap(for screen: GlassesScreen) -> UIImage? {
        let renderer = ImageRenderer(content: GlassesCanvas(screen: screen))
        renderer.scale = 1
        renderer.isOpaque = true
        return renderer.uiImage
    }

    // MARK: - Pieces

    private var held: Bool { screen.mode == .hold }

    /// A full-screen status: paused, listening, or speaking.
    private var message: some View {
        VStack(spacing: 22) {
            Image(systemName: symbol)
                .font(.system(size: 64, weight: .medium))
                .foregroundStyle(Palette.calm)
            Text(screen.title)
                .font(.system(size: 34, weight: .semibold))
                .foregroundStyle(.white.opacity(0.75))
            if let detail = screen.detail {
                Text(detail)
                    .font(.system(size: screen.mode == .speaking ? 46 : 30, weight: .semibold))
                    .foregroundStyle(.white)
                    .multilineTextAlignment(.center)
                    .minimumScaleFactor(0.5)
                    .lineLimit(5)
            }
        }
        .padding(48)
    }

    private var symbol: String {
        switch screen.mode {
        case .paused: "pause.circle"
        case .listening: "ear"
        case .speaking: "speaker.wave.2.fill"
        case .hold: "hand.raised"
        case .choosing, .checking: "ellipsis"
        }
    }

    private var centre: some View {
        VStack(spacing: 10) {
            if held {
                Image(systemName: "pause.circle.fill")
                    .font(.system(size: 54))
                    .foregroundStyle(Palette.calm)
            } else if screen.mode == .checking {
                Image(systemName: "ellipsis")
                    .font(.system(size: 40, weight: .bold))
                    .foregroundStyle(Palette.calm)
            }
            Text(screen.title)
                .font(.system(size: held ? 34 : 24, weight: .bold))
                .foregroundStyle(held ? Palette.calm : .white)
                .multilineTextAlignment(.center)
            if let detail = screen.detail {
                Text(held ? detail : "“\(detail)”")
                    .font(.system(size: 19, weight: .medium))
                    .foregroundStyle(.white.opacity(held ? 0.9 : 0.6))
                    .multilineTextAlignment(.center)
                    .lineLimit(5)
                    .minimumScaleFactor(0.7)
            }
            if let hint = screen.hint {
                Text(hint)
                    .font(.system(size: 16, weight: .medium))
                    .foregroundStyle(.white.opacity(0.5))
                    .multilineTextAlignment(.center)
            }
        }
    }

    private func slot(_ direction: Direction) -> some View {
        let reply = screen.reply(at: direction)
        let chosen = screen.highlighted == direction
        let wide = direction == .up || direction == .down
        let shape = RoundedRectangle(cornerRadius: 26, style: .continuous)

        return Group {
            if let reply {
                let layout = wide ? AnyLayout(HStackLayout(spacing: 14)) : AnyLayout(VStackLayout(spacing: 8))
                layout {
                    Text(reply.emoji).font(.system(size: 40))
                    Text(reply.text)
                        .font(.system(size: 25, weight: chosen ? .bold : .semibold))
                        .foregroundStyle(chosen ? .black : .white)
                        .multilineTextAlignment(wide ? .leading : .center)
                        .lineLimit(wide ? 3 : 6)
                        .minimumScaleFactor(0.6)
                }
                .padding(14)
            } else {
                Image(systemName: "ellipsis")
                    .font(.system(size: 30, weight: .bold))
                    .foregroundStyle(.white.opacity(0.35))
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(chosen ? AnyShapeStyle(Palette.chosen) : AnyShapeStyle(Color.white.opacity(0.1)), in: shape)
        .overlay(shape.strokeBorder(.white.opacity(chosen ? 0 : 0.45), lineWidth: 2))
        // A held screen keeps the replies in place but lets them recede.
        .opacity(held ? 0.35 : 1)
    }

    private enum Palette {
        /// A soft blue-green. Hold is a pause, not an alarm, so nothing is red.
        static let calm = Color(red: 0.55, green: 0.86, blue: 0.84)
        static let chosen = Color(red: 1.0, green: 0.86, blue: 0.35)
    }
}

#Preview("Choosing") {
    GlassesCanvas(screen: GlassesScreen(
        mode: .choosing,
        title: "Pinch to say it",
        detail: "Hi Luke, how are you?",
        slots: [
            Reply(emoji: "👍", text: "I'm good, thanks."),
            Reply(emoji: "👋", text: "Hi Sally. How are you?"),
            nil,
            Reply(emoji: "⏳", text: "Give me a minute."),
        ],
        highlighted: .right
    ))
}
