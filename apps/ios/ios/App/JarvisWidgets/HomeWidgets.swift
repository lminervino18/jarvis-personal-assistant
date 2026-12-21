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

/// «Hablar con JARVIS»: a tap starts the call from the widget, without opening the app.
struct TalkWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "com.lminervino18.jarvis.home.talk", provider: StillProvider()) { _ in
            TalkWidgetView()
        }
        .configurationDisplayName("Hablar con JARVIS")
        .description("Un toque y estás en una llamada con JARVIS.")
        .supportedFamilies([.systemSmall, .systemMedium, .accessoryCircular])
    }
}

struct TalkWidgetView: View {
    @Environment(\.widgetFamily) private var family

    var body: some View {
        Button(intent: TalkIntent()) {
            Group {
                switch family {
                case .accessoryCircular:
                    ZStack {
                        AccessoryWidgetBackground()
                        JarvisCore(tint: .cyan, glyph: "waveform", glow: false).padding(6)
                    }
                case .systemMedium:
                    HStack(spacing: 18) {
                        JarvisCore(tint: .cyan, glyph: "waveform").frame(width: 86, height: 86)
                        VStack(alignment: .leading, spacing: 4) {
                            Text("J.A.R.V.I.S").font(.caption2.weight(.semibold)).tracking(3).foregroundStyle(.cyan).widgetAccentable()
                            Text("Hablar").font(.title.weight(.bold))
                            Text("Un toque y empieza la llamada").font(.footnote).foregroundStyle(.secondary)
                        }
                        Spacer(minLength: 0)
                    }
                default:
                    VStack(alignment: .leading, spacing: 4) {
                        JarvisCore(tint: .cyan, glyph: "waveform").frame(width: 58, height: 58)
                        Spacer(minLength: 0)
                        Text("J.A.R.V.I.S").font(.caption2.weight(.semibold)).tracking(3).foregroundStyle(.cyan).widgetAccentable()
                        Text("Hablar").font(.title2.weight(.bold))
                    }
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Hablar con JARVIS")
        .environment(\.colorScheme, .dark)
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
                    JarvisCore(tint: .yellow, glyph: "lightbulb.fill", glow: false).padding(6)
                }
            } else {
                VStack(alignment: .leading, spacing: 4) {
                    JarvisCore(tint: .yellow, glyph: "lightbulb.fill").frame(width: 58, height: 58)
                    Spacer(minLength: 0)
                    Text("Idea").font(.title2.weight(.bold))
                    Text("Anotala ya").font(.footnote).foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
            }
        }
        .accessibilityLabel("Anotar una idea")
        .environment(\.colorScheme, .dark)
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
        .environment(\.colorScheme, .dark)
        .containerBackground(for: .widget) { WidgetBackdrop(tint: panel.color) }
    }
}

/// The dark glass behind every JARVIS widget: near-black with a glow of the widget's own tint in the corner.
struct WidgetBackdrop: View {
    let tint: Color

    var body: some View {
        ZStack {
            Color(red: 0.02, green: 0.04, blue: 0.07)
            RadialGradient(colors: [tint.opacity(0.42), tint.opacity(0.0)], center: .topLeading, startRadius: 0, endRadius: 220)
            LinearGradient(colors: [Color.clear, Color.black.opacity(0.55)], startPoint: .top, endPoint: .bottom)
        }
    }
}

/// JARVIS's core: a glowing disc inside two rings, one broken like an arc reactor, with a glyph in the middle.
struct JarvisCore: View {
    let tint: Color
    let glyph: String
    var glow = true

    var body: some View {
        GeometryReader { box in
            let side = min(box.size.width, box.size.height)
            ZStack {
                Circle().fill(RadialGradient(colors: [tint.opacity(0.5), tint.opacity(0.04)], center: .center, startRadius: 0, endRadius: side / 2))
                Circle().stroke(tint.opacity(0.35), style: StrokeStyle(lineWidth: max(1, side * 0.02), dash: [side * 0.03, side * 0.05]))
                Circle().trim(from: 0.04, to: 0.7)
                    .stroke(tint, style: StrokeStyle(lineWidth: max(2, side * 0.06), lineCap: .round))
                    .rotationEffect(.degrees(-90))
                    .padding(side * 0.1)
                Circle().stroke(tint.opacity(0.9), lineWidth: max(1, side * 0.025)).padding(side * 0.27)
                Image(systemName: glyph)
                    .font(.system(size: side * 0.3, weight: .semibold))
                    .foregroundStyle(.white)
            }
            .frame(width: side, height: side)
            .shadow(color: glow ? tint.opacity(0.7) : .clear, radius: side * 0.12)
            .frame(width: box.size.width, height: box.size.height)
        }
        .widgetAccentable()
        .accessibilityHidden(true)
    }
}

/// What the server lists for the «Proyectos» widget (`/api/phone/projects`, `apps/server/src/push/phone-projects.ts`).
struct ProjectsPanel: Decodable {
    struct Item: Decodable, Identifiable {
        let id: String
        let kind: String
        let title: String
        let state: String
        let activity: String
        let done: Int?
        let total: Int?

        var color: Color {
            switch state {
            case "waiting": .orange
            case "running": .cyan
            case "failed": .red
            case "completed": .green
            default: .gray
            }
        }

        var fraction: Double? {
            guard let done, let total, total > 0 else { return nil }
            return Double(done) / Double(total)
        }
    }

    let items: [Item]
    let active: Int
    let needsYou: Int
    let failed: Int
    let runnerOnline: Bool

