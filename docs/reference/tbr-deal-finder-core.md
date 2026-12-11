# TBR Deal Finder: core behavior inventory (for a TypeScript in-browser port)

Source: `/Users/will/workspace/tbr-deal-finder` at HEAD `9cedd96` (v0.5.1). There are no uncommitted changes to tracked files. `tests/` is untracked.
Scope: everything outside `gui/` and the retailer clients. Retailer internals are summarized only where the core depends on them.
Everything below was checked against the code. Statements marked VERIFIED were also confirmed by running Python 3.13 / DuckDB in the repo venv.

---

## 0. Vocabulary and constants

| Thing | Exact value(s) |
|---|---|
| `BookFormat` enum values (stored strings) | `"Audiobook"`, `"E-Book"`, `"N/A"` (N/A = "format doesn't matter / any format") |
| Retailer names (config + DB `retailer` column) | `"Audible"`, `"Chirp"`, `"Libro.FM"`, `"Kindle"`, `"Kobo E-Book"`, `"Kobo Audiobook"` (insertion order of `RETAILER_MAP`) |
| Retailer → format | Audible, Chirp, Libro.FM, Kobo Audiobook → Audiobook. Kindle, Kobo E-Book → E-Book |
| Retailer string for TBR / library-export books | `"N/A"` |
| Retailer `max_concurrency` | default 10. Kindle 3 |
| `HEARTBEAT_INTERVAL` | 7 days (`retailer_deal.py`) |
| `OWNED_BOOK_REFRESH_INTERVAL` | 8 hours (`owned_books.py`) |
| `OWNED_BOOK_RETENTION` | 7 days |
| Latest-deals run throttle | 8 hours since last *successful* run (CLI and GUI) |
| Unknown-book full resync | every 7 days |
| Enrichment concurrency (ASIN/ISBN/list-price lookups) | `Semaphore(5)` |
| `WHISPERSYNC_DEAL_TYPE` | `"Whispersync"` |
| App version | `tbr_deal_finder/__init__.py: __VERSION__ = "0.5.1"` |

All timestamps are **naive local time** (`datetime.now()`). The code has no timezone handling.

---

## 1. Data model

### 1.1 Migration mechanism (`migrations.py`)
- `schema_versions(table_name VARCHAR PRIMARY KEY, version INTEGER)` is created with `IF NOT EXISTS`.
- Migrations are grouped **per table** and sorted by version. Each one whose version is greater than `COALESCE(MAX(version),0)` for that table is applied, then `INSERT ... ON CONFLICT(table_name) DO UPDATE SET version = EXCLUDED.version`.
- This runs at every CLI command (click group callback) and at GUI start.
- Versions are per-table, not global. `owned_book` and `owned_book_sync_history` are at version 1 even though they were added last.
- No data table has a primary key, unique constraint or index. Uniqueness is enforced in application code, and not always (see §11).

### 1.2 Final schema after all migrations

**`retailer_deal`**: despite its name, this is the **price-history table**. Every priced book is written here, not only qualifying deals.
| column | type | meaning |
|---|---|---|
| retailer | VARCHAR | retailer name |
| title | VARCHAR | normalized title, copied from the tbr_book row (see §3.1) |
| authors | VARCHAR | raw author string, copied from the tbr_book row |
| list_price | FLOAT (32-bit) | the lowest list price across retailers for this title+authors+format, but at least current_price (§5.7) |
| current_price | FLOAT (32-bit) | effective price after subscription and Whispersync adjustments |
| timepoint | TIMESTAMP_NS | `config.run_time` of the run that wrote the row. Every row from one run shares the same value |
| format | VARCHAR | the retailer's format ("Audiobook"/"E-Book"). Never "N/A" |
| deleted | BOOLEAN | **vestigial soft-delete flag**. Nothing writes True anymore (`Book.dict()` always writes False). Queries still filter `deleted IS NOT TRUE` |
| deal_id | VARCHAR | `"{title}__{normalized_authors_repr}__{BookFormat.X}__{retailer}"` (§1.4) |
| is_internal | BOOLEAN DEFAULT FALSE (v2) | price fetched only to compute Whispersync. Never shown to the user |
| is_heartbeat | BOOLEAN DEFAULT FALSE (v5) | row re-written with an unchanged price, to keep price history dense |
| product_url | VARCHAR (v6) | link to the retailer product page |
| custom_deal_type | VARCHAR (v7) | e.g. "Whispersync", or a retailer promo label such as "2 for 1 Credit" |
| custom_deal_details | VARCHAR (v7) | human explanation of the custom deal |
| override_price_enforcement | BOOLEAN DEFAULT FALSE (v7) | the deal qualifies regardless of max_price/min_discount |

**`latest_deal_run_history`**: `timepoint TIMESTAMP_NS, ran_successfully BOOLEAN, details VARCHAR`. Gets one row per "latest deals" run. `details` is `""` on success and `"Error getting deals: {exception}"` on failure.

**`tbr_book`**: the books being tracked, derived from library exports and wishlists, minus owned formats.
| column | type | meaning |
|---|---|---|
| title | VARCHAR | normalized title |
| authors | VARCHAR | raw author string from the export or wishlist |
| format | VARCHAR | "N/A" (any format; library-export books or partially owned books), "Audiobook" or "E-Book" |
| ebook_asin | VARCHAR | Kindle ASIN, found by Kindle search when the book is first added. NULL means not found or not searched |
| audiobook_isbn | VARCHAR | Libro.fm ISBN, from a wishlist payload or a Libro search. **Can be stored floatified, e.g. `'9780000000002.0'`** (§3.6) |
| audiobook_list_price | FLOAT | list price from Chirp. Only populated when Libro.FM is the only audiobook retailer (and that path is broken, §11) |
| book_id | VARCHAR | `Book.title_id` = `"{title}__{normalized_authors_repr}__{BookFormat.X}"` |
| is_internal | BOOLEAN DEFAULT FALSE (v2) | hidden E-Book copy of an audiobook-only TBR book, used for the Whispersync price |
| disable_price_tracking | BOOLEAN DEFAULT FALSE (v3) | user muted this book |
| image_url | VARCHAR (v4) | cover. Set at most once (only while NULL) |

**`unknown_book`**: (retailer, title) pairs that the retailer reported as not carried, so the run skips them until the weekly resync.
`retailer, title, authors, format VARCHAR, book_id VARCHAR`. Here `book_id` is the **deal_id** of the retailer-specific copy, not a title_id. Inserted positionally (`INSERT INTO unknown_book SELECT * FROM _df`), so column order matters.

**`unknown_book_run_history`**: `timepoint, ran_successfully, details`. One row each time the unknown-book list is fully reset.

**`owned_book`** (added in 9cedd96): the persisted retailer libraries.
`retailer, title (normalized), authors (raw), format, ebook_asin, audiobook_isbn, image_url, first_seen TIMESTAMP_NS, last_seen TIMESTAMP_NS`. The logical key is (retailer, title, authors, format).

**`owned_book_sync_history`**: `retailer, timepoint, ran_successfully, details` (details holds the exception string on failure). One row per library fetch attempt per retailer.

### 1.3 Soft delete, heartbeat, internal, custom deals
- **Soft delete:** nothing sets it. Rows are removed by **hard DELETE** instead:
  - `prune_retailer_deal_table` (§2.6).
  - `update_price_tracking` when a book is muted.
  - Both delete the **whole price history** of the affected rows.
