// 連携サービス向け API（マインドドロップ：音声日報）  /api/partner/*
// 認証: Authorization: Bearer itp_...（テナント管理者が「契約・サポート > 外部連携」で発行）
import { createMiddleware } from "hono/factory";
import { z } from "zod";
import { body, broadcast, fail, newId, now, raiseAlert, type AppEnv } from "../lib/app";
import { Hono } from "hono";
import { actionStatements } from "../lib/actions";
import { sha256Hex } from "../lib/crypto";
import { contractBlockReason } from "../lib/platform";

type PartnerEnv = { Bindings: AppEnv["Bindings"]; Variables: AppEnv["Variables"] & { partner: { id: string; orgId: string; orgName: string } } };
const r = new Hono<PartnerEnv>();

r.use(
  "*",
  createMiddleware<PartnerEnv>(async (c, next) => {
    const key = /^Bearer\s+(itp_[\w-]+)$/.exec(c.req.header("authorization") ?? "")?.[1];
    if (!key) fail(401, "連携キーが必要です");
    const row = await c.env.DB.prepare(
      "SELECT p.id, p.org_id, o.name, o.status, o.trial_ends_at FROM partner_links p JOIN organizations o ON o.id = p.org_id WHERE p.key_hash = ? AND p.revoked_at IS NULL"
    )
      .bind(await sha256Hex(key))
      .first<{ id: string; org_id: string; name: string; status: "trial" | "active" | "suspended" | "cancelled"; trial_ends_at: number | null }>();
    if (!row) fail(401, "連携キーが正しくありません");
    const blocked = contractBlockReason({ status: row.status, trialEndsAt: row.trial_ends_at });
    if (blocked) fail(403, blocked, "contract_blocked");
    c.set("partner", { id: row.id, orgId: row.org_id, orgName: row.name });
    c.executionCtx.waitUntil(c.env.DB.prepare("UPDATE partner_links SET last_used_at = ? WHERE id = ?").bind(now(), row.id).run());
    await next();
  })
);

r.get("/me", async (c) => {
  const p = c.get("partner");
  const { results } = await c.env.DB.prepare("SELECT id, name FROM sites WHERE org_id = ? ORDER BY created_at").bind(p.orgId).all();
  return c.json({ orgName: p.orgName, sites: results });
});

r.get("/tags/:id", async (c) => {
  const t = await c.env.DB.prepare(
    `SELECT t.id, t.label, t.kind, s.id AS siteId, s.name AS siteName, z.name AS zoneName, e.name AS equipmentName
       FROM tags t JOIN sites s ON s.id = t.site_id LEFT JOIN zones z ON z.id = t.zone_id LEFT JOIN equipment e ON e.id = t.equipment_id
      WHERE t.id = ? AND t.org_id = ? AND t.active = 1`
  )
    .bind(c.req.param("id"), c.get("partner").orgId)
    .first();
  if (!t) fail(404, "タグが見つかりません");
  return c.json(t);
});

const RESULT = { ok: "異常なし", ng: "異常あり", needs_followup: "要対応" } as const;

/** 社員番号と期間から、その人の行動（打刻・点検・巡回・ヒヤリハット）を時系列で返す */
r.get("/activity", async (c) => {
  const org = c.get("partner").orgId;
  const q = z.object({ employeeCode: z.string().min(1).max(32), from: z.coerce.number().int(), to: z.coerce.number().int() }).safeParse(c.req.query());
  if (!q.success || q.data.to <= q.data.from || q.data.to - q.data.from > 3 * 86400_000) fail(422, "期間の指定が正しくありません");
  const { employeeCode, from, to } = q.data;
  const u = await c.env.DB.prepare("SELECT id FROM users WHERE org_id = ? AND employee_code = ? AND active = 1").bind(org, employeeCode).first<{ id: string }>();
  if (!u) return c.json({ matched: false, items: [] });
  const [taps, insp, patrols, inc] = await Promise.all([
    // 点検・巡回は、それぞれの記録のほうを使うため除く
    c.env.DB.prepare("SELECT t.occurred_at AS at, g.label, s.name AS site, t.purpose FROM tap_events t JOIN tags g ON g.id = t.tag_id JOIN sites s ON s.id = t.site_id WHERE t.user_id = ? AND t.occurred_at >= ? AND t.occurred_at < ? AND t.purpose IN ('checkin','procedure','unlock') ORDER BY t.occurred_at LIMIT 100").bind(u.id, from, to).all<{ at: number; label: string; site: string; purpose: string }>(),
    c.env.DB.prepare("SELECT i.completed_at AS at, e.name, i.result, i.note FROM inspections i JOIN equipment e ON e.id = i.equipment_id WHERE i.user_id = ? AND i.completed_at >= ? AND i.completed_at < ? ORDER BY i.completed_at LIMIT 100").bind(u.id, from, to).all<{ at: number; name: string; result: keyof typeof RESULT; note: string | null }>(),
    c.env.DB.prepare("SELECT COALESCE(p.finished_at, p.started_at) AS at, r.name, p.status, (SELECT COUNT(*) FROM patrol_run_visits v WHERE v.run_id = p.id) AS visited, (SELECT COUNT(*) FROM patrol_route_points x WHERE x.route_id = p.route_id) AS total FROM patrol_runs p JOIN patrol_routes r ON r.id = p.route_id WHERE p.user_id = ? AND p.started_at >= ? AND p.started_at < ? LIMIT 30").bind(u.id, from, to).all<{ at: number; name: string; status: string; visited: number; total: number }>(),
    // マインドドロップから登録した分は返さない（同じ内容が日報に戻ってしまうため）
    c.env.DB.prepare("SELECT occurred_at AS at, title, note FROM incidents WHERE user_id = ? AND occurred_at >= ? AND occurred_at < ? AND COALESCE(device_id,'') NOT LIKE 'partner:%' LIMIT 50").bind(u.id, from, to).all<{ at: number; title: string; note: string | null }>()
  ]);
  const P: Record<string, string> = { checkin: "打刻", procedure: "作業手順", unlock: "設備の操作" };
  const items = [
    ...taps.results.map((x) => ({ at: x.at, kind: x.purpose, label: x.label, detail: `${P[x.purpose]}（${x.site}）`, ng: false })),
    ...insp.results.map((x) => ({ at: x.at, kind: "inspection", label: `${x.name}の点検`, detail: `${RESULT[x.result]}${x.note ? `：${x.note}` : ""}`, ng: x.result !== "ok" })),
    ...patrols.results.map((x) => ({ at: x.at, kind: "patrol", label: `巡回「${x.name}」`, detail: `${x.visited}/${x.total}地点${x.status === "completed" ? "・完了" : x.status === "abandoned" ? "・中止" : ""}`, ng: false })),
    ...inc.results.map((x) => ({ at: x.at, kind: "incident", label: x.title, detail: x.note ?? "ヒヤリハット", ng: true }))
  ].sort((a, b) => a.at - b.at);
  return c.json({ matched: true, items });
});

