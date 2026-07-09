CREATE TABLE IF NOT EXISTS notes (
  owner_id TEXT NOT NULL,
  vault_path TEXT NOT NULL,
  path TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  modified_at INTEGER NOT NULL,
  PRIMARY KEY (owner_id, vault_path, path)
);

CREATE INDEX IF NOT EXISTS idx_notes_owner_vault_modified ON notes (owner_id, vault_path, modified_at DESC);