    var tint: Color {
        if needsYou > 0 { return .orange }
        if failed > 0 { return .red }
        return active > 0 ? .cyan : .green
    }

    var headline: String {
        if needsYou > 0 { return needsYou == 1 ? "1 te necesita" : "\(needsYou) te necesitan" }
        if active > 0 { return active == 1 ? "1 en curso" : "\(active) en curso" }
        return failed > 0 ? "Algo falló" : "Todo al día"
    }
}

struct ProjectsEntry: TimelineEntry {
    let date: Date
    let panel: ProjectsPanel?
    let signedIn: Bool
}

struct ProjectsProvider: TimelineProvider {
    private static let sample = ProjectsPanel(
        items: [
            .init(id: "1", kind: "video", title: "Video del torneo", state: "running", activity: "Grabando la voz", done: 1, total: 4),
            .init(id: "2", kind: "task", title: "Informe de ventas", state: "waiting", activity: "Necesita tu respuesta", done: nil, total: nil),
        ],
        active: 2, needsYou: 1, failed: 0, runnerOnline: true
    )

    func placeholder(in context: Context) -> ProjectsEntry { ProjectsEntry(date: .now, panel: Self.sample, signedIn: true) }

    func getSnapshot(in context: Context, completion: @escaping (ProjectsEntry) -> Void) {
        if context.isPreview { return completion(placeholder(in: context)) }
        Task { completion(await Self.fetch()) }
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<ProjectsEntry>) -> Void) {
        Task {
            let entry = await Self.fetch()
            let busy = (entry.panel?.active ?? 0) > 0
            completion(Timeline(entries: [entry], policy: .after(entry.date.addingTimeInterval(busy ? 600 : 1800))))
        }
    }

    static func fetch() async -> ProjectsEntry {
        guard let credentials = GatewayCredentials.read() else { return ProjectsEntry(date: .now, panel: nil, signedIn: false) }
        var request = URLRequest(url: credentials.origin.appendingPathComponent("api/phone/projects"))
        request.setValue("Bearer \(credentials.token)", forHTTPHeaderField: "Authorization")
        request.timeoutInterval = 15
        guard let answer = try? await URLSession.shared.data(for: request),
              (answer.1 as? HTTPURLResponse)?.statusCode == 200,
              let panel = try? JSONDecoder().decode(ProjectsPanel.self, from: answer.0)
        else { return ProjectsEntry(date: .now, panel: nil, signedIn: true) }
        return ProjectsEntry(date: .now, panel: panel, signedIn: true)
    }
}

/// «Proyectos»: what JARVIS is making for the owner, with its progress and what waits for him. A tap opens Proyectos.
struct ProjectsWidget: Widget {
    static let link = URL(string: "jarvis:///proyectos")

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "com.lminervino18.jarvis.home.projects", provider: ProjectsProvider()) { entry in
            ProjectsWidgetView(entry: entry).widgetURL(Self.link)
        }
        .configurationDisplayName("Proyectos")
        .description("Lo que JARVIS está haciendo, cuánto le falta y qué te necesita.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge, .accessoryRectangular])
    }
}

struct ProjectsWidgetView: View {
    @Environment(\.widgetFamily) private var family
    let entry: ProjectsEntry

    private var rows: Int {
        switch family {
        case .systemLarge: 4
        case .systemMedium: 2
        default: 1
        }
    }

    var body: some View {
        Group {
            if let panel = entry.panel {
                content(panel)
            } else {
                message(entry.signedIn ? "No pude ver tus proyectos. Pruebo de nuevo en un rato." : "Abrí JARVIS una vez para ver tus proyectos acá.")
            }
        }
        .environment(\.colorScheme, .dark)
        .containerBackground(for: .widget) { WidgetBackdrop(tint: entry.panel?.tint ?? .cyan) }
    }

    @ViewBuilder
    private func content(_ panel: ProjectsPanel) -> some View {
        if family == .accessoryRectangular {
            VStack(alignment: .leading, spacing: 2) {
                Label(panel.headline, systemImage: "square.stack.3d.up.fill").font(.headline).widgetAccentable()
                Text(panel.items.first?.title ?? "Nada pendiente").font(.caption).lineLimit(1)
                if let fraction = panel.items.first?.fraction { ProgressView(value: fraction) }
            }
        } else {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 6) {
                    Text("PROYECTOS").font(.caption2.weight(.semibold)).tracking(3).foregroundStyle(panel.tint)
                    Spacer(minLength: 0)
                    if !panel.runnerOnline && panel.active > 0 {
                        Image(systemName: "exclamationmark.triangle.fill").font(.caption2).foregroundStyle(.orange)
                    }
                }
                Text(panel.headline).font(.title3.weight(.bold))
                ForEach(panel.items.prefix(rows)) { item in
                    row(item)
                }
                Spacer(minLength: 0)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        }
    }

    private func row(_ item: ProjectsPanel.Item) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack(spacing: 6) {
                Circle().fill(item.color).frame(width: 7, height: 7)
                Text(item.title).font(.footnote.weight(.semibold)).lineLimit(1)
            }
            if let fraction = item.fraction {
                ProgressView(value: fraction).tint(item.color)
            } else if family != .systemSmall {
                Text(item.activity).font(.caption2).foregroundStyle(.secondary).lineLimit(1)
            }
        }
    }

    private func message(_ text: String) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("PROYECTOS").font(.caption2.weight(.semibold)).tracking(3).foregroundStyle(.cyan)
            Text(text).font(.footnote).foregroundStyle(.secondary)
            Spacer(minLength: 0)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}
