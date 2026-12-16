-- 外部サービスとの連携（マインドドロップ：音声日報）。キーは SHA-256 のハッシュだけを保存する
CREATE TABLE partner_links (
  id           TEXT PRIMARY KEY,
  org_id       TEXT NOT NULL REFERENCES organizations(id),
  partner      TEXT NOT NULL DEFAULT 'minddrop',
  app_url      TEXT NOT NULL,                -- タグ画面の「音声で記録」から開く先
  key_hash     TEXT NOT NULL UNIQUE,
  created_by   TEXT,
  last_used_at INTEGER,
  revoked_at   INTEGER,
  created_at   INTEGER NOT NULL
);
CREATE INDEX idx_partner_links_org ON partner_links(org_id, revoked_at);
