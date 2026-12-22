// 予定の展開と「抜け」の判定
import { newId, now, raiseAlert } from "./app";
import { pushToWorkers } from "./webpush";
import { DAY, jstDayStart, occursOn, type Recurrence } from "./time";

type ScheduleRow = Recurrence & { id: string; org_id: string; site_id: string; created_at: number };

const fmtT = (ms: number) => new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(ms);

/** 今日と明日の予定を枠として作る（何度呼んでも重複しない） */
export async function ensureSlots(env: Env, orgId?: string) {
  const { results } = await env.DB.prepare(
    `SELECT s.id, s.org_id, s.site_id, s.freq, s.weekdays, s.month_day, s.start_min, s.window_min, s.created_at
       FROM schedules s JOIN organizations o ON o.id = s.org_id WHERE s.active = 1 AND o.status IN ('active','trial') AND (?1 IS NULL OR s.org_id = ?1)`
  )
    .bind(orgId ?? null)
    .all<ScheduleRow>();
  const today = jstDayStart(now());
  const rows: unknown[][] = [];
  for (const s of results)
    for (const day of [today, today + DAY]) {
      if (!occursOn(s, day)) continue;
      const from = day + s.start_min * 60_000;
      const to = from + s.window_min * 60_000;
      // 作った時点ですでに終わっている枠は対象にしない（登録直後に「抜け」にしない）
      if (to > s.created_at) rows.push([newId(), s.id, s.org_id, s.site_id, from, to]);
    }
  if (!rows.length) return;
  await env.DB.prepare(
    `INSERT OR IGNORE INTO schedule_slots (id, schedule_id, org_id, site_id, due_from, due_to)
     SELECT json_extract(value,'$[0]'), json_extract(value,'$[1]'), json_extract(value,'$[2]'), json_extract(value,'$[3]'), json_extract(value,'$[4]'), json_extract(value,'$[5]') FROM json_each(?)`
  )
    .bind(JSON.stringify(rows))
    .run();
}

/** 実績の照合。過去8日分は、圏外からあとで届いた記録も拾って「抜け」を取り消す */
export async function settleSlots(env: Env, orgId?: string) {
  const t = now();
  const scope = "sl.status IN ('pending','missed') AND sl.due_from <= ?1 AND sl.due_to > ?2 AND (?3 IS NULL OR sl.org_id = ?3)";
  const { results: done } = await env.DB.prepare(
    `SELECT * FROM (
       SELECT sl.id, sl.status,
              CASE s.kind
                WHEN 'patrol' THEN (SELECT json_array(x.id, x.user_id, x.at) FROM (
                    SELECT r.id, r.user_id, (SELECT MAX(v.visited_at) FROM patrol_run_visits v WHERE v.run_id = r.id) AS at
                      FROM patrol_runs r WHERE r.route_id = s.route_id AND r.status = 'completed' AND r.started_at BETWEEN sl.due_from - 86400000 AND sl.due_to + 60000) x
                    WHERE x.at BETWEEN sl.due_from AND sl.due_to ORDER BY x.at LIMIT 1)
                ELSE (SELECT json_array(i.id, i.user_id, i.completed_at) FROM inspections i
                    WHERE i.equipment_id = s.equipment_id AND i.completed_at BETWEEN sl.due_from AND sl.due_to ORDER BY i.completed_at LIMIT 1)
              END AS hit
         FROM schedule_slots sl JOIN schedules s ON s.id = sl.schedule_id WHERE ${scope}
     ) WHERE hit IS NOT NULL LIMIT 300`
  )
    .bind(t, t - 8 * DAY, orgId ?? null)
    .all<{ id: string; hit: string }>();
  if (done.length) {
    const rows = done.map((d) => [d.id, ...(JSON.parse(d.hit) as unknown[])]);
    await env.DB.prepare(
      `UPDATE schedule_slots SET status = 'done', done_ref = json_extract(j.value,'$[1]'), done_by = json_extract(j.value,'$[2]'), done_at = json_extract(j.value,'$[3]')
         FROM json_each(?) j WHERE schedule_slots.id = json_extract(j.value,'$[0]')`
    )
      .bind(JSON.stringify(rows))
      .run();
  }
  await env.DB.prepare("UPDATE schedule_slots SET status = 'missed' WHERE status = 'pending' AND due_to <= ? AND (?2 IS NULL OR org_id = ?2)").bind(t, orgId ?? null).run();
}

