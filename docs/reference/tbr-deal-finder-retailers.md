# Retailer integration inventory (tbr-deal-finder, v0.5.1 @ 9cedd96)

Purpose: enough detail to re-implement every retailer in TypeScript inside a Chrome MV3 extension
(service-worker `fetch`, host permissions, access to browser cookies) without reading the Python.

Source files read in full: `tbr_deal_finder/retailer/{__init__,models,amazon,amazon_custom_auth,audible,kindle,kobo,librofm,chirp}.py`,
`book.py`, `book_match.py`, `config.py`, `utils.py`, `retailer_deal.py`, relevant parts of `tracked_books.py`,
`owned_books.py`, `gui/main.py` (auth dialog), and the `audible==0.8.2` package
(`.venv/lib/python3.13/site-packages/audible/{login,register,auth,client,localization,exceptions,utils}.py`, on `httpx==0.23.3`).

---

## 0. Headline facts

- **curl-cffi is NOT used by any retailer.** `curl-cffi==0.15.0` is listed in `pyproject.toml` (added in commit d068430
  alongside the retailer-link feature), but no file under `tbr_deal_finder/` imports it. The only importer is the
  untracked, unrelated `japan_flight_prices.py` (impersonates a browser to get past Cloudflare). No retailer depends on
  TLS impersonation. `git log -S impersonate --all` finds nothing in retailer code.
- HTTP stacks in use: `audible` lib (httpx 0.23.3) for Audible + Kindle; `aiohttp` for Chirp, Libro.fm, Kobo store
  API; `requests` (sync) only for Kobo `ActivateOnWeb`.
- Audible and Kindle share ONE login/credential file (`audible.json`); Kobo E-Book and Kobo Audiobook share ONE
  (`kobo.json`). Chirp → `chirp.json`, Libro.fm → `librofm.json`. All in the app data dir.
- Only Audible/Kindle are locale-aware. Chirp and Libro.fm are hard-coded US endpoints. Kobo's API host is global
  (no locale parameter); only Kobo's product URL uses the locale.
- Every `get_custom_deals()` is a stub returning `[]`. The only custom deal that exists is the synthetic
  `"Whispersync"` deal created in post-processing (`retailer_deal.py`).

---

## 1. Shared models and orchestration

### 1.1 `Book` (book.py) — fields the retailers read/write
- `title` is normalized in the constructor: `title.split(":")[0].split("(")[0].strip()` (`get_normalized_title`,
  book.py:329). Subtitles are dropped. Case is kept.
- `authors`: comma-separated string. `normalized_authors` = split on `,`, `unidecode`, strip `[^a-zA-Z0-9]`, lowercase,
  sorted (book.py:333-337).
- `is_matching_authors(a1, a2)` (book.py:340): true if ANY pair (author1 ∈ a1, author2 ∈ a2) has
  `Levenshtein.ratio >= 0.8`. `Levenshtein.ratio` is the normalized InDel similarity:
  `ratio = 2*LCS(a,b) / (len(a)+len(b))` (equivalently `1 - indel_distance/(len a + len b)`). Port must implement
  this exact metric, not plain Levenshtein.
- Price setters round to 2 decimals (`current_price`, `list_price`, `alt_price`).
- `alt_price`: retailer-specific alternate price (Audible = Whispersync upsell price; Kindle = 0 if in Kindle Unlimited;
  Kobo = Kobo Plus / Kobo Love member price). Defaults to `None`.
- `exists`: default **True**. Retailer sets `False` when not found.
- `ebook_asin` (Kindle), `audiobook_isbn` (Libro.fm/Audible), `audiobook_list_price` (from Chirp, for Libro.fm),
  `image_url`, `product_url`, `is_internal`, `custom_deal_*`, `override_price_enforcement`.
- `deal_id = f"{title}__{normalized_authors}__{format}__{retailer}"` (Python list repr inside the string);
  `title_id` same without retailer; `full_title_str = f"{title}__{normalized_authors}"`.
- `discount() = int((1 - current/list) * 100)`, or 100 if current is 0.
- `BookFormat`: `"Audiobook"`, `"E-Book"`, `"N/A"` (N/A = any format).

### 1.2 `Retailer` abstract interface (retailer/models.py)

| Member | Contract | Who calls it |
|---|---|---|
| `name: str` | Display + DB key: `"Audible"`, `"Kindle"`, `"Chirp"`, `"Libro.FM"`, `"Kobo E-Book"`, `"Kobo Audiobook"` (`RETAILER_MAP`, retailer/__init__.py:13). These exact strings are stored in config `tracked_retailers` and in the DB `retailer` column. | everywhere |
| `format: BookFormat` | What it sells. Audible/Chirp/Libro/KoboAudiobook = AUDIOBOOK; Kindle/KoboEbook = EBOOK. | orchestrator filters TBR books by format |
| `auth_path` | default `get_data_dir()/<name without "." lowercased>.json` → `chirp.json`, `librofm.json`. Kobo overrides to `kobo.json` (both Kobo classes). Amazon uses module constant `audible.json`. | retailer itself |
| `gui_auth_context: GuiAuthContext` | Describes the login dialog. Property access may have side effects (Amazon builds an OAuth URL + code_verifier; Kobo performs the ActivateOnWeb HTTP call). | GUI `show_auth_dialog` |
| `max_concurrency: int` | Semaphore size for `get_book`. Default 10; Kindle 3. | `_get_books` |
| `set_auth()` | Make the instance usable: load persisted creds, refresh/validate, or **prompt on CLI** (click.prompt / stdin). | before wishlist, library, price checks |
| `user_is_authed() -> bool` | Not on the ABC but every retailer implements it: loads persisted creds into the instance; returns whether they exist (and are not expired where expiry is known). | GUI, `set_auth` |
| `token_is_valid() -> bool` | Live check with one cheap authed request. Default `True`. Overridden by Chirp and Libro.fm. | GUI (`auth_all_configured_retailers`), `set_auth` |
| `gui_auth(form_data) -> bool` | Complete login from dialog form values. For Kobo, called repeatedly by an auto-poll loop with `{}`. | GUI |
| `get_book(config, target, semaphore) -> Book \| None` | Price lookup. Return `target` with `exists=True` and prices, or `exists=False` (= "unknown book", see 1.4), or **`None` = skip silently** (transient failure / throttled; not marked unknown). Must hold `semaphore` while doing network I/O. | `_get_books` |
| `prefetch(config, books)` | Optional batch step before the per-book `get_book` calls. Only Kindle implements it. | `_get_books` |
| `get_custom_deals(product) -> list[CustomDeal]` | Non-standard deals (e.g. 2-for-1 credit). All stubs return `[]`. | each `get_book` |
| `get_wishlist(config) -> list[Book]` | Books on the retailer wishlist, prices placeholder 1/1, format = retailer format. | `tracked_books._retailer_wishlist` |
| `get_library(config) -> list[Book]` | Owned books. | `owned_books._refresh_library` |

Extra non-interface methods used by the orchestrator: `Kindle.get_book_asin(book, semaphore)`,
`Kindle.skipped_asin_searches`, `LibroFM.get_book_isbn(book, semaphore)`, and `Chirp.get_book` reused as a
list-price lookup.

