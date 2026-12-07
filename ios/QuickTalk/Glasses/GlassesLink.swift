import MWDATCore
import MWDATDisplay
import MWDATInputs
#if DEBUG
import MWDATMockDevice
#endif
import Observation
import OSLog
import QuickTalkKit
import UIKit

// The display toolkit has a Direction of its own, for layout.
private typealias Direction = QuickTalkKit.Direction

/// The connection to the glasses: registration with the Meta AI app, a device
/// session, the display the screens are drawn on, and the gestures coming back.
///
/// This file does not import SwiftUI because the display toolkit has its own
/// Text, Button and Image.
@MainActor
@Observable
final class GlassesLink {
    static let urlScheme = "quicktalkcloud"

    /// True once QuickTalk is registered with the Meta AI app.
    private(set) var isRegistered = false
    /// One line per display-capable pair of glasses, with its connection state.
    private(set) var glasses: [String] = []
    /// True while screens are reaching the glasses.
    private(set) var isShowing = false
    /// True while swipes and pinches are being reported.
    private(set) var hasGestures = false
    private(set) var problem: String?
    private(set) var isSimulated = false

    @ObservationIgnored var onGesture: (HandGesture) -> Void = { _ in }
    /// The wearer closed QuickTalk on the glasses while they were still connected.
    @ObservationIgnored var onClosedByWearer: () -> Void = {}

    @ObservationIgnored private var wearables: (any WearablesInterface)?
    @ObservationIgnored private var devices: [Device] = []
    @ObservationIgnored private let deviceTokens = ListenerTokenBag()
    @ObservationIgnored private var watchers: [Task<Void, Never>] = []
    @ObservationIgnored private var open: OpenSession?
    @ObservationIgnored private var wanted = false
    @ObservationIgnored private var screen: GlassesScreen?
    @ObservationIgnored private var twist = Twist()
    @ObservationIgnored private var lastTwist: ContinuousClock.Instant?
    @ObservationIgnored private let logger = Logger(subsystem: "com.natesapps.quicktalkcloud", category: "Glasses")
    #if DEBUG
    @ObservationIgnored private var mock: (any MockGlasses)?
    #endif

    init() {
        do {
            try Wearables.configure()
        } catch {
            guard error == .alreadyConfigured else {
                problem = "The glasses toolkit could not start: \(error.description)"
                return
            }
        }
        let wearables = Wearables.shared
        self.wearables = wearables
        isRegistered = wearables.registrationState == .registered

        let registrations = wearables.registrationStateStream()
        let deviceLists = wearables.devicesStream()
        watchers = [
            Task { [weak self] in
                for await state in registrations {
                    guard let self else { return }
                    self.isRegistered = state == .registered
                    self.reconcile()
                }
            },
            Task { [weak self] in
                for await identifiers in deviceLists {
                    guard let self else { return }
                    self.devicesChanged(identifiers)
                }
            },
        ]
        devicesChanged(wearables.devices)
    }

    // MARK: - Registration

    /// Opens the Meta AI app so the wearer can allow QuickTalk to use the glasses.
    func connect() async {
        guard let wearables else { return }
        do {
            problem = nil
            try await wearables.startRegistration()
        } catch {
            problem = error.description
        }
    }

    func disconnect() async {
        guard let wearables else { return }
        do {
            problem = nil
            try await wearables.startUnregistration()
        } catch {
            problem = error.description
        }
    }

    /// Handles the link the Meta AI app opens when registration finishes.
    func handle(_ url: URL) async {
        guard let wearables else { return }
        do {
            _ = try await wearables.handleUrl(url)
        } catch {
            problem = error.description
        }
    }

    // MARK: - Showing screens

    /// Whether QuickTalk should hold a session on the glasses at all.
    func setWanted(_ wanted: Bool) {
        guard wanted != self.wanted else { return }
        self.wanted = wanted
        reconcile()
    }

    func show(_ screen: GlassesScreen) {
        guard screen != self.screen else { return }
        self.screen = screen
        draw()
    }

    // MARK: - Devices and the session