/** 音声日報で話されたヒヤリハット・設備の異常を登録する。externalId が同じものは1回だけ */
r.post("/incidents", async (c) => {
  const p = c.get("partner");
  const b = await body(
    c as never,
    z.object({
      externalId: z.string().min(8).max(64),
      siteId: z.string().nullish(),
      tagId: z.string().nullish(),
      employeeCode: z.string().max(32).nullish(),
      reporterName: z.string().max(60).default(""),
      severity: z.enum(["info", "warning", "danger"]).default("warning"),
      title: z.string().min(1).max(200),
      note: z.string().max(2000).default(""),
      occurredAt: z.number().int(),
      url: z.string().url().max(500).nullish()
    })
  );
  const t = now();
  const tag = b.tagId ? await c.env.DB.prepare("SELECT site_id, zone_id, equipment_id FROM tags WHERE id = ? AND org_id = ?").bind(b.tagId, p.orgId).first<{ site_id: string; zone_id: string | null; equipment_id: string | null }>() : null;
  const site =
    tag?.site_id ??
    (b.siteId ? (await c.env.DB.prepare("SELECT id FROM sites WHERE id = ? AND org_id = ?").bind(b.siteId, p.orgId).first<{ id: string }>())?.id : null) ??
    (await c.env.DB.prepare("SELECT id FROM sites WHERE org_id = ? ORDER BY created_at LIMIT 1").bind(p.orgId).first<{ id: string }>())?.id;
  if (!site) fail(422, "現場が登録されていません");
  const user = b.employeeCode ? await c.env.DB.prepare("SELECT id, name FROM users WHERE org_id = ? AND employee_code = ?").bind(p.orgId, b.employeeCode).first<{ id: string; name: string }>() : null;
  const who = user?.name ?? b.reporterName;
  const id = newId();
  const deviceId = `partner:${p.orgId}`;
  const note = [b.note, `報告者：${who || "不明"}（マインドドロップ）`, b.url ?? ""].filter(Boolean).join("\n");
  const insert = c.env.DB.prepare(
    `INSERT OR IGNORE INTO incidents (id, org_id, site_id, zone_id, source, severity, user_id, equipment_id, device_id, device_event_id, title, note, photo_keys_json, occurred_at, received_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
  )
    .bind(id, p.orgId, site, tag?.zone_id ?? null, "manual", b.severity, user?.id ?? null, tag?.equipment_id ?? null, deviceId, b.externalId, b.title, note, "[]", Math.min(b.occurredAt, t), t);
  // 現場の画面から報告したときと同じように、是正対応を作る（重複のときは登録されない）
  const action = b.severity === "info" ? null : actionStatements(c.env, { orgId: p.orgId, siteId: site, source: "incident", sourceId: id, equipmentId: tag?.equipment_id ?? null, title: `ヒヤリハット: ${b.title}`, detail: note, priority: b.severity === "danger" ? "high" : "normal", beforePhotos: [], createdBy: user?.id ?? null });
  const [res] = await c.env.DB.batch([insert, ...(action?.stmts ?? [])]);
  if (!res.meta.changes) {
    const old = await c.env.DB.prepare("SELECT id FROM incidents WHERE device_id = ? AND device_event_id = ?").bind(deviceId, b.externalId).first<{ id: string }>();
    return c.json({ id: old?.id, duplicate: true });
  }
  await broadcast(c.env, { type: "incident", siteId: site, at: t, data: { id, source: "manual", severity: b.severity, title: b.title, userName: who } });
  if (b.severity === "danger") await raiseAlert(c.env, { orgId: p.orgId, siteId: site, type: "incident", severity: "danger", userId: user?.id, refId: id, message: `ヒヤリハット報告（重大・音声日報）: ${b.note.slice(0, 120) || b.title}` });
  return c.json({ id, duplicate: false });
});

export default r;
