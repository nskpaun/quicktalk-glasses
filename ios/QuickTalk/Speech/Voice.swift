import AVFoundation
import QuickTalkKit

/// Speaks the chosen reply from the phone's speaker.
@MainActor
final class Voice: NSObject, SpeechOutput {
    private let synthesizer = AVSpeechSynthesizer()
    private var current: ObjectIdentifier?
    private var finished: CheckedContinuation<Void, Never>?
    private var watchdog: Task<Void, Never>?
    private var warmedUp = false

    override init() {
        super.init()
        synthesizer.delegate = self
    }

    /// The first use of the synthesizer can stall while the system loads the
    /// voice. Doing that with a silent utterance keeps the stall away from the
    /// first real reply.
    func warmUp() {
        guard !warmedUp else { return }
        warmedUp = true
        // Speak even when the phone's ring switch is set to silent. The
        // listener later changes this to a category that can also record.
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .spokenAudio)
        let utterance = AVSpeechUtterance(string: " ")
        utterance.volume = 0
        synthesizer.speak(utterance)
    }

    func speak(_ text: String) async {
        stop()
        let utterance = AVSpeechUtterance(string: text)
        utterance.voice = AVSpeechSynthesisVoice(language: "en-US")
        utterance.rate = AVSpeechUtteranceDefaultSpeechRate * 0.92
        let id = ObjectIdentifier(utterance)
        current = id
        // If the synthesizer never reports back, do not leave the wearer stuck.
        let limit = 4 + Double(text.count) * 0.15
        watchdog = Task { [weak self] in
            try? await Task.sleep(for: .seconds(limit))
            guard !Task.isCancelled else { return }
            self?.ended(id)
        }
        await withCheckedContinuation { continuation in
            finished = continuation
            synthesizer.speak(utterance)
        }
    }

    func stop() {
        if synthesizer.isSpeaking { synthesizer.stopSpeaking(at: .immediate) }
        if let current { ended(current) }
    }

    private func ended(_ id: ObjectIdentifier) {
        guard current == id else { return }
        current = nil
        watchdog?.cancel()
        watchdog = nil
        finished?.resume()
        finished = nil
    }
}

extension Voice: AVSpeechSynthesizerDelegate {
    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        let id = ObjectIdentifier(utterance)
        Task { @MainActor in self.ended(id) }
    }

    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
        let id = ObjectIdentifier(utterance)
        Task { @MainActor in self.ended(id) }
    }
}
