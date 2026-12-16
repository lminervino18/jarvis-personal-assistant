import UIKit
import Security
import WebKit

enum MarketSession {
    private struct Session: Codable {
        let domain: String
        let value: String
        let expires: Date?
    }

    private static var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: "com.lminervino18.jarvis.market",
         kSecAttrAccount as String: "market"]
    }

    static func clear() -> Bool {
        let status = SecItemDelete(query as CFDictionary)
        return status == errSecSuccess || status == errSecItemNotFound
    }

    static func save(_ cookies: [HTTPCookie]) -> Bool {
        let sessions = cookies.filter {
            $0.name == "ssid" && $0.isSecure && $0.isHTTPOnly && $0.path == "/" &&
            [".mercadolibre.com.ar", "mercadolibre.com.ar", "www.mercadolibre.com.ar"].contains($0.domain)
        }.map { Session(domain: $0.domain, value: $0.value, expires: $0.expiresDate) }
        guard !sessions.isEmpty, let data = try? JSONEncoder().encode(sessions) else { return false }
        let attributes: [String: Any] = [kSecValueData as String: data, kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly]
        let status = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
        if status == errSecItemNotFound {
            return SecItemAdd(query.merging(attributes) { _, new in new } as CFDictionary, nil) == errSecSuccess
        }
        return status == errSecSuccess
    }

    static func cookies() -> [HTTPCookie] {
        var search = query
        search[kSecReturnData as String] = true
        var value: CFTypeRef?
        guard SecItemCopyMatching(search as CFDictionary, &value) == errSecSuccess, let data = value as? Data,
              let sessions = try? JSONDecoder().decode([Session].self, from: data) else { return [] }
        let origin = URL(string: "https://www.mercadolibre.com.ar/")!
        return sessions.flatMap { session -> [HTTPCookie] in
            if let expiry = session.expires, expiry <= Date() { return [] }
            let header = "ssid=\(session.value); Path=/; Domain=\(session.domain); Secure; HttpOnly"
            return HTTPCookie.cookies(withResponseHeaderFields: ["Set-Cookie": header], for: origin)
        }
    }
}

@MainActor
private func marketView() -> WKWebView {
    let configuration = WKWebViewConfiguration()
    configuration.websiteDataStore = .nonPersistent()
    configuration.mediaTypesRequiringUserActionForPlayback = .all
    configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
    return WKWebView(frame: CGRect(x: 0, y: 0, width: 390, height: 800), configuration: configuration)
}

final class MarketLogin: UIViewController, WKNavigationDelegate {
    private let web = marketView()
    private var completion: ((Bool) -> Void)?

    static func open(from presenter: UIViewController, completion: @escaping (Bool) -> Void) {
        let login = MarketLogin()
        login.completion = completion
        let navigation = UINavigationController(rootViewController: login)
        navigation.isModalInPresentation = true
        presenter.present(navigation, animated: true)
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "Mercado Libre"
        navigationItem.leftBarButtonItem = UIBarButtonItem(barButtonSystemItem: .cancel, target: self, action: #selector(cancel))
        navigationItem.rightBarButtonItem = UIBarButtonItem(title: "Guardar sesión", style: .done, target: self, action: #selector(save))
        view = web
        web.navigationDelegate = self
        web.load(URLRequest(url: URL(string: "https://www.mercadolibre.com.ar/jms/mla/lgz/login")!))
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url, url.scheme == "https", let host = url.host else { return decisionHandler(.cancel) }
        if action.targetFrame?.isMainFrame == false { return decisionHandler(.allow) }
        guard action.targetFrame?.isMainFrame == true,
              host == "mercadolibre.com.ar" || host.hasSuffix(".mercadolibre.com.ar") ||
              host == "mercadolibre.com" || host.hasSuffix(".mercadolibre.com") else { return decisionHandler(.cancel) }
        decisionHandler(.allow)
    }

    @objc private func cancel() { finish(!MarketSession.cookies().isEmpty) }

    @objc private func save() {
        Task {
            let cookies = await web.configuration.websiteDataStore.httpCookieStore.allCookies()
            guard completion != nil else { return }
            if MarketSession.save(cookies) { return finish(true) }
            let alert = UIAlertController(title: "No pude guardar la sesión", message: "Terminá de entrar a Mercado Libre y volvé a intentar.", preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "Entendido", style: .default))
            present(alert, animated: true)
        }
    }

    private func finish(_ connected: Bool) {
        web.stopLoading()
        let callback = completion
        completion = nil
        dismiss(animated: true) { callback?(connected) }
    }
}

@MainActor
final class MarketBrowser: NSObject, WKNavigationDelegate {
    private static var busy = false
    private var denied = false
    private var login = false