- **Heartbeat rows** (`is_heartbeat=TRUE`): written when the price is unchanged but the last stored row is at least 7 days older than this run, or when only `product_url` changed. They count for "active" (latest row per key) and for price history. They are excluded from "latest deals" (`get_deals_found_at`).
- **is_internal**: on `tbr_book`, marks the E-Book copy created for Whispersync. It propagates to the `retailer_deal` rows fetched for that copy. Internal rows are excluded from every user-facing query: latest deals, active deals (unless `include_internal`), and book details/history. `update_retailer_deal_table` does include them when computing "what's already active", so unchanged internal prices aren't re-inserted on every run.
- **Custom deals** (`CustomDeal(deal_type, details=None, override_price_enforcement=False)`, frozen and ordered dataclass):
  - `Book.set_custom_deal(deals)` takes `sorted(deals)[0]`. The order is tuple order: deal_type, then details, then override flag.
  - An empty list **clears** all three fields (override goes back to False).
  - Every retailer's `get_custom_deals` is currently a stub returning `[]`. The only custom deal produced today is Whispersync, which has override False.
- **override_price_enforcement**: `is_qualifying_deal` returns True immediately when it is set. The GUI price-slider filter also lets these deals through.

### 1.4 IDs (VERIFIED). These are string concatenations, not hashes.
`Book.__init__` normalizes `title` immediately. `normalized_authors` is a **Python list**.
- `full_title_str = f"{title}__{normalized_authors}"` gives e.g. `Dune__['brianherbert', 'frankherbert']`.
- `title_id = f"{title}__{normalized_authors}__{format}"`. **`format` here is the Enum object**, so the text is `BookFormat.AUDIOBOOK`, `BookFormat.EBOOK` or `BookFormat.NA`, not the stored value. Example: `Dune__['brianherbert', 'frankherbert']__BookFormat.AUDIOBOOK`.
- `deal_id = f"{title_id}__{retailer}"`, e.g. `Anna Karrenina__['leotolstoy']__BookFormat.AUDIOBOOK__Chirp`. This format was confirmed in a real local DB.
- **Inconsistency:** the module function `get_title_id(title, authors, fmt)` uses `fmt.value`, which gives `...__N/A`. It is used only for in-memory dedupe keys (library export and wishlist merge), so it never collides with `Book.title_id`. A port only needs consistent IDs. Reproduce the exact Python strings only if you will import existing DuckDB data.

---

## 2. Every SQL statement

### 2.1 Query files (`tbr_deal_finder/queries/`)

`get_active_deals.sql`: the latest row per (title, authors, retailer, format), joined with a cover:
```sql
SELECT rd.* EXCLUDE(deal_id), tb.image_url
FROM retailer_deal rd
LEFT JOIN (
    -- Match on title+authors only (NOT format): library-export books are stored
    -- with format='N/A', so a format-aware join would miss their covers. A cover is
    -- edition-agnostic, and MAX() collapses to one cover per title so deals can't fan out.
    SELECT title, authors, MAX(image_url) AS image_url
    FROM tbr_book
    GROUP BY title, authors
) tb
    ON rd.title = tb.title AND rd.authors = tb.authors
WHERE $include_internal OR rd.is_internal IS NOT TRUE
QUALIFY ROW_NUMBER() OVER (PARTITION BY rd.title, rd.authors, rd.retailer, rd.format ORDER BY rd.timepoint DESC) = 1 AND rd.deleted IS NOT TRUE
ORDER BY rd.title, rd.authors, rd.retailer, rd.format
```
- The internal filter runs in WHERE, before the window, so with include_internal=False internal rows never compete.
- The result is **not** filtered by qualification. Callers apply `is_qualifying_deal`.

`get_deals_found_at.sql`: the rows written by one specific run, which define "latest deals":
```sql
SELECT rd.* EXCLUDE(deal_id), tb.image_url
FROM retailer_deal rd
LEFT JOIN (SELECT title, authors, MAX(image_url) AS image_url FROM tbr_book GROUP BY title, authors) tb
    ON rd.title = tb.title AND rd.authors = tb.authors
WHERE rd.timepoint = $timepoint AND rd.deleted IS NOT TRUE AND rd.is_internal IS NOT TRUE
  AND rd.is_heartbeat IS NOT TRUE
ORDER BY rd.title, rd.authors, rd.retailer, rd.format
```
This relies on **exact timestamp equality** with the run's `run_time`.

`latest_deal_last_ran_most_recent_success.sql`:
```sql
SELECT timepoint FROM latest_deal_run_history WHERE ran_successfully = TRUE ORDER BY timepoint DESC LIMIT 1
```
`latest_unknown_book_sync.sql`:
```sql
SELECT timepoint FROM unknown_book_run_history WHERE ran_successfully = TRUE ORDER BY timepoint DESC LIMIT 1
```

### 2.2 tracked_books.py
- `sync_tbr_books`:
  - `CREATE OR REPLACE TABLE _latest_tbr_book AS SELECT * FROM _df` (the current desired TBR)
  - `DELETE FROM tbr_book WHERE book_id NOT IN (SELECT book_id FROM _latest_tbr_book)` (drop books no longer on the TBR)
  - `DELETE FROM _latest_tbr_book WHERE book_id IN (SELECT book_id FROM tbr_book)` (leave only new books)
  - `SELECT * EXCLUDE(book_id) FROM _latest_tbr_book`
  - `INSERT INTO tbr_book BY NAME SELECT * FROM _df` (new, enriched books)
- `get_tbr_books`: `SELECT * EXCLUDE(book_id) FROM tbr_book`, then filtered in Python.
- `clear_unknown_books`: `DELETE FROM unknown_book` and `DELETE FROM unknown_book_run_history`.
- `set_unknown_books`:
  - `INSERT INTO unknown_book_run_history (timepoint, ran_successfully, details) VALUES (run_time, TRUE, '')`
  - `DELETE FROM unknown_book`
  - `INSERT INTO unknown_book SELECT * FROM _df`
- `get_unknown_books`: `SELECT * EXCLUDE(book_id) FROM unknown_book`.
- `set_tbr_book_covers`:
  ```sql
  UPDATE tbr_book SET image_url = _covers.image_url FROM _covers
  WHERE tbr_book.title = _covers.title AND tbr_book.authors = _covers.authors AND tbr_book.image_url IS NULL
  ```
- `reprocess_incomplete_tbr_books`. Prefix: `DELETE FROM tbr_book WHERE disable_price_tracking IS NOT TRUE`.
  - If tracking any E-Book retailer: `... AND ebook_asin IS NULL AND format != 'Audiobook'`
  - If tracking Libro.FM: `... AND audiobook_isbn IS NULL AND format != 'E-Book'`
  - If Libro.FM is tracked without Audible or Chirp: `... AND audiobook_list_price IS NULL AND format != 'E-Book'`

### 2.3 book.py
- `update_price_tracking(book)`:
  - `UPDATE tbr_book SET disable_price_tracking = $dpt WHERE title = $title AND authors=$authors`. This matches title+authors, so it covers every format row, including internal ones.
  - If muting: `DELETE FROM retailer_deal WHERE title = $title AND authors=$authors`, which wipes all history for the book.
