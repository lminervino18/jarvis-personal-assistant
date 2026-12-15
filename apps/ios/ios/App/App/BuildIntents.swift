import AppIntents
import Foundation

/// «Detener» on Construir's Live Activity: stops Construir with the app's phone token, without opening the app.
struct StopBuildIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Detener Construir"
    static let description = IntentDescription("Frena lo que Construir está haciendo.")

    func perform() async throws -> some IntentResult {
        guard let credentials = GatewayCredentials.read() else { return .result() }
        var request = URLRequest(url: credentials.origin.appendingPathComponent("api/phone/build/stop"))
        request.httpMethod = "POST"
        request.setValue("Bearer \(credentials.token)", forHTTPHeaderField: "Authorization")
        request.timeoutInterval = 15
        _ = try? await URLSession.shared.data(for: request)
        return .result()
    }
}
