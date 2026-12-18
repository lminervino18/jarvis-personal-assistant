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
            guard current.absoluteString.utf16.count <= 500,
                  var page = (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any] else { throw Refusal("unavailable") }
            var result: [String: Any] = ["page": current.absoluteString]
            Self.split(String((page.removeValue(forKey: "text") as? String ?? "").unicodeScalars.prefix(12000)), as: "part", parts: 24, into: &result)
            if let data = try? JSONSerialization.data(withJSONObject: page), let json = String(data: data, encoding: .utf8) {
                Self.split(json, as: "json", parts: 48, into: &result)
            }
            return result
        }
        throw Refusal("unavailable")
    }

    /// Hands a long text over in numbered pieces of 500 UTF-16 units, the most a phone answer value holds.
    private static func split(_ text: String, as prefix: String, parts: Int, into result: inout [String: Any]) {
        var part = ""
        var index = 0
        for scalar in text.unicodeScalars {
            if part.utf16.count + String(scalar).utf16.count > 500 {
                result["\(prefix)\(index)"] = part
                index += 1
                if index == parts { return }
                part = ""
            }
            part.unicodeScalars.append(scalar)
        }
        if !part.isEmpty { result["\(prefix)\(index)"] = part }
    }

    private static let advance = #"""
    (() => {
      const y = scrollY;
      window.scrollBy(0, innerHeight);
      return scrollY > y;
    })()
    """#

    /// Reads the page as JSON: a search's publications (`listing`) or one publication (`product`), each
    /// with its own link and what the page shows of it, plus `text` for the server's plain reading.
    private static let extract = #"""
    (() => {
      const finalPass = false;
      if (document.querySelector('input[type=password], #login_user_id, [href*="account-verification"], [action*="account-verification"]')) return 'login';
      const clean = (value) => String(value || '').replace(/\s+/g, ' ').trim();
      const textOf = (root, selector) => clean(root.querySelector(selector)?.innerText).slice(0, 200);
      const canonical = (href) => {
        let u;
        try { u = new URL(href); } catch { return ''; }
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
        return u.origin + (id ? '/p/' + id : u.pathname) + (selection.size ? '?' + selection.toString() : '');
      };
      const priceOf = (root, selector) => {
        const box = root.querySelector(selector);
        if (!box) return {};
        const fraction = textOf(box, '.andes-money-amount__fraction');
        const cents = textOf(box, '.andes-money-amount__cents');
        const symbol = textOf(box, '.andes-money-amount__currency-symbol');
        return fraction ? { price: cents ? fraction + ',' + cents : fraction, ...(symbol ? { currency: symbol } : {}) } : {};
      };
      const mlImage = (src) => /^https:\/\/http2\.mlstatic\.com\//.test(src || '') ? String(src).slice(0, 500) : '';
      const imageOf = (img) => mlImage(img ? img.getAttribute('data-src') || img.getAttribute('src') : '');
      const marks = (item, all) => {
        if (/env[ií]o gratis|llega gratis/i.test(all)) item.shipping = 'Envío gratis';
        const condition = all.match(/\b(usado|reacondicionado)\b/i);
        if (condition && !item.condition) item.condition = condition[0];
        const status = all.match(/publicaci[oó]n pausada|pausada|sin stock|agotad[oa]|finalizada|no est[aá] disponible/i);
        if (status && !item.status) item.status = status[0];
        return item;
      };
      if (location.hostname === 'listado.mercadolibre.com.ar') {
        const rows = Array.from(document.querySelectorAll('.ui-search-layout__item, .poly-card')).filter(n => !n.parentElement.closest('.ui-search-layout__item, .poly-card'));
        const items = rows.filter(row => row.getBoundingClientRect().bottom > 0).slice(0, 20).map(row => {
          const a = row.querySelector('a.poly-component__title, a.ui-search-link, a[href*="/p/MLA"], a[href*="/MLA-"]');
          const url = a ? canonical(a.href) : '';
          const title = textOf(row, '.poly-component__title, .ui-search-item__title') || clean(a?.innerText).slice(0, 200);
          if (!url || !title) return null;
          const item = { url, title, ...priceOf(row, '.poly-price__current .andes-money-amount, .andes-money-amount:not(.andes-money-amount--previous)') };
          const image = imageOf(row.querySelector('img'));
          if (image) item.image = image;
          const seller = textOf(row, '.poly-component__seller');
          if (seller) item.seller = seller;
          const installments = textOf(row, '.poly-price__installments');
          if (installments) item.installments = installments;
          return marks(item, clean(row.innerText));
        }).filter(Boolean);
        if (!items.length) return '';
        const text = items.map(item => [item.title, item.currency, item.price, item.url].filter(Boolean).join(' ')).join('\n');
        return JSON.stringify({ page: 'listing', items, text });
      }
      const title = document.querySelector('h1.ui-pdp-title');
      if (!title) return '';
      const priceText = document.querySelector('.ui-pdp-price')?.innerText || '';
      const terms = document.querySelector('.ui-pdp-promotions')?.innerText || '';
      const notice = clean(['.ui-pdp-message', '.ui-pdp-stock-information', '.andes-message__text'].map(selector => textOf(document, selector)).join(' '));
      const gone = /pausad|finaliz|no est[aá] disponible|sin stock|agotad/i.test(notice);
      if (!finalPass && !gone && (!/\d/.test(priceText) || !/cuotas?|sin inter[eé]s/i.test(priceText + ' ' + terms))) return '';
      let product = null;
      for (const node of document.querySelectorAll('script[type="application/ld+json"]')) {
        try {
          const data = JSON.parse(node.textContent || '');
          product = [data, ...(data['@graph'] || [])].flat().find(entry => [].concat(entry && entry['@type']).includes('Product')) || product;
        } catch {}
      }
      const offer = [].concat(product?.offers || [])[0] || {};
      const item = { url: canonical(location.href) || location.origin + location.pathname, title: clean(title.innerText).slice(0, 200), ...priceOf(document, '.ui-pdp-price__second-line .andes-money-amount') };
      if (!item.price && offer.price !== undefined) item.price = String(offer.price);
      if (!item.currency && offer.priceCurrency) item.currency = String(offer.priceCurrency);
      const image = imageOf(document.querySelector('.ui-pdp-gallery__figure img, img.ui-pdp-image')) || mlImage([].concat(product?.image || [])[0]);
      if (image) item.image = image;
      const seller = textOf(document, '.ui-pdp-seller__header__title, .ui-pdp-seller__label-sold') || clean(offer.seller?.name).slice(0, 200);
      if (seller) item.seller = seller;
      const installments = clean(priceText + ' ' + terms).match(/(mismo precio en\s+)?\d{1,2}\s+cuotas?[^\n]{0,60}/i);
      if (installments) item.installments = installments[0].slice(0, 200);
      const condition = textOf(document, '.ui-pdp-header__subtitle, .ui-pdp-subtitle') || clean(offer.itemCondition);
      if (condition) item.condition = condition.slice(0, 80);
      const status = gone ? notice : clean(offer.availability);
      if (status) item.status = status.slice(0, 300);
      const variant = {};
      for (const label of Array.from(document.querySelectorAll('.ui-pdp-variations__label')).slice(0, 6)) {
        const [name, value] = clean(label.innerText).split(/:\s*/, 2);
        if (name && value) variant[name.slice(0, 40)] = value.slice(0, 80);
      }
      if (Object.keys(variant).length) item.variant = variant;
      const itemId = document.querySelector('input[name="item_id"]')?.value;
      if (/^MLA\d{5,15}$/.test(itemId || '')) item.itemId = itemId;
      marks(item, clean(document.querySelector('.ui-pdp-buybox, .ui-pdp-container__col')?.innerText));
      const text = [title, ...document.querySelectorAll('.ui-pdp-price, .ui-pdp-promotions, .ui-pdp-stock-information, .ui-pdp-buybox__quantity, .ui-pdp-variations, .andes-message, .ui-pdp-highlights, .ui-pdp-specs, .ui-pdp-description')].map(n => n.innerText).join('\n').slice(0, 12000);
      return JSON.stringify({ page: 'product', item, text });
    })()
    """#
}
