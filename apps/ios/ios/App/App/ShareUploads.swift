import Foundation

/// The share sheet's files go up in a background session, so they keep going after the sheet closes.
/// They wait in the App Group's folder, which outlives the extension, and each one is deleted once it is
/// up. iOS wakes the app with the session's events after the sheet is gone; the server waits for the files
/// (`/api/phone/capture` with `uploading`), so nothing else has to happen on the phone.
enum ShareUploads {
    static let sessionPrefix = "com.lminervino18.jarvis.share."
    private static let maxAge: TimeInterval = 3 * 24 * 3600

    /// One share's folder in the App Group's container; nil when the group is not there.
    static func folder(for key: String) -> URL? {
        root?.appendingPathComponent(key, isDirectory: true)
    }

    /// Starts each upload, a tus PATCH with the whole file, in a background session named after the share.
    static func start(_ uploads: [(request: URLRequest, file: URL)], key: String) {
        guard !uploads.isEmpty else { return }
        let session = URLSession(configuration: configuration(sessionPrefix + key), delegate: ShareUploadEvents.shared, delegateQueue: nil)
        for upload in uploads {
            let task = session.uploadTask(with: upload.request, fromFile: upload.file)
            task.taskDescription = relativePath(of: upload.file)
            task.resume()
        }
    }

    /// Takes the events of a share's session when iOS wakes the app for them; false for any other session.
    static func handleEvents(_ identifier: String, completion: @escaping () -> Void) -> Bool {
        guard identifier.hasPrefix(sessionPrefix) else { return false }
        ShareUploadEvents.shared.reconnect(identifier, completion: completion)
        return true
    }

    /// Deletes the folders of shares from days ago, whose uploads ended or were dropped by iOS.
    static func sweep() {
        guard let root = root, let folders = try? FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: [.contentModificationDateKey]) else { return }
        let limit = Date().addingTimeInterval(-maxAge)
        for folder in folders {
            let modified = (try? folder.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate ?? .distantPast
            if modified < limit { try? FileManager.default.removeItem(at: folder) }
        }
    }

    static func configuration(_ identifier: String) -> URLSessionConfiguration {
        let configuration = URLSessionConfiguration.background(withIdentifier: identifier)
        configuration.sharedContainerIdentifier = GatewayCredentials.group
        configuration.sessionSendsLaunchEvents = true
        configuration.isDiscretionary = false
        return configuration
    }

    static func file(atRelativePath path: String) -> URL? {
        root?.appendingPathComponent(path)
    }

    private static var root: URL? {
        FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: GatewayCredentials.group)?
            .appendingPathComponent("ShareUploads", isDirectory: true)
    }

    private static func relativePath(of file: URL) -> String? {
        guard let root = root else { return nil }
        let base = root.standardizedFileURL.path + "/"
        let path = file.standardizedFileURL.path
        return path.hasPrefix(base) ? String(path.dropFirst(base.count)) : nil
    }
}

/// Deletes each file once its upload ends and, in the app, tells iOS when a woken session is done.
final class ShareUploadEvents: NSObject, URLSessionTaskDelegate {
    static let shared = ShareUploadEvents()
    private var sessions: [String: URLSession] = [:]
    private var completions: [String: () -> Void] = [:]

    func reconnect(_ identifier: String, completion: @escaping () -> Void) {
        completions[identifier] = completion
        sessions[identifier] = URLSession(configuration: ShareUploads.configuration(identifier), delegate: self, delegateQueue: .main)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard let path = task.taskDescription, let file = ShareUploads.file(atRelativePath: path) else { return }
        try? FileManager.default.removeItem(at: file)
    }

    func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
        guard let identifier = session.configuration.identifier else { return }
        DispatchQueue.main.async {
            self.sessions.removeValue(forKey: identifier)?.finishTasksAndInvalidate()
            self.completions.removeValue(forKey: identifier)?()
        }
    }
}