    private func devicesChanged(_ identifiers: [DeviceIdentifier]) {
        deviceTokens.clear()
        devices = identifiers
            .compactMap { wearables?.deviceForIdentifier($0) }
            .filter { $0.supportsDisplay() }
        for device in devices {
            device.addDeviceStateListener { [weak self] _ in
                Task { @MainActor in self?.reconcile() }
            }.store(in: deviceTokens)
        }
        reconcile()
    }

    private func usable(_ device: Device) -> Bool {
        guard device.linkState == .connected else { return false }
        switch device.compatibility() {
        case .deviceUpdateRequired, .sdkUpdateRequired: return false
        default: return true
        }
    }

    private var target: Device? {
        let candidates = devices.filter(usable)
        #if DEBUG
        if let mock { return candidates.first { $0.identifier == mock.deviceIdentifier } }
        #endif
        return candidates.first
    }

    /// Brings the session in line with what is wanted and what is connected.
    private func reconcile() {
        glasses = devices.map { device in
            let state = switch (device.compatibility(), device.linkState) {
            case (.deviceUpdateRequired, _): "needs a glasses update"
            case (.sdkUpdateRequired, _): "needs a QuickTalk update"
            case (_, .connected): "connected"
            case (_, .connecting): "connecting"
            case (_, .disconnected): "not connected"
            }
            return "\(device.nameOrId()): \(state)"
        }

        guard wanted, isRegistered, let wearables, let device = target else {
            close()
            return
        }
        if let open, open.session.deviceId == device.identifier { return }
        close()

        do {
            let session = try wearables.createSession(deviceSelector: SpecificDeviceSelector(device: device.identifier))
            let open = OpenSession(session: session)
            self.open = open
            let states = session.stateStream()
            let errors = session.errorStream()
            open.tasks.append(Task { [weak self] in
                for await state in states {
                    guard let self, self.open === open else { return }
                    self.sessionChanged(to: state, open)
                }
            })
            open.tasks.append(Task { [weak self] in
                for await error in errors {
                    guard let self, self.open === open else { return }
                    self.problem = error.description
                }
            })
            try session.start()
            problem = nil
        } catch {
            close()
            problem = error.description
        }
    }

    private func sessionChanged(to state: DeviceSessionState, _ open: OpenSession) {
        switch state {
        case .started:
            attach(to: open)
        case .paused:
            open.displayStarted = false
            isShowing = false
        case .stopped:
            ended(open)
        default:
            break
        }
    }

    private func attach(to open: OpenSession) {
        if let display = open.display {
            // Coming back from a pause.
            if display.state == .stopped { display.start() }
            if display.state == .started { displayChanged(to: .started, open) }
            return
        }

        do {
            let display = try open.session.addDisplay()
            open.display = display
            display.statePublisher.listen { [weak self, weak open] state in
                Task { @MainActor in
                    guard let self, let open, self.open === open else { return }
                    self.displayChanged(to: state, open)
                }
            }.store(in: open.tokens)
            display.start()
            if display.state == .started { displayChanged(to: .started, open) }
        } catch {
            problem = error.description
            return
        }

        do {
            let sources: Set<MWDATInputs.InputSource> = [.captouch, .neuralBand, .neuralBandDrag]
            guard let inputs = try open.session.addInputs(configuration: InputsConfiguration(sources: sources)) else {
                return
            }
            inputsChanged(to: inputs.state, open)
            inputs.statePublisher.listen { [weak self, weak open] state in
                Task { @MainActor in
                    guard let self, let open, self.open === open else { return }
                    self.inputsChanged(to: state, open)
                }
            }.store(in: open.tokens)
            let events = inputs.events
            open.tasks.append(Task { [weak self] in
                for await event in events {
                    guard let self, self.open === open else { return }
                    self.received(event)
                }
            })
        } catch {
            // Without gesture reports the replies are still shown, as buttons.
            logger.error("Gestures are unavailable: \(error.description, privacy: .public)")
        }
    }

    private func displayChanged(to state: DisplayState, _ open: OpenSession) {
        switch state {
        case .started:
            open.displayStarted = true
            isShowing = true
            draw()
        case .stopped:
            let wasShowing = open.displayStarted
            open.displayStarted = false
            isShowing = false
            if wasShowing { ended(open) }
        default:
            break
        }
    }

