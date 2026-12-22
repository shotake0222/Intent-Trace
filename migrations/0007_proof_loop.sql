-- 「記録」を「信頼できる報告」まで自動でつなぐ: 予定と抜け検知 / 是正対応 / 記録の封印 / 報告書の発行・共有 / 要確認の検知 / プッシュ通知

-- ===== 予定（いつまでに・どの巡回/点検を） =====
CREATE TABLE schedules (
  id           TEXT PRIMARY KEY,
  org_id       TEXT NOT NULL REFERENCES organizations(id),
  site_id      TEXT NOT NULL REFERENCES sites(id),
  kind         TEXT NOT NULL CHECK (kind IN ('patrol','inspection')),
  route_id     TEXT REFERENCES patrol_routes(id),
  equipment_id TEXT REFERENCES equipment(id),
  name         TEXT NOT NULL,
  freq         TEXT NOT NULL CHECK (freq IN ('weekly','monthly')),
  weekdays     INTEGER NOT NULL DEFAULT 127,   -- ビット: 日=1, 月=2 … 土=64
  month_day    INTEGER,                        -- 1〜31（その月に無い日は末日）
  start_min    INTEGER NOT NULL,               -- 0:00(JST) からの分
  window_min   INTEGER NOT NULL,               -- 開始から期限までの分
  active       INTEGER NOT NULL DEFAULT 1,
  created_by   TEXT,
  created_at   INTEGER NOT NULL
);
CREATE INDEX idx_schedules_org ON schedules(org_id, active);

-- 予定1回分。期限までに実績がなければ missed（圏外の記録があとから届いたら done に直る）
CREATE TABLE schedule_slots (
  id           TEXT PRIMARY KEY,
  schedule_id  TEXT NOT NULL REFERENCES schedules(id),
  org_id       TEXT NOT NULL,
  site_id      TEXT NOT NULL,
  due_from     INTEGER NOT NULL,
  due_to       INTEGER NOT NULL,
  status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','done','missed','excused')),
  done_at      INTEGER,
  done_by      TEXT,
  done_ref     TEXT,
  alerted_at   INTEGER,
  reminded_at  INTEGER,
  note         TEXT,
  UNIQUE (schedule_id, due_from)
);
CREATE INDEX idx_slots_open ON schedule_slots(status, due_to);
CREATE INDEX idx_slots_site ON schedule_slots(site_id, due_from);

-- ===== 是正対応 =====
CREATE TABLE actions (
  id           TEXT PRIMARY KEY,
  org_id       TEXT NOT NULL REFERENCES organizations(id),
  site_id      TEXT NOT NULL REFERENCES sites(id),
  source       TEXT NOT NULL CHECK (source IN ('inspection','incident','manual')),
  source_id    TEXT,
  equipment_id TEXT REFERENCES equipment(id),
  title        TEXT NOT NULL,
  detail       TEXT,
  priority     TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('normal','high')),
  assignee_id  TEXT REFERENCES users(id),
  due_at       INTEGER,
  status       TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','done','closed')),  -- 未対応 / 完了報告済 / 確認済
  before_photos_json TEXT,
  done_note    TEXT,
  done_photos_json TEXT,
  done_by      TEXT,
  done_at      INTEGER,
  done_on_site INTEGER,                        -- 完了報告の30分以内に対象設備のタグへ触れていれば 1
  closed_by    TEXT,
  closed_at    INTEGER,
  overdue_alerted_at INTEGER,
  created_by   TEXT,
  created_at   INTEGER NOT NULL
);
CREATE UNIQUE INDEX idx_actions_source ON actions(source, source_id) WHERE source_id IS NOT NULL;
CREATE INDEX idx_actions_org ON actions(org_id, status, due_at);
CREATE INDEX idx_actions_site ON actions(site_id, created_at);

-- 是正対応の経過（追記のみ。封印の対象）
CREATE TABLE action_events (
  id         TEXT PRIMARY KEY,
  action_id  TEXT NOT NULL REFERENCES actions(id),
  org_id     TEXT NOT NULL,
  site_id    TEXT NOT NULL,
  type       TEXT NOT NULL,                    -- created | assigned | done | closed | reopened
  user_id    TEXT,
  note       TEXT,
  photo_keys_json TEXT,
  at         INTEGER NOT NULL
);
CREATE INDEX idx_action_events ON action_events(action_id, at);