- `prune_retailer_deal_table(db, config=None)`:
  ```sql
  DELETE FROM retailer_deal rd
  WHERE NOT EXISTS (
      SELECT 1 FROM tbr_book b
      WHERE rd.title = b.title AND rd.authors = b.authors
        AND (b.format = 'N/A' OR b.format = rd.format)
  )
  ```
  and, only when `config` is passed: `DELETE FROM retailer_deal WHERE retailer NOT IN $tracked_retailers`.
  - It runs **without config** at the start of every `get_active_deals` and `get_deals_found_at` call.
  - It runs **with config** after the settings are saved (CLI setup and GUI Settings).

### 2.4 retailer_deal.py
- `INSERT INTO retailer_deal BY NAME SELECT * FROM _df` (new and changed prices).
- `INSERT INTO latest_deal_run_history (timepoint, ran_successfully, details) VALUES (?, ?, ?)`.

### 2.5 owned_books.py
- Last successful sync per retailer:
  `SELECT retailer, MAX(timepoint) AS last_synced FROM owned_book_sync_history WHERE ran_successfully GROUP BY retailer`
- Upsert of a fetched library. `_owned_df` is deduped in Python by (title, authors, format), last wins:
  ```sql
  UPDATE owned_book o SET last_seen = $now,
      ebook_asin = COALESCE(d.ebook_asin, o.ebook_asin),
      audiobook_isbn = COALESCE(d.audiobook_isbn, o.audiobook_isbn),
      image_url = COALESCE(d.image_url, o.image_url)
  FROM _owned_df d
  WHERE o.retailer = d.retailer AND o.title = d.title AND o.authors = d.authors AND o.format = d.format;

  INSERT INTO owned_book BY NAME
  SELECT d.*, $now AS first_seen, $now AS last_seen FROM _owned_df d
  WHERE NOT EXISTS (SELECT 1 FROM owned_book o WHERE o.retailer = d.retailer AND o.title = d.title
                    AND o.authors = d.authors AND o.format = d.format);
  ```
- Retention, which runs even when the fetch returned 0 books: `DELETE FROM owned_book WHERE retailer = $retailer AND last_seen < $now - 7 days`.
- `INSERT INTO owned_book_sync_history (retailer, timepoint, ran_successfully, details) VALUES (?, ?, ?, ?)`.
- Read:
  ```sql
  SELECT retailer, title, authors, format, ebook_asin, audiobook_isbn, image_url, last_seen AS timepoint
  FROM owned_book WHERE retailer IN $tracked_retailers ORDER BY retailer, title, authors, format
  ```

### 2.6 GUI-issued SQL (book details page; for awareness)
- Formats available: `SELECT DISTINCT format FROM retailer_deal WHERE title=? AND authors=? AND deleted IS NOT TRUE AND is_internal IS NOT TRUE`.
- Current price per retailer:
  ```sql
  SELECT * exclude(deal_id) FROM retailer_deal WHERE title=? AND authors=? AND format=? AND is_internal IS NOT TRUE
  QUALIFY ROW_NUMBER() OVER (PARTITION BY retailer ORDER BY timepoint DESC)=1 AND deleted IS NOT TRUE
  ORDER BY current_price ASC
  ```
  This query does not prune first.
- 90-day history: `SELECT retailer, list_price, current_price, timepoint FROM retailer_deal WHERE title=? AND authors=? AND format=? AND timepoint >= now-90d AND is_internal IS NOT TRUE ORDER BY timepoint ASC`.
  - The chart pads with daily synthetic points that carry the last price forward.
  - "Has history" means at least one retailer has more than one row.

---

## 3. Library export ingestion (`tracked_books._library_export_tbr_books`)

### 3.1 Reading
- For each path in `config.library_export_paths`, in config order, the file is read with `csv.DictReader` (UTF-8, header row).
- **Exports are re-read on every sync.** In the browser you must persist the uploaded CSV text, or its parsed TBR rows, and let the user replace it.
- Each row goes through `is_tbr_book`, which checks the first column present in this order:
  1. a `Read Status` column (StoryGraph and custom CSVs): TBR iff `== "to-read"` (exact, case-sensitive).
  2. else a `Bookshelves` column (Goodreads): TBR iff the **substring** `"to-read"` occurs in the value. The `Exclusive Shelf` column is ignored.
  3. else a `Status` column (Hardcover): TBR iff the value is in `[None, "None", "Want to Read"]`. With DictReader an empty cell is `""`, which is *not* TBR. `None` only happens when a row is shorter than the header.
  4. else (custom CSV without a status column): **every row is TBR**.
- Title: `row['Title'].split("(")[0].strip()`. This drops Goodreads series suffixes like "Dune (Dune Chronicles, #1)". `Book()` then applies `get_normalized_title` (§4.1), which also cuts at ":".
- Authors (`get_book_authors`):
  - If the `Authors` key is present **and non-empty**, use it (StoryGraph, custom CSV).
  - Else `row['Author']` (Goodreads, Hardcover). A `KeyError` happens if there is no Author column, for example a StoryGraph row with an empty Authors cell.
  - Then if `Additional Authors` is non-empty (Goodreads), append `", " + Additional Authors`.
  - The raw string is kept as-is in the `authors` column.

### 3.2 Book creation and dedupe
- key = `get_title_id(title, authors, N/A)`. If the key already exists the row is skipped: **first occurrence wins** across all rows and all exports.
- New entry: `Book(retailer="N/A", title, authors, list_price=0, current_price=0, timepoint=config.run_time, format=N/A)`.
- Dedupe is the **strict** key: case-sensitive normalized title plus the sorted normalized author list.
- A book that is "read" in one export and "to-read" in another is still tracked. The filter is per row.
- Two different same-author books that share a pre-colon or pre-paren prefix (e.g. "Star Wars: X" and "Star Wars: Y") collapse into one entry.
- Columns expected by format:
  - **StoryGraph**: `Title`, `Authors`, `Read Status`
  - **Goodreads**: `Title`, `Author`, `Additional Authors`, `Bookshelves`
  - **Hardcover**: `Title`, `Author`, `Status`
  - **Custom CSV**: `Title`, `Authors`, and optionally `Read Status`

### 3.3 Retailer wishlists (`_retailer_wishlist`)
- Runs after the exports. For each tracked retailer in **config order**: `set_auth()` then `get_wishlist(config)`. Any exception aborts the whole sync, and with it the run.
- Wishlist books carry the retailer's format (an Audible wishlist book is "Audiobook"), which limits pricing to retailers selling that format.
- Merge rules for each wishlist book:
  - If `get_title_id(title, authors, N/A)` is already in the map (i.e. it came from an export), **skip**. The export's N/A entry wins.
  - key = `book.title_id` (format-specific). If the key exists **and the existing entry has an audiobook_isbn**, skip. Otherwise insert or overwrite. A later retailer can therefore replace an earlier one unless the earlier one carried an ISBN.
- Kindle `get_wishlist` returns `[]` (unsupported). Libro returns `[]` if the response has no wishlist object. Audible, Libro and Chirp wishlist books come with `audiobook_isbn` from their payload.

### 3.4 Owned-format filtering
See §6. The output of §3.1–3.3 is filtered and reformatted by ownership before it is stored.

### 3.5 Persisting new TBR books (`sync_tbr_books`)
1. `raw = _get_raw_tbr_books(config)`. **If `raw` is empty, return without touching `tbr_book`.** Emptying your TBR does not clear stale rows.
2. Write `_latest_tbr_book`, delete from `tbr_book` any book_id not in latest, and reduce latest to new book_ids (SQL in §2.2).
   - Existing rows keep **all their stored attributes**: ASIN, ISBN, cover, disable_price_tracking and **is_internal** (sticky, see §11).