    private func inputsChanged(to state: InputsState, _ open: OpenSession) {
        let active = state == .active
        guard active != open.gesturesActive else { return }
        open.gesturesActive = active
        hasGestures = active
        draw()
    }

    /// The session or its display stopped. If the glasses are still connected
    /// the wearer closed it; otherwise the link dropped and will be retried.
    private func ended(_ open: OpenSession) {
        guard self.open === open, !open.ending else { return }
        open.ending = true
        open.tasks.append(Task { [weak self] in
            // The link state can change just after the display reports stopping.
            try? await Task.sleep(for: .milliseconds(400))
            guard let self, self.open === open, !Task.isCancelled else { return }
            let stillConnected = self.devices.first { $0.identifier == open.session.deviceId }?.linkState == .connected
            self.close()
            if stillConnected, self.wanted {
                self.onClosedByWearer()
            } else {
                self.reconcile()
            }
        })
    }

    private func close() {
        guard let open else { return }
        self.open = nil
        for task in open.tasks { task.cancel() }
        open.drawing?.cancel()
        open.tokens.clear()
        open.display?.stop()
        open.session.stop()
        isShowing = false
        hasGestures = false
        twist = Twist()
        lastTwist = nil
    }

    // MARK: - Gestures

    private func received(_ event: InputEvent) {
        guard wanted else { return }
        switch event {
        case .nav(let direction, _, _):
            let direction: Direction = switch direction {
            case .up: .up
            case .right: .right
            case .down: .down
            case .left: .left
            }
            onGesture(.swipe(direction))
        case .select:
            // Letting go at the end of a wrist turn can also report a pinch.
            if let lastTwist, lastTwist.duration(to: .now) < .milliseconds(500) { return }
            onGesture(.pinch)
        case .back:
            onGesture(.back)
        case .drag(let action, _, _, let dx, _, _, _):
            switch action {
            case .down:
                twist = Twist()
            case .move:
                guard dx.isFinite, abs(dx) <= 1 else { return }
                let steps = twist.move(by: dx)
                for _ in 0..<abs(steps) { onGesture(.turn(clockwise: steps > 0)) }
            case .up:
                if twist.turned { lastTwist = .now }
            }
        default:
            break
        }
    }

    // MARK: - Drawing

    /// Sends the current screen, then keeps sending until the glasses show the
    /// latest one. Only one send is in flight at a time.
    private func draw() {
        guard wanted, let open, open.displayStarted, open.drawing == nil, let display = open.display else { return }
        open.drawing = Task { [weak self] in
            var failures = 0
            while let self, self.open === open, open.displayStarted, !Task.isCancelled, let screen = self.screen {
                let frame = Frame(screen: screen, asBitmap: open.gesturesActive)
                if frame == open.sent { break }
                do {
                    try await display.send(self.layout(frame))
                    open.sent = frame
                    failures = 0
                } catch {
                    failures += 1
                    self.logger.debug("Display update failed: \(error.localizedDescription, privacy: .public)")
                    if failures >= 5 { break }
                    try? await Task.sleep(for: .milliseconds(400))
                }
            }
            open.drawing = nil
        }
    }

    private func layout(_ frame: Frame) -> FlexBox {
        if frame.asBitmap, let bitmap = GlassesCanvas.bitmap(for: frame.screen) {
            return FlexBox(alignment: .center, crossAlignment: .center) {
                Image(image: bitmap, sizePreset: .fill)
            }
        }
        return buttons(for: frame.screen)
    }

    /// The same screen built from the display's own components. Used when
    /// gestures are not being reported: the glasses then move focus between
    /// the buttons themselves, and pressing one picks that reply.
    private func buttons(for screen: GlassesScreen) -> FlexBox {
        FlexBox(spacing: 8, alignment: .center, crossAlignment: .center) {
            Text(screen.title, style: .heading)
            if let detail = screen.detail {
                Text(detail, style: .body, color: .secondary)
            }
            if screen.mode == .choosing {
                if let button = button(.up, on: screen) { button }
                FlexBox(direction: .row, spacing: 8, alignment: .center, crossAlignment: .center) {
                    if let button = button(.left, on: screen) { button }
                    if let button = button(.right, on: screen) { button }
                }
                if let button = button(.down, on: screen) { button }
            }
        }
    }

