CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public;

CREATE TABLE IF NOT EXISTS items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  instagram_shortcode TEXT UNIQUE,
  canonical_url TEXT NOT NULL,
  media_type TEXT NOT NULL,
  creator_handle TEXT,
  caption_text TEXT,
  visible_text TEXT,
  hashtags JSONB DEFAULT '[]'::jsonb,
  local_media_path TEXT,
  local_thumb_path TEXT,
  media_download_status TEXT DEFAULT 'pending',
  summary_text TEXT,
  summary_json JSONB DEFAULT '{}'::jsonb,
  summary_embedding VECTOR(1536),
  summary_status TEXT NOT NULL DEFAULT 'pending',
  summary_attempts INT NOT NULL DEFAULT 0,
  summary_error TEXT,
  summary_error_code TEXT,
  summary_last_attempted_at TIMESTAMPTZ,
  summary_completed_at TIMESTAMPTZ,
  summary_strategy TEXT,
  summary_input_metadata JSONB DEFAULT '{}'::jsonb,
  classification_status TEXT DEFAULT 'pending',
  approved_category_id UUID NULL,
  metadata JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE items ADD COLUMN IF NOT EXISTS summary_status TEXT NOT NULL DEFAULT 'pending';
ALTER TABLE items ADD COLUMN IF NOT EXISTS summary_attempts INT NOT NULL DEFAULT 0;
ALTER TABLE items ADD COLUMN IF NOT EXISTS summary_error TEXT;
ALTER TABLE items ADD COLUMN IF NOT EXISTS summary_error_code TEXT;
ALTER TABLE items ADD COLUMN IF NOT EXISTS summary_last_attempted_at TIMESTAMPTZ;
ALTER TABLE items ADD COLUMN IF NOT EXISTS summary_completed_at TIMESTAMPTZ;
ALTER TABLE items ADD COLUMN IF NOT EXISTS summary_strategy TEXT;
ALTER TABLE items ADD COLUMN IF NOT EXISTS summary_input_metadata JSONB DEFAULT '{}'::jsonb;

CREATE TABLE IF NOT EXISTS media_documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id UUID NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  content TEXT,
  embedding VECTOR(1536),
  source_type TEXT NOT NULL,
  source_file TEXT,
  chunk_index INT,
  modality_role TEXT,
  metadata JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  description TEXT,
  status TEXT NOT NULL DEFAULT 'proposed',
  summary_embedding VECTOR(1536),
  metadata JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE items
  ADD CONSTRAINT fk_items_approved_category
  FOREIGN KEY (approved_category_id)
  REFERENCES categories(id)
  ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS item_category_candidates (
  item_id UUID NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  category_id UUID NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  score FLOAT,
  rationale JSONB DEFAULT '{}'::jsonb,
  PRIMARY KEY (item_id, category_id)
);

CREATE INDEX IF NOT EXISTS idx_media_documents_embedding
  ON media_documents USING hnsw (embedding vector_cosine_ops);

CREATE INDEX IF NOT EXISTS idx_items_summary_embedding
  ON items USING hnsw (summary_embedding vector_cosine_ops);

CREATE INDEX IF NOT EXISTS idx_categories_summary_embedding
  ON categories USING hnsw (summary_embedding vector_cosine_ops);

CREATE OR REPLACE FUNCTION match_media_documents(
  query_embedding VECTOR(1536),
  match_count INT DEFAULT 5,
  filter_source_type TEXT DEFAULT NULL
) RETURNS TABLE(
  id UUID,
  item_id UUID,
  content TEXT,
  source_type TEXT,
  source_file TEXT,
  chunk_index INT,
  modality_role TEXT,
  metadata JSONB,
  similarity FLOAT
) AS $$
BEGIN
  RETURN QUERY
  SELECT
    d.id,
    d.item_id,
    d.content,
    d.source_type,
    d.source_file,
    d.chunk_index,
    d.modality_role,
    d.metadata,
    1 - (d.embedding <=> query_embedding) AS similarity
  FROM media_documents d
  WHERE d.embedding IS NOT NULL
    AND (filter_source_type IS NULL OR d.source_type = filter_source_type)
  ORDER BY d.embedding <=> query_embedding
  LIMIT match_count;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION match_items_by_summary(
  query_embedding VECTOR(1536),
  match_count INT DEFAULT 20
) RETURNS TABLE(
  id UUID,
  instagram_shortcode TEXT,
  canonical_url TEXT,
  media_type TEXT,
  creator_handle TEXT,
  summary_text TEXT,
  summary_json JSONB,
  metadata JSONB,
  similarity FLOAT
) AS $$
BEGIN
  RETURN QUERY
  SELECT
    i.id,
    i.instagram_shortcode,
    i.canonical_url,
    i.media_type,
    i.creator_handle,
    i.summary_text,
    i.summary_json,
    i.metadata,
    1 - (i.summary_embedding <=> query_embedding) AS similarity
  FROM items i
  WHERE i.summary_embedding IS NOT NULL
  ORDER BY i.summary_embedding <=> query_embedding
  LIMIT match_count;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION match_categories(
  query_embedding VECTOR(1536),
  match_count INT DEFAULT 10
) RETURNS TABLE(
  id UUID,
  name TEXT,
  description TEXT,
  status TEXT,
  metadata JSONB,
  similarity FLOAT
) AS $$
BEGIN
  RETURN QUERY
  SELECT
    c.id,
    c.name,
    c.description,
    c.status,
    c.metadata,
    1 - (c.summary_embedding <=> query_embedding) AS similarity
  FROM categories c
  WHERE c.summary_embedding IS NOT NULL
  ORDER BY c.summary_embedding <=> query_embedding
  LIMIT match_count;
END;
$$ LANGUAGE plpgsql;
