# TBR Deal Finder: GUI inventory (Flet 0.28.3 desktop app)

Scope: `tbr_deal_finder/gui/main.py`, `gui/widgets.py`, `gui/pages/*`, plus the non-GUI modules they call
(`book.py`, `config.py`, `retailer_deal.py`, `tracked_books.py`, `owned_books.py`, `utils.py`,
`desktop_updater.py`, `retailer/*.py`, `queries/*.sql`), README.md, docs/desktop-app.md, and
`git log -- tbr_deal_finder/gui`. All paths below are relative to `tbr_deal_finder/` unless stated.
Behavior was found by reading the code. Nothing was run, so the items marked "(by code reading)" are inferences that have not been checked against the running app.

README.md and docs/ reference no screenshots. The only image is `assets/icon.png`, which is the logo.

---

## 1. App shell and navigation

```
+---------------------------------------------------------------------------+
| TBR Deal Finder                                              [gear icon]  |  AppBar (BLUE_GREY_900)
+--------------+------------------------------------------------------------+
| All Deals    |                                                            |
| Latest Deals |    content_area (padding 20) = current page's build()      |
| Wishlist     |                                                            |
| Owned Books  |                                                            |
|              |                                                            |
|   [logo 80px]|                                                            |
| [Update      |                                                            |
|  Available]  |                                                            |
+--------------+------------------------------------------------------------+
```
- `gui/main.py:68-80`: dark theme only. The window is 1200x800 with a minimum of 800x600.
- `main.py:145-265`: a 200px left `NavigationRail` with four destinations. All Deals (index 0, the default), Latest
  Deals, Wishlist, Owned Books. The base64 logo sits at the bottom of the rail. When a newer GitHub release exists, an orange
  "Update Available" pill appears under the logo (`main.py:913-928`) and opens the update dialog.
- Settings is reached only through the AppBar gear (`main.py:153-157`). Opening Settings or Book Details deselects the rail
  (`selected_index=None`).
- Routing is an in-memory `current_page` string. There are no URLs, no history stack, and only one level of
  `previous_page` (`main.py:282-283, 413-414, 429-438`). Back from Book Details returns to that one page. With no previous page
  it falls back to All Deals.
- Page objects are singletons created once at startup (`main.py:48-53`). Every navigation calls `page.build()`, which
  rebuilds the whole control tree (`main.py:294-297, 354-372`).
- State retention: All Deals, Wishlist, and Owned Books keep their loaded items, search text, and filters across navigation.
  Clicking **Latest Deals** in the rail clears the state of both All Deals and Latest Deals (`main.py:287-290`). Wishlist and
  Owned Books are not refreshed by that.
- Nav lockout: `disable_navigation()` / `enable_navigation()` (`main.py:337-352`) disable the rail during long operations.
  `nav_changed` also snaps the selection back if a click gets through (`main.py:269-277`).
- Startup sequence (`main.py:931-942`): `release_duckdb_default_connection()`, then `make_migrations()`, then `ft.app`. The
  constructor runs `check_for_updates_silently()` synchronously (`main.py:57, 736-749`). That is a blocking `requests.get` to
  the GitHub releases API with a 5s timeout, executed before the UI is interactive.

## 2. First-run / onboarding

- With no `config.ini`, `self.config` is None. Every page except Settings then renders the welcome prompt
  (`main.py:356-357, 374-402`). The prompt is a gear icon, the text "Welcome to TBR Deal Finder!", "You need to configure
  your settings before getting started.", and a **Configure Settings** button. The nav rail is disabled at this point. A side
  effect inside `get_config_prompt` causes this (`main.py:376`).
- Settings defaults on first run (`settings.py:15-23, 47-49`): every retailer is checked, max price 8.0, min discount 30,
  locale `us`, Audible Plus on, Kindle Unlimited off, Kobo Plus off, no library paths.