    private func button(_ direction: Direction, on screen: GlassesScreen) -> Button? {
        guard let reply = screen.reply(at: direction) else { return nil }
        return Button(label: "\(reply.emoji) \(reply.text)", style: .secondary) { [weak self] in
            Task { @MainActor in
                // Ignore a press on a screen that has since changed.
                guard let self, self.wanted, self.screen == screen, !self.hasGestures else { return }
                self.onGesture(.swipe(direction))
                self.onGesture(.pinch)
            }
        }
    }

    // MARK: - Simulated glasses

    #if DEBUG
    /// Pairs a mock pair of display glasses, so the app can run in the simulator.
    func setSimulated(_ simulated: Bool) async {
        if simulated, mock == nil {
            let kit = MockDeviceKit.shared
            kit.enable()
            do {
                let glasses = try kit.pairGlasses(model: .metaRayBanDisplay)
                glasses.powerOn()
                glasses.unfold()
                glasses.don()
                mock = glasses
                isSimulated = true
                problem = nil
            } catch {
                await kit.disable()
                problem = error.description
            }
        } else if !simulated, let mock {
            close()
            self.mock = nil
            isSimulated = false
            mock.doff()
            mock.powerOff()
            await MockDeviceKit.shared.unpairDevice(mock)
            await MockDeviceKit.shared.disable()
        }
        if let wearables {
            isRegistered = wearables.registrationState == .registered
            devicesChanged(wearables.devices)
        }
    }

    /// Sends a gesture through the mock glasses, so it arrives the way a real
    /// one would. Returns false if there are no mock glasses to send it to.
    func simulate(_ gesture: HandGesture) -> Bool {
        guard let input = mock?.services.input, hasGestures else { return false }
        switch gesture {
        case .swipe(.up): input.navUp(source: .neuralBand)
        case .swipe(.right): input.navRight(source: .neuralBand)
        case .swipe(.down): input.navDown(source: .neuralBand)
        case .swipe(.left): input.navLeft(source: .neuralBand)
        case .pinch: input.select(source: .neuralBand)
        case .back: input.back(source: .neuralBand)
        case .turn(let clockwise):
            let distance = clockwise ? Twist.stepLength * 1.1 : -Twist.stepLength * 1.1
            input.drag(action: .down, x: 0, y: 0, dx: 0, dy: 0)
            input.drag(action: .move, x: distance, y: 0, dx: distance, dy: 0)
            input.drag(action: .up, x: distance, y: 0, dx: 0, dy: 0)
        }
        return true
    }

    /// The toolkit's own picture of what the mock display is showing.
    func makeMockDisplayView() -> UIView? {
        mock?.services.display.createPreviewView()
    }
    #endif
}

/// A session and everything attached to it.
@MainActor
private final class OpenSession {
    let session: DeviceSession
    let tokens = ListenerTokenBag()
    var tasks: [Task<Void, Never>] = []
    var display: Display?
    var displayStarted = false
    var gesturesActive = false
    var ending = false
    var drawing: Task<Void, Never>?
    var sent: Frame?

    init(session: DeviceSession) {
        self.session = session
    }
}

/// What was last sent to the display, and in which form.
private struct Frame: Equatable {
    var screen: GlassesScreen
    var asBitmap: Bool
}

/// Turns the sideways travel of a pinch-and-turn into whole steps.
private struct Twist {
    /// Travel per step, in the toolkit's drag units. Chosen by feel with the
    /// mock glasses; it has not been tuned on a real wristband.
    static let stepLength: Float = 0.05

    private var travel: Float = 0
    private(set) var turned = false

    /// Returns the steps completed by this movement: positive is clockwise.
    mutating func move(by dx: Float) -> Int {
        travel += dx
        let steps = Int(travel / Self.stepLength)
        travel -= Float(steps) * Self.stepLength
        if steps != 0 { turned = true }
        return steps
    }
}