`GuiAuthContext` (models.py:14): `title`, `fields: list[{name,label,type}]`, `message`, `user_copy_context` (text shown with a
Copy button, e.g. a login URL), `pop_up_type` (`"form"` or `"message"`), `auto_poll` (GUI calls `gui_auth({})` every 5 s for
up to 120 tries ≈ 10 min and auto-closes on success; exceptions swallowed).

`AioHttpSession` mixin: lazily creates one `aiohttp.ClientSession` per retailer instance (default aiohttp UA
`Python/3.x aiohttp/3.12.14` unless a request overrides it; no explicit timeout).

### 1.3 Run order (one "get latest deals" run, `retailer_deal._get_latest_deals`)
1. `get_owned_books(force_refresh=True)`: for each tracked retailer **sequentially**: new instance → `set_auth()` →
   `get_library()`. On exception: record failed sync; if that retailer never had a successful sync → **raise (whole run fails)**;
   otherwise warn and reuse the stored library. Stored libraries are reused for 8 h otherwise
   (`OWNED_BOOK_REFRESH_INTERVAL`); an owned book disappears only after missing from successful fetches for 7 days
   (`OWNED_BOOK_RETENTION`) (commit 9cedd96 — protects against partial libraries).
2. `get_tbr_books` → `sync_tbr_books`:
   - TBR = library-export CSV books (format N/A) + each tracked retailer's `get_wishlist()` (sequential, each after its own `set_auth()`).
     Wishlist books get the retailer's format; skipped if the same title/authors already exist as N/A.
   - Owned matching uses loose `BookMatchIndex` (book_match.py: canonical title = unidecode, drop subtitle, lowercase,
     non-alnum→space, digits→words, drop stop words the/a/an/and; credited authors strip role suffixes like
     "- translator" and imprint names; then `is_matching_authors`) (commit 3d7dea3). Owned in both formats → dropped; owned
     in one format → TBR row switches to the other format if tracked.
   - If both Audible and Kindle are tracked, each audiobook-only TBR book gets an **internal** EBOOK copy
     (`is_internal=True`) so the Kindle price is fetched for Whispersync without showing a Kindle deal (skipped when the
     Kindle ebook is already owned).
   - Only for NEW TBR rows (not yet in `tbr_book` table), enrichment with `asyncio.Semaphore(5)`:
     a. if Libro.FM is the only audiobook retailer (no Audible, no Chirp): `Chirp().get_book` (no auth) →
        `audiobook_list_price` (Libro returns no list price).
     b. if Libro.FM tracked: `LibroFM.set_auth()` + `get_book_isbn` → `audiobook_isbn` (+ cover).
     c. if Kindle tracked: `Kindle.set_auth()` + `get_book_asin` → `ebook_asin` (+ cover). Books whose search was
        skipped due to throttling are **not stored**, so the next sync retries them (tracked_books.py:463-469).
   - Rows missing a required id are deleted and re-processed by `reprocess_incomplete_tbr_books`.
3. For each tracked retailer: instance → `await set_auth()` (sequential; CLI prompts happen here), then all retailers'
   `_get_books` run concurrently via `asyncio.gather`:
   - keep TBR books with format N/A or == retailer.format; deep-copy; set `retailer`/`format`;
   - drop books whose `deal_id` is in the cached unknown-book set;
   - `await retailer.prefetch(config, books)`;
   - `gather(get_book(config, b, Semaphore(max_concurrency)))`;
   - result `None` → ignored; `exists` → deal; `not exists` → unknown.
   - Any exception escaping `get_book` fails the whole run (caught in `get_latest_deals`, recorded in
     `latest_deal_run_history` with `ran_successfully=False`).
4. Post-processing (all in `retailer_deal.py`, needs porting with the retailers):
   - `_apply_proper_list_prices`: per `title_id`, take the lowest positive `list_price` across retailers; then every book's
     `list_price = max(current_price, thatMin)`.
   - Whispersync (see 3.6), Kindle Unlimited (KU members only: Kindle `current_price = alt_price` when `alt_price` is not
     None), Kobo Plus (members only: `current_price = alt_price` if lower).
   - Store into `retailer_deal` only on price change / custom-deal change / product_url change / 7-day heartbeat.

### 1.4 Unknown books
`exists=False` results are written to `unknown_book`. For the next 7 days those `deal_id`s are excluded from price checks
for that retailer; the table is wiped and rebuilt every 7 days (`unknown_books_requires_sync`). Consequence: returning
`exists=False` on a transient failure hides the book for up to a week; returning `None` does not.

---

## 2. Locales (config.py)

`_LOCALE_CURRENCY_MAP`: `us $, ca $, au $, uk £, fr €, de €, es €, it €, jp ¥, in ₹, br R$`. `Config.locale` is a
class attribute. UI labels: "US and all other countries not listed"=us, Canada=ca, "UK and Ireland"=uk,
"Australia and New Zealand"=au, "France, Belgium, Switzerland"=fr, "Germany, Austria, Switzerland"=de, Japan=jp,
Italy=it, India=in, Spain=es, Brazil=br.

`Config.set_locale(code)`: if the code changes, **deletes `audible.json`** (forces Amazon re-login; commit 5d76dc0).

Amazon/Audible locale table (audible/localization.py, keyed by country_code):

| code | domain (amazon./audible.) | marketplace id |
|---|---|---|
| us | com | AF2M0KC94RCEA |
| ca | ca | A2CQZ5RBY40XE |
| uk | co.uk | A2I9A3Q2GNFNGQ |
| au | com.au | AN7EY7DTAW63G |
| fr | fr | A2728XDNODOQ8T |
| de | de | AN7V1F1VY261K |
| it | it | A2N7FU2W2BU2ZC |
| es | es | ALMIKO4SZCSAR |
| in | in | AJO3FBRUE6J4S |
| jp | co.jp | A1QAP3MOU4173J |
| **br** | — not in the table → `Locale("br")` raises "can't find locale" | — |

So Brazil is offered in the UI but Audible/Kindle login is broken for it (existing bug; decide whether to drop `br`
or add `com.br` for Kindle only — Audible has no Brazil store in this lib).

Note: these marketplace ids are Audible marketplace ids used in the Audible-app OAuth URL, not the Amazon retail
marketplace ids (e.g. Amazon.com retail is ATVPDKIKX0DER). Don't reuse them for Amazon retail APIs.

Per-retailer locale use:
- Audible: API host `https://api.audible.{domain}`; product URL `https://www.audible.{domain}/pd/{asin}`.
  Whispersync disabled when `Config.locale == "ca"` (commit 5d80a66 fixed it to read the class attribute).
- Kindle: `https://www.amazon.{domain}` and `https://read.amazon.{domain}`, domain from the **saved auth file's
  locale_code** (not live Config).
- Chirp: always `https://api.chirpbooks.com/api/graphql` (comment: other locales redirect to .com). Prices are
  strings parsed with `currency_to_float` (strips everything but digits and `.`; breaks on `1.234,56` formats).
