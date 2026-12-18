import Foundation
import UniformTypeIdentifiers

/// What the owner shares, and its trip to JARVIS. `/api/phone/capture` keeps the request on the server
/// first; then each file goes up to Archivos over tus in a background session (`ShareUploads`), so the
/// sheet closes at once and the server starts when the files arrive. A link offers «Descargar», which
/// queues its video on the server without a turn, and «Mandar a JARVIS», which only brings it to the chat.
@MainActor
final class ShareModel: ObservableObject {
    enum Action: String, CaseIterable, Identifiable {
        case save, summarize, analyze, convert, chat, download

        /// What files and texts offer; a link has its own two buttons.
        static let forFiles: [Action] = [.save, .summarize, .analyze, .convert, .chat]

        var id: String { rawValue }

        var title: String {
            switch self {
            case .save: "Guardar"
            case .summarize: "Resumir"
            case .analyze: "Analizar"
            case .convert: "Convertir"
            case .chat: "Al chat"
            case .download: "Descargar"
            }
        }

        var symbol: String {
            switch self {
            case .save: "tray.and.arrow.down"
            case .summarize: "text.alignleft"
            case .analyze: "text.magnifyingglass"
            case .convert: "arrow.triangle.2.circlepath"
            case .chat: "bubble.left"
            case .download: "arrow.down.circle"
            }
        }
    }

    enum Phase: Equatable {
        case loading
        case ready
        case sending(String)
        case done(String)
        case failed(String)
        case signedOut
    }

    struct Conversation: Decodable, Identifiable, Hashable {
        let id: String
        let title: String?

        var label: String { title ?? "Sin título" }
    }

    struct SharedFile: Identifiable {
        let id = UUID()
        let url: URL
        let name: String
        let mediaType: String

        var symbol: String {
            guard let type = UTType(mimeType: mediaType) else { return "doc" }
            if type.conforms(to: .image) { return "photo" }
            if type.conforms(to: .movie) { return "film" }
            if type.conforms(to: .audio) { return "waveform" }
            if type.conforms(to: .pdf) { return "doc.richtext" }
            return "doc"
        }
    }

    private struct CreatedUpload {
        let id: String
        let target: URL
        let file: URL
        let size: Int
    }

    private struct ConversationList: Decodable {
        let items: [Conversation]
    }

    @Published var action: Action = .save
    @Published var note = ""
    @Published var conversationId: String?
    @Published private(set) var conversations: [Conversation] = []
    @Published private(set) var phase: Phase = .loading
    @Published private(set) var files: [SharedFile] = []
    @Published private(set) var text: String?

    private let inputs: [NSExtensionItem]
    private let finish: () -> Void
    private let shareKey: String
    private let folder: URL
    private var credentials: GatewayCredentials.Value?
    private var created: [URL: CreatedUpload] = [:]
    private var textFile: SharedFile?

    init(inputs: [NSExtensionItem], finish: @escaping () -> Void) {
        self.inputs = inputs
        self.finish = finish
        let key = UUID().uuidString
        shareKey = key
        folder = ShareUploads.folder(for: key) ?? FileManager.default.temporaryDirectory.appendingPathComponent(key, isDirectory: true)
    }

    func load() {
        guard let saved = GatewayCredentials.read() else {
            phase = .signedOut
            return
        }
        credentials = saved
        ShareUploads.sweep()
        Task { await loadConversations(saved) }
        Task {
            try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            var texts: [String] = []
            for provider in inputs.flatMap({ $0.attachments ?? [] }) {
                switch await SharedContent.load(provider, into: folder) {
                case .file(let file): files.append(file)
                case .text(let shared): texts.append(shared)
                case nil: break
                }
            }
            text = texts.isEmpty ? nil : String(texts.joined(separator: "\n\n").prefix(20_000))
            phase = files.isEmpty && text == nil ? .failed("No encontré nada para mandar.") : .ready
        }
    }

    /// A link and nothing else, which gets «Descargar» and «Mandar a JARVIS».
    var sharesLink: Bool {
        guard files.isEmpty, let text else { return false }
        return text.range(of: "https?://", options: .regularExpression) != nil
    }

    var summary: String {
        var parts: [String] = []
        if !files.isEmpty { parts.append(files.count == 1 ? "1 archivo" : "\(files.count) archivos") }
        if let text { parts.append(text.hasPrefix("http") ? "un enlace" : "un texto") }
        return parts.joined(separator: " y ")
    }

