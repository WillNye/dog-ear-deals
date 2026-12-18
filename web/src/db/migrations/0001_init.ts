import type { Migration } from "./index";

/**
 * The first schema. `search_text` and `match_key` are derived columns: backups leave them out and restore recomputes
 * them. Money is minor units plus a currency column; times are epoch ms (UTC).
 *
 * Two partial indexes serve the views: `price_observation_found` turns the per-key "found at" MAX into an index seek,
 * and `price_observation_active` gives the newest non-internal row per key without a sort.
 */
export const init: Migration = {
  version: 1,
  name: "init",
  up(db) {
    db.exec(`
CREATE TABLE settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  region TEXT NOT NULL, tracked_retailers TEXT NOT NULL,
  max_price_minor INTEGER NOT NULL, max_price_currency TEXT NOT NULL, min_discount_pct INTEGER NOT NULL,
  kindle_unlimited INTEGER, audible_plus INTEGER, kobo_plus INTEGER,
  onboarding TEXT NOT NULL,
  updated_at INTEGER NOT NULL);
CREATE TABLE connection (
  provider TEXT PRIMARY KEY, state TEXT NOT NULL, label TEXT, locale TEXT,
  tokens TEXT, pending TEXT, pending_expires_at INTEGER,
  markers TEXT NOT NULL DEFAULT '{}', updated_at INTEGER NOT NULL);
CREATE TABLE library_export (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL, display_name TEXT NOT NULL, filename TEXT NOT NULL,
  imported_at INTEGER NOT NULL, total_rows INTEGER NOT NULL, to_read_rows INTEGER NOT NULL);
CREATE TABLE wishlist_item (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  origin TEXT NOT NULL, title TEXT NOT NULL, authors TEXT NOT NULL, format TEXT NOT NULL,
  audiobook_isbn TEXT, ebook_asin TEXT, image_url TEXT,
  first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL,
  match_key TEXT NOT NULL, search_text TEXT NOT NULL,
  UNIQUE (origin, title, authors, format));
CREATE INDEX wishlist_item_match ON wishlist_item(match_key);
CREATE TABLE wishlist_sync (
  id INTEGER PRIMARY KEY AUTOINCREMENT, retailer TEXT NOT NULL, at INTEGER NOT NULL, ok INTEGER NOT NULL,
  kind TEXT NOT NULL, count INTEGER, details TEXT);
CREATE INDEX wishlist_sync_retailer ON wishlist_sync(retailer, at);
CREATE TABLE tbr_book (
  title TEXT NOT NULL, authors TEXT NOT NULL, format TEXT NOT NULL, is_internal INTEGER NOT NULL DEFAULT 0,
  ebook_asin TEXT, audiobook_isbn TEXT,
  audiobook_list_price_minor INTEGER, audiobook_list_price_currency TEXT,
  image_url TEXT, enriched_at INTEGER, match_key TEXT NOT NULL, search_text TEXT NOT NULL,
  PRIMARY KEY (title, authors, format));
CREATE INDEX tbr_book_match ON tbr_book(match_key);
CREATE TABLE book_pref (
  title TEXT NOT NULL, authors TEXT NOT NULL, muted INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  PRIMARY KEY (title, authors));
CREATE TABLE price_observation (
  id INTEGER PRIMARY KEY AUTOINCREMENT, run_id INTEGER NOT NULL,
  retailer TEXT NOT NULL, title TEXT NOT NULL, authors TEXT NOT NULL, format TEXT NOT NULL,
  currency TEXT NOT NULL, list_price INTEGER NOT NULL, current_price INTEGER NOT NULL, observed_at INTEGER NOT NULL,
  is_internal INTEGER NOT NULL, is_heartbeat INTEGER NOT NULL, product_url TEXT,
  custom_deal_type TEXT, custom_deal_details TEXT, override_price_enforcement INTEGER NOT NULL DEFAULT 0);
CREATE INDEX price_observation_key ON price_observation(title, authors, retailer, format, observed_at);
CREATE INDEX price_observation_run ON price_observation(run_id);
CREATE INDEX price_observation_found ON price_observation(title, authors, retailer, format, observed_at)
  WHERE is_heartbeat = 0 AND is_internal = 0;
CREATE INDEX price_observation_active ON price_observation(title, authors, retailer, format, observed_at DESC, id DESC)
  WHERE is_internal = 0;
CREATE TABLE fx_rate (
  date TEXT NOT NULL, currency TEXT NOT NULL, per_eur REAL NOT NULL, fetched_at INTEGER NOT NULL,
  PRIMARY KEY (date, currency));
CREATE TABLE run (
  id INTEGER PRIMARY KEY AUTOINCREMENT, started_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  finished_at INTEGER, status TEXT NOT NULL, error TEXT, summary TEXT, resume TEXT);
CREATE UNIQUE INDEX run_single_running ON run(status) WHERE status = 'running';
CREATE TABLE unknown_book (
  retailer TEXT NOT NULL, title TEXT NOT NULL, authors TEXT NOT NULL, format TEXT NOT NULL, marked_at INTEGER NOT NULL,
  PRIMARY KEY (retailer, title, authors, format));
CREATE TABLE owned_book (
  retailer TEXT NOT NULL, title TEXT NOT NULL, authors TEXT NOT NULL, format TEXT NOT NULL,
  ebook_asin TEXT, audiobook_isbn TEXT, image_url TEXT,
  first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL, search_text TEXT NOT NULL,
  PRIMARY KEY (retailer, title, authors, format));
CREATE TABLE library_sync (
  id INTEGER PRIMARY KEY AUTOINCREMENT, retailer TEXT NOT NULL, at INTEGER NOT NULL, ok INTEGER NOT NULL,
  kind TEXT NOT NULL, count INTEGER, details TEXT);
CREATE INDEX library_sync_retailer ON library_sync(retailer, at);
`);
  },
};