3. Build new Book objects from the remaining rows with `retailer="N/A", timepoint=run_time`.
4. One-time enrichment of new books only, each step with `Semaphore(5)`:
   - `_maybe_set_audiobook_list_price`: only if Libro.FM is tracked and neither Audible nor Chirp is. Kobo Audiobook is **not** considered. It uses Chirp's `get_book` list_price as `audiobook_list_price` for Audiobook/N/A books. **Currently broken** (§11).
   - `_maybe_set_audiobook_isbn`: if Libro.FM is tracked, run Libro title search on Audiobook/N/A books. The match rule is normalized title equal and `is_matching_authors`. It sets the ISBN and the cover.
   - `_maybe_set_ebook_asin`: if Kindle is tracked, run Kindle search on E-Book/N/A books. The match rule is normalized title equal and fuzzy authors. It sets the ASIN and the cover `https://m.media-amazon.com/images/I/{iFile}`.
   - `_set_tbr_book_attr` copies the attribute from a deep-copied enriched book back onto the original, keyed by `full_title_str`. It also fills `image_url` if the book has none.
5. Books whose Kindle ASIN search was **skipped because Amazon throttled** (`kindle.skipped_asin_searches`, keyed by full_title_str) are **not inserted**, so the next sync treats them as new and retries. Audiobook-format books are always inserted.
6. `INSERT INTO tbr_book BY NAME`.

Enrichment happens **once per book_id**. A book that wasn't found keeps NULL until `reprocess_incomplete_tbr_books` deletes it, which happens on every settings save (§2.2). The next sync then re-adds and re-enriches it. Muted books are exempt from reprocessing.

### 3.6 The floatified ISBN quirk (VERIFIED)
- `sync_tbr_books` builds DataFrames with default pandas dtype inference.
- If a retailer payload gives `isbn` as a JSON **number**, a column mixing ints and `None` becomes `float64`. DuckDB then casts that into the VARCHAR column as `'9780000000002.0'`. Reproduced: an `int + None` column inserted into VARCHAR gives `'9780000000002.0'`.
- An all-`None` column in `_latest_tbr_book` is created as INTEGER, which is harmless.
- `owned_book` was fixed with `pd.DataFrame(..., dtype=object)` plus `_str_or_none`. **`tbr_book` was not fixed.**
- Where it matters:
  - Libro `get_book` builds `product_url` via `int(float(isbn))`, which is the explicit workaround.
  - Libro `get_book` still sends the raw value in the request path `explore/audiobook_details/{audiobook_isbn}`, so `.0` can reach the API.
  - The wishlist merge only tests ISBN truthiness.
  - No code compares ISBNs across tables.
- Port rule: store ISBNs as strings of digits only, and normalize on input and on any import (strip a trailing `.0`, and handle `int(float(x))` semantics).

---

## 4. Book identity and matching

### 4.1 Strict normalization (`book.py`)
- `get_normalized_title(t) = t.split(":")[0].split("(")[0].strip()`.
  - Case is kept, accents are kept, and nothing else is touched.
  - **Applied in the `Book` constructor**, so every stored `title` is already normalized and the subtitle is gone.
  - Retailers compare `get_normalized_title(product_title) == target.title` exactly, which is case-sensitive.
- `get_normalized_authors(a)`:
  - If `a` is a string, split it on `","`.
  - For each element: `unidecode(x)`, remove every char not in `[a-zA-Z0-9]` (spaces too), and lowercase.
  - **Sort** the result.
  - Example: `"Frank Herbert, Brian Herbert"` becomes `['brianherbert','frankherbert']`. `"Martin Luther King, Jr."` becomes `['jr','martinlutherking']`.
- `is_matching_authors(a1, a2)`: True if **any** pair (x in a1, y in a2) has `Levenshtein.ratio(x, y) >= 0.8`.
  - `ratio` is the normalized **Indel** similarity: `ratio = (len(x)+len(y) - indel_distance) / (len(x)+len(y)) = 2*LCS(x,y)/(len(x)+len(y))`. Here LCS is the longest common *subsequence*. A substitution costs 2.
  - `ratio("","")` is 1.0.
  - Port with an LCS-based implementation, **not** standard Levenshtein edit distance.
- Strict book keys: `full_title_str` and `title_id` (§1.4).

### 4.2 Loose matching (`book_match.py`, added in 3d7dea3 for translated books)
- `canonical_match_title(title)`:
  1. `unidecode(title or "")`, then `.split(":")[0].split("(")[0].lower()`.
  2. Replace each char not in `[a-z0-9 ]` with a space, then split on whitespace.
  3. Each all-digit word of length 7 or less is replaced by its English spelling:
     - 0–19 are single words. Tens are "twenty".."ninety", with "twenty one" style compounds.
     - Scales are hundred, thousand and million, recursive and **without "and"**. Examples: 100 → "one hundred", 1001 → "one thousand one", 7 → "seven", "007" → "seven".
  4. Drop the stop words `the, a, an, and`, then join with single spaces.
  - Examples: "100 Years of Solitude" and "One Hundred Years of Solitude" both become "one hundred years of solitude". "The 100: A Novel" becomes "one hundred". (VERIFIED)
- `credited_authors(authors)`:
  - Split a string on `","`.
  - From each part, strip a **role suffix** matching `\s*[-–—(\[]\s*(?:ROLE)\b.*$` (case-insensitive). A separator char is **required**: "Jay Rubin - translator" becomes "Jay Rubin", while "Jay Rubin translator" is not stripped.
  - Then drop parts that are empty, that are **only** a role word (`^\W*(?:ROLE)\W*$`), or that contain an imprint word (`\b(publishing|publisher|publishers|press|audio|audiobooks|media|productions|production|studio|studios|recorded|books|llc|inc|ltd|gmbh)\b`, case-insensitive).
  - ROLE = `translator|translated|narrator|narrated|editor|edited|illustrator|illustrated|foreword|afterword|introduction|contributor|adapter|adaptation|author|writer`.
  - Return `get_normalized_authors(kept or original_parts)`. If filtering removed everything, it falls back to the unfiltered parts.
  - Examples: `"Haruki Murakami, Jay Rubin - translator, Penguin Random House Audio, Narrator"` becomes `['harukimurakami','jayrubin']`. `"Crystal Lake Publishing"` becomes `['crystallakepublishing']` via the fallback. (VERIFIED)
- `BookMatchIndex(books)`:
  - `add(b)` indexes `exact[b.full_title_str]` and `by_title[canonical_match_title(b.title)] += (credited_authors(b.authors), b)`. Because `b.title` is already strictly normalized, canonical runs on the post-colon-cut title.
  - `matches(q)` returns:
    - every exact-key hit,
    - plus every candidate with the same canonical title whose credited authors are non-empty, where `is_matching_authors(credited(q), cand_authors)` holds,
    - deduped by object identity. Each loose-only match is logged once ("Loose ... match").
  - `q in index` is `bool(matches(q))`.
  - This matching can only match **more** than the strict key, never less.
- **Where loose vs strict is used:**
  - **Loose**: owned-book suppression (TBR vs owned), the "owned Kindle ebook" check for Whispersync, and the "Kindle price found this run" check for Whispersync.
  - **Strict**: export/wishlist dedupe, `tbr_ebooks` membership when deciding internal Whispersync copies, list-price grouping (`title_id`), active deal identity (`deal_id`), enrichment back-mapping (`full_title_str`), and every SQL join (exact `title`+`authors` strings).
