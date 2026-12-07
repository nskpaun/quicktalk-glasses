import Foundation

/// Where the server is and how to authenticate. Read from Info.plist, which the
/// build fills in from Secrets.xcconfig.
struct AppConfig {
    let baseURL: URL
    let passcode: String

    /// The config, or a sentence saying what is missing.
    static func load() -> Result<AppConfig, ConfigProblem> {
        var address = plistValue("QuickTalkAPIBaseURL")
        var passcode = plistValue("QuickTalkPasscode")
        #if DEBUG
        if let override = DebugOptions.apiBase { address = override }
        if let override = DebugOptions.passcode { passcode = override }
        #endif

        var missing: [String] = []
        let url = URL(string: address)
        if address.isEmpty || address.contains("your-deployment.example") || url?.host() == nil {
            missing.append("QUICKTALK_API_BASE_URL")
        }
        if passcode.isEmpty || passcode == "replace-me" {
            missing.append("QUICKTALK_PASSCODE")
        }
        guard missing.isEmpty, let url else {
            return .failure(ConfigProblem(missing: missing))
        }
        guard url.scheme == "https" || isLocal(url) else {
            return .failure(ConfigProblem(missing: ["QUICKTALK_API_BASE_URL (it must start with https)"]))
        }
        return .success(AppConfig(baseURL: url, passcode: passcode))
    }

    private static func plistValue(_ key: String) -> String {
        let value = Bundle.main.object(forInfoDictionaryKey: key) as? String ?? ""
        return value.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// Plain HTTP is only for a server on the same Mac, in debug builds.
    private static func isLocal(_ url: URL) -> Bool {
        #if DEBUG
        return url.scheme == "http" && url.host() == "localhost"
        #else
        return false
        #endif
    }
}

struct ConfigProblem: Error {
    let missing: [String]

    var message: String {
        "Missing: " + missing.joined(separator: ", ") + ". "
            + "Copy ios/Secrets.example.xcconfig to ios/Secrets.xcconfig, fill it in, and build again."
    }
}
