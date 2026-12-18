import AppIntents
import SwiftUI
import WidgetKit

/// The Home and Lock Screen widgets the owner chose: talk, a glance at Construir, and a quick idea.

struct StillEntry: TimelineEntry {
    let date: Date
}

struct StillProvider: TimelineProvider {
    func placeholder(in context: Context) -> StillEntry { StillEntry(date: .now) }
    func getSnapshot(in context: Context, completion: @escaping (StillEntry) -> Void) { completion(StillEntry(date: .now)) }
    func getTimeline(in context: Context, completion: @escaping (Timeline<StillEntry>) -> Void) {
        completion(Timeline(entries: [StillEntry(date: .now)], policy: .never))
    }
}

/// «Hablar con JARVIS»: a tap opens the app in a call.
struct TalkWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "com.lminervino18.jarvis.home.talk", provider: StillProvider()) { _ in
            TalkWidgetView()
        }
        .configurationDisplayName("Hablar con JARVIS")
        .description("Un toque y estás en una llamada con JARVIS.")
        .supportedFamilies([.systemSmall, .accessoryCircular])
    }
}

struct TalkWidgetView: View {
    @Environment(\.widgetFamily) private var family

    var body: some View {
        Button(intent: TalkIntent()) {
            if family == .accessoryCircular {
                ZStack {
                    AccessoryWidgetBackground()
                    Image(systemName: "waveform").font(.title2.weight(.semibold))
                }
            } else {
                WidgetTile(symbol: "waveform", title: "Hablar", caption: "con JARVIS", tint: .cyan)
            }
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Hablar con JARVIS")
        .containerBackground(for: .widget) { WidgetBackdrop(tint: .cyan) }
    }
}

/// «Anotar una idea»: opens the chat with a note started.
struct IdeaWidget: Widget {
    static let link = URL(string: "jarvis:///idea")

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "com.lminervino18.jarvis.home.idea", provider: StillProvider()) { _ in
            IdeaWidgetView().widgetURL(Self.link)
        }
        .configurationDisplayName("Anotar una idea")
        .description("Abre el chat con la nota empezada.")
        .supportedFamilies([.systemSmall, .accessoryCircular])
    }
}

struct IdeaWidgetView: View {
    @Environment(\.widgetFamily) private var family

    var body: some View {
        Group {
            if family == .accessoryCircular {
                ZStack {
                    AccessoryWidgetBackground()
                    Image(systemName: "lightbulb.fill").font(.title2)
                }
            } else {
                WidgetTile(symbol: "lightbulb.fill", title: "Idea", caption: "Anotala ya", tint: .yellow)
            }
        }
        .accessibilityLabel("Anotar una idea")
        .containerBackground(for: .widget) { WidgetBackdrop(tint: .yellow) }
    }
}

/// What JARVIS is doing, as the server words it in `/api/phone/glance`, read with the app's phone token.
struct AgentsWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "com.lminervino18.jarvis.home.agents", provider: GlanceProvider()) { entry in
            AgentsWidgetView(entry: entry).widgetURL(entry.panel?.url ?? BuildLiveActivity.link)
        }
        .configurationDisplayName("Agentes")
        .description("Qué está haciendo JARVIS y cuánto le falta.")
        .supportedFamilies([.systemSmall, .systemMedium, .accessoryRectangular])
    }
}

/// The «Agentes» widget's content, chosen and worded by the server (`apps/server/src/push/phone-panel.ts`),
/// so what it shows changes with a deploy and not with a new version of the app.
struct GlancePanel: Codable {
    var label: String
    var symbol: String
    var tint: String
    var headline: String
    var detail: String
    var done: Int?
    var total: Int?
    var progress: Double?
    var link: String
    var working: Bool

    var color: Color {
        switch tint {
        case "orange": .orange
        case "red": .red
        case "green": .green
        default: .cyan
        }
    }

    var url: URL? { URL(string: "jarvis://\(link)") }

    var fraction: Double? {
        if let done, let total, total > 0 { return Double(done) / Double(total) }
        return progress.map { min(max($0, 0), 1) }
    }

    static func notice(_ headline: String, _ detail: String, symbol: String, tint: String) -> GlancePanel {
        GlancePanel(label: "Agentes", symbol: symbol, tint: tint, headline: headline, detail: detail, link: "/", working: false)
    }
}

struct GlanceEntry: TimelineEntry {
    enum Source {
        case server
        case noToken
        case unreachable
    }

    let date: Date
    let panel: GlancePanel?
    let source: Source
}