    private static func allowed(_ url: URL) -> Bool {
        guard url.scheme == "https", url.port == nil, url.user == nil, url.password == nil,
              url.fragment == nil else { return false }
        if let query = url.query {
            let variant = query.range(of: #"^variation=[0-9]{1,20}$"#, options: .regularExpression) != nil
            let offer = query.range(of: #"^pdp_filters=item_id(%3[Aa]|:)MLA[0-9]{5,15}(&variation=[0-9]{1,20})?$"#, options: .regularExpression) != nil
            guard (url.host == "www.mercadolibre.com.ar" && (offer || variant)) ||
                  (url.host == "articulo.mercadolibre.com.ar" && variant) else { return false }
        }
        let pattern: String
        switch url.host {
        case "listado.mercadolibre.com.ar": pattern = #"^/[a-z0-9-]+(_OrderId_PRICE)?(_Desde_[0-9]{1,6})?(_PriceRange_0-[0-9]{1,10})?$"#
        case "www.mercadolibre.com.ar": pattern = #"^/([a-zA-Z0-9-]+/)?p/MLA[0-9]{5,15}/?$"#
        case "articulo.mercadolibre.com.ar": pattern = #"^/MLA-[0-9]{5,15}-[a-zA-Z0-9-]+-_JM$"#
        default: return false
        }
        return url.path(percentEncoded: true).range(of: pattern, options: .regularExpression) != nil
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard action.targetFrame?.isMainFrame == true else { return decisionHandler(.cancel) }
        guard let url = action.request.url, action.request.httpMethod == "GET", Self.allowed(url) else {
            denied = true
            let path = action.request.url?.path ?? ""
            login = path.contains("login") || path.contains("account-verification")
            return decisionHandler(.cancel)
        }
        decisionHandler(.allow)
    }

    static func read(_ payload: [String: Any]) async throws -> [String: Any] {
        guard !busy, let raw = payload["url"] as? String, let url = URL(string: raw), allowed(url) else { throw Refusal("unavailable") }
        busy = true
        defer { busy = false }
        let browser = MarketBrowser()
        return try await browser.visit(url, scroll: min(3, max(0, payload["scroll"] as? Int ?? 0)))
    }

    private func visit(_ url: URL, scroll: Int) async throws -> [String: Any] {
        let web = marketView()
        defer { web.stopLoading(); web.navigationDelegate = nil }
        web.navigationDelegate = self
        for cookie in MarketSession.cookies() {
            await web.configuration.websiteDataStore.httpCookieStore.setCookie(cookie)
        }
        web.load(URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 6))
        var remaining = scroll
        var stalled = 0
        for attempt in 0..<28 {
            try await Task.sleep(for: .milliseconds(250))
            if denied { throw Refusal(login ? "login" : "unavailable") }
            guard let current = web.url, Self.allowed(current), !web.isLoading || web.estimatedProgress > 0.5 else { continue }
            guard current.host == url.host, current.lastPathComponent == url.lastPathComponent,
                  current.query?.removingPercentEncoding == url.query?.removingPercentEncoding else {
                throw Refusal("offer_changed")
            }
            if remaining > 0 && attempt < 26 {
                let moved = try? await web.evaluateJavaScript(Self.advance, in: nil, in: .defaultClient) as? Bool
                if moved == true {
                    remaining -= 1
                    stalled = 0
                    continue
                }
                stalled += 1
                if stalled < 3 { continue }
                remaining = 0
            }
            let script = Self.extract.replacingOccurrences(of: "const finalPass = false", with: "const finalPass = \(attempt == 27)")
            guard let text = try? await web.evaluateJavaScript(script, in: nil, in: .defaultClient) as? String,
                  !text.isEmpty, !denied, web.url == current else { continue }
            if text == "login" { throw Refusal("login") }
            guard current.absoluteString.utf16.count <= 500 else { throw Refusal("unavailable") }
            var result: [String: Any] = ["page": current.absoluteString]
            var part = ""
            var index = 0
            for scalar in text.unicodeScalars.prefix(12000) {
                if part.utf16.count + String(scalar).utf16.count > 500 {
                    result["part\(index)"] = part
                    index += 1
                    if index == 24 { return result }
                    part = ""
                }
                part.unicodeScalars.append(scalar)
            }
            result["part\(index)"] = part
            return result
        }
        throw Refusal("unavailable")
    }

    private static let advance = #"""
    (() => {
      const y = scrollY;
      window.scrollBy(0, innerHeight);
      return scrollY > y;
    })()
    """#

    private static let extract = #"""
    (() => {
      const finalPass = false;
      if (document.querySelector('input[type=password], #login_user_id, [href*="account-verification"], [action*="account-verification"]')) return 'login';
      const rows = Array.from(document.querySelectorAll('.ui-search-layout__item, .poly-card')).filter(n => !n.parentElement.closest('.ui-search-layout__item, .poly-card'));
      if (location.hostname === 'listado.mercadolibre.com.ar') {
        return rows.filter(row => row.getBoundingClientRect().bottom > 0).slice(0, 20).map(row => {
          const a = row.querySelector('a.poly-component__title, a.ui-search-link, a[href*="/p/MLA"], a[href*="/MLA-"]');
          if (!a) return '';
          const u = new URL(a.href);
          if (!['www.mercadolibre.com.ar', 'articulo.mercadolibre.com.ar'].includes(u.hostname)) return '';
          const offers = new Set();
          const variants = new Set();
          for (const params of [u.searchParams, new URLSearchParams(u.hash.slice(1))]) {
            for (const [key, value] of params) {
              if (!/^(pdp_filters|wid|item_id|variation|variant|attributes|seller|quantity|sku)/i.test(key)) continue;
              if (key === 'pdp_filters') {
                const parts = value.split('|').filter(Boolean);
                if (!parts.length || !parts.every(p => /^item_id:MLA\d{5,15}$/.test(p))) return '';
                for (const p of parts) offers.add(p.slice(8));
              } else if (['wid', 'item_id'].includes(key) && /^MLA\d{5,15}$/.test(value)) offers.add(value);
              else if (key === 'variation' && /^\d{1,20}$/.test(value)) variants.add(value);
              else return '';
            }
          }
          if (offers.size > 1 || variants.size > 1) return '';
          const id = u.hostname === 'www.mercadolibre.com.ar' ? u.pathname.match(/^\/(?:[a-zA-Z0-9-]+\/)?p\/(MLA\d{5,15})\/?$/)?.[1] : undefined;
          const article = u.hostname === 'articulo.mercadolibre.com.ar' && /^\/MLA-\d{5,15}-[a-zA-Z0-9-]+-_JM$/.test(u.pathname);
          if (!id && !article) return '';
          const offer = [...offers][0];
          const variant = [...variants][0];
          if (offer && article && !u.pathname.startsWith('/MLA-' + offer.slice(3) + '-')) return '';
          const selection = new URLSearchParams();
          if (offer && id) selection.set('pdp_filters', 'item_id:' + offer);
          if (variant) selection.set('variation', variant);
          const path = id ? '/p/' + id : u.pathname;
          return row.innerText.slice(0, 400) + '\n' + u.origin + path + (selection.size ? '?' + selection.toString() : '');
        }).filter(Boolean).join('\n\n').slice(0, 12000);
      }
      const title = document.querySelector('h1.ui-pdp-title');
      if (!title) return '';
      const price = document.querySelector('.ui-pdp-price')?.innerText || '';
      const terms = document.querySelector('.ui-pdp-promotions')?.innerText || '';
      if (!finalPass && (!/\d/.test(price) || !/cuotas?|sin inter[eé]s/i.test(price + ' ' + terms))) return '';
      return [title, ...document.querySelectorAll('.ui-pdp-price, .ui-pdp-promotions, .ui-pdp-stock-information, .ui-pdp-buybox__quantity, .ui-pdp-variations, .andes-message, .ui-pdp-highlights, .ui-pdp-specs, .ui-pdp-description')].map(n => n.innerText).join('\n').slice(0,12000);
    })()
    """#
}