-- ===== 記録の封印（会社ごとのハッシュ連鎖） =====
CREATE TABLE ledger (
  org_id      TEXT NOT NULL,
  seq         INTEGER NOT NULL,
  site_id     TEXT NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('tap','inspection','incident','action')),
  ref_id      TEXT NOT NULL,
  at          INTEGER NOT NULL,                -- 記録の発生時刻
  record_hash TEXT NOT NULL,                   -- 記録本体のハッシュ
  hash        TEXT NOT NULL,                   -- 直前の hash と record_hash を合わせたハッシュ
  sealed_at   INTEGER NOT NULL,
  PRIMARY KEY (org_id, seq)
);
CREATE UNIQUE INDEX idx_ledger_ref ON ledger(kind, ref_id);
CREATE INDEX idx_ledger_site ON ledger(site_id, at);
-- どこまで封印したか（各テーブルの rowid）
CREATE TABLE ledger_marks (kind TEXT PRIMARY KEY, last_rowid INTEGER NOT NULL DEFAULT 0);
INSERT INTO ledger_marks (kind) VALUES ('tap'), ('inspection'), ('incident'), ('action');

-- ===== 発行した報告書（発行時点の内容を固定） =====
CREATE TABLE report_issues (
  id           TEXT PRIMARY KEY,               -- 推測できない公開ID（報告書のQR）
  org_id       TEXT NOT NULL REFERENCES organizations(id),
  site_id      TEXT NOT NULL REFERENCES sites(id),
  month        TEXT NOT NULL,
  number       INTEGER NOT NULL,               -- 同じ月の第何版か
  r2_key       TEXT NOT NULL,
  doc_hash     TEXT NOT NULL,                  -- 報告書そのもののハッシュ
  records_hash TEXT NOT NULL,                  -- 対象記録すべてのハッシュ
  records      INTEGER NOT NULL,
  head_seq     INTEGER NOT NULL,
  head_hash    TEXT,
  summary_json TEXT NOT NULL,
  auto         INTEGER NOT NULL DEFAULT 0,
  issued_by    TEXT,
  issued_at    INTEGER NOT NULL,
  revoked_at   INTEGER,
  UNIQUE (site_id, month, number)
);
CREATE INDEX idx_issues_org ON report_issues(org_id, issued_at);

-- 月次報告書の自動送付先
CREATE TABLE report_recipients (
  id         TEXT PRIMARY KEY,
  org_id     TEXT NOT NULL REFERENCES organizations(id),
  site_id    TEXT NOT NULL REFERENCES sites(id),
  name       TEXT,
  email      TEXT NOT NULL,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (site_id, email)
);

-- ===== オーナー・元請け向けの閲覧専用リンク =====
CREATE TABLE shares (
  id           TEXT PRIMARY KEY,
  org_id       TEXT NOT NULL REFERENCES organizations(id),
  site_id      TEXT NOT NULL REFERENCES sites(id),
  label        TEXT NOT NULL,                  -- 渡した相手
  token_hash   TEXT NOT NULL UNIQUE,
  token_sealed TEXT NOT NULL,
  show_names   INTEGER NOT NULL DEFAULT 0,
  show_photos  INTEGER NOT NULL DEFAULT 1,
  expires_at   INTEGER,
  revoked_at   INTEGER,
  views        INTEGER NOT NULL DEFAULT 0,
  last_viewed_at INTEGER,
  created_by   TEXT,
  created_at   INTEGER NOT NULL
);
CREATE INDEX idx_shares_org ON shares(org_id, created_at);

-- ===== 確認をおすすめする記録 =====
CREATE TABLE record_flags (
  id          TEXT PRIMARY KEY,
  org_id      TEXT NOT NULL,
  site_id     TEXT NOT NULL,
  user_id     TEXT NOT NULL,
  rule        TEXT NOT NULL,                   -- burst | fast_inspection | fast_patrol
  ref_kind    TEXT NOT NULL,
  ref_id      TEXT NOT NULL,
  message     TEXT NOT NULL,
  at          INTEGER NOT NULL,
  created_at  INTEGER NOT NULL,
  reviewed_by TEXT,
  reviewed_at INTEGER,
  review_note TEXT,
  UNIQUE (rule, ref_id)
);
CREATE INDEX idx_flags_org ON record_flags(org_id, reviewed_at, at);

-- ===== スマホ・PCへのプッシュ通知 =====
CREATE TABLE push_subscriptions (
  id          TEXT PRIMARY KEY,
  org_id      TEXT NOT NULL,
  user_id     TEXT NOT NULL REFERENCES users(id),
  endpoint    TEXT NOT NULL UNIQUE,
  p256dh      TEXT NOT NULL,
  auth        TEXT NOT NULL,
  label       TEXT,
  last_ok_at  INTEGER,
  last_error  TEXT,
  created_at  INTEGER NOT NULL
);
CREATE INDEX idx_push_user ON push_subscriptions(user_id);
CREATE INDEX idx_push_org ON push_subscriptions(org_id);

-- 自動送付はプロ以上
UPDATE plans SET features_json = '["reports","analytics","sun","auto_report"]' WHERE code = 'pro';
UPDATE plans SET features_json = '["reports","devices","analytics","sun","auto_report"]' WHERE code = 'enterprise';
CREATE INDEX idx_patrol_runs_route ON patrol_runs(route_id, started_at);
