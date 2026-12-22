// 管理者向け: 予定 / 是正対応 / 報告書の発行 / 共有リンク / 自動送付先 / 要確認の記録 / 記録の検査 / 業種テンプレート
import { z } from "zod";
import { TEMPLATES, templateTagCount } from "../../shared/templates";
import { createRouter, body, fail, newId, now, audit, assertOwned, assertOwnedAll, assertSiteInOrg, parseJson } from "../lib/app";
import { requireAuth, requireRole } from "../lib/auth";
import { openSecret, randomToken, sealSecret, sha256Hex, shortId } from "../lib/crypto";
import { assertFeature, getContract, usage } from "../lib/platform";
import { actionStatements, eventStatement, notifyAssignee } from "../lib/actions";
import { ledgerHead, sealRecords, verifyChain } from "../lib/ledger";
import { runSchedules, scheduleStats, settleSlots } from "../lib/schedule";
import { issueReport } from "../lib/report";
import { DAY, isMonth, jstDayStart } from "../lib/time";

const r = createRouter();
r.use("*", requireAuth, requireRole("admin", "manager"));
const adminOnly = requireRole("admin");
const month = z.string().refine(isMonth, "YYYY-MM 形式で指定してください");

// ===== 予定 =====
const scheduleSchema = z
  .object({
    siteId: z.string(),
    kind: z.enum(["patrol", "inspection"]),
    routeId: z.string().nullish(),
    equipmentId: z.string().nullish(),
    name: z.string().trim().min(1).max(100),
    freq: z.enum(["weekly", "monthly"]),
    weekdays: z.number().int().min(1).max(127).default(127),
    monthDay: z.number().int().min(1).max(31).nullish(),
    startMin: z.number().int().min(0).max(1439),
    windowMin: z.number().int().min(10).max(7 * 1440)
  })
  .refine((s) => (s.kind === "patrol" ? !!s.routeId : !!s.equipmentId), "巡回ルートまたは設備を選んでください")
  .refine((s) => s.freq !== "monthly" || !!s.monthDay, "日付を選んでください")
  .refine((s) => s.freq !== "weekly" || s.windowMin <= 1440, "毎週の予定の期限は24時間以内にしてください");

r.get("/schedules", async (c) => {
  const u = c.get("user");
  const { results } = await c.env.DB.prepare(
    `SELECT s.*, pr.name AS route_name, e.name AS equipment_name,
            (SELECT COUNT(*) FROM schedule_slots sl WHERE sl.schedule_id = s.id AND sl.status = 'done' AND sl.due_from > ?2) AS done30,
            (SELECT COUNT(*) FROM schedule_slots sl WHERE sl.schedule_id = s.id AND sl.status = 'missed' AND sl.due_from > ?2) AS missed30
       FROM schedules s LEFT JOIN patrol_routes pr ON pr.id = s.route_id LEFT JOIN equipment e ON e.id = s.equipment_id
      WHERE s.org_id = ?1 AND s.active = 1 ORDER BY s.start_min, s.name`
  )
    .bind(u.orgId, now() - 30 * DAY)
    .all();
  return c.json(results);
});

