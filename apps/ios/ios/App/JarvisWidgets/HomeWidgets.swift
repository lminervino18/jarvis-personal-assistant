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

/// Construir at a glance, read with the app's phone token from `/api/phone/glance`.
struct AgentsWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "com.lminervino18.jarvis.home.agents", provider: GlanceProvider()) { entry in
            AgentsWidgetView(entry: entry).widgetURL(BuildLiveActivity.link)
        }
        .configurationDisplayName("Agentes")
        .description("Qué está haciendo Construir y cuánto le falta.")
        .supportedFamilies([.systemSmall, .systemMedium, .accessoryRectangular])
    }
}

struct GlanceEntry: TimelineEntry {
    enum Source {
        case server
        case noToken
        case unreachable
    }

    let date: Date
    let build: BuildActivityAttributes.ContentState?
    let source: Source
}

struct GlanceProvider: TimelineProvider {
    private static let sample = BuildActivityAttributes.ContentState(status: "working", activity: "Corriendo los tests", done: 2, total: 5)

    func placeholder(in context: Context) -> GlanceEntry {
        GlanceEntry(date: .now, build: Self.sample, source: .server)
    }

    func getSnapshot(in context: Context, completion: @escaping (GlanceEntry) -> Void) {
        if context.isPreview { return completion(placeholder(in: context)) }
        Task { completion(await Self.fetch()) }
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<GlanceEntry>) -> Void) {
        Task {
            let entry = await Self.fetch()
            let busy = entry.build.map { !$0.finished } ?? false
            completion(Timeline(entries: [entry], policy: .after(entry.date.addingTimeInterval(busy ? 600 : 1800))))
        }
    }

    private struct Glance: Decodable {
        let build: BuildActivityAttributes.ContentState?
    }

    static func fetch() async -> GlanceEntry {
        guard let credentials = GatewayCredentials.read() else { return GlanceEntry(date: .now, build: nil, source: .noToken) }
        var request = URLRequest(url: credentials.origin.appendingPathComponent("api/phone/glance"))
        request.setValue("Bearer \(credentials.token)", forHTTPHeaderField: "Authorization")
        request.timeoutInterval = 15
        guard let answer = try? await URLSession.shared.data(for: request),
              (answer.1 as? HTTPURLResponse)?.statusCode == 200,
              let glance = try? JSONDecoder().decode(Glance.self, from: answer.0)
        else { return GlanceEntry(date: .now, build: nil, source: .unreachable) }
        return GlanceEntry(date: .now, build: glance.build, source: .server)
    }
}

struct AgentsWidgetView: View {
    @Environment(\.widgetFamily) private var family
    let entry: GlanceEntry

    private var state: BuildActivityAttributes.ContentState {
        entry.build ?? .init(status: "idle", activity: "", done: 0, total: 0)
    }

    private var headline: String {
        switch entry.source {
        case .noToken: return "Abrí JARVIS"
        case .unreachable: return "Sin conexión"
        case .server: return entry.build == nil ? "Sin Construir" : state.finished ? "Tranquilo" : state.headline
        }
    }

    private var detail: String {
        switch entry.source {
        case .noToken: return "Abrí la app una vez para ver a tus agentes acá."
        case .unreachable: return "No pude ver a JARVIS. Pruebo de nuevo en un rato."
        case .server:
            if entry.build == nil { return "Este servidor no corre Construir." }
            if state.finished { return "Nada en curso." }
            return state.detail(request: "Trabajando en tu pedido")
        }
    }

    var body: some View {
        Group {
            if family == .accessoryRectangular {
                VStack(alignment: .leading, spacing: 2) {
                    Label(headline, systemImage: state.symbol).font(.headline)
                    Text(detail).font(.caption).lineLimit(2)
                }
            } else {
                VStack(alignment: .leading, spacing: 6) {
                    HStack(spacing: 6) {
                        Image(systemName: state.symbol).foregroundStyle(state.tint)
                        Text("Construir").font(.caption.weight(.semibold)).foregroundStyle(.secondary)
                    }
                    Text(headline).font(.title3.weight(.bold))
                    Text(detail).font(.footnote).foregroundStyle(.secondary).lineLimit(family == .systemMedium ? 3 : 2)
                    Spacer(minLength: 0)
                    if state.total > 0, !state.finished {
                        ProgressView(value: Double(state.done), total: Double(state.total)).tint(state.tint)
                        Text("\(state.done) de \(state.total) pasos").font(.caption2).foregroundStyle(.secondary)
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            }
        }
        .containerBackground(for: .widget) { WidgetBackdrop(tint: state.tint) }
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
