import CoreSpotlight
import Foundation
import UniformTypeIdentifiers

/// JARVIS's files and publications in the iPhone's search: titles and a short description only, never
/// their content. Each result opens the section it lives in; signing out empties the index.
enum SpotlightIndex {
    private static let domain = "com.lminervino18.jarvis"
    private static let separator: Character = "|"

    struct Item {
        let id: String
        let title: String
        let detail: String
        let path: String
        let expiresAt: Date?
    }

    /// Replaces everything JARVIS had in Spotlight with these items.
    static func replace(with items: [Item], completion: @escaping (Error?) -> Void) {
        let index = CSSearchableIndex.default()
        index.deleteSearchableItems(withDomainIdentifiers: [domain]) { error in
            if let error { return completion(error) }
            index.indexSearchableItems(items.map(searchable), completionHandler: completion)
        }
    }

    static func clear(completion: @escaping (Error?) -> Void) {
        CSSearchableIndex.default().deleteSearchableItems(withDomainIdentifiers: [domain], completionHandler: completion)
    }

    /// The JARVIS path a tapped result opens, from the identifier Spotlight hands back.
    static func path(of identifier: String) -> String? {
        guard let path = identifier.split(separator: separator, maxSplits: 1).first, path.hasPrefix("/") else { return nil }
        return String(path)
    }

    private static func searchable(_ item: Item) -> CSSearchableItem {
        let attributes = CSSearchableItemAttributeSet(contentType: UTType.item)
        attributes.title = item.title
        attributes.contentDescription = item.detail
        let entry = CSSearchableItem(uniqueIdentifier: "\(item.path)\(separator)\(item.id)", domainIdentifier: domain, attributeSet: attributes)
        if let expiresAt = item.expiresAt { entry.expirationDate = expiresAt }
        return entry
    }
}