    func send(_ chosen: Action) {
        guard let credentials, phase == .ready || isFailure else { return }
        action = chosen
        Task {
            do {
                let uploads = try await createUploads(credentials)
                phase = .sending("Avisando a JARVIS…")
                try await capture(uploads.map(\.id), credentials)
                startUploads(uploads, credentials)
                phase = .done(doneMessage(uploading: !uploads.isEmpty))
                if uploads.isEmpty { try? FileManager.default.removeItem(at: folder) }
                try? await Task.sleep(for: .seconds(1.2))
                finish()
            } catch ShareError.signedOut {
                GatewayCredentials.clear()
                phase = .signedOut
            } catch let error as ShareError {
                phase = .failed(error.message)
            } catch {
                phase = .failed("No me pude conectar con JARVIS. Probá de nuevo.")
            }
        }
    }

    func close() {
        try? FileManager.default.removeItem(at: folder)
        finish()
    }

    private var isFailure: Bool {
        if case .failed = phase { return true }
        return false
    }

    private func doneMessage(uploading: Bool) -> String {
        switch action {
        case .save: uploading ? "Sigue subiendo aunque cierres la hoja. Aparece en Archivos cuando termine; si se corta, JARVIS te avisa." : "Quedó en Archivos."
        case .download: "JARVIS lo baja y te avisa en el chat."
        default: uploading ? "Sigue subiendo aunque cierres la hoja. Cuando termine, JARVIS te contesta en el chat; si se corta, te avisa." : "JARVIS se pone con eso. Te contesta en el chat."
        }
    }

    private func loadConversations(_ credentials: GatewayCredentials.Value) async {
        var list = request("api/phone/conversations", credentials)
        list.timeoutInterval = 8
        guard let answer = try? await URLSession.shared.data(for: list),
              (answer.1 as? HTTPURLResponse)?.statusCode == 200,
              let decoded = try? JSONDecoder().decode(ConversationList.self, from: answer.0) else { return }
        conversations = decoded.items
        conversationId = decoded.items.first?.id
    }

    private func createUploads(_ credentials: GatewayCredentials.Value) async throws -> [CreatedUpload] {
        var pending = files
        if action == .save, let text { pending.append(try savedText(text)) }
        var uploads: [CreatedUpload] = []
        for (index, file) in pending.enumerated() {
            phase = .sending(pending.count == 1 ? "Preparando…" : "Preparando \(index + 1) de \(pending.count)…")
            uploads.append(try await createUpload(file, credentials))
        }
        return uploads
    }

    private func savedText(_ text: String) throws -> SharedFile {
        if let textFile { return textFile }
        let host = text.hasPrefix("http") ? URL(string: text.components(separatedBy: .whitespacesAndNewlines)[0])?.host : nil
        let name = host.map { "Enlace de \($0).txt" } ?? "Texto compartido.txt"
        let url = folder.appendingPathComponent(name)
        try Data(text.utf8).write(to: url)
        let file = SharedFile(url: url, name: name, mediaType: "text/plain")
        textFile = file
        return file
    }