- Translated books: the loose path exists so an owned "Translated Title, by Author, Translator - translator, Some Audio" still suppresses the TBR entry "Translated Title by Author". Series and subtitles are handled only by the ":" and "(" cuts. There is no other series logic.

---

## 5. The end-to-end "latest deals" run

Entry points:
- CLI `latest-deals` calls `asyncio.run(get_latest_deals(config))`.
- GUI "Run" first calls `auth_all_configured_retailers()`, which shows login dialogs for retailers whose token is missing or invalid (`user_is_authed() and await token_is_valid()`). It then calls `get_latest_deals(config)`. Any exception counts as failure.

### 5.0 Throttle (caller-side)
- A run is allowed only if there was no successful run before, or the last successful run is more than 8 hours old.
  - CLI compares with `config.run_time - 8h`.
  - GUI compares with `datetime.now() - 8h` and shows "Next run available in N hours".
- Failed runs don't count toward the throttle.
- CLI when throttled: prints a notice, sets `config.run_time = last_ran` and shows those results.

### 5.1 `get_latest_deals(config) -> bool`
1. `config.run_time = datetime.now()`. Each run gets its own key. This is a fix in 9cedd96: previously a GUI session reused its startup time. Tested in `test_run_time.py`.
2. `try: await _get_latest_deals(config)`.
   - On exception: `ran_successfully=False`, `details=f"Error getting deals: {e}"`, and the error is printed.
   - **There is no rollback.** Rows already written (deals, covers, unknowns) stay.
3. Always insert a `latest_deal_run_history` row (run_time, success, details). Return the success flag.

### 5.2 `_get_latest_deals`, step by step
1. `get_owned_books(config, force_refresh=True)`: refetch **every** tracked retailer's library now (§6.1), so a purchase since the last sync stops showing. Tested.
2. `tbr_books = get_tbr_books(config, exclude_internal=False, exclude_disabled=True)`. This runs the full sync of §3, including wishlist fetches and the ownership filter. The filter calls `get_owned_books` again non-forced, which reads the just-stored copy. Muted books are excluded; internal books are included.
3. `ignore_books = get_unknown_books(config)`:
   - Returns `[]` if a weekly resync is due, meaning there is no successful `unknown_book_run_history` row within 7 days.
   - Otherwise returns all `unknown_book` rows rebuilt as Books.
   - `ignored_deal_ids = {b.deal_id}`.
4. For each tracked retailer in config order: instantiate it, `await set_auth()` (sequentially), and queue `_get_books(...)`. Then `asyncio.gather` runs all retailers **concurrently**.
5. `_get_books(config, retailer, tbr_books, ignored)`:
   - Keep the tbr books whose format is `N/A` or equals `retailer.format`.
   - Deep-copy each and set `book.retailer = retailer.name` and `book.format = retailer.format`. This is why deal formats are never N/A.
   - Drop the books whose `deal_id` is in `ignored`.
   - `await retailer.prefetch(config, books)`. Kindle batches offer lookups 100 ASINs at a time here.
   - `gather(retailer.get_book(config, b, Semaphore(max_concurrency)))`.
   - Classify each result:
     - `None` means a transient failure or rate limit. It is **neither** a price nor unknown; just skip it.
     - `exists=True` means a priced book.
     - `exists=False` means unknown at that retailer.
   - Retailer contract: `get_book` mutates the target and sets `current_price`, `list_price`, optionally `alt_price`, `image_url`, `product_url` and custom deal. It never changes title or authors, so deals keep the tbr row's exact strings, which makes the title+authors joins work.
6. `_apply_proper_list_prices(all_books)`:
   - Group by `title_id` (title + authors + format, across retailers).
   - `L` = the minimum `list_price` among those with `list_price > 0` (0 if none).
   - For each book: `list_price = max(current_price, L)`.
   - This runs **before** the subscription and Whispersync price changes, and it includes internal rows.
   - Effect: a discount is measured against the cheapest list price anywhere. Libro, which returns no list price, gets one from the others or falls back to current (0% off).
7. `_apply_proper_current_price`, in this order:
   - **Audible / Whispersync** (`_apply_proper_current_price_audible`):
     - `owned_kindle = BookMatchIndex(owned books with retailer=="Kindle")`. This uses the stored library, which can include KU borrows.
     - `kindle_now = BookMatchIndex(this run's books with retailer=="Kindle")`, including internal copies.
     - For each Audible book with `alt_price` not None (the Whispersync narration price; Audible leaves alt_price unset when `Config.locale == "ca"`), compute the ebook cost:
       - Matches an owned Kindle book: cost 0, details "You already have the Kindle ebook, so add the Audible narration at the Whispersync price."
       - Else, no `kindle_now` match: skip.
       - Else, if KU member and any match has `alt_price == 0` (KU-eligible): cost 0, details "The Kindle ebook is free with Kindle Unlimited. Borrow it (add it to your library), then add the Audible narration at the Whispersync price."
       - Else: cost = min `current_price` of the matches (pre-KU adjustment), details `"Buy the Kindle ebook ({sym}{ebook:.2f}), then add the Audible narration ({sym}{alt:.2f}) at the Whispersync price. The price shown includes both."`
     - `total = round(cost + alt_price, 2)`. Skip if `total >= current_price`, or if `cost > 0 and total > config.max_price`.
     - Otherwise set `current_price = total` and `set_custom_deal([CustomDeal("Whispersync", details)])`. This **replaces** any retailer promo and sets override False.
     - An Audible Plus title already has `current_price = 0` (§5.3), so Whispersync never applies to it.
   - **Kindle Unlimited**: if `is_kindle_unlimited_member`, every Kindle book with `alt_price is not None` gets `current_price = alt_price`. Kindle only sets `alt_price = 0` for KU-eligible books. No comparison is made.
   - **Kobo Plus**: if `is_kobo_plus_member`, books with retailer "Kobo E-Book"/"Kobo Audiobook" and `alt_price` not None and `current_price > alt_price` get `current_price = alt_price` (member/LovePrice).
   - Because list_price was already fixed in step 6, free books show a 100% discount.
8. `update_retailer_deal_table(config, books)`:
   - `active = {deal_id: row}` from `get_active_deals(include_internal=True)`. This prunes first.
   - Dedupe the new books by deal_id, last wins.
   - For each book:
     - Not in active: insert it (is_heartbeat False).
     - In active: compute `price_changed = current != active.current`, `stale = run_time - active.timepoint >= 7d`, `url_changed = product_url != active.product_url`, and `custom_changed = (type, details, override)` differs. If any of these is true, insert with `is_heartbeat = not (price_changed or custom_changed)`.
     - Otherwise write nothing.
   - **List-price changes alone do not trigger a write.** Prices are compared after 2-decimal rounding; FLOAT32 storage is rounded back on read by the Book setters.
   - Books absent from this run (unknown, None, or the retailer was skipped) are not written. Their last row stays "active".
9. `set_tbr_book_covers(books)`: the first non-null `image_url` per (title, authors) among this run's books is written to `tbr_book` rows whose `image_url IS NULL`. This matches on title+authors so N/A rows get covers.
10. `set_unknown_books(config, unknowns)`:
    - Let `due = unknown_books_requires_sync()`. This function is **`functools.cache`d for the process lifetime**; see §11.
    - If not due and there are no unknowns: return.
    - If due: insert a `unknown_book_run_history` (run_time, TRUE, "") row, `DELETE FROM unknown_book`, and return if there are no unknowns.
    - Insert the unknowns, keyed by book_id = deal_id. Not deduped against existing rows. Ignored books were never queried, so in practice no duplicates arise.

