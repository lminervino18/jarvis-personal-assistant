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

    enum Failure: Error {
        case busy
        case notShown
    }

    private var completion: ((Result<[Picked], Failure>) -> Void)?

    /// Shows the picker over `presenter`; fails while another pick is open or when iOS does not show it.
    func pick(from presenter: UIViewController, completion: @escaping (Result<[Picked], Failure>) -> Void) {
        guard self.completion == nil else { return completion(.failure(.busy)) }
        let picker = CNContactPickerViewController()
        picker.delegate = self
        picker.predicateForEnablingContact = NSPredicate(format: "phoneNumbers.@count > 0 OR emailAddresses.@count > 0")
        presenter.present(picker, animated: true)
        guard picker.presentingViewController != nil else { return completion(.failure(.notShown)) }
        self.completion = completion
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
        completion?(.success(picked))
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