r.post("/schedules", async (c) => {
  const u = c.get("user");
  const b = await body(c, scheduleSchema);
  await assertSiteInOrg(c.env, b.siteId, u.orgId);
  const target =
    b.kind === "patrol"
      ? await c.env.DB.prepare("SELECT 1 AS x FROM patrol_routes WHERE id = ? AND org_id = ? AND site_id = ?").bind(b.routeId, u.orgId, b.siteId).first()
      : await c.env.DB.prepare("SELECT 1 AS x FROM equipment WHERE id = ? AND org_id = ? AND site_id = ?").bind(b.equipmentId, u.orgId, b.siteId).first();
  if (!target) fail(404, b.kind === "patrol" ? "巡回ルートが見つかりません" : "設備が見つかりません");
  const n = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM schedules WHERE org_id = ? AND active = 1").bind(u.orgId).first<{ n: number }>();
  if ((n?.n ?? 0) >= 200) fail(403, "予定は200件まで登録できます", "limit_reached");
  const id = newId();
  await c.env.DB.prepare(
    "INSERT INTO schedules (id, org_id, site_id, kind, route_id, equipment_id, name, freq, weekdays, month_day, start_min, window_min, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)"
  )
    .bind(id, u.orgId, b.siteId, b.kind, b.kind === "patrol" ? b.routeId : null, b.kind === "inspection" ? b.equipmentId : null, b.name, b.freq, b.weekdays, b.freq === "monthly" ? b.monthDay : null, b.startMin, b.windowMin, u.id, now())
    .run();
  await audit(c.env, u.orgId, u.id, "schedule.create", "schedule", id, { name: b.name });
  await runSchedules(c.env, u.orgId);
  return c.json({ id });
});

/** 予定をやめる（これまでの実績は残し、まだ始まっていない枠だけ消す） */
r.post("/schedules/:id/stop", async (c) => {
  const u = c.get("user");
  const id = c.req.param("id");
  const res = await c.env.DB.prepare("UPDATE schedules SET active = 0 WHERE id = ? AND org_id = ? AND active = 1").bind(id, u.orgId).run();
  if (!res.meta.changes) fail(404, "予定が見つかりません");
  await c.env.DB.prepare("DELETE FROM schedule_slots WHERE schedule_id = ? AND status = 'pending'").bind(id).run();
  await audit(c.env, u.orgId, u.id, "schedule.stop", "schedule", id);
  return c.json({ ok: true });
});

r.get("/slots", async (c) => {
  const u = c.get("user");
  const siteId = c.req.query("siteId") ?? "";
  await assertSiteInOrg(c.env, siteId, u.orgId);
  await settleSlots(c.env, u.orgId);
  const today = jstDayStart(now());
  const from = Number(c.req.query("from") ?? today - 6 * DAY);
  const to = Number(c.req.query("to") ?? today + DAY - 1);
  const { results } = await c.env.DB.prepare(
    `SELECT sl.id, sl.schedule_id, sl.due_from, sl.due_to, sl.status, sl.done_at, sl.note, s.name, s.kind, us.name AS done_by_name
       FROM schedule_slots sl JOIN schedules s ON s.id = sl.schedule_id LEFT JOIN users us ON us.id = sl.done_by
      WHERE sl.org_id = ? AND sl.site_id = ? AND sl.due_from BETWEEN ? AND ? ORDER BY sl.due_from DESC LIMIT 500`
  )
    .bind(u.orgId, siteId, from, to)
    .all();
  return c.json({ slots: results, stats: await scheduleStats(c.env, siteId, today - 29 * DAY, today + DAY - 1) });
});

/** 抜けの理由を残す。「対象外」にすると実施率の計算から外れる（監査ログと報告書に残る） */
r.post("/slots/:id/note", async (c) => {
  const u = c.get("user");
  const b = await body(c, z.object({ note: z.string().trim().min(1).max(300), excused: z.boolean().default(false) }));
  const res = await c.env.DB.prepare("UPDATE schedule_slots SET note = ?, status = ? WHERE id = ? AND org_id = ? AND status IN ('missed','excused')")
    .bind(b.note, b.excused ? "excused" : "missed", c.req.param("id"), u.orgId)
    .run();
  if (!res.meta.changes) fail(404, "対象の予定が見つかりません");
  await audit(c.env, u.orgId, u.id, b.excused ? "schedule.excuse" : "schedule.note", "schedule_slot", c.req.param("id"), { note: b.note });
  return c.json({ ok: true });
});

