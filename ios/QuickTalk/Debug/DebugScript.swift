#if DEBUG
import Foundation
import QuickTalkKit

/// Launch arguments for running without a partner, a microphone or glasses.
/// Debug builds only.
///
///     -simGlasses YES                  pair mock glasses at launch
///     -noMic YES                       never open the microphone
///     -autostart YES                   start the conversation at launch
///     -showSettings YES                open the settings screen at launch
///     -heard "Hi Luke, how are you?"   start, and treat this as the partner's words
///     -gestures "right,pinch"          then make these gestures (see `DebugScript.perform`)
///     -apiBase http://localhost:3000   use this server instead of the configured one
///     -passcode something              use this passcode instead of the configured one
enum DebugOptions {
    static var apiBase: String? { text("apiBase") }
    static var passcode: String? { text("passcode") }
    static var heard: String? { text("heard") }
    static var gestures: String? { text("gestures") }

    static var simulatedGlasses: Bool {
        get { UserDefaults.standard.bool(forKey: "simGlasses") || heard != nil || gestures != nil }
        set { UserDefaults.standard.set(newValue, forKey: "simGlasses") }
    }

    static var autostart: Bool { UserDefaults.standard.bool(forKey: "autostart") }
    static var showSettings: Bool { UserDefaults.standard.bool(forKey: "showSettings") }

    static var noMicrophone: Bool {
        UserDefaults.standard.bool(forKey: "noMic") || heard != nil
    }

    private static func text(_ key: String) -> String? {
        guard let value = UserDefaults.standard.string(forKey: key), !value.isEmpty else { return nil }
        return value
    }
}

/// Plays the part of the partner and of the wearer's hands. Commands come from
/// launch arguments, from quicktalkcloud://debug/... links, and from the debug
/// panel on the phone.
///
///     quicktalkcloud://debug/start
///     quicktalkcloud://debug/pause
///     quicktalkcloud://debug/heard?text=Tell%20me%20about%20yourself
///     quicktalkcloud://debug/gestures?do=down,wait:1,pinch
///     quicktalkcloud://debug/fidget
@MainActor
final class DebugScript {
    private weak var model: AppModel?
    private var last: Task<Void, Never>?
    private var ranLaunchScript = false

    init(model: AppModel) {
        self.model = model
    }

    func runLaunchScript() {
        guard !ranLaunchScript else { return }
        ranLaunchScript = true
        let heard = DebugOptions.heard
        let gestures = DebugOptions.gestures
        enqueue { script in
            if DebugOptions.simulatedGlasses { await script.model?.glasses.setSimulated(true) }
            if DebugOptions.autostart { script.model?.start() }
            if let heard { await script.hear(heard) }
            if let gestures {
                await script.waitForReplies()
                await script.perform(gestures)
            }
        }
    }

    func run(_ url: URL) {
        let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        func value(_ name: String) -> String? { items.first { $0.name == name }?.value }

        switch url.path() {
        case "/start": model?.start()
        case "/pause": model?.pause()
        case "/heard":
            if let text = value("text") { enqueue { await $0.hear(text) } }
        case "/gestures":
            if let commands = value("do") { enqueue { await $0.perform(commands) } }
        case "/fidget":
            enqueue { await $0.fidget() }
        default:
            break
        }
    }

    /// Runs jobs one after another, in the order they were asked for.
    func enqueue(_ job: @escaping @MainActor (DebugScript) async -> Void) {
        let previous = last
        last = Task { [weak self] in
            await previous?.value
            guard let self else { return }
            await job(self)
        }
    }

    /// Stands in for the microphone: the partner said `text`.
    func hear(_ text: String) async {
        guard let model, let conversation = model.conversation else { return }
        model.start()
        // Wait for a turn in progress to finish.
        for _ in 0..<150 where conversation.phase != .listening {
            try? await Task.sleep(for: .milliseconds(100))
        }
        conversation.heardFinal(text)
    }

    /// Comma-separated: up, right, down, left, pinch, back, cw, ccw, fidget,
    /// and wait:<seconds>. Gestures are 0.7 s apart unless a wait says otherwise.
    func perform(_ commands: String) async {
        for command in commands.split(separator: ",").map({ $0.trimmingCharacters(in: .whitespaces).lowercased() }) {
            if command.hasPrefix("wait:"), let seconds = Double(command.dropFirst(5)) {
                try? await Task.sleep(for: .seconds(seconds))
                continue
            }
            switch command {
            case "up": send(.swipe(.up))
            case "right": send(.swipe(.right))
            case "down": send(.swipe(.down))
            case "left": send(.swipe(.left))
            case "pinch": send(.pinch)
            case "back": send(.back)
            case "cw": send(.turn(clockwise: true))
            case "ccw": send(.turn(clockwise: false))
            case "fidget": await fidget()
            default: continue
            }
            try? await Task.sleep(for: .milliseconds(700))
        }
    }

    /// An erratic burst, the kind an overstimulated wearer might make without
    /// meaning anything by it: fast, contradictory swipes that end in a pinch.
    func fidget() async {
        let burst: [HandGesture] = [
            .swipe(.left), .swipe(.right), .swipe(.up), .swipe(.left), .swipe(.down),
            .swipe(.right), .swipe(.up), .swipe(.down), .swipe(.right), .pinch,
        ]
        for gesture in burst {
            send(gesture)
            try? await Task.sleep(for: .milliseconds(Int.random(in: 60...120)))
        }
    }

    /// Through the mock glasses when they are paired, so the gesture takes the
    /// same path a real one would; otherwise straight to the conversation.
    func send(_ gesture: HandGesture) {
        guard let model else { return }
        if !model.glasses.simulate(gesture) {
            model.conversation?.input(gesture)
        }
    }

    private func waitForReplies() async {
        guard let conversation = model?.conversation else { return }
        for _ in 0..<300 where !conversation.canAskForMore {
            try? await Task.sleep(for: .milliseconds(100))
        }
    }
}
#endif
