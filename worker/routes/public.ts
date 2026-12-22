// ログイン不要の公開API: 発行済み報告書の照合と、オーナー・元請け向けの閲覧専用ページ。
// どちらも推測できない長さのIDを知っている人だけが開ける。
import { createRouter, fail, now, parseJson, type Ctx } from "../lib/app";
import { sha256Hex } from "../lib/crypto";
import { verifyIssue, type IssueRow } from "../lib/report";
import { scheduleStats } from "../lib/schedule";
import { isMonth, jstMonth, monthRange } from "../lib/time";

const r = createRouter();
r.use("*", async (c, next) => {
  await next();
  c.header("x-robots-tag", "noindex, nofollow");
  c.header("referrer-policy", "no-referrer");
});
const okId = (s: string | undefined): string => (s && /^[A-Za-z0-9_-]{20,64}$/.test(s) ? s : fail(404, "見つかりません"));

// ---------- 報告書の照合 ----------
r.get("/report/:id", async (c) => {
  const v = await verifyIssue(c.env, okId(c.req.param("id")));
  if (!v) fail(404, "この報告書は登録されていません");
  c.header("cache-control", "no-store");
  return c.json(v);
});

r.get("/report/:id/doc", async (c) => {
  const i = await c.env.DB.prepare("SELECT r2_key, revoked_at FROM report_issues WHERE id = ?").bind(okId(c.req.param("id"))).first<Pick<IssueRow, "r2_key" | "revoked_at">>();
  if (!i || i.revoked_at) fail(404, "この報告書は表示できません");
  const obj = await c.env.FILES.get(i.r2_key);
  if (!obj) fail(404, "報告書のファイルが見つかりません");
  return new Response(obj.body, {
    headers: { "content-type": "text/html; charset=utf-8", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'self'", "x-content-type-options": "nosniff", "cache-control": "no-store" }
  });
});

// ---------- 閲覧専用ページ ----------
interface Share {
  id: string;
  org_id: string;
  site_id: string;
  label: string;
  show_names: number;
  show_photos: number;
  org_name: string;
  site_name: string;
}
async function loadShare(c: Ctx): Promise<Share> {
  const s = await c.env.DB.prepare(
    `SELECT s.id, s.org_id, s.site_id, s.label, s.show_names, s.show_photos, s.expires_at, s.revoked_at, o.name AS org_name, o.status AS org_status, g.name AS site_name
       FROM shares s JOIN organizations o ON o.id = s.org_id JOIN sites g ON g.id = s.site_id WHERE s.token_hash = ?`
  )
    .bind(await sha256Hex(okId(c.req.param("token"))))
    .first<Share & { expires_at: number | null; revoked_at: number | null; org_status: string }>();
  if (!s || s.revoked_at || (s.expires_at && s.expires_at < now()) || !["active", "trial"].includes(s.org_status)) fail(404, "このリンクは無効か、期限が切れています。発行元の会社へお問い合わせください");
  return s;
}

r.get("/share/:token", async (c) => {
  const s = await loadShare(c);
  const cur = jstMonth(now());
  const q = c.req.query("month");
  const month = q && isMonth(q) && q <= cur ? q : cur;
  const { from, to } = monthRange(month);
  const db = c.env.DB;
  const all = <T extends Record<string, unknown>>(sql: string) => db.prepare(sql).bind(s.site_id, from, to).all<T>().then((x) => x.results);
  const [stats, counts, slots, inspections, actions, issues] = await Promise.all([
    scheduleStats(c.env, s.site_id, from, to),
    db
      .prepare(
        `SELECT (SELECT COUNT(*) FROM inspections WHERE site_id=?1 AND completed_at BETWEEN ?2 AND ?3) AS inspections,
                (SELECT COUNT(*) FROM inspections WHERE site_id=?1 AND completed_at BETWEEN ?2 AND ?3 AND result<>'ok') AS ng,
                (SELECT COUNT(*) FROM patrol_runs r JOIN patrol_routes p ON p.id=r.route_id WHERE p.site_id=?1 AND r.started_at BETWEEN ?2 AND ?3 AND r.status='completed') AS patrols`
      )
      .bind(s.site_id, from, to)
      .first<{ inspections: number; ng: number; patrols: number }>(),
    all(`SELECT sl.due_from, sl.due_to, sl.status, sl.done_at, sl.note, sc.name FROM schedule_slots sl JOIN schedules sc ON sc.id=sl.schedule_id WHERE sl.site_id=? AND sl.due_from BETWEEN ? AND ? ORDER BY sl.due_from DESC LIMIT 400`),
    all<{ photo_keys_json: string; user_name: string }>(
      `SELECT i.id, i.completed_at, i.result, i.note, i.photo_keys_json, e.name AS equipment, u.name AS user_name FROM inspections i JOIN equipment e ON e.id=i.equipment_id JOIN users u ON u.id=i.user_id WHERE i.site_id=? AND i.completed_at BETWEEN ? AND ? ORDER BY i.completed_at DESC LIMIT 100`
    ),
    all<{ before_photos_json: string; done_photos_json: string; done_by: string }>(
      `SELECT a.id, a.title, a.status, a.priority, a.created_at, a.due_at, a.done_at, a.done_note, a.done_on_site, a.before_photos_json, a.done_photos_json, u.name AS done_by FROM actions a LEFT JOIN users u ON u.id=a.done_by
        WHERE a.site_id=?1 AND a.created_at<=?3 AND (a.created_at>=?2 OR a.status='open' OR a.done_at>=?2) ORDER BY a.status='open' DESC, a.created_at DESC LIMIT 100`
    ),
    db.prepare("SELECT id, month, number, issued_at FROM report_issues WHERE site_id = ? AND revoked_at IS NULL ORDER BY month DESC, number DESC LIMIT 24").bind(s.site_id).all<{ id: string; month: string; number: number; issued_at: number }>()
  ]);
  await db.prepare("UPDATE shares SET views = views + 1, last_viewed_at = ? WHERE id = ?").bind(now(), s.id).run();
  const photos = (j: string) => (s.show_photos ? parseJson<string[]>(j, []) : []);
  const name = (n: string | null) => (s.show_names ? n : null);
  c.header("cache-control", "no-store");
  return c.json({
    orgName: s.org_name,
    siteName: s.site_name,
    label: s.label,
    month,
    currentMonth: cur,
    updatedAt: now(),
    stats,
    counts,
    slots,
    inspections: inspections.map(({ photo_keys_json, user_name, ...i }) => ({ ...i, userName: name(user_name), photos: photos(photo_keys_json) })),
    actions: actions.map(({ before_photos_json, done_photos_json, done_by, ...a }) => ({ ...a, doneBy: name(done_by), beforePhotos: photos(before_photos_json), donePhotos: photos(done_photos_json) })),
    // 同じ月は最新の版だけ見せる
    issues: issues.results.filter((x, i, a) => a.findIndex((y) => y.month === x.month) === i)
  });
});

/** 写真は、この現場の点検・是正対応に付いているものだけ */
r.get("/share/:token/photo/:id", async (c) => {
  const s = await loadShare(c);
  if (!s.show_photos) fail(404, "見つかりません");
  const id = c.req.param("id");
  if (!/^[0-9a-f-]{36}$/.test(id)) fail(404, "見つかりません");
  const d = await c.env.DB.prepare(
    `SELECT d.r2_key, d.content_type FROM documents d WHERE d.id = ?1 AND d.org_id = ?2 AND d.kind = 'photo' AND (
       EXISTS (SELECT 1 FROM inspections i, json_each(i.photo_keys_json) p WHERE i.site_id = ?3 AND p.value = ?1)
       OR EXISTS (SELECT 1 FROM actions a, json_each(COALESCE(a.before_photos_json,'[]')) p WHERE a.site_id = ?3 AND p.value = ?1)
       OR EXISTS (SELECT 1 FROM actions a, json_each(COALESCE(a.done_photos_json,'[]')) p WHERE a.site_id = ?3 AND p.value = ?1))`
  )
    .bind(id, s.org_id, s.site_id)
    .first<{ r2_key: string; content_type: string }>();
  if (!d || !d.content_type.startsWith("image/")) fail(404, "見つかりません");
  const obj = await c.env.FILES.get(d.r2_key);
  if (!obj) fail(404, "見つかりません");
  return new Response(obj.body, { headers: { "content-type": d.content_type, "x-content-type-options": "nosniff", "cache-control": "private, max-age=3600" } });
});

export default r;
