-- Global Legal MCP — Initial Canonical Schema + Dual-Track FTS5
-- Migration: 001_initial_schema.sql
-- Engine: SQLite 3.51+ via Node 24 built-in node:sqlite (DatabaseSync)

CREATE TABLE IF NOT EXISTS _schema_migrations (
  version TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TEXT NOT NULL,
  checksum TEXT NOT NULL
);

-- ---------------------------------------------------------------------------
-- Entity 6a: Jurisdictions (hierarchical, non-ISO-forced)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS jurisdictions (
  jurisdiction_id TEXT PRIMARY KEY,
  canonical_name TEXT NOT NULL,
  scope_kind TEXT NOT NULL,
  parent_jurisdiction_id TEXT REFERENCES jurisdictions(jurisdiction_id),
  territorial_reach TEXT NOT NULL,
  historical_names_json TEXT NOT NULL DEFAULT '[]',
  aliases_json TEXT NOT NULL DEFAULT '[]',
  iso_code_optional TEXT
);

-- ---------------------------------------------------------------------------
-- Entity 6b: Sources (independent capability dimensions)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS sources (
  source_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  region TEXT NOT NULL,
  jurisdiction_id TEXT NOT NULL,
  jurisdiction_label TEXT NOT NULL,
  jurisdiction_scope TEXT NOT NULL,
  publisher_kind TEXT NOT NULL,
  publisher_name TEXT NOT NULL,
  corpus_focus TEXT NOT NULL,
  source_url TEXT NOT NULL,
  documentation_url TEXT NOT NULL,
  priority TEXT NOT NULL,
  seed_source INTEGER NOT NULL,
  lifecycle_status TEXT NOT NULL,
  operational_ingestion_gate TEXT NOT NULL,
  probe_date TEXT,
  probe_evidence_ref TEXT,
  fixture_refs_json TEXT NOT NULL DEFAULT '[]',
  capabilities_json TEXT NOT NULL
);

-- ---------------------------------------------------------------------------
-- Entity 5: Acquisition Snapshots (SHA-256 provenance receipts)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS acquisition_snapshots (
  snapshot_id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL REFERENCES sources(source_id),
  source_url TEXT NOT NULL,
  final_url TEXT NOT NULL,
  retrieved_at TEXT NOT NULL,
  http_status INTEGER,
  content_type TEXT NOT NULL,
  byte_length INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  storage_ref TEXT NOT NULL,
  fixture_backed INTEGER NOT NULL DEFAULT 0,
  rights_note TEXT NOT NULL,
  license_url TEXT
);

CREATE INDEX IF NOT EXISTS idx_snapshots_source_sha
  ON acquisition_snapshots(source_id, sha256);

-- ---------------------------------------------------------------------------
-- Entity 1: Legal Works (workspace_scope isolated)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS legal_works (
  work_id TEXT PRIMARY KEY,
  jurisdiction_id TEXT NOT NULL REFERENCES jurisdictions(jurisdiction_id),
  issuing_body TEXT NOT NULL,
  document_kind TEXT NOT NULL,
  authority_level TEXT NOT NULL,
  authority_evidence TEXT NOT NULL,
  publisher_identifiers_json TEXT NOT NULL DEFAULT '{}',
  canonical_title TEXT NOT NULL,
  original_language TEXT NOT NULL,
  workspace_scope TEXT NOT NULL DEFAULT 'public',
  source_id TEXT NOT NULL REFERENCES sources(source_id),
  official_url TEXT
);

CREATE INDEX IF NOT EXISTS idx_works_scope_jurisdiction_kind
  ON legal_works(workspace_scope, jurisdiction_id, document_kind, source_id);

