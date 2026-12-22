// 「確認をおすすめする記録」の検知。不正の断定ではなく、管理者が事情を確認するための目印。
import { newId, now } from "./app";

export async function addFlag(env: Env, f: { orgId: string; siteId: string; userId: string; rule: string; refKind: string; refId: string; message: string; at: number }) {
  await env.DB.prepare("INSERT OR IGNORE INTO record_flags (id, org_id, site_id, user_id, rule, ref_kind, ref_id, message, at, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)")
    .bind(newId(), f.orgId, f.siteId, f.userId, f.rule, f.refKind, f.refId, f.message, f.at, now())
    .run();
}

const BURST_MS = 6_000;

/** 別々の場所のタグを、移動できないほど短い間隔で読んでいないか（手元に集めたQRの連続読取など） */
export async function checkBurst(env: Env, t: { id: string; orgId: string; siteId: string; userId: string; tagId: string; tagLabel: string; occurredAt: number }) {
  const prev = await env.DB.prepare(
    `SELECT te.occurred_at, g.label FROM tap_events te JOIN tags g ON g.id = te.tag_id
      WHERE te.user_id = ? AND te.occurred_at BETWEEN ? AND ? AND te.id <> ? AND te.tag_id <> ? ORDER BY ABS(te.occurred_at - ?) LIMIT 1`
  )
    .bind(t.userId, t.occurredAt - BURST_MS, t.occurredAt + BURST_MS, t.id, t.tagId, t.occurredAt)
    .first<{ occurred_at: number; label: string }>();
  if (!prev) return;
  const sec = Math.max(1, Math.round(Math.abs(t.occurredAt - prev.occurred_at) / 1000));
  await addFlag(env, { ...t, rule: "burst", refKind: "tap", refId: t.id, at: t.occurredAt, message: `「${prev.label}」と「${t.tagLabel}」が約${sec}秒の間隔で記録されています` });
}

/** いつもの巡回より極端に短くないか（同じルートの直近10回の平均と比較、5回以上たまってから） */
export async function checkPatrolSpeed(env: Env, p: { runId: string; orgId: string; siteId: string; userId: string }) {
  const cur = await env.DB.prepare(
    `SELECT r.route_id, pr.name, MAX(v.visited_at) - MIN(v.visited_at) AS dur, MAX(v.visited_at) AS at, COUNT(*) AS n
       FROM patrol_runs r JOIN patrol_routes pr ON pr.id = r.route_id JOIN patrol_run_visits v ON v.run_id = r.id WHERE r.id = ? GROUP BY r.id`
  )
    .bind(p.runId)
    .first<{ route_id: string; name: string; dur: number; at: number; n: number }>();
  if (!cur || cur.n < 3) return;
  const avg = await env.DB.prepare(
    `SELECT AVG(d) AS a, COUNT(*) AS n FROM (SELECT MAX(v.visited_at) - MIN(v.visited_at) AS d FROM patrol_runs r JOIN patrol_run_visits v ON v.run_id = r.id
      WHERE r.route_id = ? AND r.status = 'completed' AND r.id <> ? GROUP BY r.id ORDER BY MAX(v.visited_at) DESC LIMIT 10)`
  )
    .bind(cur.route_id, p.runId)
    .first<{ a: number | null; n: number }>();
  if (!avg?.a || avg.n < 5 || cur.dur >= avg.a * 0.4) return;
  const m = (ms: number) => (ms < 90_000 ? `${Math.round(ms / 1000)}秒` : `${Math.round(ms / 60_000)}分`);
  await addFlag(env, { ...p, rule: "fast_patrol", refKind: "patrol", refId: p.runId, at: cur.at, message: `巡回「${cur.name}」が${m(cur.dur)}で完了しています（ふだんは約${m(avg.a)}）` });
}

/** 点検項目の数に対して、記入時間が短すぎないか */
export async function checkInspectionSpeed(env: Env, i: { id: string; orgId: string; siteId: string; userId: string; equipment: string; items: number; startedAt: number | null; completedAt: number; allOk: boolean }) {
  if (!i.startedAt || i.items < 3 || !i.allOk) return;
  const ms = i.completedAt - i.startedAt;
  if (ms < 0 || ms >= i.items * 1500) return;
  await addFlag(env, { ...i, rule: "fast_inspection", refKind: "inspection", refId: i.id, at: i.completedAt, message: `「${i.equipment}」の点検（${i.items}項目）が約${Math.max(1, Math.round(ms / 1000))}秒で完了しています` });
}