- Libro.fm: always `https://libro.fm/api/v11/`.
- Kobo: `https://storeapi.kobo.com` for everything (no country parameter; prices come back in the account's store).
  Product URL map (kobo.py:47): us→us/en, ca→ca/en, au→au/en, de→de/de, fr→fr/fr, it→it/it, es→es/es, in→in/en;
  uk, jp, br deliberately omitted (no URL, link hidden).

---

## 3. Amazon (shared base for Audible and Kindle)

### 3.1 What is persisted (`audible.json`, written by `Authenticator.to_file`, plain JSON, indent 4)
```
website_cookies: {name: value}         # cookies for .amazon.{domain} issued at registration (quotes stripped)
adp_token: str                          # "{enc:...}{key:...}{iv:...}{name:...}{serial:...}"
access_token: str                       # "Atna|..." bearer, ~60 min
refresh_token: str                      # "Atnr|..."
device_private_key: str                 # PKCS#1 PEM "-----BEGIN RSA PRIVATE KEY-----"
store_authentication_cookie: {cookie: ...}
device_info: {device_serial_number, device_type, device_name, ...}
customer_info: {user_id, name, home_region, account_pool, given_name, ...}
expires: float                          # epoch seconds (computed from utcnow(); see quirk below)
locale_code: "us" | ...
with_username: false
activation_bytes: null
```

### 3.2 Login flow (external-browser OAuth as the "Audible for iPhone" app)
Two entry points, same protocol:
- CLI `Amazon.set_auth()` (amazon.py:87): `audible.Authenticator.from_login_external(locale=Config.locale,
  login_url_callback=default_login_url_callback)`. The callback launches Playwright WebKit with iPhone 12 Pro emulation
  if Playwright is installed (it is not a dependency), sets the init cookies (below), and polls the page URL every 600 ms
  until it contains `/ap/maplanding`. Otherwise it prints the URL and reads the pasted redirect URL from stdin.
- GUI: `gui_auth_context` creates `CustomAuthenticator.from_locale(Config.locale)` (amazon_custom_auth.py), which builds
  the OAuth URL + code_verifier + serial up front and shows the URL as `user_copy_context`. Field:
  `{"name":"login_link","label":"Link","type":"text"}`. Message tells the user the browser will show "Page not found"
  and to paste that URL back. `gui_auth(form_data)` → `external_login(form_data["login_link"])` → register → save →
  reload from file. Exceptions → `False` (dialog shows "Login failed").

Steps:
1. `code_verifier = base64url(32 random bytes)` without `=` padding (ASCII bytes).
2. `serial = uuid4().hex.upper()` (32 hex chars).
3. `client_id = hex( (serial + "#A2CZJZGLK2JJVM").encode() )` (hex of the UTF-8 bytes).
4. `code_challenge = base64url(SHA256(code_verifier))` without padding.
5. OAuth URL = `https://www.amazon.{domain}/ap/signin?` + urlencode of (order as in source):
   ```
   openid.oa2.response_type=code
   openid.oa2.code_challenge_method=S256
   openid.oa2.code_challenge=<challenge>
   openid.return_to=https://www.amazon.{domain}/ap/maplanding
   openid.assoc_handle=amzn_audible_ios_{country_code}
   openid.identity=http://specs.openid.net/auth/2.0/identifier_select
   pageId=amzn_audible_ios
   accountStatusPolicy=P1
   openid.claimed_id=http://specs.openid.net/auth/2.0/identifier_select
   openid.mode=checkid_setup
   openid.ns.oa2=http://www.amazon.com/ap/ext/oauth/2
   openid.oa2.client_id=device:<client_id>
   openid.ns.pape=http://specs.openid.net/extensions/pape/1.0
   marketPlaceId=<audible marketplace id>
   openid.oa2.scope=device_auth_access
   forceMobileLayout=true
   openid.ns=http://specs.openid.net/auth/2.0
   openid.pape.max_auth_age=0
   ```
   (`with_username` variant uses www.audible.{domain} and `amzn_audible_ios_lap_*` — never used by this app.)
   Note `openid.ns.oa2` is literally `www.amazon.com` for every locale.
6. Optional anti-captcha init cookies (Playwright path only; the GUI paste path does not set them):
   `frc` = base64(313 random bytes) without padding; `map-md` = base64(JSON
   `{"device_user_dictionary":[],"device_registration_data":{"software_version":"35602678"},"app_identifier":{"app_version":"3.56.2","bundle_id":"com.audible.iphone"}}`)
   without padding; `amzn-app-id` = `MAPiOSLib/6.0/ToHideRetailLink`.
7. User signs in; Amazon redirects to `https://www.amazon.{domain}/ap/maplanding?...&openid.oa2.authorization_code=<code>&...`
   (a 404 page). Parse the query param `openid.oa2.authorization_code`.
8. Device registration: `POST https://api.amazon.{domain}/auth/register`, JSON body:
   ```json
   {
     "requested_token_type": ["bearer","mac_dms","website_cookies","store_authentication_cookie"],
     "cookies": {"website_cookies": [], "domain": ".amazon.{domain}"},
     "registration_data": {
       "domain": "Device", "app_version": "3.56.2", "device_serial": "<serial>",
       "device_type": "A2CZJZGLK2JJVM",
       "device_name": "%FIRST_NAME%%FIRST_NAME_POSSESSIVE_STRING%%DUPE_STRATEGY_1ST%Audible for iPhone",
       "os_version": "15.0.0", "software_version": "35602678", "device_model": "iPhone", "app_name": "Audible"
     },
     "auth_data": {
       "client_id": "<client_id>", "authorization_code": "<code>", "code_verifier": "<verifier>",
       "code_algorithm": "SHA-256", "client_domain": "DeviceLegacy"
     },
     "requested_extensions": ["device_info","customer_info"]
   }
   ```
   No auth headers; httpx default UA. Non-200 → exception with JSON body. Response consumed:
   `response.success.tokens.mac_dms.{adp_token, device_private_key}`, `tokens.store_authentication_cookie`,
   `tokens.bearer.{access_token, refresh_token, expires_in}`, `tokens.website_cookies[] {Name, Value}` (strip `"` from
   values), `response.success.extensions.{device_info, customer_info}`.
   This registers a visible device ("<Name>'s Audible for iPhone") on the user's Amazon account.
9. Save to `audible.json`.

### 3.3 Token refresh (`Amazon.set_auth`, every run)
After loading the file, `auth.refresh_access_token()` (no-op unless expired). If `expires <= now`:
`POST https://api.amazon.{domain}/auth/token`, **form-encoded**:
`app_name=Audible&app_version=3.56.2&source_token=<refresh_token>&requested_token_type=access_token&source_token_type=refresh_token`.
Response `{access_token, expires_in}` → `expires = now + expires_in`. If the token changed, re-save the file (commit f5d6032).
No exception handling: if refresh fails (revoked device), `set_auth` raises. There is no automatic re-login: the GUI only
re-prompts when `audible.json` is missing (`user_is_authed` only checks file existence; `token_is_valid` is the default
`True`). Re-auth is forced by deleting the file (locale change) or by the user re-running login in Settings.

Quirk: the lib mixes `datetime.utcnow().timestamp()` (naive UTC treated as local) with
`datetime.fromtimestamp(expires) <= datetime.utcnow()`; it is self-consistent, so "expires" is effectively "now + 3600 s".
Port with plain epoch ms.

`website_cookies` are never refreshed by this app (the lib's `/ap/exchangetoken/cookies` call is unused).

### 3.4 How API requests are authenticated (audible `Client` + `Authenticator.auth_flow`)
`audible.AsyncClient(auth=self._auth)` creates an httpx client with `auth=Authenticator`, so **every request through
`self._client` (including Kindle's absolute www.amazon / read.amazon URLs) gets the auth flow applied**.
Default headers: `Accept: application/json`, `Accept-Charset: utf-8`, `Content-Type: application/json`,
`User-Agent: python-httpx/0.23.3`; timeout 10 s; redirects not followed.

Auth mode selection: if `adp_token` and `device_private_key` exist → **signing** (always true after registration);
else bearer.
- Signing headers:
  ```
  date      = utcnow ISO 8601 with microseconds + "Z", e.g. 2026-12-11T15:04:05.123456Z
  data      = METHOD + "\n" + raw_path_with_query + "\n" + date + "\n" + body_utf8 + "\n" + adp_token
  signature = base64( RSA PKCS#1 v1.5 sign(SHA-256, data) with device_private_key )
  x-adp-token:     <adp_token>
  x-adp-alg:       SHA256withRSA:1.0
  x-adp-signature: <signature>:<date>
  ```
  `raw_path_with_query` is the URL path plus `?query` exactly as sent (e.g. `/1.0/catalog/products?num_results=50&...`).
  GET body is the empty string.
- Bearer (fallback, not used in practice): `Authorization: Bearer <access_token>`, `client-id: 0`; refreshes first if expired.

URL building: a relative path like `1.0/catalog/products` becomes `https://api.audible.{domain}/1.0/catalog/products`
(the lib prefixes `1.0/` if missing). Absolute URLs pass through. Any kwarg that isn't an httpx request argument becomes
a query param (so `num_results=50, author=..., title=...`, `query=...` are query params; list values repeat the key).
Query params passed this way are **merged onto** any query already in the URL (httpx `copy_merge_params`).

Status → exception: 400 BadRequest, 401/403 **Unauthorized**, 404 NotFoundError, 429 **RatelimitError**,
503 **ServerError**, other non-2xx UnexpectedError; timeouts → NotResponding; network → NetworkError. Body parsed as
JSON, falls back to text.

### 3.5 Audible retailer (audible.py)
- `name="Audible"`, AUDIOBOOK, `max_concurrency=10`.

**get_book** (price lookup): inside semaphore,
`GET https://api.audible.{domain}/1.0/catalog/products?num_results=50&author=<target.authors raw comma string>&title=<normalized title>&response_groups=contributors, media, price, product_attrs, product_desc, product_extended_attrs, product_plan_details, product_plans`
(response_groups is ONE string with ", " separators). Signed.
For each `products[]` in order:
- skip unless `get_normalized_title(product.title) == target.title` (exact, case-sensitive; no extra author check —
  relies on the API's `author` filter).
- `current_price = price.lowest_price.base`; `list_price = price.list_price.base`.
- if locale != "ca": `alt_price = price.ws4v_upsell_price.base` (Whispersync-for-Voice upsell price).
- if `config.is_audible_plus_member` (defaults **True**): for each `plans[]`, if `"Minerva" in plan.plan_name` →
  `current_price = 0` (Audible Plus catalog).
- `image_url = product.product_images["500"]` (may be absent); `product_url = https://www.audible.{domain}/pd/{asin}`.
- `exists = True`, return.
- **Any KeyError → `continue` to the next product.** Important quirk: outside Canada a product with no
  `ws4v_upsell_price` raises KeyError after the prices are already set, so that product is skipped; if no other product
  matches, the book ends up `exists=False` (unknown) with stale price fields. Verify against live data whether
  `ws4v_upsell_price` is always present; port should probably treat it as optional (behavior change, flag it).
  Also `"Minerva" in None` would raise TypeError (not caught) if a plan lacks `plan_name`.
- No product matched → `exists=False`.
- Errors (503/429/403) propagate and fail the run (no retry for Audible).

**get_wishlist**: page from **0**, `page_size=50`, loop `while page < total_pages`:
`GET /1.0/wishlist?num_results=50&page=<n>&response_groups=contributors, product_attrs, product_desc, product_extended_attrs`.
Consumes `products[].{title, authors[].name, isbn}`; `total_pages = ceil(total_results / 50)`. Book: authors joined
", ", prices 1/1, `audiobook_isbn = isbn` (KeyError if key absent).

**get_library**: page from **1**, `page_size=1000`, loop `while page <= total_pages`:
`GET /1.0/library?num_results=1000&page=<n>&response_groups=contributors, media, product_attrs, product_desc, product_extended_attrs`.
Consumes `items[].{title, authors[].name, isbn, product_images["500"]}`; `total_pages = ceil(total_results/1000)`.

No Audible Plus membership detection from the API: it is the user setting `is_audible_plus_member` (default True).

### 3.6 Whispersync logic (retailer_deal.py `_apply_proper_current_price_audible`, commit 1bb8a2b)
For every Audible book with `alt_price is not None`:
1. Owned Kindle ebook (loose match against the Kindle library) → ebook cost 0, details
   "You already have the Kindle ebook, so add the Audible narration at the Whispersync price."
2. Else find Kindle results from this run (loose match, includes internal ebook rows). None → skip.
3. If KU member and any match has `alt_price == 0` → cost 0, details "The Kindle ebook is free with Kindle Unlimited. Borrow it (add it to your library), then add the Audible narration at the Whispersync price."
4. Else cost = min Kindle `current_price`, details "Buy the Kindle ebook ($X), then add the Audible narration ($Y) at the Whispersync price. The price shown includes both."
5. `total = round(cost + alt_price, 2)`. Skip if `total >= current_price`, or if `cost > 0 and total > config.max_price`.
6. Else `current_price = total`, custom deal `CustomDeal("Whispersync", details)` replaces any other.
Whispersync is not applied in Canada (alt_price never set there).

### 3.7 Kindle retailer (kindle.py)
- `name="Kindle"`, EBOOK, `max_concurrency=3`.
- `set_auth()`: `Amazon.set_auth()` then reads `audible.json`, builds
  `cookies = website_cookies + {"x-access-token": access_token}` and
  `self._headers = {"User-Agent": "Mozilla/5.0 (Linux; Android 10; Kindle) AppleWebKit/537.3", "Accept": "application/json, */*", "Cookie": "k1=v1; k2=v2; ..."}`.
- All Kindle requests go through the audible client (so they are ALSO RSA-signed with x-adp-* headers and carry the
  audible client default headers) plus an explicit `Cookie` header (comment: without the login cookies Amazon treats the
  request as anonymous and intermittently 403s, kindle.py:83).

**Pacing / backoff** (commit 1bb8a2b, "Resolve throttling issues with Kindle causing crashes"):
- `_request_interval` is a **class-level** value shared by every Kindle instance in the process (ASIN search, price
  checks, library). Start 0.5 s, min 0.5 s, max 16 s.
- Before each attempt, `_wait_for_request_slot` (per-instance lock) sleeps until `_next_request_at`, then sets
  `_next_request_at = now + interval` (request *starts* are spaced, not completions).
- On 503 (ServerError, Amazon "automated access" page) or 429 (RatelimitError): `interval = min(interval*2, 16)`,
  `_next_request_at = now + interval`, retry; 4 attempts total, then raise.
- On success: `interval = max(interval*0.9, 0.5)`.
- `_get_or_skip`: if already given up → `None`. Throttle exhausted → warn once
  "Amazon is throttling Kindle requests; skipping the remaining Kindle lookups this run." and set `_gave_up`.
  401/403 (Unauthorized) → warn once "Amazon rejected the Kindle session (403); skipping Kindle this run. If this keeps happening, sign in to Amazon again." and give up. Returns `None`. Other errors propagate.

**get_book_asin** (ASIN search; called from tracked_books with Semaphore(5)):
`GET https://www.amazon.{domain}/kindle-dbs/kws?userCode=AndroidKin&deviceType=A3VNNDO1I14V03&node=2671536011&excludedNodes=&page=1&size=20&autoSpellCheck=1&rank=r&query=<normalized title>`
(via `_get_or_skip`, only Cookie header added). `node=2671536011` is hard-coded (the US Kindle store browse node) for
every locale.
- `None` → add `target.full_title_str` to `skipped_asin_searches`, return target unchanged.
- For `items[]`: match `get_normalized_title(item.title) == target.title` AND
  `is_matching_authors(target.normalized_authors, normalize(item.authors /* list */))`. First match:
  `ebook_asin = item.asin`; `image_url = https://m.media-amazon.com/images/I/{item.iFile}` if `iFile` (this search is
  the only Kindle cover source). Break.

**prefetch** (batch prices): sorted unique ASINs, batches of 100 (200 verified to work):
`GET https://www.amazon.{domain}/api/bifrost/offers/batch/v1/{asin1,asin2,...}?ref_=KindleDeepLinkOffers`
with header `x-client-id: kindle-android-deeplink` + Cookie. Stores `resources[]` by `resource.asin`.

**get_book**: `exists=False` first. No `ebook_asin` → return target (unknown). Offer from prefetch, else single-ASIN
fallback inside the semaphore: same offers URL with one ASIN, up to 10 tries, 1 s sleep between, accept only when
`resources[0].personalizedActionOutput.personalizedActions` is non-empty; `None` from `_get_or_skip` → return `None`.
Nothing found after retries → return `None` (skip, not unknown).
`_apply_offer`:
- no `personalizedActions` → return `None` (skip; "nothing to buy or borrow right now").
- for each action: if `action.offer.digitalPrice` exists → `list_price = max(offer.fullPrice.value or current, current)`,
  `current_price = offer.digitalPrice.value`, `exists = True`, `product_url = https://www.amazon.{domain}/dp/{asin}`
  (later actions overwrite earlier ones); elif `action.actionProgram.programCode == "KINDLE_UNLIMITED"` → `alt_price = 0`.
- `printListPrice` and savings fields deliberately ignored (missing/$0/below Kindle price for some books, kindle.py:203).
- KU-only (borrow but no buy action) → returns target with `exists=False` (unknown).

**Kindle Unlimited**: no membership detection; user setting `is_kindle_unlimited_member`. KU members get
`current_price = alt_price (0)` in post-processing; also used for Whispersync.

**get_wishlist**: returns `[]` (not supported, "proving to be a nightmare").

**get_library**: loop with `paginationToken` (starts 0 = omitted):
`GET https://read.amazon.{domain}/kindle-library/search?query=&libraryType=BOOKS&sortType=recency&resourceType=EBOOK&querySize=50[&paginationToken=<int>]`
headers = `self._headers` (Kindle UA, Accept, Cookie). Uses `_get` (NOT skip): throttling raises so the library fetch
fails rather than returning a partial library (kindle.py:251 — a partial library would surface owned books as deals).
Consumes `itemsList[].{title, authors[0] (first author string only), asin}`; continue while `paginationToken` is present
(cast to int).

---

## 4. Chirp (chirp.py)

- `name="Chirp"`, AUDIOBOOK, `max_concurrency=10`. US only.
- Endpoint: `POST https://api.chirpbooks.com/api/graphql` for everything.
- `make_request` headers: `Accept: application/json`, `Content-Type: application/json`,
  `User-Agent: ChirpBooks/5.20.2 (Android)`, plus `authorization: Bearer <token>` when set. Non-2xx → `{}`.
  **The UA version is load-bearing**: commit 70236c4 ("Bump Chirp endpoint to fix authentication issue") fixed sign-in
  solely by changing the UA from `ChirpBooks/5.13.9` to `ChirpBooks/5.20.2`.
- Auth errors come back as HTTP 200 with `errors[].code in {"token_invalid","unauthorized"}`.

**Auth**
- Persisted `chirp.json` = the entire signIn GraphQL response + `created_at` (epoch s). Token at
  `data.signIn.user.token` (JWT, ~1 year).
- `user_is_authed`: token present and not expired per JWT `exp` (base64url-decode the payload; unparsable or no `exp`
  → treat as valid). No fixed TTL anymore (commit 555486f removed the 14-day window).
- `token_is_valid`: POST
  `{"query":"query AndroidCurrentUserAudiobooks($page: Int!, $pageSize: Int!) { currentUserAudiobooks(page: $page, pageSize: $pageSize, sort: TITLE_A_Z, clientCapabilities: [CHIRP_AUDIO]) { audiobook { id } } }","variables":{"page":1,"pageSize":1},"operationName":"AndroidCurrentUserAudiobooks"}`
  → valid unless auth-error codes. (A non-2xx yields `{}`, which counts as valid.)
- Sign in: POST
  `{"query":"mutation signIn($email: String!, $password: String!) { signIn(email: $email, password: $password) { user { id token webToken email } } }","variables":{"email":"...","password":"..."}}`
  (no operationName). Success iff `data.signIn.user.token`. Save whole response + created_at.
- `set_auth`: reuse token if authed and valid; else CLI prompts "Chirp account email" / "Chirp Password" (hidden);
  on failure prints "Chirp login failed, please try again." and recurses (loops forever on CLI).
- GUI: title "Login to Chirp", fields `email` (type email), `password` (type password); `gui_auth` = sign in.

**get_book** — note: does NOT use `make_request`: no auth header, no Chirp UA (aiohttp default UA), no Accept header;
works anonymously. Also used without any `set_auth` for the Libro.fm list-price enrichment. Inside semaphore, POST:
```json
{"query":"fragment audiobookFields on Audiobook{id averageRating coverUrl displayAuthors displayTitle ratingsCount url allAuthors{name slug url}} fragment audiobookWithShoppingCartAndUserAudiobookFields on Audiobook{...audiobookFields currentUserShoppingCartItem{id}currentUserWishlistItem{id}currentUserUserAudiobook{id}currentUserHasAuthorFollow{id}} fragment productFields on Product{discountPrice id isFreeListing listingPrice purchaseUrl savingsPercent showListingPrice timeLeft bannerType} query AudiobookSearch($query:String!,$promotionFilter:String,$filter:String,$page:Int,$pageSize:Int){audiobooks(query:$query,promotionFilter:$promotionFilter,filter:$filter,page:$page,pageSize:$pageSize){totalCount objects(page:$page,pageSize:$pageSize){... on Audiobook{...audiobookWithShoppingCartAndUserAudiobookFields futureSaleDate currentProduct{...productFields}}}}}",
 "variables":{"query":"<normalized title>","filter":"all","page":1,"promotionFilter":"default"},
 "operationName":"AudiobookSearch"}
```
(no pageSize sent → server default). No status check: a non-JSON or error response raises and fails the run.
- `data.audiobooks.objects` empty → `exists=False`.
- For each object: skip if `currentProduct` null; match iff `displayTitle == target.title` (**exact string compare of the
  raw displayTitle against the normalized target title** — Chirp titles with a subtitle or "(...)" never match; preserve
  or knowingly fix) AND authors match (`allAuthors[].name`, Levenshtein rule).
- `list_price = currency_to_float(currentProduct.listingPrice)`, `current_price = currency_to_float(currentProduct.discountPrice)`
  (strings like "$14.99"), `image_url = coverUrl`, `product_url = url` if absolute else `https://www.chirpbooks.com{url}`.
  `exists` stays True (constructor default). Return first match.
- None matched → `exists=False`.

**get_wishlist** (authed, pageSize 15, page from 1, until a page returns no objects):
```json
{"query":"fragment audiobookFields on Audiobook{id averageRating coverUrl displayAuthors displayTitle ratingsCount url allAuthors{name slug url}} fragment productFields on Product{discountPrice id isFreeListing listingPrice purchaseUrl savingsPercent showListingPrice timeLeft bannerType} query FetchWishlistDealAudiobooks($page:Int,$pageSize:Int){currentUserWishlist{paginatedItems(filter:\"currently_promoted\",sort:\"promotion_end_date\",salability:current_or_future){totalCount objects(page:$page,pageSize:$pageSize){... on WishlistItem{id audiobook{...audiobookFields currentProduct{...productFields}}}}}}}",
 "variables":{"page":<n>,"pageSize":15},"operationName":"FetchWishlistDealAudiobooks"}
```
Quirk: `filter:"currently_promoted"` means **only wishlist items currently on sale are returned**, not the whole wishlist.
Consumes `data.currentUserWishlist.paginatedItems.objects[].audiobook.{displayTitle, allAuthors[].name}`.

**get_library** (authed, pageSize 15, page from 1, until empty):
```graphql
query AndroidCurrentUserAudiobooks($page: Int!, $pageSize: Int!) {
    currentUserAudiobooks(page: $page, pageSize: $pageSize, sort: TITLE_A_Z, clientCapabilities: [CHIRP_AUDIO]) {
        audiobook {
            id
            coverUrl
            allAuthors{name}
            displayTitle
            displayAuthors
            displayNarrators
            durationMs
            description
            publisher
        }
        archived
        playable
        finishedAt
        currentOverallOffsetMs
    }
}
```
(sent dedented, with `operationName: "AndroidCurrentUserAudiobooks"`). Consumes
`data.currentUserAudiobooks[].audiobook.{displayTitle, allAuthors[].name, coverUrl}`. A non-2xx page (`{}`) ends the loop
silently → possible partial library (no error).

No subscription handling. No throttling/retry.

---

## 5. Libro.fm (librofm.py)

- `name="Libro.FM"`, AUDIOBOOK, `max_concurrency=10`. US only.
- Base `https://libro.fm/api/v11/` (moved from `/api/v10/` in commit 2b9f16c "Fix libro.fm support", which also
  added the X-LibroFm-* headers). Paths are joined with `urljoin`, so `"/oauth/token"` resolves to
  `https://libro.fm/oauth/token` (root), while `"library"` → `https://libro.fm/api/v11/library`.
- Headers on every request: `User-Agent: okhttp/3.14.9`, `X-LibroFm-Device: sdk_phone_x86_64`,
  `X-LibroFm-OsVer: Android 11`, `X-LibroFm-AppVer: 7.6.1`, plus `authorization: Bearer <token>` when set.
  (`USER_AGENT_DOWNLOAD` and `CLIENT_VERSION` constants are unused.)
- Non-2xx → `{}`. **401 with a token set → clear the token and delete `librofm.json`** (forces re-login next time).

**Auth**
- `POST https://libro.fm/oauth/token` JSON `{"grant_type":"password","username":"...","password":"..."}`.
  Success iff `access_token` in the response. Persist the whole response JSON as `librofm.json`. No refresh flow, no
  `expires_in` used; token reused indefinitely (commit 555486f).
- `user_is_authed`: file has `access_token`.
- `token_is_valid`: `GET library?page=1`; valid iff the token wasn't cleared by a 401 (other errors count as valid).
- CLI `set_auth`: prompts "Libro FM Username" / "Libro FM Password"; on failure prints "Login failed. Try again." and
  recurses — then falls through to `response["access_token"]` on the failed response (latent KeyError bug).
- GUI: title "Login to Libro.FM", fields `username` (text), `password` (password).

**get_book_isbn** (enrichment, Semaphore(5)): inside semaphore
`GET explore/search?q=<normalized title>&searchby=titles&sortby=relevance#results`
(the `#` is inside a query value; aiohttp percent-encodes it as `%23` — keep it encoded).
Consumes `audiobook_collection.audiobooks[].{title, authors (list of strings), isbn, cover_url}`. First item with
`get_normalized_title(title) == target.title` and matching authors → `audiobook_isbn`, `image_url` (protocol-relative
`//covers.libro.fm/...` → prefix `https:`). Only the first result page. An auth failure (`{}`) raises KeyError → fails the sync.

**get_book**: no ISBN → `exists=False`. Inside semaphore, up to 10 immediate retries (no sleep) of
`GET explore/audiobook_details/<isbn>`; first non-empty response:
`list_price = target.audiobook_list_price` (Libro gives no list price; from Chirp or 0, then fixed up by
`_apply_proper_list_prices`), `current_price = currency_to_float(data.purchase_info.price)`,
`image_url = https:` + `data.audiobook.cover_url`, `product_url = https://libro.fm/audiobooks/{int(float(isbn))}`
(ISBN can come back from the DB as `'9780000000002.0'`, librofm.py:200-205). All 10 empty → `None` (skip).
`target.audiobook_isbn` is used raw in the details URL (if it is a float string, the details call likely fails; preserve
the int normalization there too).

**get_wishlist**: page from 1, `GET explore/wishlist?page=<n>`; `data.wishlist` falsy → return `[]` (drops anything
already collected); consumes `data.wishlist.audiobooks[].{title, authors[], isbn}`, `data.wishlist.total_pages`.

**get_library**: page from 1, `GET library?page=<n>`; consumes `audiobooks[].{title, authors[], isbn, cover_url}`,
`total_pages` (KeyError if the call failed → library sync fails → fallback to stored copy).

No subscription handling. No throttling beyond the semaphore.

---

## 6. Kobo (kobo.py) — `KoboEbook` and `KoboAudiobook`

| | KoboEbook | KoboAudiobook |
|---|---|---|
| name | `Kobo E-Book` | `Kobo Audiobook` |
| format | EBOOK | AUDIOBOOK |
| search `typesToInclude` | `book` | `audiobook` |
| product metadata key | `Book` | `Audiobook` |
| library entitlement key | `BookMetadata` | `AudiobookMetadata` |
| storefront type | `ebook` | `audiobook` |
Both use `kobo.json`, `max_concurrency=10`.

Constants: `STORE_API=https://storeapi.kobo.com`, `AUTH_HOST=https://auth.kobobooks.com`, `AFFILIATE=Kobo`,
`APP_VERSION=10.8.2.39915`, `PLATFORM_ID=00000000-0000-0000-0000-000000004000` (Android app),
`DEVICE_OS=Android`, `DEVICE_OS_VERSION=34`,
`USER_AGENT="Mozilla/5.0 (Linux; U; Android 2.0; en-us;) AppleWebKit/538.1 (KHTML, like Gecko) Version/4.0 Mobile Safari/538.1 (Kobo Touch 0373/4.38.23171)"`
(Kobo Touch e-reader UA even though pairing as Android — keep as is), `ClientKey = base64(PLATFORM_ID ascii)`.
**Load-bearing** (kobo.py:74-79): pairing as the Android platform (…4000) is what makes audiobook search work; pairing as
an e-reader (…0373) returns zero audiobooks from `/v1/products`.

Device identity: `DeviceId` = 64 random hex chars, `SerialNumber` = 32 random hex chars (lowercase), generated once and
persisted; reused across re-pairs.

**Persisted `kobo.json`**: `{created_at, DeviceId, SerialNumber, AccessToken, RefreshToken, UserKey, UserId, UserEmail}`.

**Auth flow (device pairing, like a smart-TV app)**
1. `GET https://auth.kobobooks.com/ActivateOnWeb?pwspid=<PLATFORM_ID>&wsa=Kobo&pwsdid=<DeviceId>&pwsav=10.8.2.39915&pwsdm=<PLATFORM_ID>&pwspos=Android&pwspov=34`
   with the Kobo UA, 15 s timeout (sync `requests`). HTML response; scrape:
   - poll endpoint: regex `data-poll-endpoint="([^"]+)"` → HTML-unescape → prefix `https://auth.kobobooks.com`.
   - start URL: regex `qrcodegenerator/generate\?url=([^"'&]+)` → URL-decode.
   - activation code: regex `qrcodegenerator/generate.+?%26code%3D(\d+)`.
   Missing pieces → error ("Kobo may have changed the page format").
2. User opens the start URL in any browser, signs in (Google/Facebook/Apple/Kobo), confirms the code.
3. Poll: `POST <poll_url>` (no body, Kobo UA). JSON (parsed regardless of content-type): when
   `Status == "Complete"`, parse `RedirectUrl` query → `userKey`, `userId`, `email`. Anything else → still pending.
   CLI polls every 5 s forever; GUI `auto_poll` calls `gui_auth({})` every 5 s for ~10 min.
4. `POST https://storeapi.kobo.com/v1/auth/device` JSON
   `{"AffiliateName":"Kobo","AppVersion":"10.8.2.39915","ClientKey":"<b64>","DeviceId":"...","PlatformId":"<PLATFORM_ID>","SerialNumber":"...","UserKey":"<userKey>"}`
   (UserKey omitted if unknown), Kobo UA. Requires `TokenType == "Bearer"`; take `AccessToken`, `RefreshToken`,
   `UserKey` (replaces the stored one only if one was already set). Persist.
- GUI context: title "Login to Kobo", no fields, message with numbered steps including the code,
  `user_copy_context = start_url`, `auto_poll=True`. If ActivateOnWeb fails: `pop_up_type="message"` with the error.
- `user_is_authed`: AccessToken + UserKey present; if there is **no** RefreshToken, also require `created_at` within
  14 days (`TOKEN_TTL`). With a refresh token the session never expires client-side.
- `set_auth`: authed → return (no live validation). Else, if a refresh token exists → try refresh. Else the pairing flow above.
- **Refresh**: `POST https://storeapi.kobo.com/v1/auth/refresh` JSON
  `{"AppVersion":"10.8.2.39915","ClientKey":"<b64>","PlatformId":"<PLATFORM_ID>","RefreshToken":"..."}` with Kobo UA and
  `Authorization: Bearer <old access token>` (empty string if none). Requires `TokenType == "Bearer"`; update
  AccessToken (+ RefreshToken if returned); persist.
- **Lazy refresh on 401**: every store call (`_store_response`) that gets 401 refreshes and retries once.

Store request headers: `User-Agent: <Kobo UA>`, `Accept: application/json`, `Authorization: Bearer <AccessToken>`.
Non-2xx or bad JSON → `{}`.

**get_book** (inside semaphore): `GET https://storeapi.kobo.com/v1/products?q=<normalized title>&typesToInclude=<book|audiobook>&pageindex=0&pagesize=20`.
For `Items[]` → `item[Book|Audiobook]`:
- needs `Title`; `get_normalized_title(Title) == target.title`; authors from `Contributors` (normally ONE
  comma-separated string; a list of strings or `{Name|name}` objects also handled) must match (Levenshtein rule).
- `Price.Price` required (else skip item). `list_price = WasPrice` if truthy else current.
  `current_price = 0` if `IsFree` else `Price.Price`.
- Member price (`_kobo_member_price`): non-empty `ApplicableSubscriptions` → 0 (Kobo Plus); else `ActiveLovePrice` or
  `LovePrice` (number, or object with `.Price`) if `< current_price`. Stored as `alt_price`; applied only for
  `is_kobo_plus_member` users in post-processing (`retailer_deal._apply_proper_current_price_kobo`).
- `image_url = https://cdn.kobo.com/book-images/{ImageId}/image.jpg`;
  `product_url = https://www.kobo.com/{country}/{lang}/{ebook|audiobook}/{Slug}` (Slug verbatim; None for uk/jp/br).
- `exists=True`, return first match. No items or no match → `exists=False`.
- Quirk: a failed/expired-auth search returns `{}` → `exists=False` → book hidden as "unknown" for up to 7 days.

**get_wishlist**: `GET /v1/user/wishlist?PageIndex=<n from 0>&PageSize=100`; `Items[].ProductMetadata.[Book|Audiobook]` →
Book via `_book_from_product_dict` (title, authors from `Contributors` or `ContributorRoles`, prices as above or
1/1 placeholder when no price, member alt price, cover). Stop when `Items` empty or `page_index >= TotalPageCount` (default 1).

**get_library**: sync protocol, up to 100 pages:
`GET /v1/library/sync?DownloadUrlFilter=Generic&PrioritizeRecentReads=false` with request header
`x-kobo-synctoken: <token>` (empty string first). Body is a JSON array (parsed regardless of content-type); each entry's
`NewEntitlement` or `ChangedEntitlement` → `[BookMetadata|AudiobookMetadata]` → Book. Next token from response header
`x-kobo-synctoken`; continue only while response header `x-kobo-sync` equals `continue` (case-insensitive). Non-2xx ends
the loop silently (partial library possible).

No throttling/backoff besides the semaphore; no retries except the single post-refresh retry.

---

## 7. Behavior worth preserving (bug-fix provenance)

| Behavior | Where / commit |
|---|---|
| Kindle pacing + exponential backoff with shared interval; give-up-once with a single warning; batch offers prefetch (100/batch) with single-ASIN fallback; throttled ASIN searches not persisted so they retry | kindle.py:12-118, 156-181; tracked_books.py:463-469; 1bb8a2b |
| Kindle library NOT skipped on throttling (partial library would surface owned books as deals) | kindle.py:251; also owned-book retention 9cedd96 |
| Kindle requests must carry the login Cookie header (anonymous → intermittent 403) | kindle.py:83 |
| Kindle list price = max(fullPrice, digitalPrice); ignore printListPrice/savings | kindle.py:201-209 |
| `get_book` returning `None` = skip (rate-limited) vs `exists=False` = unknown for 7 days | retailer_deal.py:119-131 |
| Whispersync total-cost logic and the "Whispersync" custom deal text | retailer_deal.py:164-230; 1bb8a2b |
| No Whispersync in Canada (read class-level locale) | audible.py:28; 5d80a66, f5d6032 |
| Access token refresh persisted each run | amazon.py:99-103; f5d6032 |
| Changing locale deletes Amazon creds | config.py:61-72; 5d76dc0 |
| Chirp UA version `ChirpBooks/5.20.2 (Android)` fixes sign-in | chirp.py:21; 70236c4 |
| Chirp/Libro tokens reused until server rejects (JWT exp for Chirp; 401 → delete file for Libro) + live `token_is_valid` before skipping login dialog | chirp.py, librofm.py, gui/main.py:471-483; 555486f |
| Libro API v11 + X-LibroFm-Device/OsVer/AppVer headers | librofm.py:21,48-51; 2b9f16c |
| Libro list price sourced from Chirp when Libro is the only audiobook retailer | tracked_books.py:198-230 |
| Libro ISBN float-string normalization for product URL | librofm.py:200-205 |
| Libro/Kobo/Kindle protocol-relative / id-based cover URL construction | librofm.py:15, kobo.py:35, kindle.py:145-149 |
| Kobo pairs as Android platform (audiobook search) | kobo.py:74-84; a992d98 |
| Kobo Plus / Love price via alt_price, members only | kobo.py:505-520; ac1f751 |
| Kobo storefront URL only for verified locales | kobo.py:44-67; d068430 |
| Loose owned-book matching (translators/imprints/numerals) | book_match.py; 3d7dea3 |
| Deals pruned once that format is owned | book.py:233-259; 9cedd96 |

---

## 8. Risks for the browser-extension port

General MV3 constraints:
- `fetch` cannot set `User-Agent` (Chrome silently ignores it), `Cookie`, `Origin`, `Referer`, etc. Use
  `chrome.declarativeNetRequest` `modifyHeaders` rules (scoped by `requestDomains` + `initiatorDomains: [extension id]`
  or `tabIds: [-1]`) to set/remove `User-Agent`, `Cookie`, `Origin`.
- Service-worker `fetch` to a host-permitted origin includes the browser's cookies only with `credentials: "include"`;
  POSTs will carry `Origin: chrome-extension://<id>`. Some APIs may reject an unknown Origin or unexpectedly treat the
  request as a browser session. Strip `Origin` via DNR if needed.
- The service worker can be killed after ~30 s idle / 5 min per event: Kindle's paced loops (up to 16 s gaps), Kobo
  activation polling, and long library syncs need `chrome.alarms`/offscreen keep-alive or resumable state.
- No filesystem: persist credentials in `chrome.storage.local` (consider encrypting the Amazon private key and tokens).
- Python's `asyncio.Semaphore` + `gather` map directly to a small promise pool.

**Audible**
- Needs **RSA PKCS#1 v1.5 / SHA-256 signing** for every API call (or bearer with `client-id: 0`). WebCrypto supports
  RSASSA-PKCS1-v1_5 but only imports PKCS#8/JWK; `device_private_key` is a PKCS#1 PEM → wrap it in a PKCS#8 ASN.1
  envelope (or parse to JWK) before `importKey`. Signing path must be the exact encoded path+query string the fetch sends.
- Login: the OAuth URL can be opened in a normal tab; detect `/ap/maplanding` with `chrome.tabs.onUpdated` /
  `webNavigation` and read the code (much better than copy/paste). The user's real Amazon session in that tab may
  auto-complete login (fine) but captcha/2FA behavior is Amazon's normal web flow. Setting the `frc`/`map-md`/`amzn-app-id`
  init cookies in the user's real browser profile could alter their normal Amazon browsing (app-mode cookie) — avoid or
  remove after login.
- Registration creates an "Audible for iPhone" device on the account; each re-login adds another unless the old one is
  deregistered (`POST https://api.amazon.{domain}/auth/deregister` with bearer) — the Python app never deregisters.
- `api.amazon.{domain}/auth/register` and `/auth/token` POSTs from an extension origin: unverified whether Amazon
  rejects `Origin: chrome-extension://...`; plan a DNR rule to drop Origin.
- `ws4v_upsell_price` KeyError quirk (3.5) and Brazil locale missing.
- No retries today; Audible 503/429 fails the run. Consider adding Kindle-style backoff.

**Kindle**
- Today depends on Amazon device cookies from registration + synthetic `x-access-token` cookie + RSA-signed headers +
  a spoofed Android-Kindle UA (library call). A `Cookie` header cannot be set from `fetch`: either (a) rely on the
  user's own logged-in `www.amazon.*` / `read.amazon.*` browser cookies with `credentials: "include"` (simplest; KWS,
  bifrost offers and kindle-library/search are used by Amazon's own web/app clients but which ones accept a web session
  is **unverified**), or (b) inject the device cookies with a DNR `modifyHeaders` Cookie rule (overrides the user's
  cookies for those requests).
- Mixing the user's browser cookies with device cookies under the same names (`session-id`, `ubid-main`, `at-main`,
  `x-main`...) via `chrome.cookies.set` would clobber the user's real Amazon session — don't.
- `node=2671536011` (US Kindle store node) is hard-coded for all locales — likely wrong outside US; verify.
- Throttling: Amazon returns 503 "automated access" bursts; keep the shared adaptive pacing, and keep max 3 concurrent.
  Background requests carrying the user's real session cookies risk bot-flags on the user's actual account.
- `read.amazon.{domain}` UA spoof needs DNR.

**Chirp**
- Sign-in depends on `User-Agent: ChirpBooks/5.20.2 (Android)` → needs a DNR UA rule for `api.chirpbooks.com`; the
  UA will need bumping when Chirp raises the minimum app version.
- Search runs unauthenticated with a default UA today — probably works from an extension as is.
- Origin header on GraphQL POST from the extension is untested; strip via DNR if rejected.
- Password-grant login means the extension handles the user's raw password (only to obtain the ~1-year JWT; don't store it).

**Libro.fm**
- Spoofed `okhttp/3.14.9` UA needs DNR; custom `X-LibroFm-*` headers are fine from `fetch`.
- `/oauth/token` password grant from an extension origin: Origin handling unverified.
- The `#` inside `sortby=relevance#results` must stay percent-encoded (`URLSearchParams` does this; a hand-built URL would
  turn it into a fragment).
- No token refresh; on 401 the user must log in again.

**Kobo**
- ActivateOnWeb is HTML scraping (regex over the page) — fragile; DOMParser isn't available in a service worker, but the
  regexes port directly. Kobo UA spoof needs DNR (unverified whether ActivateOnWeb/storeapi require it).
- Polling activation from a service worker for minutes needs keep-alive/alarms; alternatively watch the user's activation
  tab.
- `storeapi.kobo.com` uses a plain bearer + refresh token: easiest retailer to port. Library sync relies on reading the
  response headers `x-kobo-synctoken` / `x-kobo-sync` — readable from an extension (no CORS exposure limits with host
  permissions), but verify.
- No locale parameter on the API; prices are in the account's store currency regardless of the app locale.

**Cross-cutting**
- `currency_to_float` strips all non `[0-9.]` characters — wrong for locales using `,` decimals (Chirp/Libro are US-only, so
  only a risk if extended).
- `is_matching_authors` must use the InDel-normalized ratio (2·LCS/(m+n)) with the 0.8 cutoff to keep the same matches.