// ===== 是正対応 =====
r.get("/actions", async (c) => {
  const u = c.get("user");
  const siteId = c.req.query("siteId") ?? null;
  const open = c.req.query("open") === "1";
  const { results } = await c.env.DB.prepare(
    `SELECT a.*, e.name AS equipment_name, ua.name AS assignee_name, ud.name AS done_by_name
       FROM actions a LEFT JOIN equipment e ON e.id = a.equipment_id LEFT JOIN users ua ON ua.id = a.assignee_id LEFT JOIN users ud ON ud.id = a.done_by
      WHERE a.org_id = ?1 AND (?2 IS NULL OR a.site_id = ?2) AND (?3 = 0 OR a.status <> 'closed')
      ORDER BY CASE a.status WHEN 'done' THEN 0 WHEN 'open' THEN 1 ELSE 2 END, a.due_at LIMIT 200`
  )
    .bind(u.orgId, siteId, open ? 1 : 0)
    .all<Record<string, unknown> & { before_photos_json: string; done_photos_json: string }>();
  return c.json(results.map(({ before_photos_json, done_photos_json, ...a }) => ({ ...a, beforePhotos: parseJson(before_photos_json, []), donePhotos: parseJson(done_photos_json, []) })));
});

r.get("/actions/:id/events", async (c) => {
  const { results } = await c.env.DB.prepare("SELECT ev.type, ev.note, ev.at, u.name AS user_name FROM action_events ev LEFT JOIN users u ON u.id = ev.user_id WHERE ev.action_id = ? AND ev.org_id = ? ORDER BY ev.at")
    .bind(c.req.param("id"), c.get("user").orgId)
    .all();
  return c.json(results);
});

async function assertAssignee(env: Env, id: string | null | undefined, orgId: string) {
  if (!id) return;
  if (!(await env.DB.prepare("SELECT 1 AS x FROM users WHERE id = ? AND org_id = ? AND active = 1").bind(id, orgId).first())) fail(404, "担当者が見つかりません");
}

r.post("/actions", async (c) => {
  const u = c.get("user");
  const b = await body(
    c,
    z.object({ siteId: z.string(), equipmentId: z.string().nullish(), title: z.string().trim().min(1).max(200), detail: z.string().max(2000).nullish(), priority: z.enum(["normal", "high"]).default("normal"), assigneeId: z.string().nullish(), dueAt: z.number().int().nullish(), photoKeys: z.array(z.string()).max(10).default([]) })
  );
  await assertSiteInOrg(c.env, b.siteId, u.orgId);
  await assertOwned(c.env, "equipment", b.equipmentId, u.orgId);
  await assertOwnedAll(c.env, "document", b.photoKeys, u.orgId);
  await assertAssignee(c.env, b.assigneeId, u.orgId);
  const a = actionStatements(c.env, { orgId: u.orgId, siteId: b.siteId, source: "manual", sourceId: null, equipmentId: b.equipmentId ?? null, title: b.title, detail: b.detail ?? null, priority: b.priority, assigneeId: b.assigneeId, dueAt: b.dueAt ?? undefined, beforePhotos: b.photoKeys, createdBy: u.id });
  await c.env.DB.batch(a.stmts);
  if (b.assigneeId) await notifyAssignee(c.env, b.assigneeId, b.title, b.dueAt ?? null);
  return c.json({ id: a.id });
});