### 5.3 Retailer-side pricing facts the core relies on (summary only)
- **Audible**:
  - `current_price` = lowest_price, `list_price` = list_price.
  - `alt_price` = `ws4v_upsell_price` unless locale is `ca`.
  - If `is_audible_plus_member` and any plan name contains "Minerva", `current_price = 0`.
  - Not found gives `exists=False`.
- **Kindle**:
  - Needs `ebook_asin`. Without one it returns `exists=False`, so the book becomes unknown for up to 7 days.
  - With no buy/borrow action it returns `None`.
  - A KU action sets `alt_price=0`.
  - `list_price = max(fullPrice or digitalPrice, digitalPrice)`.
  - Throttling: paced requests with exponential backoff. After repeated throttles it "gives up" for the rest of the run, returning `None` and recording skipped ASIN searches.
  - Library fetches are *not* skipped on throttle; they raise, so a partial library never counts.
- **Libro.FM**:
  - Needs `audiobook_isbn`; without one it returns `exists=False`.
  - `list_price = tbr.audiobook_list_price`.
  - Retries up to 10 times, then returns `None`.
- **Chirp**: title search; `exists=False` if not found.
- **Kobo**: `alt_price` = the member price.
- Audible and Kindle share one Amazon auth file. Changing the locale deletes it.

### 5.4 What "latest" vs "active" means
- **Latest deals**: `get_deals_found_at(last successful run timepoint)`, then filtered with `is_qualifying_deal`.
  - These are the rows written *by that run* that are not heartbeats and not internal: new books, price changes and custom-deal changes. A price **increase** is also "new" if it still qualifies.
- **Active deals** (GUI "All Deals", CLI `active-deals`): `get_active_deals()`, i.e. the latest row per (title, authors, retailer, format), not internal, then filtered with `is_qualifying_deal`.
  - A deal stays active until a newer row replaces it, or it is pruned (book off the TBR, format now owned, retailer untracked, book muted).
- `is_qualifying_deal(config, b)`: `b.override_price_enforcement or (b.current_price <= max_price and b.discount() >= min_discount)`.
- `discount()`: `100 if current_price == 0 (falsy) else int((1 - current/list) * 100)`. This truncates toward zero, so `int((1-6.99/9.99)*100) == 30`. If list_price were 0 with a non-zero current it would raise ZeroDivisionError; step 6 prevents that.

### 5.5 Output / notification
- There is **no push or email notification**. "Notified" just means the Latest Deals view.
- CLI `print_books`:
  - Prints Audiobook deals, then E-Book deals, each sorted by `deal_id` (Python string order).
  - A format section is printed only if it has at least one qualifying deal. Its header is `"\n\n{Audiobook|E-Book} Deals:"`.
  - A blank line goes between different `title_id`s.
  - Line format: `"{title[:75]+'...' if >75} by {authors} - {sym}{price:.2f} - {discount}% Off at {retailer}"`, plus `" [{custom_deal_type}]"` when set.
  - Empty results print "No new deals found." or "No deals found.".
- GUI latest/all-deals lists: sorted by deal_id. They add a search box, a format filter, a custom-deal filter, and a price slider (`override or current_price <= slider`, slider max = config.max_price). The GUI success toast reads "Found {n} new deals!".

---

## 6. Owned books

### 6.1 Fetch and persist (`owned_books.get_owned_books(config, force_refresh=False)`)
- Retailers to refresh:
  - With `force_refresh`: all tracked retailers.
  - Otherwise: the tracked retailers with no successful sync, or whose last successful sync is at least 8 hours old.
- For each, `_refresh_library`: `set_auth()` then `get_library(config)`.
  - **Failure**: record a failed sync row. If the retailer has **never** synced successfully, re-raise, which fails the whole run. Without a fallback every book would look unowned. Otherwise warn "Couldn't fetch your {retailer} library, using the copy from its last successful sync." and keep the stored copy.
  - **Success**: `_store_library`, which does the upsert, then sets `last_seen=now`, keeps first_seen, and COALESCEs the IDs and cover. Then retention deletes this retailer's rows with `last_seen < now - 7d`. Then a success row is recorded.
- The result is the stored rows for **currently tracked** retailers only, with `timepoint = last_seen`.
- Consequences:
  - A book missing from one fetch stays owned for 7 days. This guards against a partial library response; tested.
  - Returned books and expired KU borrows stop counting after 7 days.
  - Untracking a retailer hides its library immediately, but the rows remain.
- `owned_books_are_fresh(config)` is True when no tracked retailer is due. The GUI Owned page uses it to skip auth prompts.
- History: before 9cedd96 owned books were an in-memory `aiocache` keyed by tracked_retailers, with no persistence and no retention. The current persistence is new.

### 6.2 How ownership filters the TBR (`_get_raw_tbr_books`)
- `owned_formats(book) = {owned.format: owned.retailer for owned in BookMatchIndex(owned).matches(book)}`. This is a loose match. When the same format is owned at two retailers, one retailer wins arbitrarily (last in match order).
- `tracking_audiobooks` / `tracking_ebooks` mean any tracked retailer sells that format.
- For each raw TBR book, in this order:
  1. Owned in no format: keep it unchanged (N/A, or its wishlist format).
  2. `N/A` is among the owned formats: drop it. In practice owned rows always have a concrete format.
  3. Audiobooks are tracked and Audiobook is not owned: **set format = Audiobook** and keep it.
  4. Else ebooks are tracked and E-Book is not owned: **set format = E-Book** and keep it.
  5. Else: drop it (owned in every tracked format).
- This **overrides the wishlist format**. A Kobo E-Book wishlist item the user owns on Kindle becomes an Audiobook-tracked book if audiobooks are tracked. An Audible wishlist item owned on Libro becomes E-Book-tracked if ebooks are tracked.
- Because `format` is part of `book_id`, the change N/A → Audiobook/E-Book creates a new tbr_book row and deletes the old one. That loses `disable_price_tracking` and `image_url` (the cover is refilled opportunistically) and triggers re-enrichment.
- **Internal Whispersync copies**: only when both "Audible" and "Kindle" are tracked. For each kept book where:
  - format is exactly **Audiobook** (N/A books are already priced at Kindle),
  - and no E-Book entry with the same `full_title_str` exists (strict),
  - and the owned E-Book retailer is not "Kindle",

  append a deep copy with `format=E-Book` and `is_internal=True`. Internal copies are priced at **every** E-Book retailer, including Kobo E-Book, and all those rows are stored as internal.

