import Contacts
import ContactsUI

/// The system's contact picker: the owner taps the people to hand JARVIS and only those come back,
/// without the app asking for the whole address book.
final class ContactPicker: NSObject, CNContactPickerDelegate {
    static let shared = ContactPicker()

    struct Picked {
        let name: String
        let nickname: String?
        let phones: [String]
        let emails: [String]
    }

    private var completion: (([Picked]) -> Void)?
    private weak var picker: CNContactPickerViewController?

    /// Shows the picker over `presenter`; answers false while another pick is open. A pick whose picker
    /// is no longer on screen (iOS never showed it, or the page that asked was reloaded) is given up.
    func pick(from presenter: UIViewController, completion: @escaping ([Picked]) -> Void) -> Bool {
        if self.completion != nil, picker?.presentingViewController == nil { finish([]) }
        guard self.completion == nil else { return false }
        self.completion = completion
        let picker = CNContactPickerViewController()
        self.picker = picker
        picker.delegate = self
        picker.predicateForEnablingContact = NSPredicate(format: "phoneNumbers.@count > 0 OR emailAddresses.@count > 0")
        presenter.present(picker, animated: true)
        return true
    }

    func contactPicker(_ picker: CNContactPickerViewController, didSelect contacts: [CNContact]) {
        finish(contacts.compactMap(Self.picked))
    }

    func contactPickerDidCancel(_ picker: CNContactPickerViewController) {
        finish([])
    }

    private func finish(_ picked: [Picked]) {
        let completion = self.completion
        self.completion = nil
        completion?(picked)
    }

    private static func picked(_ contact: CNContact) -> Picked? {
        let available = { (key: String) in contact.isKeyAvailable(key) }
        let person = [available(CNContactGivenNameKey) ? contact.givenName : "", available(CNContactFamilyNameKey) ? contact.familyName : ""]
            .filter { !$0.isEmpty }
            .joined(separator: " ")
        let nickname = available(CNContactNicknameKey) && !contact.nickname.isEmpty ? contact.nickname : nil
        let company = available(CNContactOrganizationNameKey) ? contact.organizationName : ""
        guard let name = [person, nickname ?? "", company].first(where: { !$0.isEmpty }) else { return nil }
        let phones = available(CNContactPhoneNumbersKey) ? contact.phoneNumbers.map { $0.value.stringValue } : []
        let emails = available(CNContactEmailAddressesKey) ? contact.emailAddresses.map { String($0.value) } : []
        return Picked(name: name, nickname: nickname == name ? nil : nickname, phones: Array(phones.prefix(10)), emails: Array(emails.prefix(10)))
    }
}