r.patch("/actions/:id", async (c) => {
  const u = c.get("user");
  const b = await body(c, z.object({ assigneeId: z.string().nullable().optional(), dueAt: z.number().int().nullable().optional(), priority: z.enum(["normal", "high"]).optional() }));
  const a = await c.env.DB.prepare("SELECT * FROM actions WHERE id = ? AND org_id = ?").bind(c.req.param("id"), u.orgId).first<{ id: string; site_id: string; title: string; status: string; assignee_id: string | null; due_at: number | null; priority: string }>();
  if (!a) fail(404, "是正対応が見つかりません");
  if (a.status !== "open") fail(409, "完了報告済みのため変更できません。やり直す場合は「差し戻し」をしてください");
  await assertAssignee(c.env, b.assigneeId, u.orgId);
  const assignee = b.assigneeId === undefined ? a.assignee_id : b.assigneeId;
  const due = b.dueAt === undefined ? a.due_at : b.dueAt;
  const name = assignee ? (await c.env.DB.prepare("SELECT name FROM users WHERE id = ?").bind(assignee).first<{ name: string }>())?.name : null;
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE actions SET assignee_id = ?, due_at = ?, priority = ?, overdue_alerted_at = CASE WHEN due_at IS ? THEN overdue_alerted_at ELSE NULL END WHERE id = ?").bind(assignee, due, b.priority ?? a.priority, due, a.id),
    eventStatement(c.env, { actionId: a.id, orgId: u.orgId, siteId: a.site_id, type: "assigned", userId: u.id, note: `担当: ${name ?? "未定"} ／ 期限: ${due ? new Date(due + 9 * 3600_000).toISOString().slice(0, 10) : "なし"}` })
  ]);
  if (assignee && assignee !== a.assignee_id) await notifyAssignee(c.env, assignee, a.title, due);
  return c.json({ ok: true });
});

/** 完了報告を確認して閉じる / 差し戻す */
r.post("/actions/:id/:op{close|reopen}", async (c) => {
  const u = c.get("user");
  const op = c.req.param("op");
  const b = await body(c, z.object({ note: z.string().max(1000).optional() }));
  const a = await c.env.DB.prepare("SELECT id, site_id, title, status, assignee_id, done_by, due_at FROM actions WHERE id = ? AND org_id = ?").bind(c.req.param("id"), u.orgId).first<{ id: string; site_id: string; title: string; status: string; assignee_id: string | null; done_by: string | null; due_at: number | null }>();
  if (!a) fail(404, "是正対応が見つかりません");
  if (op === "close" && a.status === "closed") return c.json({ ok: true });
  if (op === "reopen" && a.status === "open") return c.json({ ok: true });
  if (op === "close" && a.status === "open" && !b.note?.trim()) fail(422, "完了報告がないまま閉じる場合は理由を入力してください");
  await c.env.DB.batch([
    op === "close"
      ? c.env.DB.prepare("UPDATE actions SET status = 'closed', closed_by = ?, closed_at = ?, done_note = COALESCE(done_note, ?) WHERE id = ?").bind(u.id, now(), b.note ?? null, a.id)
      : c.env.DB.prepare("UPDATE actions SET status = 'open', done_note = NULL, done_photos_json = NULL, done_by = NULL, done_at = NULL, done_on_site = NULL, closed_by = NULL, closed_at = NULL, overdue_alerted_at = NULL WHERE id = ?").bind(a.id),
    eventStatement(c.env, { actionId: a.id, orgId: u.orgId, siteId: a.site_id, type: op === "close" ? "closed" : "reopened", userId: u.id, note: b.note })
  ]);
  const who = a.done_by ?? a.assignee_id;
  if (op === "reopen" && who) await notifyAssignee(c.env, who, `差し戻し: ${a.title}`, a.due_at);
  return c.json({ ok: true });
});

// ===== 報告書の発行 =====
r.get("/issues", async (c) => {
  const u = c.get("user");
  const { results } = await c.env.DB.prepare(
    `SELECT r.id, r.site_id, r.month, r.number, r.auto, r.issued_at, r.revoked_at, r.records, r.summary_json, us.name AS issued_by_name
       FROM report_issues r LEFT JOIN users us ON us.id = r.issued_by WHERE r.org_id = ? AND (?2 IS NULL OR r.site_id = ?2) ORDER BY r.issued_at DESC LIMIT 60`
  )
    .bind(u.orgId, c.req.query("siteId") ?? null)
    .all<Record<string, unknown> & { summary_json: string }>();
  return c.json(results.map(({ summary_json, ...x }) => ({ ...x, summary: parseJson(summary_json, null) })));
});

