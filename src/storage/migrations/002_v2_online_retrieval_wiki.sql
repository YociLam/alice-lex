-- Global Legal MCP v2 — Contentless FTS5, Online/Offline Corpus Governance & Drift-Linked Wiki
-- Migration: 002_v2_online_retrieval_wiki.sql
-- Engine: SQLite 3.51+ via Node 24 built-in node:sqlite (DatabaseSync)
-- Note: 001_initial_schema.sql is immutable and NEVER modified.

-- ---------------------------------------------------------------------------
-- 1. Additive Fragment & Citation Relation Columns
-- ---------------------------------------------------------------------------
ALTER TABLE fragments ADD COLUMN text_stored_locally INTEGER NOT NULL DEFAULT 1 CHECK (text_stored_locally IN (0, 1));
ALTER TABLE fragments ADD COLUMN remote_content_path TEXT;
ALTER TABLE fragments ADD COLUMN remote_content_sha256 TEXT;
ALTER TABLE fragments ADD COLUMN content_byte_length INTEGER CHECK (content_byte_length IS NULL OR content_byte_length >= 0);
ALTER TABLE fragments ADD COLUMN snippet_preview TEXT;
ALTER TABLE fragments ADD COLUMN contextual_prefix TEXT NOT NULL DEFAULT '';
ALTER TABLE fragments ADD COLUMN concept_tags_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE fragments ADD COLUMN cache_expires_at TEXT;

CREATE INDEX IF NOT EXISTS idx_fragments_local_flag
  ON fragments(text_stored_locally, work_id);

CREATE INDEX IF NOT EXISTS idx_fragments_remote_sha
  ON fragments(remote_content_sha256);

ALTER TABLE citation_relations ADD COLUMN target_fragment_id TEXT REFERENCES fragments(fragment_id) ON DELETE SET NULL;
ALTER TABLE citation_relations ADD COLUMN target_anchor TEXT;

CREATE INDEX IF NOT EXISTS idx_citations_target_fragment
  ON citation_relations(target_fragment_id);

-- ---------------------------------------------------------------------------
-- 2. Explicit Stable DocID Map + SQLite 3.51 Contentless-Delete 3-Track FTS5
-- ---------------------------------------------------------------------------
-- Explicit INTEGER PRIMARY KEY prevents SQLite VACUUM implicit-rowid drift.
CREATE TABLE IF NOT EXISTS fts_docmap (
  docid INTEGER PRIMARY KEY,
  fragment_id TEXT NOT NULL UNIQUE REFERENCES fragments(fragment_id) ON DELETE CASCADE
);

DROP TABLE IF EXISTS fts_cjk_bigram;
CREATE VIRTUAL TABLE fts_cjk_bigram USING fts5(
  title_bigrams,
  anchor_bigrams,
  body_bigrams,
  content='',
  contentless_delete=1,
  tokenize='unicode61'
);

DROP TABLE IF EXISTS fts_latin_porter;
CREATE VIRTUAL TABLE fts_latin_porter USING fts5(
  title_text,
  anchor_text,
  body_text,
  content='',
  contentless_delete=1,
  tokenize='porter unicode61'
);

CREATE VIRTUAL TABLE IF NOT EXISTS fts_latin_exact USING fts5(
  title_exact,
  anchor_exact,
  body_exact,
  content='',
  contentless_delete=1,
  tokenize='unicode61'
);

-- Keep all 3 contentless FTS5 tables automatically synchronized when docmap/fragment rows are deleted
CREATE TRIGGER IF NOT EXISTS trg_fts_docmap_after_delete
AFTER DELETE ON fts_docmap
BEGIN
  DELETE FROM fts_cjk_bigram WHERE rowid = OLD.docid;
  DELETE FROM fts_latin_porter WHERE rowid = OLD.docid;
  DELETE FROM fts_latin_exact WHERE rowid = OLD.docid;
END;

-- ---------------------------------------------------------------------------
-- 3. Online/Offline Corpus Version State & Pack Membership Tables
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS corpus_sync_state (
  state_id TEXT PRIMARY KEY DEFAULT 'default' CHECK (state_id = 'default'),
  storage_mode TEXT NOT NULL DEFAULT 'online_lightweight'
    CHECK (storage_mode IN ('online_lightweight', 'offline_downloaded', 'hybrid_cache')),
  corpus_base_url TEXT,
  origin_id TEXT,
  manifest_schema_version TEXT,
  corpus_release TEXT,
  corpus_epoch INTEGER NOT NULL DEFAULT 0 CHECK (corpus_epoch >= 0),
  high_water_epoch INTEGER NOT NULL DEFAULT 0 CHECK (high_water_epoch >= 0),
  manifest_sha256 TEXT,
  index_sha256 TEXT,
  signature_verified INTEGER NOT NULL DEFAULT 0 CHECK (signature_verified IN (0, 1)),
  last_synced_at TEXT,
  last_remote_check_at TEXT,
  latest_known_remote_release TEXT,
  latest_known_remote_epoch INTEGER CHECK (latest_known_remote_epoch IS NULL OR latest_known_remote_epoch >= 0),
  generation INTEGER NOT NULL DEFAULT 0 CHECK (generation >= 0)
);