-- ---------------------------------------------------------------------------
-- Entity 2: Legal Versions (distinct temporal fields & history_mode)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS legal_versions (
  version_id TEXT PRIMARY KEY,
  work_id TEXT NOT NULL REFERENCES legal_works(work_id) ON DELETE CASCADE,
  version_label TEXT,
  publisher_version_id TEXT,
  enacted_date TEXT,
  published_date TEXT,
  effective_from TEXT,
  effective_to TEXT,
  decision_date TEXT,
  observed_at TEXT NOT NULL,
  temporal_granularity TEXT NOT NULL,
  temporal_uncertainty TEXT,
  status TEXT NOT NULL,
  status_source TEXT NOT NULL,
  history_mode TEXT NOT NULL,
  is_latest_in_history INTEGER NOT NULL DEFAULT 0,
  supported_history_range_json TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_versions_work_dates
  ON legal_versions(work_id, effective_from, effective_to, status);

-- ---------------------------------------------------------------------------
-- Entity 3: Language Renditions
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS language_renditions (
  rendition_id TEXT PRIMARY KEY,
  version_id TEXT NOT NULL REFERENCES legal_versions(version_id) ON DELETE CASCADE,
  language TEXT NOT NULL,
  rendition_kind TEXT NOT NULL,
  source_rendition_id TEXT REFERENCES language_renditions(rendition_id),
  official_url TEXT,
  content_type TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_renditions_version_lang
  ON language_renditions(version_id, language);

-- ---------------------------------------------------------------------------
-- Entity 4: Fragments (provision/passage-level anchored units)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS fragments (
  fragment_id TEXT PRIMARY KEY,
  rendition_id TEXT NOT NULL REFERENCES language_renditions(rendition_id) ON DELETE CASCADE,
  version_id TEXT NOT NULL REFERENCES legal_versions(version_id) ON DELETE CASCADE,
  work_id TEXT NOT NULL REFERENCES legal_works(work_id) ON DELETE CASCADE,
  anchor TEXT NOT NULL,
  parent_headings_json TEXT NOT NULL DEFAULT '[]',
  sequence_index INTEGER NOT NULL,
  original_text TEXT NOT NULL,
  normalized_text TEXT NOT NULL,
  normalization_version TEXT NOT NULL,
  extraction_method TEXT NOT NULL,
  is_ocr INTEGER NOT NULL DEFAULT 0,
  uncertainty_spans_json TEXT NOT NULL DEFAULT '[]',
  official_url TEXT,
  snapshot_hash TEXT NOT NULL,
  text_authority TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_fragments_work_version
  ON fragments(work_id, version_id, sequence_index);

CREATE INDEX IF NOT EXISTS idx_fragments_rendition
  ON fragments(rendition_id, sequence_index);

-- ---------------------------------------------------------------------------
-- Extended Domain Tables: Citations, Treaties, Scholarship Access
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS citation_relations (
  relation_id TEXT PRIMARY KEY,
  source_work_id TEXT NOT NULL REFERENCES legal_works(work_id) ON DELETE CASCADE,
  source_fragment_id TEXT REFERENCES fragments(fragment_id) ON DELETE SET NULL,
  target_work_id TEXT REFERENCES legal_works(work_id) ON DELETE SET NULL,
  target_citation_raw TEXT NOT NULL,
  relation_type TEXT NOT NULL,
  relation_provenance TEXT NOT NULL,
  effective_date TEXT,
  confidence TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_citations_source
  ON citation_relations(source_work_id, relation_type);

CREATE INDEX IF NOT EXISTS idx_citations_target
  ON citation_relations(target_work_id, relation_type);

CREATE TABLE IF NOT EXISTS treaty_records (
  treaty_id TEXT PRIMARY KEY,
  work_id TEXT NOT NULL UNIQUE REFERENCES legal_works(work_id) ON DELETE CASCADE,
  depositary TEXT NOT NULL,
  mtdsg_no TEXT,
  registration_number TEXT,
  adoption_place_and_date TEXT,
  entry_into_force_date TEXT,
  entry_into_force_rule TEXT,
  signatories_count INTEGER,
  parties_count INTEGER,
  reservations_and_declarations_summary TEXT,
  official_url TEXT,
  snapshot_hash TEXT NOT NULL,
  retrieved_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS treaty_participants (
  treaty_id TEXT NOT NULL REFERENCES treaty_records(treaty_id) ON DELETE CASCADE,
  participant_name TEXT NOT NULL,
  signature_date TEXT,
  ratification_date TEXT,
  accession_date TEXT,
  succession_date TEXT,
  action_type_raw TEXT,
  entry_into_force_for_participant TEXT,
  has_reservations_or_declarations INTEGER NOT NULL DEFAULT 0,
  reservations_or_declarations_excerpt TEXT,
  PRIMARY KEY (treaty_id, participant_name)
);

CREATE TABLE IF NOT EXISTS scholarship_access_info (
  work_id TEXT PRIMARY KEY REFERENCES legal_works(work_id) ON DELETE CASCADE,
  doi TEXT,
  openalex_id TEXT,
  publisher TEXT,
  container_title TEXT,
  authors_json TEXT NOT NULL DEFAULT '[]',
  publication_date TEXT,
  metadata_available INTEGER NOT NULL DEFAULT 1,
  metadata_license TEXT NOT NULL,
  full_text_access_status TEXT NOT NULL,
  full_text_url TEXT,
  full_text_license_url TEXT,
  oa_status_raw TEXT,
  cited_by_count INTEGER,
  access_notes TEXT NOT NULL
);

-- ---------------------------------------------------------------------------
-- Dual-Track FTS5 Full-Text Search Tables
-- ---------------------------------------------------------------------------

-- Track 1: Application-layer CJK overlapping-bigram shadow tokens + identifiers
CREATE VIRTUAL TABLE IF NOT EXISTS fts_cjk_bigram USING fts5(
  fragment_id UNINDEXED,
  work_id UNINDEXED,
  version_id UNINDEXED,
  workspace_scope UNINDEXED,
  title_bigrams,
  anchor_bigrams,
  body_bigrams,
  tokenize = 'unicode61'
);

-- Track 2: Porter-stemmed Latin/European full text & exact citation tokens
CREATE VIRTUAL TABLE IF NOT EXISTS fts_latin_porter USING fts5(
  fragment_id UNINDEXED,
  work_id UNINDEXED,
  version_id UNINDEXED,
  workspace_scope UNINDEXED,
  title_text,
  anchor_text,
  body_text,
  tokenize = 'porter unicode61'
);