r.post("/issues", async (c) => {
  const u = c.get("user");
  await assertFeature(c.env, u.orgId, "reports", "レポート出力");
  const b = await body(c, z.object({ siteId: z.string(), month }));
  await assertSiteInOrg(c.env, b.siteId, u.orgId);
  const x = await issueReport(c.env, { orgId: u.orgId, siteId: b.siteId, month: b.month, userId: u.id, origin: new URL(c.req.url).origin });
  return c.json({ id: x.id, number: x.number, url: x.url });
});

r.post("/issues/:id/revoke", adminOnly, async (c) => {
  const u = c.get("user");
  const res = await c.env.DB.prepare("UPDATE report_issues SET revoked_at = ? WHERE id = ? AND org_id = ? AND revoked_at IS NULL").bind(now(), c.req.param("id"), u.orgId).run();
  if (!res.meta.changes) fail(404, "報告書が見つかりません");
  await audit(c.env, u.orgId, u.id, "report.revoke", "report", c.req.param("id"));
  return c.json({ ok: true });
});

// ===== 自動送付先 =====
r.get("/recipients", async (c) => {
  const { results } = await c.env.DB.prepare("SELECT id, site_id, name, email, created_at FROM report_recipients WHERE org_id = ? ORDER BY created_at").bind(c.get("user").orgId).all();
  return c.json(results);
});
r.post("/recipients", adminOnly, async (c) => {
  const u = c.get("user");
  await assertFeature(c.env, u.orgId, "auto_report", "月次報告書の自動送付");
  const b = await body(c, z.object({ siteId: z.string(), name: z.string().trim().max(100).nullish(), email: z.string().trim().toLowerCase().email().max(200) }));
  await assertSiteInOrg(c.env, b.siteId, u.orgId);
  const n = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM report_recipients WHERE site_id = ?").bind(b.siteId).first<{ n: number }>();
  if ((n?.n ?? 0) >= 10) fail(403, "送付先は1つの現場につき10件までです", "limit_reached");
  const res = await c.env.DB.prepare("INSERT OR IGNORE INTO report_recipients (id, org_id, site_id, name, email, created_by, created_at) VALUES (?,?,?,?,?,?,?)").bind(newId(), u.orgId, b.siteId, b.name || null, b.email, u.id, now()).run();
  if (!res.meta.changes) fail(409, "この宛先は登録済みです");
  await audit(c.env, u.orgId, u.id, "report.recipient_add", "site", b.siteId, { email: b.email });
  return c.json({ ok: true });
});
r.delete("/recipients/:id", adminOnly, async (c) => {
  const u = c.get("user");
  await c.env.DB.prepare("DELETE FROM report_recipients WHERE id = ? AND org_id = ?").bind(c.req.param("id"), u.orgId).run();
  await audit(c.env, u.orgId, u.id, "report.recipient_remove", "recipient", c.req.param("id"));
  return c.json({ ok: true });
});

