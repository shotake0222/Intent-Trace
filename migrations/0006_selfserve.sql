-- セルフ登録・モニター割引
ALTER TABLE organizations ADD COLUMN signup_source TEXT;        -- 'self'（LPからのセルフ登録）/ NULL（運営が作成）
ALTER TABLE organizations ADD COLUMN industry TEXT;
ALTER TABLE organizations ADD COLUMN discount_pct INTEGER;       -- 例: 50（請求書に値引き行を入れる）
ALTER TABLE organizations ADD COLUMN discount_until INTEGER;     -- この日時までに作成する請求書に適用（NULL=無期限）
ALTER TABLE organizations ADD COLUMN discount_note TEXT;         -- 請求書に表示する名称（例: モニター割引）
INSERT OR IGNORE INTO platform_settings (key, value) VALUES ('self_signup', 'on');

-- フリートライアルのプランを廃止（申し込み月から有料）。トライアルプランのテナントはスタンダードへ移す
UPDATE organizations SET plan = 'standard' WHERE plan = 'trial';
DELETE FROM plans WHERE code = 'trial';

-- プロの基本タグ数を100枚に
UPDATE plans SET included_tags = 100 WHERE code = 'pro';