    private func createUpload(_ file: SharedFile, _ credentials: GatewayCredentials.Value) async throws -> CreatedUpload {
        if let known = created[file.url] { return known }
        let size = (try? file.url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
        var create = request("api/transfers/uploads", credentials)
        create.httpMethod = "POST"
        create.setValue("1.0.0", forHTTPHeaderField: "Tus-Resumable")
        create.setValue(String(size), forHTTPHeaderField: "Upload-Length")
        create.setValue("filename \(base64(file.name)),filetype \(base64(file.mediaType))", forHTTPHeaderField: "Upload-Metadata")
        let (_, response) = try await URLSession.shared.data(for: create)
        try check(response, expecting: 201)
        guard let location = (response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Location"),
              let target = URL(string: location, relativeTo: credentials.origin)?.absoluteURL else { throw ShareError.server }
        let upload = CreatedUpload(id: target.lastPathComponent, target: target, file: file.url, size: size)
        created[file.url] = upload
        return upload
    }

    private func startUploads(_ uploads: [CreatedUpload], _ credentials: GatewayCredentials.Value) {
        let patches: [(request: URLRequest, file: URL)] = uploads.filter { $0.size > 0 }.map { upload -> (request: URLRequest, file: URL) in
            var patch = request(upload.target, credentials)
            patch.httpMethod = "PATCH"
            patch.setValue("1.0.0", forHTTPHeaderField: "Tus-Resumable")
            patch.setValue("0", forHTTPHeaderField: "Upload-Offset")
            patch.setValue("application/offset+octet-stream", forHTTPHeaderField: "Content-Type")
            return (request: patch, file: upload.file)
        }
        ShareUploads.start(patches, key: shareKey)
    }

    private func capture(_ uploads: [String], _ credentials: GatewayCredentials.Value) async throws {
        var body: [String: Any] = ["action": action.rawValue, "uploads": uploads, "uploading": !uploads.isEmpty]
        if action != .save, let text { body["text"] = text }
        let words = note.trimmingCharacters(in: .whitespacesAndNewlines)
        if action != .save, !words.isEmpty { body["note"] = String(words.prefix(2_000)) }
        if action != .save, let conversationId { body["conversationId"] = conversationId }
        var post = request("api/phone/capture", credentials)
        post.httpMethod = "POST"
        post.setValue("application/json", forHTTPHeaderField: "Content-Type")
        post.setValue(shareKey, forHTTPHeaderField: "Idempotency-Key")
        post.httpBody = try JSONSerialization.data(withJSONObject: body)
        let (_, response) = try await URLSession.shared.data(for: post)
        try check(response, expecting: 202)
    }

    private func request(_ path: String, _ credentials: GatewayCredentials.Value) -> URLRequest {
        request(credentials.origin.appendingPathComponent(path), credentials)
    }

    private func request(_ url: URL, _ credentials: GatewayCredentials.Value) -> URLRequest {
        var request = URLRequest(url: url, timeoutInterval: 60)
        request.setValue("Bearer \(credentials.token)", forHTTPHeaderField: "Authorization")
        request.setValue(origin(of: credentials.origin), forHTTPHeaderField: "Origin")
        return request
    }

    private func origin(of url: URL) -> String {
        var parts = URLComponents()
        parts.scheme = url.scheme
        parts.host = url.host
        parts.port = url.port
        return parts.string ?? url.absoluteString
    }

    private func check(_ response: URLResponse, expecting status: Int) throws {
        let code = (response as? HTTPURLResponse)?.statusCode ?? 0
        if code == 401 { throw ShareError.signedOut }
        if code == 404 { throw ShareError.gone }
        if code == 413 { throw ShareError.tooBig }
        if code != status { throw ShareError.server }
    }

    private func base64(_ text: String) -> String {
        Data(text.utf8).base64EncodedString()
    }
}

enum ShareError: Error {
    case signedOut, gone, tooBig, server

    var message: String {
        switch self {
        case .signedOut: "Abrí JARVIS para volver a conectar."
        case .gone: "Un archivo no llegó entero. Probá de nuevo."
        case .tooBig: "Es demasiado grande para mandarlo desde acá."
        case .server: "JARVIS no lo pudo recibir. Probá de nuevo."
        }
    }
}

/// Reads one shared item: a file (copied out before the system deletes it), a link or a text.
enum SharedContent {
    case file(ShareModel.SharedFile)
    case text(String)

    static func load(_ provider: NSItemProvider, into folder: URL) async -> SharedContent? {
        if let type = fileType(of: provider) { return await file(provider, type: type, into: folder) }
        if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier),
           let url = try? await provider.loadItem(forTypeIdentifier: UTType.url.identifier) as? URL {
            return .text(url.absoluteString)
        }
        if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
            let item = try? await provider.loadItem(forTypeIdentifier: UTType.plainText.identifier)
            if let text = item as? String { return .text(text) }
            if let data = item as? Data, let text = String(data: data, encoding: .utf8) { return .text(text) }
        }
        return nil
    }

    private static func fileType(of provider: NSItemProvider) -> UTType? {
        provider.registeredTypeIdentifiers.compactMap(UTType.init).first { type in
            type.conforms(to: .data) && !type.conforms(to: .url) && type != .plainText && type != .utf8PlainText
        }
    }

    private static func file(_ provider: NSItemProvider, type: UTType, into folder: URL) async -> SharedContent? {
        let base = provider.suggestedName ?? "Compartido"
        let name = (base as NSString).pathExtension.isEmpty ? base + "." + (type.preferredFilenameExtension ?? "bin") : base
        return await withCheckedContinuation { continuation in
            _ = provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { source, _ in
                guard let source else { return continuation.resume(returning: nil) }
                let target = folder.appendingPathComponent(UUID().uuidString, isDirectory: true).appendingPathComponent(name)
                do {
                    try FileManager.default.createDirectory(at: target.deletingLastPathComponent(), withIntermediateDirectories: true)
                    try FileManager.default.copyItem(at: source, to: target)
                    let mediaType = type.preferredMIMEType ?? "application/octet-stream"
                    continuation.resume(returning: .file(.init(url: target, name: name, mediaType: mediaType)))
                } catch {
                    continuation.resume(returning: nil)
                }
            }
        }
    }
}