// ===== 閲覧専用リンク =====
r.get("/shares", async (c) => {
  const u = c.get("user");
  const { results } = await c.env.DB.prepare("SELECT id, site_id, label, token_sealed, show_names, show_photos, expires_at, revoked_at, views, last_viewed_at, created_at FROM shares WHERE org_id = ? AND revoked_at IS NULL ORDER BY created_at DESC")
    .bind(u.orgId)
    .all<Record<string, unknown> & { token_sealed: string }>();
  const origin = new URL(c.req.url).origin;
  return c.json(await Promise.all(results.map(async ({ token_sealed, ...s }) => ({ ...s, url: `${origin}/s/${await openSecret(token_sealed, c.env.TAG_KEY_SECRET)}` }))));
});
r.post("/shares", adminOnly, async (c) => {
  const u = c.get("user");
  await assertFeature(c.env, u.orgId, "reports", "閲覧専用ページ");
  const b = await body(c, z.object({ siteId: z.string(), label: z.string().trim().min(1).max(100), showNames: z.boolean().default(false), showPhotos: z.boolean().default(true), days: z.number().int().min(1).max(1100).nullish() }));
  await assertSiteInOrg(c.env, b.siteId, u.orgId);
  const n = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM shares WHERE org_id = ? AND revoked_at IS NULL").bind(u.orgId).first<{ n: number }>();
  if ((n?.n ?? 0) >= 100) fail(403, "共有リンクは100件までです", "limit_reached");
  const token = randomToken(24);
  const id = newId();
  await c.env.DB.prepare("INSERT INTO shares (id, org_id, site_id, label, token_hash, token_sealed, show_names, show_photos, expires_at, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
    .bind(id, u.orgId, b.siteId, b.label, await sha256Hex(token), await sealSecret(token, c.env.TAG_KEY_SECRET), b.showNames ? 1 : 0, b.showPhotos ? 1 : 0, b.days ? now() + b.days * DAY : null, u.id, now())
    .run();
  await audit(c.env, u.orgId, u.id, "share.create", "share", id, { siteId: b.siteId, label: b.label, showNames: b.showNames, showPhotos: b.showPhotos, days: b.days ?? null });
  return c.json({ id, url: `${new URL(c.req.url).origin}/s/${token}` });
});
r.post("/shares/:id/revoke", adminOnly, async (c) => {
  const u = c.get("user");
  const res = await c.env.DB.prepare("UPDATE shares SET revoked_at = ? WHERE id = ? AND org_id = ? AND revoked_at IS NULL").bind(now(), c.req.param("id"), u.orgId).run();
  if (!res.meta.changes) fail(404, "共有リンクが見つかりません");
  await audit(c.env, u.orgId, u.id, "share.revoke", "share", c.req.param("id"));
  return c.json({ ok: true });
});

// ===== 確認をおすすめする記録 =====
r.get("/flags", async (c) => {
  const u = c.get("user");
  if (!(await getContract(c.env, u.orgId)).plan.features.includes("analytics")) return c.json({ available: false, flags: [] });
  const { results } = await c.env.DB.prepare(
    "SELECT f.id, f.site_id, f.rule, f.message, f.at, f.reviewed_at, f.review_note, us.name AS user_name FROM record_flags f LEFT JOIN users us ON us.id = f.user_id WHERE f.org_id = ? AND f.reviewed_at IS NULL ORDER BY f.at DESC LIMIT 100"
  )
    .bind(u.orgId)
    .all();
  return c.json({ available: true, flags: results });
});
r.post("/flags/:id/review", async (c) => {
  const u = c.get("user");
  const b = await body(c, z.object({ note: z.string().max(500).default("") }));
  const res = await c.env.DB.prepare("UPDATE record_flags SET reviewed_by = ?, reviewed_at = ?, review_note = ? WHERE id = ? AND org_id = ? AND reviewed_at IS NULL").bind(u.id, now(), b.note, c.req.param("id"), u.orgId).run();
  if (!res.meta.changes) fail(404, "対象が見つかりません");
  await audit(c.env, u.orgId, u.id, "flag.review", "record_flag", c.req.param("id"), { note: b.note });
  return c.json({ ok: true });
});

// ===== 記録の検査（続きの番号を渡しながら最後まで呼ぶ） =====
r.get("/ledger", async (c) => {
  await sealRecords(c.env);
  return c.json(await ledgerHead(c.env, c.get("user").orgId));
});
r.get("/ledger/verify", async (c) => c.json(await verifyChain(c.env, c.get("user").orgId, Math.max(0, Number(c.req.query("after") ?? 0) || 0))));

// ===== 業種テンプレート =====
r.post("/templates/apply", async (c) => {
  const u = c.get("user");
  const b = await body(c, z.object({ code: z.string(), siteId: z.string() }));
  const t = TEMPLATES.find((x) => x.code === b.code);
  if (!t) fail(404, "テンプレートが見つかりません");
  await assertSiteInOrg(c.env, b.siteId, u.orgId);
  const dup = await c.env.DB.prepare("SELECT 1 AS x FROM patrol_routes WHERE site_id = ? AND name = ?").bind(b.siteId, t.route.name).first();
  if (dup) fail(409, `この現場には「${t.route.name}」がすでにあります。同じテンプレートを重ねて入れることはできません`);
  const n = templateTagCount(t);
  const [contract, use] = await Promise.all([getContract(c.env, u.orgId), usage(c.env, u.orgId)]);
  if (contract.limits.tags !== null && use.tags + n > contract.limits.tags) fail(403, `タグ数がプランの上限（${contract.limits.tags}）を超えます（現在 ${use.tags} 件、追加 ${n} 件）`, "limit_reached");
  const at = now();
  const zones = new Map(t.zones.map((z0) => [z0.name, newId()]));
  const points = t.points.map((p) => ({ ...p, id: shortId(10) }));
  const equipment = t.equipment.map((e) => ({ ...e, id: newId(), tagId: shortId(10) }));
  const routeId = newId();
  const scheduleId = newId();
  const db = c.env.DB;
  const tagSql = "INSERT INTO tags (id, org_id, site_id, zone_id, kind, label, equipment_id, security, created_at) VALUES (?,?,?,?,?,?,?,'static',?)";
  await db.batch([
    ...t.zones.map((z0) => db.prepare("INSERT INTO zones (id, site_id, name, floor) VALUES (?,?,?,?)").bind(zones.get(z0.name), b.siteId, z0.name, z0.floor)),
    ...equipment.map((e) =>
      db.prepare("INSERT INTO equipment (id, org_id, site_id, zone_id, name, category, lockable, inspection_interval_days, checklist_json, created_at) VALUES (?,?,?,?,?,?,0,?,?,?)").bind(e.id, u.orgId, b.siteId, zones.get(e.zone), e.name, e.category, e.intervalDays, JSON.stringify(e.checklist), at)
    ),
    ...points.map((p) => db.prepare(tagSql).bind(p.id, u.orgId, b.siteId, zones.get(p.zone), "checkpoint", p.label, null, at)),
    ...equipment.map((e) => db.prepare(tagSql).bind(e.tagId, u.orgId, b.siteId, zones.get(e.zone), "equipment", e.name, e.id, at)),
    db.prepare("INSERT INTO patrol_routes (id, org_id, site_id, name, enforce_order, time_limit_min, created_at) VALUES (?,?,?,?,?,?,?)").bind(routeId, u.orgId, b.siteId, t.route.name, t.route.enforceOrder ? 1 : 0, t.route.timeLimitMin, at),
    ...points.map((p, i) => db.prepare("INSERT INTO patrol_route_points (route_id, seq, tag_id) VALUES (?,?,?)").bind(routeId, i + 1, p.id)),
    db.prepare("INSERT INTO schedules (id, org_id, site_id, kind, route_id, name, freq, weekdays, start_min, window_min, created_by, created_at) VALUES (?,?,?,'patrol',?,?,'weekly',?,?,?,?,?)").bind(scheduleId, u.orgId, b.siteId, routeId, t.schedule.name, t.schedule.weekdays, t.schedule.startMin, t.schedule.windowMin, u.id, at)
  ]);
  await audit(c.env, u.orgId, u.id, "template.apply", "site", b.siteId, { code: t.code });
  await runSchedules(c.env, u.orgId);
  return c.json({ tagIds: [...points.map((p) => p.id), ...equipment.map((e) => e.tagId)], zones: t.zones.length, equipment: equipment.length, points: points.length });
});

export default r;
