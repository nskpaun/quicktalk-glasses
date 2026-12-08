import AVFoundation
import OSLog
import QuickTalkKit
import Speech

/// Hears the conversation partner through the phone's microphone and turns
/// their speech into text, on the phone when the recognizer supports it.
@MainActor
final class SpeechListener: PartnerListener {
    var onPartial: (String) -> Void = { _ in }
    var onFinal: (String) -> Void = { _ in }
    /// The partner cannot be heard, and why.
    var onProblem: (String) -> Void = { _ in }
    /// A recognition run worked after `onProblem` was called.
    var onRecovered: () -> Void = {}

    private let recognizer = SFSpeechRecognizer(locale: Locale(identifier: "en-US"))
    private let engine = AVAudioEngine()
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private var wanted = false
    /// Counts recognition runs, so results from an old run are dropped.
    private var run = 0
    /// Runs in a row that failed. Reset when something is heard.
    private var failures = 0
    private let logger = Logger(subsystem: "com.natesapps.quicktalkcloud", category: "Listener")

    func start() {
        guard !wanted else { return }
        wanted = true
        failures = 0
        Task { await begin() }
    }

    func stop() {
        wanted = false
        end()
    }

    private func begin() async {
        guard wanted, task == nil else { return }
        guard await Self.speechAllowed() else {
            return fail("Speech recognition is turned off for QuickTalk in Settings.")
        }
        guard await Self.microphoneAllowed() else {
            return fail("The microphone is turned off for QuickTalk in Settings.")
        }
        guard wanted, task == nil else { return }
        guard let recognizer else {
            return fail("Speech recognition is not available on this phone.")
        }
        guard recognizer.isAvailable else {
            return retry(afterFailure: "Speech recognition is not available right now.")
        }

        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker])
            try session.setActive(true)

            let request = SFSpeechAudioBufferRecognitionRequest()
            request.shouldReportPartialResults = true
            // Keep the partner's speech on the phone when the recognizer can.
            request.requiresOnDeviceRecognition = recognizer.supportsOnDeviceRecognition
            guard Self.tap(engine, into: request) else {
                return fail("No microphone is available.")
            }
            engine.prepare()
            try engine.start()

            run += 1
            let run = run
            self.request = request
            task = Self.recognize(request, with: recognizer) { [weak self] update in
                Task { @MainActor in self?.handle(update, from: run) }
            }
        } catch {
            end()
            logger.error("Could not start listening: \(error.localizedDescription, privacy: .public)")
            retry(afterFailure: "Could not start the microphone.")
        }
    }

    /// How long the partner's words must stop changing before the sentence counts as finished.
    private static let endOfSpeechPause: Duration = .milliseconds(700)
    private var pauseTask: Task<Void, Never>?

    private func end() {
        run += 1
        pauseTask?.cancel()
        pauseTask = nil
        task?.cancel()
        task = nil
        request?.endAudio()
        request = nil
        if engine.isRunning { engine.stop() }
        engine.inputNode.removeTap(onBus: 0)
    }

    private func handle(_ update: Update, from run: Int) {
        guard run == self.run, wanted else { return }
        switch update {
        case .heard(let text, let isFinal):
            worked()
            pauseTask?.cancel()
            if isFinal {
                onFinal(text)
            } else {
                onPartial(text)
                // The recognizer takes a second or two of silence, sometimes more, to call
                // a sentence final. Do not wait for it: when the words stop changing for a
                // short pause, treat the sentence as finished and start a fresh run.
                pauseTask = Task { [weak self] in
                    try? await Task.sleep(for: Self.endOfSpeechPause)
                    guard let self, !Task.isCancelled, run == self.run, self.wanted else { return }
                    self.end()
                    self.onFinal(text)
                    self.restart(after: .milliseconds(200))
                }
            }
        case .ended(let failed):
            // Recognition stops by itself after a while, and when nobody has
            // spoken. Start a fresh run.
            end()
            if failed {
                retry(afterFailure: "Speech recognition keeps stopping.")
            } else {
                worked()
                restart(after: .milliseconds(200))
            }
        }
    }

    private func worked() {
        if failures >= 4 { onRecovered() }
        failures = 0
    }

    /// A run failed in a way that may pass. Listening is never given up on:
    /// the wait between tries grows to five seconds, and after a few failures
    /// in a row the phone says it cannot hear until a run works again.
    private func retry(afterFailure message: String) {
        failures += 1
        if failures >= 4 { onProblem(message) }
        restart(after: .milliseconds(min(800 * failures, 5000)))
    }

    private func restart(after delay: Duration) {
        Task {
            try? await Task.sleep(for: delay)
            await begin()
        }
    }

    /// Listening cannot work until something is changed in Settings.
    private func fail(_ message: String) {
        wanted = false
        end()
        onProblem(message)
    }

    // The functions below are nonisolated on purpose: the system calls their
    // closures on its own threads, so they must not inherit the main actor.

    private enum Update: Sendable {
        case heard(String, isFinal: Bool)
        case ended(failed: Bool)
    }

    private nonisolated static func speechAllowed() async -> Bool {
        await withCheckedContinuation { continuation in
            SFSpeechRecognizer.requestAuthorization { status in
                continuation.resume(returning: status == .authorized)
            }
        }
    }

    private nonisolated static func microphoneAllowed() async -> Bool {
        await withCheckedContinuation { continuation in
            AVAudioApplication.requestRecordPermission { granted in
                continuation.resume(returning: granted)
            }
        }
    }

    private nonisolated static func tap(_ engine: AVAudioEngine, into request: SFSpeechAudioBufferRecognitionRequest) -> Bool {
        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else { return false }
        nonisolated(unsafe) let request = request
        input.removeTap(onBus: 0)
        input.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in
            request.append(buffer)
        }
        return true
    }

    private nonisolated static func recognize(
        _ request: SFSpeechAudioBufferRecognitionRequest,
        with recognizer: SFSpeechRecognizer,
        report: @escaping @Sendable (Update) -> Void
    ) -> SFSpeechRecognitionTask {
        recognizer.recognitionTask(with: request) { result, error in
            if let result {
                let text = result.bestTranscription.formattedString
                if !text.isEmpty { report(.heard(text, isFinal: result.isFinal)) }
            }
            if let error {
                report(.ended(failed: !isSilence(error)))
            } else if result?.isFinal == true {
                report(.ended(failed: false))
            }
        }
    }
}

/// The recognizer ends a run with this error when nobody spoke. That is an
/// ordinary pause in the conversation, not a failure. The code has not been
/// seen in a run here; if it is wrong, silence counts as a failed run and the
/// listener retries a little more slowly.
private func isSilence(_ error: any Error) -> Bool {
    let error = error as NSError
    return error.domain == "kAFAssistantErrorDomain" && error.code == 1110
}

/// Used when a debug script supplies the partner's words, so the microphone
/// and its permission prompts are never touched.
@MainActor
final class SilentListener: PartnerListener {
    func start() {}
    func stop() {}
}