### 6.3 How ownership removes deals already stored (fix 9cedd96)
- Problem: deals are never marked deleted. After you bought the audiobook, the book's tbr row went N/A → E-Book, but its last Audiobook price rows stayed "latest per key" and therefore "active" forever.
- Fix: `prune_retailer_deal_table` now requires the tbr_book row to have `format = 'N/A' OR format = rd.format`. Here **N/A means "any format"**, so an N/A tbr row keeps deals of every format. The prune runs before every active or latest read.
- Also in 9cedd96: owned libraries are force-refreshed at the start of each run, persisted with 7-day retention (so partial fetches don't resurrect deals), and `Config.run_time` uses a default factory.
- Tests (`tests/test_prune_retailer_deal_table.py`):
  - an E-Book-only tbr row keeps the Kindle deal and drops the Chirp audiobook deal;
  - an N/A row keeps both;
  - internal Audiobook plus an internal E-Book row keep both with `include_internal`;
  - a deal for a book not on the TBR is pruned.

### 6.4 Translated books (fix 3d7dea3)
Before this fix, owned suppression and Whispersync ownership used the strict `full_title_str`. Retailers credit translators, narrators and imprints, and titles disagree on numerals, so owned translated books stayed on the TBR. Both now use `BookMatchIndex` (§4.2).

---

## 7. Config

Stored as INI section `[DEFAULT]` in `<data_dir>/config.ini`. In a browser, use local storage or IndexedDB.
| key | type | default (dataclass) | default when key missing in `Config.load` | notes |
|---|---|---|---|---|
| library_export_paths | comma-joined list | required | **required** (`parser.get` raises if missing) | `", "`-joined on save. A path containing a comma would break |
| tracked_retailers | comma-joined list | required | required | must be non-empty (CLI re-prompts; GUI save errors "You must track at least one retailer."). Names must be `RETAILER_MAP` keys or `RETAILER_MAP[x]` raises |
| max_price | float | 8.0 | 8.0 | in local currency units, with no per-locale default (¥8 in JP) |
| min_discount | int (%) | **30** | **35** | inconsistent defaults. The GUI settings form also defaults to 30 |
| locale | str | "us" (class attr) | "us" | must be one of us, ca, au, uk, fr, de, es, it, jp, in, br, else `ValueError` |
| is_kindle_unlimited_member | bool | False | False | CLI asks only if Kindle is tracked |
| is_audible_plus_member | bool | **True** | True | CLI asks only if Audible is tracked |
| is_kobo_plus_member | bool | False | False | **GUI only**. The CLI never prompts for it |
| run_time | datetime | `now()` at construction | — | not persisted. Overwritten at each run start |

- `get_normalized_list`: split on ",", then `[i.strip() for i in parts if i]`. A whitespace-only element survives as `""`.
- **Locale and currency:** `currency_symbol()` maps us/ca/au → "$", uk → "£", fr/de/es/it → "€", jp → "¥", in → "₹", br → "R$", and anything else → "$".
  - `float_to_currency(v) = f"{symbol}{v:.2f}"`: the symbol is always a prefix and there are always 2 decimals, even for JPY.
  - There is no locale-aware number formatting.
  - `currency_to_float(s)` strips everything except digits and "." (so "1.234,56 €" parses wrongly). It is used by the Libro and Chirp parsers.
- Other locale effects:
  - Amazon (Audible/Kindle) auth locale and domain.
  - Whispersync disabled for `ca`.
  - Kobo storefront paths; only some locales are supported.
  - Chirp always uses .com.
- `Config.locale` is a **class-level global**. `set_locale(code)` validates the code; if it differs from the current class value, it deletes the Amazon auth file and sets the new value.
  - Because the class default is "us" and `Config.load()` calls `set_locale(file_locale)`, **every process start with a non-US locale wipes the Amazon credentials.** This looks like a bug. Port it as "wipe Amazon credentials only when the user changes the locale".
- CLI locale menu labels: "US and all other countries not listed", "Canada", "UK and Ireland", "Australia and New Zealand", "France, Belgium, Switzerland", "Germany, Austria, Switzerland", "Japan", "Italy", "India", "Spain", "Brazil". The prompt text is a copy-paste bug that asks about "library export paths".
- `is_tracking_format(fmt)`: whether any tracked retailer's format equals fmt.
- After saving settings (CLI `setup` and GUI Settings), in this order:
  1. `config.save()`
  2. `prune_retailer_deal_table(db, config)`, which also deletes rows of untracked retailers
  3. `reprocess_incomplete_tbr_books(config)`
  4. `clear_unknown_books()`, which forces a full unknown resync on the next run
- If the user cancels a retailer login in the GUI ("Stop tracking {retailer}?"), that retailer is removed from tracked_retailers and the config is saved. This path does not prune.

---

## 8. Version check / updater (desktop and CLI only; irrelevant in a browser)
- `version_check.notify_if_outdated()` (CLI, on every command): GET `https://pypi.org/pypi/tbr-deal-finder/json` with a 2 s timeout. If `packaging.version.parse(latest) > current`, it emits a `UserWarning` with pip/uv upgrade instructions. All errors are swallowed.
- `desktop_updater.check_for_desktop_updates()` (GUI, silently at startup and from a manual button):
  - GET `https://api.github.com/repos/WillNye/tbr-deal-finder/releases/latest` with a 5 s timeout.
  - `tag_name.lstrip("v")` is compared with the current version.
  - Returns `{version, download_url (the .dmg asset on macOS, else release html_url), release_notes}` or None.
  - On macOS the GUI `curl`s the dmg to ~/Downloads and `open`s it; elsewhere it opens the URL in a browser.
- Also desktop-only:
  - `utils.release_duckdb_default_connection` (a Flutter exit crash workaround)
  - `get_data_dir`: the OS data dir, CLI dir `~/.tbr_deal_finder`, cross-fallback between the CLI and GUI dirs, env `TBR_DEAL_FINDER_CUSTOM_PATH`
  - the `ENTRYPOINT` env var: `is_gui_env()` defaults to GUI and only affects the tqdm progress bars and the data dir
  - the DuckDB singleton connection with reconnect-if-closed. `make_migrations` uses `with db_conn:`, which closes it.
  - retailer auth JSON files in the data dir
- In a browser, the "update" concern becomes ordinary web deploys (and a service-worker refresh, if one is used).

---

## 9. CLI-only vs shared
- **CLI commands** (`python -m tbr_deal_finder.cli`):
  - `setup`: interactive config, then reprocess and clear unknowns.
  - `latest-deals`: run, or show the cached result if throttled.
  - `active-deals`: print qualifying active deals.
  - Every command first runs the PyPI check and migrations.
  - If no config exists, `latest-deals` and `active-deals` run setup first. The first-time default preselects **all** retailers.
- **CLI-only**:
  - interactive prompts, including export-path add/remove with an existence check and "use wishlist only?" confirmation
  - the WHISPERSYNC_HINT text shown when Audible is tracked without Kindle (the GUI shows it too)
  - text output (§5.5)
  - the PyPI check
- **GUI-only features that call core**:
  - Wishlist page: `get_tbr_books(exclude_internal=True, exclude_disabled=False)`. This does a **full sync**, including wishlist network calls.
  - Owned page: `get_owned_books` (non-forced).
  - Mute/unmute: `update_price_tracking`.
  - Book details: price history (§2.6).
  - Price slider and custom-deal filter.
  - Desktop updater.
  - Retailer auth dialogs; Kobo uses device-pairing polling.
  - Kobo Plus setting.
  - Search: lowercase title substring OR `get_normalized_authors(query)[0] in str(normalized_authors)`.
- **Shared core:** everything in §3–§7.

---

## 10. What the tests cover (`tests/`, untracked)
- `conftest.py`: points `TBR_DEAL_FINDER_CUSTOM_PATH` at a temp dir and creates a fresh migrated DB per test. The `config` fixture tracks Audible, Chirp and Kindle with run_time 2026-12-11 04:00.
- `test_owned_books.py`, using fake retailers:
  - first use fetches and stores, and the ISBN/cover round-trip;
  - within 8 h the stored copy is used with no refetch;
  - after 8 h it refetches;
  - force_refresh refetches;
  - a failed fetch falls back to the stored copy;
  - a failed fetch is retried on the next use;
  - a failure with nothing stored raises;
  - a book missing from one fetch stays owned;
  - a book missing for 8 days is gone;
  - untracked retailers' books are not returned;
  - `owned_books_are_fresh` requires every tracked retailer to be synced within 8 h;
  - `_get_latest_deals` force-refreshes even when the data is fresh.
- `test_prune_retailer_deal_table.py`: §6.3.
- `test_run_time.py`: a new Config's run_time is its creation time; two runs on one Config get distinct, increasing timepoints and `config.run_time` equals the last one.
- Not tested: library parsing, matching, list-price and Whispersync math, heartbeat logic, unknown books.

---

## 11. Behaviors that are easy to miss in a port

1. **`retailer_deal` is a price-history log, not a deals table.** Every found price is written. Qualification (`max_price`, `min_discount`, override) is applied **at read time**, so changing the thresholds instantly changes which deals show, with no rerun.
2. **"Latest" = rows with `timepoint == last successful run_time`, not heartbeats, not internal.** Use a stable run ID or exact timestamp. Price increases count as "latest" if they still qualify. A failed run's rows exist but are invisible as "latest", and the 8 h throttle ignores failed runs.
3. **"Active" = the newest row per (title, authors, retailer, format).** Since nothing is soft-deleted, a stale price stays active until a newer row arrives or a prune removes all of that key's history. Prune must run before every active or latest read: TBR membership, owned format, untracked retailer.
4. **N/A means "any format"** in the prune (`b.format = 'N/A' OR b.format = rd.format`) and in retailer selection (`book.format == NA or == retailer.format`). Library-export books are stored as N/A and become concrete only once one format is owned.
5. **All tbr_book ↔ retailer_deal joins use exact title + authors strings, never book_id.** This covers covers, prune, muting and book details. It works because deals copy the tbr row's title and authors verbatim. Don't let retailer data overwrite title/authors on deal rows.
6. **`title_id` / `deal_id` embed `BookFormat.X` and a Python list repr**, while `get_title_id()` uses "N/A". These matter only for importing old data.
7. **`is_internal` is sticky on tbr_book.** An internal E-Book row has the same book_id as a real E-Book entry would, so if the user later adds the ebook to the TBR, the existing internal row is kept (book_id already present) and its deals stay hidden. `disable_price_tracking` and `image_url` are sticky by design, but are lost when the format changes (N/A → concrete changes the book_id).
8. **Enrichment (ASIN, ISBN, Chirp list price) happens only when a book_id first appears.** Missing values are retried only after a settings save (`reprocess_incomplete_tbr_books`) or after a Kindle throttle skip (those rows are intentionally not inserted).
9. **Floatified ISBN** (`'9780000000002.0'`) in `tbr_book.audiobook_isbn` (§3.6). Normalize ISBNs to digit strings.
10. **Wishlist failure aborts the run.** But a wishlist that silently returns `[]` removes those books from tbr_book, and the next prune **deletes their entire price history**. Owned books have 7-day retention; the TBR has none. Separately, if the TBR comes back completely empty, tbr_book is left untouched.
11. **Owned-library semantics:** force-refresh every run; reuse for 8 h otherwise; on failure use the stored copy, except on the very first sync, where the run fails; 7-day retention; only tracked retailers are returned. Kindle "owned" can include KU borrows.
12. **Ownership rewrites the format** (§6.2 steps 3–4), including for wishlist items, and with audiobook preferred over ebook.
13. **Loose matching only for ownership and Whispersync**; strict keys everywhere else. Port `Levenshtein.ratio` as `2*LCS/(len1+len2)` with a cutoff of 0.8, and `unidecode` transliteration. JS transliterators differ on edge cases, so pick one and test accented and CJK names.
14. **Title normalization drops everything after the first ":" or "("** and is case-sensitive in strict keys and retailer title equality. The export parser cuts "(" separately. Same-author books with a shared pre-colon prefix collapse into one.
15. **List price = the cheapest positive list price across retailers for the same title+authors+format, floored at current price**, computed *before* KU, Kobo Plus and Whispersync adjustments.
16. **Price adjustment order:** Audible Whispersync, then Kindle KU, then Kobo Plus.
    - Whispersync needs both Audible and Kindle tracked and locale ≠ ca.
    - The ebook is free if owned on Kindle (loose match) or KU-eligible for KU members. Otherwise it costs the cheapest Kindle price found this run, and the bundle must be ≤ max_price.
    - Whispersync must be strictly cheaper than the Audible price.
    - It replaces any custom deal.
    - The details text embeds the currency symbol.
17. **Audible Plus** forces `current_price = 0` (the default `is_audible_plus_member` is **True**). KU sets Kindle current to `alt_price` (0) with no comparison. Kobo Plus uses the member price only if it's lower. Free gives discount 100 and always qualifies.
18. **Heartbeat/write rule:** write if price changed, custom deal changed, product_url changed, or the last row is at least 7 days old. `is_heartbeat` is true unless price or custom deal changed (so a URL-only change is a heartbeat). Internal rows participate.
19. **Unknown books:** a retailer saying "not found" (`exists=False`) suppresses that (book, retailer) pair for up to 7 days. A `None` result (rate limit or transient) does not.
    - The weekly check is `functools.cache`d per process. In the long-running GUI it freezes at its first value: it either wipes and re-queries everything on every run, or never resyncs until restart. Compute it fresh each run.
    - Settings save clears the unknowns.
    - Kindle books without an ASIN become "unknown at Kindle".
20. **Rounding:** prices go through Python `round(x, 2)` (banker's rounding on binary floats) on every set. Columns are FLOAT32 (`6.99` reads back as `6.989999771…`), so values must be re-rounded on read before equality checks. `discount()` truncates.
21. **min_discount default mismatch** (30 vs 35). `is_audible_plus_member` defaults to True. Kobo Plus is GUI-only.
22. **Locale is global** and (bug) loading a non-US config wipes the Amazon auth on every start. Changing the locale should force an Amazon re-login. Currency formatting is always prefix symbol plus 2 decimals.
23. **Muting a book** sets the flag on every tbr row with that title+authors and **deletes all its price history**. Unmuting doesn't restore it. Muted rows survive `reprocess_incomplete_tbr_books`.
24. **Known-broken path:** `_maybe_set_audiobook_list_price` calls `chirp.get_book(book, semaphore)`, but the signature is `get_book(config, target, semaphore)`, which raises a TypeError. So any config that tracks Libro.FM without Audible or Chirp fails `sync_tbr_books` (and the run) whenever new Audiobook/N/A books appear. Intended behavior: fetch Chirp's list price as Libro's list price.
25. **Possible duplicates:**
    - Two wishlist entries (different formats) can both become the same format after the ownership rewrite, giving duplicate tbr_book rows. Deals are deduped by deal_id at write time.
    - The same book with different author strings (export vs wishlist) yields two entries and two deals.
    - Merges are first-wins in config order (exports) or tracked-retailer order (wishlists). A wishlist entry with an ISBN wins over later ones.
26. **The 8 h run throttle is enforced by the callers, not by `get_latest_deals`.** Preserve it to avoid hammering retailers.
27. **Every run requires `set_auth` for each tracked retailer**, both for the wishlist and for pricing. The GUI pre-validates tokens and offers "stop tracking" on cancel.