/** 新しい「抜け」を現場ごとに1通へまとめて知らせる */
export async function alertMissed(env: Env, maxSites = 5) {
  const { results } = await env.DB.prepare(
    `SELECT sl.id, sl.org_id, sl.site_id, sl.due_to, s.name FROM schedule_slots sl JOIN schedules s ON s.id = sl.schedule_id
      WHERE sl.status = 'missed' AND sl.alerted_at IS NULL AND sl.due_to > ? ORDER BY sl.due_to LIMIT 200`
  )
    .bind(now() - DAY)
    .all<{ id: string; org_id: string; site_id: string; due_to: number; name: string }>();
  const bySite = new Map<string, typeof results>();
  for (const r of results) bySite.set(r.site_id, [...(bySite.get(r.site_id) ?? []), r]);
  for (const [siteId, list] of [...bySite].slice(0, maxSites)) {
    // 先に「通知済み」にしてから送る（二重通知を防ぐ）
    await env.DB.prepare("UPDATE schedule_slots SET alerted_at = ? WHERE id IN (SELECT value FROM json_each(?))").bind(now(), JSON.stringify(list.map((l) => l.id))).run();
    const names = list.slice(0, 3).map((l) => `「${l.name}」（期限 ${fmtT(l.due_to)}）`).join("、");
    await raiseAlert(env, { orgId: list[0].org_id, siteId, type: "schedule_missed", severity: "warning", refId: list[0].id, message: `予定が期限までに終わっていません: ${names}${list.length > 3 ? ` ほか${list.length - 3}件` : ""}` });
  }
}

/** 期限の30分前に、通知を受け取る設定の作業員へ1回だけ知らせる */
export async function remindDue(env: Env) {
  const t = now();
  const { results } = await env.DB.prepare(
    `SELECT sl.id, sl.org_id, sl.due_to, s.name FROM schedule_slots sl JOIN schedules s ON s.id = sl.schedule_id
      WHERE sl.status = 'pending' AND sl.reminded_at IS NULL AND sl.due_to BETWEEN ? AND ? AND sl.due_from <= ? AND s.window_min >= 60 ORDER BY sl.due_to LIMIT 50`
  )
    .bind(t, t + 30 * 60_000, t)
    .all<{ id: string; org_id: string; due_to: number; name: string }>();
  if (!results.length) return;
  await env.DB.prepare("UPDATE schedule_slots SET reminded_at = ? WHERE id IN (SELECT value FROM json_each(?))").bind(t, JSON.stringify(results.map((x) => x.id))).run();
  const byOrg = new Map<string, typeof results>();
  for (const x of results) byOrg.set(x.org_id, [...(byOrg.get(x.org_id) ?? []), x]);
  for (const [orgId, list] of [...byOrg].slice(0, 5))
    await pushToWorkers(env, orgId, { title: "まもなく期限です", body: list.slice(0, 3).map((x) => `${x.name}（${fmtT(x.due_to)}まで）`).join("、"), url: "/", tag: "due" });
}

export async function runSchedules(env: Env, orgId?: string) {
  await ensureSlots(env, orgId);
  await settleSlots(env, orgId);
}

/** 期間の実施率 */
export async function scheduleStats(env: Env, siteId: string, from: number, to: number) {
  const r = await env.DB.prepare(
    `SELECT COALESCE(SUM(status='done'),0) AS done, COALESCE(SUM(status='missed'),0) AS missed, COALESCE(SUM(status='excused'),0) AS excused, COALESCE(SUM(status='pending'),0) AS pending
       FROM schedule_slots WHERE site_id = ? AND due_from BETWEEN ? AND ?`
  )
    .bind(siteId, from, to)
    .first<{ done: number; missed: number; excused: number; pending: number }>();
  const x = r ?? { done: 0, missed: 0, excused: 0, pending: 0 };
  const base = x.done + x.missed;
  // 1件でも抜けがあれば 100% とは表示しない（切り捨て）
  return { ...x, rate: base ? Math.floor((x.done / base) * 100) : null };
}