struct GlanceProvider: TimelineProvider {
    private static let sample = GlancePanel(label: "Construir", symbol: "hammer.fill", tint: "cyan", headline: "Trabajando", detail: "Corriendo los tests", done: 2, total: 5, link: "/construir", working: true)

    func placeholder(in context: Context) -> GlanceEntry {
        GlanceEntry(date: .now, panel: Self.sample, source: .server)
    }

    func getSnapshot(in context: Context, completion: @escaping (GlanceEntry) -> Void) {
        if context.isPreview { return completion(placeholder(in: context)) }
        Task { completion(await Self.fetch()) }
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<GlanceEntry>) -> Void) {
        Task {
            let entry = await Self.fetch()
            let busy = entry.panel?.working ?? false
            completion(Timeline(entries: [entry], policy: .after(entry.date.addingTimeInterval(busy ? 600 : 1800))))
        }
    }

    private struct Glance: Decodable {
        let panel: GlancePanel?
    }

    static func fetch() async -> GlanceEntry {
        guard let credentials = GatewayCredentials.read() else { return GlanceEntry(date: .now, panel: nil, source: .noToken) }
        var request = URLRequest(url: credentials.origin.appendingPathComponent("api/phone/glance"))
        request.setValue("Bearer \(credentials.token)", forHTTPHeaderField: "Authorization")
        request.timeoutInterval = 15
        guard let answer = try? await URLSession.shared.data(for: request),
              (answer.1 as? HTTPURLResponse)?.statusCode == 200,
              let glance = try? JSONDecoder().decode(Glance.self, from: answer.0),
              let panel = glance.panel
        else { return GlanceEntry(date: .now, panel: nil, source: .unreachable) }
        return GlanceEntry(date: .now, panel: panel, source: .server)
    }
}

struct AgentsWidgetView: View {
    @Environment(\.widgetFamily) private var family
    let entry: GlanceEntry

    private var panel: GlancePanel {
        switch entry.source {
        case .noToken: return .notice("Abrí JARVIS", "Abrí la app una vez para ver a tus agentes acá.", symbol: "hand.tap.fill", tint: "cyan")
        case .unreachable: return .notice("Sin conexión", "No pude ver a JARVIS. Pruebo de nuevo en un rato.", symbol: "wifi.slash", tint: "orange")
        case .server: return entry.panel ?? .notice("Sin conexión", "No pude ver a JARVIS. Pruebo de nuevo en un rato.", symbol: "wifi.slash", tint: "orange")
        }
    }

    var body: some View {
        let panel = self.panel
        Group {
            if family == .accessoryRectangular {
                VStack(alignment: .leading, spacing: 2) {
                    Label(panel.headline, systemImage: panel.symbol).font(.headline)
                    Text(panel.detail).font(.caption).lineLimit(2)
                }
            } else {
                VStack(alignment: .leading, spacing: 6) {
                    HStack(spacing: 6) {
                        Image(systemName: panel.symbol).foregroundStyle(panel.color)
                        Text(panel.label).font(.caption.weight(.semibold)).foregroundStyle(.secondary)
                    }
                    Text(panel.headline).font(.title3.weight(.bold))
                    Text(panel.detail).font(.footnote).foregroundStyle(.secondary).lineLimit(family == .systemMedium ? 3 : 2)
                    Spacer(minLength: 0)
                    if let fraction = panel.fraction {
                        ProgressView(value: fraction).tint(panel.color)
                        if let done = panel.done, let total = panel.total {
                            Text("\(done) de \(total) pasos").font(.caption2).foregroundStyle(.secondary)
                        }
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            }
        }
        .containerBackground(for: .widget) { WidgetBackdrop(tint: panel.color) }
    }
}

/// A Home Screen tile: a big glyph, a word and a caption, like the design board's.
struct WidgetTile: View {
    let symbol: String
    let title: String
    let caption: String
    let tint: Color

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Image(systemName: symbol)
                .font(.system(size: 30, weight: .semibold))
                .foregroundStyle(tint)
            Spacer(minLength: 0)
            Text(title).font(.title3.weight(.bold))
            Text(caption).font(.footnote).foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}

/// The dark glass behind every JARVIS widget, warmed by the widget's own tint.
struct WidgetBackdrop: View {
    let tint: Color

    var body: some View {
        LinearGradient(colors: [tint.opacity(0.28), Color.black.opacity(0.9)], startPoint: .topLeading, endPoint: .bottomTrailing)
    }
}
