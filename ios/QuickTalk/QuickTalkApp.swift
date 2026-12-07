import SwiftUI

@main
struct QuickTalkApp: App {
    @State private var model = AppModel()
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            PartnerView(model: model)
                .onOpenURL { model.open($0) }
                .onChange(of: scenePhase, initial: true) { _, phase in
                    // A brief interruption, such as a system alert, is not a
                    // reason to drop the wearer's replies. Leaving the app is.
                    model.sceneChanged(inForeground: phase != .background)
                }
        }
    }
}
