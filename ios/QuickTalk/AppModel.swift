import Foundation
import Observation
import OSLog
import QuickTalkKit

/// Owns the conversation and the things it talks to, and connects them.
@MainActor
@Observable
final class AppModel {
    /// Nil when the server address or passcode is missing; `configProblem` says why.
    let conversation: Conversation?
    let configProblem: String?
    let glasses = GlassesLink()
    let settings = WearerSettings()

    /// Whether the person holding the phone has started the conversation.
    private(set) var isOn = false
    private var inForeground = false

    @ObservationIgnored private let voice = Voice()
    @ObservationIgnored private var loggedPhase: Conversation.Phase?
    @ObservationIgnored private let logger = Logger(subsystem: "com.natesapps.quicktalkcloud", category: "Conversation")
    #if DEBUG
    @ObservationIgnored private(set) var script: DebugScript?
    #endif

    init() {
        switch AppConfig.load() {
        case .failure(let problem):
            conversation = nil
            configProblem = problem.message
        case .success(let config):
            configProblem = nil
            let listener = Self.makeListener()
            let conversation = Conversation(
                persona: settings.persona,
                service: APIClient(baseURL: config.baseURL, passcode: config.passcode),
                listener: listener,
                speech: voice
            )
            self.conversation = conversation
            if let listener = listener as? SpeechListener {
                listener.onPartial = { [weak conversation] in conversation?.heardPartial($0) }
                listener.onFinal = { [weak conversation] in conversation?.heardFinal($0) }
                listener.onProblem = { [weak conversation] in conversation?.listenerFailed($0) }
                listener.onRecovered = { [weak conversation] in conversation?.listenerRecovered() }
            }
        }

        conversation?.onChange = { [weak self] in self?.redraw() }
        glasses.onGesture = { [weak self] in self?.conversation?.input($0) }
        glasses.onClosedByWearer = { [weak self] in self?.pause() }

        #if DEBUG
        script = DebugScript(model: self)
        #endif
    }

    func start() {
        guard conversation != nil else { return }
        isOn = true
        voice.warmUp()
        apply()
    }

    func pause() {
        isOn = false
        apply()
    }

    /// The app only works in the foreground: it stops listening, speaking and
    /// drawing when it leaves, and picks up again when it comes back.
    func sceneChanged(inForeground: Bool) {
        self.inForeground = inForeground
        apply()
        #if DEBUG
        if inForeground { script?.runLaunchScript() }
        #endif
    }

    func open(_ url: URL) {
        guard url.scheme == GlassesLink.urlScheme else { return }
        #if DEBUG
        if url.host() == "debug" {
            script?.run(url)
            return
        }
        #endif
        Task { await glasses.handle(url) }
    }

    func personaChanged() {
        settings.fit()
        conversation?.persona = settings.persona
    }

    private func apply() {
        guard let conversation else { return }
        if isOn, inForeground {
            glasses.setWanted(true)
            conversation.start()
        } else {
            conversation.stop()
            glasses.setWanted(false)
        }
        redraw()
    }

    private func redraw() {
        guard let conversation else { return }
        glasses.show(conversation.screen)
        if conversation.phase != loggedPhase {
            loggedPhase = conversation.phase
            // Only the step is logged, never what was heard or said.
            logger.notice("Conversation is now \(String(describing: conversation.phase), privacy: .public)")
        }
    }

    private static func makeListener() -> any PartnerListener {
        #if DEBUG
        if DebugOptions.noMicrophone { return SilentListener() }
        #endif
        return SpeechListener()
    }
}

/// Who the wearer is, kept between launches.
@MainActor
@Observable
final class WearerSettings {
    var name: String { didSet { UserDefaults.standard.set(name, forKey: "wearerName") } }
    var about: String { didSet { UserDefaults.standard.set(about, forKey: "wearerAbout") } }

    init() {
        name = UserDefaults.standard.string(forKey: "wearerName") ?? Persona.luke.name
        about = UserDefaults.standard.string(forKey: "wearerAbout") ?? Persona.luke.about
        fit()
    }

    var persona: Persona {
        let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
        return Persona(name: name.isEmpty ? Persona.luke.name : name, about: about).clipped
    }

    /// Cuts the fields to what the server accepts, so what is on screen is
    /// what is sent. Called after every edit.
    func fit() {
        let fittedName = ServerLimits.clip(name, to: ServerLimits.personaName)
        if fittedName != name { name = fittedName }
        let fittedAbout = ServerLimits.clip(about, to: ServerLimits.personaAbout)
        if fittedAbout != about { about = fittedAbout }
    }

    func resetToLuke() {
        name = Persona.luke.name
        about = Persona.luke.about
    }
}