- Saving creates the config, re-enables navigation, and lands on **All Deals** (`settings.py:410-412`, `main.py:448-456`).
  All Deals is empty at that point and shows "No deals found / Try adjusting your search or filters". Nothing starts a run.
  The user has to discover Latest Deals and click **Get Latest Deals**. docs/desktop-app.md ("Setup Wizard ... The app begins
  searching automatically") describes a wizard and an automatic first run that do not exist.
- Cancel on first run sets `current_page="all_deals"`, which shows the welcome prompt again (`settings.py:417-425`).
- Retailer logins are not part of onboarding. They happen lazily, the first time a sync needs them (section 4).

## 3. Shared list-page framework (All Deals, Latest Deals, Wishlist, Owned Books)

`gui/pages/base_book_page.py` with the deal-specific extensions in `gui/pages/base_deals_page.py`.

Layout sketch (`base_book_page.py:70-109`):
```
<Title> [page header actions...]
[ Search... (expand) ] [Format v] [Custom Deal v]* [Max Price: 8.0 / slider]**
(loading: spinner + "Loading..." + "Syncing and retrieving your TBR. This may take a few minutes...")
+--------------------- bordered grid ---------------------+
| [tile] [tile] [tile]                                     |   1/2/3 columns by window width
| [tile] [tile] [tile]                                     |   3 rows per page
| [tile] [tile] [tile]                                     |
+----------------------------------------------------------+
Showing 1-9 of 42 items                    [<] Page 1 of 5 [>]
```
\* deals pages only.  \*\* All Deals only (`base_book_page.py:140`, selected by matching the title string).

- **Grid**: a `ResponsiveRow` with 12 columns. The column count comes from window width: 3 at >=1450px, 2 at >=950px, otherwise 1
  (`base_book_page.py:331-342`). Items per page = 3 rows x columns, so 3, 6, or 9 tiles (`:53-56`).
- **Pagination** is manual: prev/next chevrons, "Page X of Y", and "Showing a-b of N items" (`:200-237`). Any filter change resets to
  page 0 (`:256`). On resize the page index is recomputed to keep the first visible item on screen (`:344-355`).
- **Search** (`:258-264`) runs on every keystroke with no debounce. It is a case-insensitive substring match on the title. The
  author match is `get_normalized_authors(query)[0] in str(item.normalized_authors)`, which strips non-alphanumerics, lowercases,
  and substring-matches against the string form of a Python list.
- **Format filter**: All / E-Book / Audiobook. Wishlist adds "Either Format", which matches `BookFormat.NA` (books that came from
  CSV exports) (`wishlist.py:30-32, 73-82`).
- **Price filter** (`:277-281`) is applied on every list page. It keeps items with `override_price_enforcement` or
  `current_price <= price_filter`. The slider appears only on All Deals. It runs from 0 to `config.max_price` with
  `divisions=ceil(max_price)`, and the label shows the raw float ("Max Price: 8.0", no currency symbol).
- **Custom Deal filter** (deals pages, `base_deals_page.py:23-57`) has the options "None", "Exclude Custom Deals", and then every
  custom deal type present among the currently filtered items (for example "Whispersync" or "2 for 1 Credit"). The options are rebuilt on every filter pass.
- **Sort**: fixed alphabetical by `deal_id` = `title__authors__format__retailer` (`:287-289`). The user has no sort control. You
  cannot sort by price, discount, date found, or retailer.
- **Empty state**: a SEARCH_OFF icon plus per-page main and sub messages (`:167-177`).
- **Loading state**: a spinner plus the copy "Syncing and retrieving your TBR. This may take a few minutes if you've recently made
  changes to your wishlist, exports, or this is your first time." (`:76-89`). The deals pages never show it, because they load
  synchronously from the DB.
- **Error state**: there is none in the UI. Load exceptions are logged and the page shows the empty state (`all_deals.py:30-33`,
  `wishlist.py:59-62`, `owned_books.py:52-55`).

### Tile anatomy (`widgets.py:59-99`)
A Card containing a cover on the left, an info column, and an optional trailing icon. An optional overlay holds action icons at
the top right.
Covers (`widgets.py:29-56`) are 200px tall. E-book covers are 2:3 portrait and audiobook covers are 1:1 square. A grey book
icon placeholder appears when the URL is missing or fails to load (`error_content`).

### Price-tracking toggle (`base_book_page.py:382-430`)
The eye icon opens a confirm dialog that reads "Enable/Disable price tracking for <title>?". On **Yes**,
`update_price_tracking` sets `tbr_book.disable_price_tracking`. **Disabling also deletes every `retailer_deal` row for that
title+author (all formats and retailers), which erases its price history** (`book.py:219-231`). The current page then reloads,
and so does every other list page that has items loaded.

## 4. Pages

### 4.1 All Deals (`all_deals.py`, default landing page)
- Title "All Active Deals". Data comes from `get_active_deals()`: the latest `retailer_deal` row per
  (title, authors, retailer, format), excluding deleted and internal rows, joined to `tbr_book.image_url`
  (`queries/get_active_deals.sql`). It is then filtered by `is_qualifying_deal(config, book)`: price <= max_price AND
  discount >= min_discount, or `override_price_enforcement` (`book.py:281-284`).
- `get_active_deals` also runs `prune_retailer_deal_table` as a side effect on every load (`book.py:259-267`), so a read performs writes.
- Reads only from the local DB. It makes no network calls and has no auth step.
- Each tile is one deal, that is one retailer x format. The same book at three retailers appears as three separate tiles.
- Tile (`base_deals_page.py:126-146`):
  ```
  [cover]  Retailer (blue, bold)                    [copy][open][eye]
           Title (truncated 60)
           by Authors (grey)
           $3.99 (60% off)  was $9.99
           [tag icon] Whispersync   <- amber badge, tooltip = custom_deal_details
  ```
  - Copies the title to the clipboard and shows the snackbar "Copied title".
  - Opens `product_url` with `page.launch_url`. This icon appears only when `product_url` is set.
  - The eye icon opens the price-tracking dialog.
  - Clicking the card opens Book Details for that book in that format.
- Empty: "No deals found / Try adjusting your search or filters".

### 4.2 Latest Deals (`latest_deals.py`). This page is where a "run" happens.
```
Latest Deals  [Get Latest Deals (sync icon)][i]  Last run: 2026-12-10 14:02   (green)
                                                 or "Next run available in 5 hours" (orange)
                                                 or "No previous runs" (grey)
(progress: indeterminate ProgressBar + "Checking for latest deals...")   <- only while running
[Search...] [Format v] [Custom Deal v]
<grid of tiles> + pagination
```
- Data comes from `get_deals_found_at(last_run_time)`: rows whose `timepoint` equals the last successful run's timestamp, excluding
  internal rows and heartbeat rows (`queries/get_deals_found_at.sql`). In practice that means deals that are new or whose price
  or custom deal changed in the last successful run. It is then filtered by `is_qualifying_deal`.
- The tile is nearly identical to All Deals but truncates the title at 50 characters and **omits the "was $X" list price**
  (`latest_deals.py:144-162`). This looks like an accidental inconsistency.
- **8-hour cooldown** (`:164-172`) is measured from the last *successful* run (`latest_deal_last_ran_most_recent_success.sql`).
  The button is disabled during the cooldown. The status counts down in hours, then minutes. The countdown is computed only at
  build time, so it does not tick live. The info icon's tooltip and dialog explain: "can only be run every 8 hours to prevent
  abuse... use the 'All Deals' page instead".
- **Run flow** (`:174-234`, `main.py:458-469`):
  1. `page.run_task(_run_async_latest_deals)` shows the progress bar, disables the button, and disables the nav rail.
  2. `app.auth_all_configured_retailers()` handles each tracked retailer *sequentially*. If there is no stored token or
     `token_is_valid()` fails, it shows the auth dialog and awaits it (section 5).
  3. `get_latest_deals(config)` (`retailer_deal.py:337-358`) does the following in order:
     - Force-refreshes the owned libraries.
     - Syncs the TBR (CSV exports and retailer wishlists, enriching new books with ASIN/ISBN/list price).
     - Queries every retailer concurrently.
     - Normalizes list prices to the lowest across retailers.
     - Applies Whispersync, KU, and Kobo Plus pricing.
     - Inserts changed or heartbeat rows.
     - Sets covers.
     - Records the run in `latest_deal_run_history`.
  4. Success shows an AlertDialog: "Success / Found N new deals!". Failure shows "Error / Failed to get latest deals.
     Please check your configuration." The actual exception is swallowed (`main.py:468-469`). `get_latest_deals` does store
     it in `latest_deal_run_history.details`, but the UI never shows it.
  5. The `finally` block re-enables nav, refreshes All Deals and Latest Deals, and rebuilds the page.
- Progress is a single indeterminate bar. It has no per-retailer status, no counts, no ETA, and no cancel. The docs say a
  400-book TBR with Kindle takes about 7 minutes and warn "Don't close the app while getting deals or progress may be lost."
- Partial failures are invisible. Kindle throttling ("Amazon is throttling Kindle requests; skipping the remaining Kindle
  lookups this run") and per-retailer library fetch fallbacks go to stdout through `click.secho` (`retailer/kindle.py:107-118`,
  `owned_books.py:153-157`). The GUI never displays them.
- Empty: "No recent deals found / Click 'Get Latest Deals' to check for new deals".
- The page calls `load_items()` on every `build()` (`:58`) and `update_last_run_time()` on every build (`:32`). It does not
  use the base-class "load only if empty" logic.

### 4.3 Wishlist (`wishlist.py`). This is the TBR list.
- Title "Wishlist". Lists every `tbr_book`: the union of CSV-export to-read rows (format N/A) and each tracked retailer's
  wishlist (format = the retailer's format), minus books already owned in the relevant format. Internal Kindle lookup rows are
  excluded. Disabled-tracking books are **included** (`get_tbr_books(config, True, False)`).
- **Loading is heavy.** On first visit, or after a refresh, it runs `auth_all_configured_retailers()`, which can pop login
  dialogs. It then runs `get_tbr_books`, which calls `sync_tbr_books`. That re-reads every CSV, calls `set_auth` plus
  `get_wishlist` on every tracked retailer, refreshes owned libraries if they are older than 8h, and does network enrichment
  (ASIN/ISBN/list price) for new books (`tracked_books.py:83-156, 430-476`). Nav is disabled during the load and the spinner
  shows.
- Tile (`:84-99`): cover, title, and "by Authors". No price, retailer, or format label. The overlay eye icon shows VISIBILITY or
  VISIBILITY_OFF to reflect the tracking state, and is the only place that state is visible. Clicking the card opens Book
  Details. For N/A-format books the default format logic applies (section 4.5).
- There is no filter for tracking on/off and no indicator of whether a book currently has a deal. `check_book_has_deals` is a
  dead placeholder that returns False (`:101-105`).
- Empty: "No books found / Try adjusting your search or check your library export files in settings".

### 4.4 Owned Books (`owned_books.py`)
- Title "My Owned Books". Lists `owned_book` rows for the tracked retailers (`owned_books.py:166-199`). A retailer's library
  is refetched only if its last successful sync is at least 8h old. On failure it falls back to the stored copy, unless no copy exists.
- Load: if every library is fresh, it reads the DB only. Otherwise it runs `auth_all_configured_retailers()` and then fetches
  (`owned_books.py:40-63`). Nav is disabled during the load.
- Tiles are **not clickable** (`:65-81`): cover, title, by authors, "Format: E-Book", "From: Kindle", and a trailing green
  library icon. There is no overlay and no link to the retailer.
- The price filter also applies here. It is a no-op because owned books have price 0.
- Empty: "No owned books found / Make sure you have books in your library and your retailers are configured".

### 4.5 Book Details (`book_details.py`)
Opened by clicking a tile on All Deals, Latest Deals, or Wishlist (`main.py:410-427`).
```
[<- back]
+---------+  Title (24px, selectable)  [copy]          +---------- Current Pricing ----------+
| cover   |  by Authors                                | [Audible ] [Chirp   ] [Libro.FM]    |
| 300px   |  Format: [Audiobook v]  (dropdown if >1)   |  $3.99      $4.99     $5.49        |
|         |  Price Summary                             |  was $14.95 ...                    |
|         |    Lowest Price: $3.99                     |  Whispersync (amber)               |
|         |    Lowest Ever: $2.99                      |  [73% OFF] (green/orange/red pill) |
|         |    Highest Price: $5.49                    |  View deal ->                      |
|         |    Best Discount: 73%                      |  Audible - Whispersync: <details>  |
|         |    Available At: 3 retailer(s)             +------------------------------------+
+---------+
-----------------------------------------------------------------------------------------------
Historical Pricing
Price trends over the last 3 months
[ line chart: one line per retailer, dashed faded "before tracking" backfill segment, month x-labels,
  currency y-labels every 5, hover tooltips "Retailer: $X.XX" ]
[legend: colored swatch + retailer name ...]
```
- **Layout breakpoint**: below **1750px** window width the header stacks vertically (cover, then details, then pricing).
  At 1750px or wider it is a row with flex ratio 2:3 (`:289-334`). Because the breakpoint is so wide, most laptop screens get the
  stacked layout.
- **Format selection** (`:347-433, 451-469`): the available formats are the distinct `retailer_deal.format` values for an exact
  title+authors match. The default is Audiobook if available, else E-Book, else the book's own format. A book with no rows at
  all shows "Format: N/A" and empty sections. A dropdown appears only when more than one format exists. Changing the format
  reloads the data and rebuilds the whole page.
- **Current Pricing** (`:471-578`): the latest row per retailer for this title, author, and format. The rows are ordered by price
  ascending and include non-qualifying prices, so this is a full price comparison and not only deals. Each card is 150px wide and
  shows:
  - the retailer
  - the current price (green)
  - "was" the list price
  - the custom deal type
  - a discount pill (>=50% green, >=30% orange, otherwise red)
  - a "View deal ->" link when `product_url` is set

  The full custom-deal explanations are listed below the cards. Empty: "No current deals available for this book".
- **Price Summary** (`:610-644`): "Current Price" when there is one retailer, "Lowest Price" when there are several. It also
  shows "Lowest Ever" (90-day min over history), "Highest Price", "Best Discount" (multi-retailer only), and "Available At N
  retailer(s)".
- **Historical chart** (`:15-206, 580-608`): uses the last 90 days of `retailer_deal` rows for this title, authors, and format.
  The window starts on the first of the month about 90 days before the **last run time** (not now) and ends at the last run
  time. The y range is the min current price and the max *list* price, each rounded to 5. The list price itself is not plotted.
  It uses up to 8 hard-coded colors, popped from a list, so it would crash with more than 8 retailers. Shown only when some
  retailer has more than one record (`:701-708`). Otherwise the copy is "No historical data available".
- **Copy title**: copies silently with no snackbar, unlike the tiles (`:715-723`).
- There is no "toggle price tracking" here, no link to the book on a tracker site, and no owned-format info.

### 4.6 Settings (`settings.py`)
```
Settings                                                     | Application Updates
+-- Library Export Paths -------------------------------+   | Check for the latest version
| Add your StoryGraph, Goodreads, or Hardcover export    |   | [Check for Updates]
| files                                                  |   |
| /Users/x/Downloads/goodreads_export.csv        [ ]     |   |  (300px right column)
| [Browse Files] [Enter Path Manually] [Remove Selected] |   |
+--------------------------------------------------------+   |
+-- Tracked Retailers ----------------------------------+   |
| [x] Audible                                            |   |
|     [x] Are you an active Audible Plus member?         |   |
|     Tip: also track Kindle to get Whispersync... (*)   |   |
| [x] Chirp  [x] Libro.FM  [x] Kindle                    |   |
| [x] Kobo E-Book  [x] Kobo Audiobook                    |   |
|     [ ] Are you an active Kindle Unlimited member?     |   |   <- appended after ALL retailers,
|     [ ] Are you an active Kobo Plus member?            |   |      not under Kindle / Kobo
+--------------------------------------------------------+   |
+-- Deal Criteria --------------------------------------+   |
| [Maximum Price 8.0] [Minimum Discount % 30]            |   |
| Locale  [US and all other countries not listed v]      |   |
+--------------------------------------------------------+   |
[Save Configuration] [Cancel]
```
(\*) The Whispersync hint shows only when Audible is tracked and Kindle is not (`:343-344`).

Fields and behavior:
- **Library export paths**: absolute file paths to CSVs (StoryGraph, Goodreads, Hardcover, or custom with Title/Authors[/Read
  Status]). "Browse Files" opens a native file picker filtered to `.csv` and starting in the home dir (`:274-296`). "Enter Path
  Manually" opens a text dialog that validates the path exists and ends in `.csv`. Its copy says "File picker not available..."
  (`:449-484`). Paths are removed by ticking the per-row checkboxes and clicking "Remove Selected" (`:307-318`). The CSV is re-read
  from disk on every TBR sync, so the user must re-download the export to the same path to pick up changes.
- **Tracked retailers**: Audible, Chirp, Libro.FM, Kindle, Kobo E-Book, Kobo Audiobook (`retailer/__init__.py:13-20`).
  Membership sub-toggles show or hide based on which retailers are checked (`:320-340`).
- **Maximum Price** and **Minimum Discount %** are free-text fields. Invalid input is silently ignored and the last valid value is kept
  (`:346-358`). There are no range checks: negative values and discounts over 100 are accepted, and there is no inline error.
- **Locale**: 11 regions (us, ca, uk, au, fr, de, jp, it, in, es, br) with friendly labels (`:163-183`). These drive the retailer
  domains and the currency symbol. Changing the locale **deletes the Amazon (Audible/Kindle) credentials** on save
  (`config.py:65-76`). The UI gives no warning.
- **Validation**: the only check is "You must track at least one retailer." (`:374-376`).
- **Save** (`:372-415`) does the following:
  - Writes `config.ini`.
  - Prunes `retailer_deal` for untracked retailers and unowned formats.
  - Deletes `tbr_book` rows missing attributes the new retailer set needs (`reprocess_incomplete_tbr_books`).
  - Clears the unknown-books cache.
  - Shows the dialog "Success / Configuration saved successfully!".
  - Navigates to All Deals.
- **Cancel** reloads the config and goes to All Deals.
- **Check for Updates** (`main.py:751-767`) calls the GitHub releases API. It shows "Update Available" (version plus release notes,
  with **Download Update** and **Later**) or "Up to Date". Download on macOS `curl`s the .dmg into ~/Downloads synchronously and
  `open`s it. On Windows it opens the release page in the browser. Both then show an install-instructions dialog (`:830-897`).
- The current app version is never displayed, although the docs say "Check version in Settings".

## 5. Retailer login flows (`main.py:471-734`, `retailer/*.gui_auth_context`)

When: `auth_all_configured_retailers()` runs before a Latest Deals run, on every Wishlist load, and on an Owned Books load
when any library is stale. It walks `config.tracked_retailers` **sequentially** and shows one modal dialog per retailer
that is not authenticated (`main.py:471-483`).

Generic dialog: modal, 500x500, scrollable. It contains:
- The title, with an **X** at the top right whose tooltip is "Stop tracking <retailer>".
- A red error line.
- The message.
- An optional "Copy this:" box holding a URL, with a **Copy** button that briefly changes to "Copied!".
- Form fields, and Login / OK / Cancel actions.

The X opens a confirm dialog: "Stop tracking X?" with "If you continue, X will no longer be tracked for deals. You can re-enable it
later in Settings.", plus "Yes, stop tracking" and "No, go back". Confirming removes the retailer from the config and saves it (`:657-691`).

| Retailer | Dialog | Mechanism |
|---|---|---|
| Audible / Kindle (shared Amazon creds, `retailer/amazon.py:107-142`) | "Login to Amazon (Audible/Kindle)". Message: copy the URL, open it in any browser, log in; "your browser will show you an error page (Page not found). This is expected"; paste the resulting URL into the **Link** field; **Login** | Audible-library external OAuth. The user copies the final redirect URL (`/ap/maplanding?...`) out of their browser's address bar and pastes it back. One login covers both Audible and Kindle (same `AUDIBLE_AUTH_PATH`). The X in the shared dialog only stops tracking the *one* retailer being prompted. |
| Chirp (`retailer/chirp.py:174-185`) | "Login to Chirp": Email + Password fields, **Login** | Password grant posted directly. |
| Libro.FM (`retailer/librofm.py:119-145`) | "Login to Libro.FM": Username + Password, **Login** | OAuth password grant. |
| Kobo E-Book / Kobo Audiobook (`retailer/kobo.py:324-385`) | "Login to Kobo": steps 1-4, the activation link in the copy box, the activation code shown in the text, a "Awaiting setup completion" spinner, and **Cancel** only | Smart-TV-style device pairing. The app polls `gui_auth({})` every 5s for up to about 10 min and closes itself on success (`main.py:523-537`). Both Kobo retailers share `kobo.json`. If the activation service is unreachable, it shows a message-only dialog with an OK button. |

Token lifecycle: before skipping a retailer the code calls `user_is_authed()` and then `token_is_valid()`, which is a live request for Chirp and
Libro.FM (`main.py:479`, commit 555486f "No longer require bi-weekly login to Libro.fm and Chirp"). Amazon only checks
that the auth file exists and refreshes the token during `set_auth`.

## 6. Background / threading model

- Flet runs handlers on its own loop. Long work is started with `page.run_task(coro)` (`latest_deals.py:188`,
  `wishlist.py:43`, `owned_books.py:38`). History: commit 679fd6f replaced `threading.Thread` plus a private
  `asyncio.new_event_loop()`. The commit also made `asyncio.gather` vs `tqdm_asyncio.gather` depend on `is_gui_env()`,
  because tqdm "caused a separate window popup in flet" (`tracked_books.py:179-187`).
- Dialog completion uses a busy-wait. `show_auth_dialog` sets instance flags and loops on `await asyncio.sleep(0.1)` until
  `_auth_dialog_complete` (`main.py:497-498, 725-726`).
- The copy button's "Copied!" reset uses a daemon `threading.Thread` with `time.sleep(.25)` (`main.py:579-586`).
- DB access is a single process-global DuckDB connection behind a lock, called synchronously from UI handlers
  (`utils.py:115-131`). Book Details, All Deals, Latest Deals, the price-tracking toggle, and Settings Save all run queries
  on the UI thread.
- Several code paths make synchronous network calls on the UI path:
  - the startup update check (`main.py:57`)
  - the manual update check
  - the macOS `curl` download (`main.py:845-851`)
  - Kobo's `gui_auth_context` property, which calls `_activate_on_web()` (`kobo.py:331`)
  - `Amazon.set_auth` → `refresh_access_token`
- Nav lockout (commit 4d8e6fa) is the concurrency guard. It replaces real cancellation and per-page loading isolation.

---

## 7. Flet workarounds and awkward patterns (do NOT copy)

| # | Where | What it works around | Web-app equivalent |
|---|---|---|---|
| 1 | `base_book_page.py:53-56, 179-237, 331-355`; commit 5d6bd6e "so users only need to click to next page instead of scrolling" | A Flet `ResponsiveRow` / `ListView` of rich Cards inside a scrolling Column performs poorly and has no virtualization. The fix was to page 3 rows at a time, with page size tied to column count, plus a resize handler that recomputes the page index. | CSS grid (`auto-fill, minmax()`) plus virtualized or infinite scroll, or a sortable table view. Page size is never coupled to window width. |
| 2 | `main.py:78-80, 309-319`; `base_book_page.py:333-355`; `book_details.py:320-334` | `page.on_resized` is a single global slot, so a dispatcher routes it to the visible page. Layout breakpoints are computed in Python from `page.width`, with a full rebuild when one is crossed. | CSS media and container queries. No JS involvement. |
| 3 | `book_details.py:321` (`STACK_BELOW_WIDTH = 1750`) | Two-column header rows overflow in Flet unless they are very wide, so the breakpoint was pushed absurdly high. | A responsive two-column layout that wraps naturally at about 900px. |
| 4 | Every `page.update()` call (dozens), `update_items_display` (`base_book_page.py:323-329`), `hasattr(self, 'search_field')` guards, `value=self.search_query` (commit 0b4fc9f) | Imperative retained-mode UI: the whole page tree is rebuilt on every navigation and state is re-pushed into fresh controls. The search box used to clear on back-navigation. | Declarative components with state in a store. Filter and search state live in the URL query string, so back/forward and deep links work. |
| 5 | `main.py:38-39, 267-292, 404-456` | No router: one `previous_page` variable, magic page-id strings, and `nav_rail.selected_index=None` to deselect. | A real router with `/deals`, `/deals/latest`, `/wishlist`, `/library`, `/book/:id?format=`, and `/settings`. Browser history handles back. |
| 6 | `main.py:337-352`, used by all loaders and runs | Any background operation disables the whole nav rail, because a rebuild during an async task would clobber state. | Background jobs live in a store or worker. Navigation stays free, and each page subscribes to job status. |
| 7 | `main.py:497-498, 725-734` | A dialog cannot be awaited in Flet, so the code polls a boolean every 100ms. | `await openDialog()` returning a Promise, or a non-blocking "needs login" banner. |
| 8 | `main.py:579-586` | A thread plus `time.sleep` to revert the "Copied!" label, because there is no timer API. | `setTimeout`, or a toast. |
| 9 | Amazon login: `amazon.py:107-142`, `main.py:571-615` | There is no embedded browser in Flet, so the user copies an OAuth URL into an external browser, logs in, lands on a "Page not found" error, and copies that URL back. | The extension can observe the `/ap/maplanding` redirect (webRequest / tabs.onUpdated) and capture it automatically, or open the login in a popup window and read the final URL. With the user already logged into amazon.com in the same browser, cookie-based calls from the extension may remove the separate login entirely. |
| 10 | Chirp / Libro.FM password forms (`main.py:617-629`) | Credentials are collected in-app because the desktop app cannot share browser sessions. | Prefer the extension using the user's existing logged-in browser session. If a token is still needed, a "Sign in to Chirp" button opens the retailer's site, and the extension captures the token. The page should never handle raw passwords. |
| 11 | Kobo pairing with copy/paste link plus a 5s poll for about 10 min (`main.py:523-537, 720-722`; `kobo.py:324-369`) | No browser to open; the device-pairing flow is designed for TVs. | The extension opens the activation URL in a tab and polls in the background; the page shows "Waiting for Kobo..." with a status that resolves on its own. |
| 12 | Native `FilePicker` storing absolute CSV paths, plus an "Enter Path Manually" fallback with copy "File picker not available" (`settings.py:25-26, 56-59, 274-305, 449-484`); commit b5b0163 | Desktop file paths are re-read from disk each sync. A new `FilePicker` is appended to `page.overlay` on every click and never removed. A legacy, unused picker and handler remain. | `<input type=file accept=.csv>` / drag-and-drop. Parse on import and store the rows in IndexedDB, with "Last imported <date>, N to-read books" and a **Re-import** button. Optionally use File System Access API handles for one-click refresh. No path text field. |
| 13 | Checkbox per path plus "Remove Selected" (`settings.py:262-318`) | A `ListTile` with no per-row delete action. | A trash icon per row. |
| 14 | `page.overlay.append(dialog)` repeatedly with no removal (all dialogs) | Flet's overlay dialog model at the time. Dialogs accumulate for the life of the session. | `<dialog>` / component-library modal. |
| 15 | Success, error, and info shown as modal AlertDialogs ("Configuration saved successfully!", "Found N new deals!") | No toast primitive was used, except one SnackBar on tile copy. | Non-blocking toasts, with persistent inline error panels for failures. |
| 16 | `base_book_page.py:140` (`if self.get_page_title() == "All Active Deals"`) | The price slider is page-specific, selected by comparing the title string. | Per-page filter config. |
| 17 | `main.py:90-143` | The logo is loaded as base64 with path guessing for the packaged app, and the nav bottom is patched with `nav_container.content.controls[1]`. | Static asset import. |
| 18 | `main.py:830-897`, `desktop_updater.py`, `settings.py:228-241`; commits d6df07a, c16823e | Self-update for an unsigned desktop app: GitHub releases check, curl a .dmg, and step-by-step install instructions. | Not needed in a web app. Deploys plus a service-worker "new version, reload" toast. Extension updates come through the store. Do show a version and the extension version or compatibility in an About view. |
| 19 | `main.py:931-937`, `utils.py:18-43` | DuckDB's default connection crashes on Flutter's raw `exit()`, so a capsule hack releases it. `make_migrations()` runs on GUI start. | IndexedDB or SQLite-WASM (OPFS) with versioned migrations on open. |
| 20 | `tracked_books.py:179-187` (`is_gui_env()` switches off tqdm) | tqdm opened a stray console window under Flet. | A worker posts progress events to the page (see UX #2). |
| 21 | `book_details.py:36-108` | Flet `LineChart` tooltips appear only on data points, so the code injects synthetic daily points (and a "before tracking" dashed backfill) to emulate a step chart with hover. It also mutates `historical_data` dicts in place (`:93`). | A charting lib with `step`/`stepAfter` interpolation and a crosshair tooltip that reads values at any x (Recharts, ECharts, uPlot, Chart.js). Plot list price as a reference line. |
| 22 | `book_details.py:418-425` (`menu_height=80`) | Clamping the Flet dropdown menu. | A native select or segmented control (E-Book / Audiobook). |
| 23 | `main.py:501-508` (`self.settings_page.build()` result discarded in `close_dialog`) | Rebuilds Settings purely so it re-reads the config after a "stop tracking" change. | Settings reads from a reactive config store. |
| 24 | `main.py:57, 736-749` | A blocking update check in the constructor delays the first paint (the docs mention a blank window for up to a minute on launch). | Load asynchronously after first paint. |
| 25 | `latest_deals.py:76-93` | The cooldown countdown is rendered once and never ticks. | A live relative time ("in 3h 12m") that re-renders every minute. |

Retailer *network* code that branches on GUI vs CLI is out of scope for the page. Note that every retailer has a CLI
`set_auth()` fallback (`click.prompt`, stdin, Playwright WebKit window for Amazon, or an infinite Kobo poll) that runs if the GUI
pre-auth step did not succeed. See UX issue #4.

---

## 8. UX issues worth fixing

1. **No run on first setup and a misleading empty state.** After onboarding the user lands on an empty All Deals page with
   "Try adjusting your search or filters". A first-run checklist is needed: import TBR, connect retailers, run the first check.
   Empty states should say *why* the list is empty (never run, no TBR, all filtered out) and offer the next action.
2. **Opaque, long, uncancellable run.** It shows one indeterminate bar for up to about 7+ minutes, locks navigation, and has no
   cancel. It should show per-retailer progress (books checked / total, deals found, throttled/skipped), keep navigation
   usable, and offer cancel. The warning "Don't close the app or progress may be lost" points to a need for resumable or incremental writes.
3. **Errors are swallowed.** A failed run shows "Please check your configuration" with no cause (`main.py:468-469`). Partial
   failures such as Kindle throttling, a library fallback to the stale copy, or an unknown book appear only on stdout. A run summary
   or history view is needed, and `latest_deal_run_history.details` already exists for it. List loads that throw show the "No books found" empty state.
4. **Login dialogs can trap or hang the user** (by code reading):
   - Password and Amazon dialogs have only **Login** and the X ("stop tracking"). There is no "skip for now" or "not this
     run". The user must log in or permanently drop the retailer.
   - The OK button for a message-type dialog (Kobo activation unreachable) calls `close_dialog`, which never sets
     `_auth_dialog_complete`. The `while` loop at `main.py:725` then spins forever with nav disabled.
   - Cancelling Kobo pairing returns False, and the run then calls `KoboEbook.set_auth()`, which polls forever
     (`kobo.py:424-430`). Chirp and Libro.FM fall back to `click.prompt` on stdin (`chirp.py:166-169`, `librofm.py:102-110`).
   - An exception in `handle_submit` marks the dialog complete but leaves it open (`main.py:558-560`).
   - `close_dialog` and `finish_dialog` call `refresh_current_page()`. On Wishlist or Owned Books that can kick off another
     `auth_all_configured_retailers()` while the first sweep is still running, and both share the
     `self._auth_*` flags. This could produce duplicate or concurrent dialogs.
   - The "Stop tracking Audible" X sits on the shared "Amazon (Audible/Kindle)" dialog and only drops one of the two.
   Web: a single Connections panel (Settings plus first-run) shows each retailer's status (connected / expired / not connected)
   and a Connect button. Runs skip disconnected retailers and report "Kobo skipped: not connected" instead of blocking.
5. **Logins are triggered by just browsing.** Opening Wishlist always re-syncs every retailer wishlist and may pop login
   dialogs. Opening Owned Books may do the same. Reading should come from local data, with an explicit "Sync now" and a
   "last synced" timestamp.
6. **No sorting** (price, discount %, date found, retailer, title) and no multi-select retailer filter. Sort is alphabetical by an
   internal id.
7. **One tile per retailer.** The same book at three retailers is three separate tiles. Group by book with the best price and an
   "also at Chirp $4.99, Libro $5.49" summary, or offer a table view.
8. **Price-tracking toggle is destructive and ambiguous.** The eye icon tooltip says "Toggle price tracking". Disabling
   silently deletes the book's whole price history in all formats (`book.py:226-231`). On deal tiles the icon always shows
   "visible", whatever the state. Better: a clear "Stop watching / Hide this book" action with undo, soft-hide the book instead
   of deleting its history, and a Wishlist filter for hidden books.
9. **Filter state is lost unpredictably.** Clicking Latest Deals in the nav wipes All Deals' search and filters, while other pages keep
   theirs. Price filter state is captured at page construction from the startup config (`base_book_page.py:22`). After raising max
   price in Settings, Latest Deals keeps filtering at the old value until restart, and a first-run user gets a hard-coded 8. Put
   filters in the URL.
10. **Inconsistent tiles.** Latest Deals omits "was $X" and truncates at 50 instead of 60 characters. Owned tiles are not clickable and have no
    retailer link. Wishlist tiles show no deal or price indicator. Book Details copy gives no feedback, while tiles show a snackbar.
11. **Settings validation and feedback.** Numeric fields silently ignore bad input and have no bounds. Changing region
    silently wipes Amazon credentials. Membership checkboxes for KU and Kobo Plus render after *all* retailers, not nested under
    their retailer, despite the "nested" comment. There is no unsaved-changes guard. The save modal is extra friction. The app version is
    not shown.
12. **Cooldown UX.** The 8-hour lock is explained only through a tooltip or dialog, does not tick live, and counts from the last
    *successful* run only. A failed run does not start the cooldown. That is fine, but it is not communicated.
13. **Book Details gaps.** It has no tracking toggle, no owned-format indicator, and no link to the tracker (Goodreads, StoryGraph). Lowest-ever
    covers only 90 days. The chart window is anchored to the last run, not today. The list price is not drawn. The format
    dropdown appears only when both formats have rows, and for a wishlist book with no rows it shows "Format: N/A" with
    empty panels and no explanation.
14. **Dark-only theme** with hard-coded light colors (`GREY_100` copy box, `ORANGE_50` update pill, `BLUE_100` copy button) that
    clash in dark mode. Support system light/dark.
15. **Search** fires on every keystroke and matches authors by substring on a stringified Python list. It needs debouncing and
    should search title and author tokens properly. Also consider series.
16. **Docs drift.** docs/desktop-app.md describes a setup wizard, automatic searching, and a version in Settings. None of these exist.

## 9. Data each screen needs (for the web data layer)

- Deal row (`book.py:30-197`, `retailer_deal` table): retailer, title, authors, format, list_price, current_price,
  timepoint, product_url, image_url (joined from tbr_book), custom_deal_type, custom_deal_details,
  override_price_enforcement, is_internal, is_heartbeat, deleted. Discount is derived as `int((1 - cur/list)*100)`, and
  100 when the price is 0.
- TBR book (`tbr_book`): title, authors, format (E-Book / Audiobook / N/A), ebook_asin, audiobook_isbn,
  audiobook_list_price, is_internal, disable_price_tracking, image_url.
- Owned book (`owned_book`): retailer, title, authors, format, ids, image_url, first_seen, last_seen, plus
  `owned_book_sync_history` per retailer.
- Run history: `latest_deal_run_history` (timepoint, ran_successfully, details) and `unknown_book_run_history`.
- Config: library_export_paths, tracked_retailers, max_price, min_discount, locale, is_kindle_unlimited_member,
  is_audible_plus_member, is_kobo_plus_member.
- In-flight plans (untracked `docs/plans/0006-0009`, `docs/tasks/0003`) add API-based "book trackers" such as PageBound, with a
  Firebase login and a new Settings section, plus Google Play retailers. The web Settings and Connections design should allow for
  sources other than CSV and retailers.
