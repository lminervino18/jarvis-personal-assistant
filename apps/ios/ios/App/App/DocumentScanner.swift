import JarvisScan
import UIKit
import VisionKit

/// Opens the same document camera as Notes and turns what it captured into a searchable PDF, read on the device.
final class DocumentScanner: NSObject, VNDocumentCameraViewControllerDelegate {
    static let shared = DocumentScanner()

    enum Failure: Error {
        case unsupported
        case busy
        case notShown
    }

    private var completion: ((Result<ScannedDocument?, Error>) -> Void)?

    /// Presents the camera over `presenter`; the completion runs on the main thread with nil when the owner closes it.
    func scan(from presenter: UIViewController, completion: @escaping (Result<ScannedDocument?, Error>) -> Void) {
        guard self.completion == nil else { return completion(.failure(Failure.busy)) }
        #if DEBUG
        if let page = Self.scriptedPage() {
            self.completion = completion
            return build([page])
        }
        #endif
        guard VNDocumentCameraViewController.isSupported else { return completion(.failure(Failure.unsupported)) }
        let camera = VNDocumentCameraViewController()
        camera.delegate = self
        presenter.present(camera, animated: true)
        guard camera.presentingViewController != nil else { return completion(.failure(Failure.notShown)) }
        self.completion = completion
    }

    func documentCameraViewController(_ controller: VNDocumentCameraViewController, didFinishWith scan: VNDocumentCameraScan) {
        let pages = (0..<scan.pageCount).compactMap { scan.imageOfPage(at: $0).cgImage }
        controller.dismiss(animated: true)
        build(pages)
    }

    func documentCameraViewControllerDidCancel(_ controller: VNDocumentCameraViewController) {
        controller.dismiss(animated: true)
        finish(.success(nil))
    }

    func documentCameraViewController(_ controller: VNDocumentCameraViewController, didFailWithError error: Error) {
        controller.dismiss(animated: true)
        finish(.failure(error))
    }

    private func build(_ pages: [CGImage]) {
        DispatchQueue.global(qos: .userInitiated).async {
            let result = Result { try makeDocument(from: pages) as ScannedDocument? }
            DispatchQueue.main.async { self.finish(result) }
        }
    }

    private func finish(_ result: Result<ScannedDocument?, Error>) {
        let completion = self.completion
        self.completion = nil
        completion?(result)
    }

    #if DEBUG
    /// The simulator has no camera: the walk hands a synthetic page in `JARVIS_SCAN_IMAGE` instead.
    private static func scriptedPage() -> CGImage? {
        guard let path = ProcessInfo.processInfo.environment["JARVIS_SCAN_IMAGE"] else { return nil }
        return UIImage(contentsOfFile: path)?.cgImage
    }
    #endif
}