CREATE TABLE IF NOT EXISTS offline_pack_installs (
  pack_id TEXT PRIMARY KEY,
  jurisdiction_id TEXT NOT NULL,
  source_ids_json TEXT NOT NULL DEFAULT '[]',
  corpus_release TEXT NOT NULL,
  corpus_epoch INTEGER NOT NULL CHECK (corpus_epoch > 0),
  pack_sha256 TEXT NOT NULL,
  byte_length INTEGER NOT NULL CHECK (byte_length >= 0),
  works_count INTEGER NOT NULL CHECK (works_count >= 0),
  fragments_count INTEGER NOT NULL CHECK (fragments_count >= 0),
  work_version_digests_json TEXT NOT NULL DEFAULT '{}',
  downloaded_at TEXT NOT NULL,
  stale_after_days INTEGER NOT NULL DEFAULT 30 CHECK (stale_after_days > 0),
  needs_refresh INTEGER NOT NULL DEFAULT 0 CHECK (needs_refresh IN (0, 1))
);

CREATE INDEX IF NOT EXISTS idx_offline_pack_installs_jurisdiction
  ON offline_pack_installs(jurisdiction_id);

-- Reference-counted pack membership: pruning one pack never strips text owned by another installed pack
CREATE TABLE IF NOT EXISTS offline_pack_fragments (
  pack_id TEXT NOT NULL REFERENCES offline_pack_installs(pack_id) ON DELETE CASCADE,
  fragment_id TEXT NOT NULL REFERENCES fragments(fragment_id) ON DELETE CASCADE,
  content_sha256 TEXT NOT NULL,
  PRIMARY KEY (pack_id, fragment_id)
);

CREATE INDEX IF NOT EXISTS idx_offline_pack_fragments_fragment
  ON offline_pack_fragments(fragment_id);

-- ---------------------------------------------------------------------------
-- 4. Fast Statutory Alias & Citation Resolution Table
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS legal_aliases (
  alias_norm TEXT NOT NULL,
  jurisdiction_id TEXT NOT NULL,
  work_id TEXT NOT NULL REFERENCES legal_works(work_id) ON DELETE CASCADE,
  alias_kind TEXT NOT NULL,
  PRIMARY KEY (alias_norm, jurisdiction_id, work_id)
);

CREATE INDEX IF NOT EXISTS idx_legal_aliases_norm
  ON legal_aliases(alias_norm, jurisdiction_id);

CREATE INDEX IF NOT EXISTS idx_legal_aliases_work
  ON legal_aliases(work_id);

-- ---------------------------------------------------------------------------
-- 5. Layer-3 Drift-Linked Legal Wiki (Composite PK: workspace_scope, slug)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS legal_wiki_pages (
  workspace_scope TEXT NOT NULL DEFAULT 'public',
  slug TEXT NOT NULL,
  title TEXT NOT NULL,
  page_kind TEXT NOT NULL DEFAULT 'topic_memo'
    CHECK (page_kind IN ('topic_memo', 'case_note', 'jurisdiction_guide', 'practice_playbook', 'matter_memo')),
  jurisdictions_json TEXT NOT NULL DEFAULT '[]',
  topic_tags_json TEXT NOT NULL DEFAULT '[]',
  watched_jurisdictions_json TEXT NOT NULL DEFAULT '[]',
  watched_topics_json TEXT NOT NULL DEFAULT '[]',
  valid_as_of_date TEXT,
  markdown_body TEXT NOT NULL,
  text_authority TEXT NOT NULL DEFAULT 'generated_explanation'
    CHECK (text_authority = 'generated_explanation'),
  status TEXT NOT NULL DEFAULT 'fresh'
    CHECK (status IN ('fresh', 'stale_needs_reverification')),
  staleness_reason TEXT,
  verified_epoch INTEGER NOT NULL DEFAULT 0 CHECK (verified_epoch >= 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  verified_at TEXT,
  PRIMARY KEY (workspace_scope, slug)
);

CREATE INDEX IF NOT EXISTS idx_wiki_pages_scope_status
  ON legal_wiki_pages(workspace_scope, status);

CREATE TABLE IF NOT EXISTS legal_wiki_citations (
  workspace_scope TEXT NOT NULL DEFAULT 'public',
  page_slug TEXT NOT NULL,
  claim_id TEXT NOT NULL,
  claim_type TEXT NOT NULL DEFAULT 'doctrinal_summary'
    CHECK (claim_type IN ('statutory_quote', 'doctrinal_summary', 'procedural_step', 'limitation_deadline', 'conflict_note')),
  work_id TEXT NOT NULL,
  version_id TEXT NOT NULL,
  fragment_id TEXT NOT NULL,
  anchored_snapshot_hash TEXT NOT NULL,
  anchored_content_sha256 TEXT,
  anchored_version_status TEXT NOT NULL,
  note TEXT,
  PRIMARY KEY (workspace_scope, page_slug, claim_id, fragment_id),
  FOREIGN KEY (workspace_scope, page_slug)
    REFERENCES legal_wiki_pages(workspace_scope, slug)
    ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_wiki_citations_work_frag
  ON legal_wiki_citations(work_id, fragment_id);

CREATE INDEX IF NOT EXISTS idx_wiki_citations_hash
  ON legal_wiki_citations(anchored_snapshot_hash);
