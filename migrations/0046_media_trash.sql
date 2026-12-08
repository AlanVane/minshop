-- Soft-delete for the media library. Trashed rows stay in D1 (and their object
-- stays in R2) so product/page/logo references keep rendering; they are hidden
-- from the picker and can be restored. Permanent object deletion still happens
-- only through /api/admin/media/:id, and only for a trashed, unreferenced row.
ALTER TABLE media ADD COLUMN trashed_at TEXT;

CREATE INDEX idx_media_trashed_created ON media(trashed_at, created_at DESC);
