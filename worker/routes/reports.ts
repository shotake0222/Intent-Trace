// 元請け・オーナー向けレポート（印刷用HTML → ブラウザでPDF保存）と CSV エクスポート
import { createRouter, fail } from "../lib/app";
import { requireAuth, requireRole } from "../lib/auth";
import { assertFeature } from "../lib/platform";
import { buildReport, fmt } from "../lib/report";
import { isMonth, jstMonth } from "../lib/time";

const r = createRouter();
r.use("*", requireAuth, requireRole("admin", "manager"), async (c, next) => {
  await assertFeature(c.env, c.get("user").orgId, "reports", "レポート出力");
  await next();
});

/** 月次報告書のプレビュー（提出用は /api/manage/issues で発行する） */
r.get("/monthly", async (c) => {
  const siteId = c.req.query("siteId");
  if (!siteId) fail(400, "siteId が必要です");
  const month = c.req.query("month") ?? jstMonth(Date.now());
  if (!isMonth(month)) fail(400, "month は YYYY-MM 形式で指定してください");
  return c.html((await buildReport(c.env, c.get("user").orgId, siteId, month)).html);
});

r.get("/export.csv", async (c) => {
  const u = c.get("user");
  const type = c.req.query("type") ?? "taps";
  const to = Number(c.req.query("to") ?? Date.now());
  const from = Number(c.req.query("from") ?? to - 30 * 86400_000);
  const queries: Record<string, string> = {
    taps: `SELECT te.occurred_at, s.name site, z.name zone, t.label tag, us.employee_code, us.name user_name, te.purpose, te.assurance, te.source, te.offline
             FROM tap_events te JOIN tags t ON t.id=te.tag_id JOIN users us ON us.id=te.user_id JOIN sites s ON s.id=te.site_id LEFT JOIN zones z ON z.id=te.zone_id
            WHERE te.org_id=? AND te.occurred_at BETWEEN ? AND ? ORDER BY te.occurred_at`,
    inspections: `SELECT i.completed_at, s.name site, e.name equipment, us.name user_name, i.result, i.note, i.started_at
             FROM inspections i JOIN equipment e ON e.id=i.equipment_id JOIN users us ON us.id=i.user_id JOIN sites s ON s.id=i.site_id
            WHERE i.org_id=? AND i.completed_at BETWEEN ? AND ? ORDER BY i.completed_at`,
    incidents: `SELECT i.occurred_at, s.name site, i.source, i.severity, i.title, i.note, us.name user_name, i.distance_m
             FROM incidents i JOIN sites s ON s.id=i.site_id LEFT JOIN users us ON us.id=i.user_id
            WHERE i.org_id=? AND i.occurred_at BETWEEN ? AND ? ORDER BY i.occurred_at`
  };
  const sql = queries[type];
  if (!sql) fail(400, "type が不正です");
  const { results } = await c.env.DB.prepare(sql).bind(u.orgId, from, to).all<Record<string, unknown>>();
  const cols = results.length ? Object.keys(results[0]) : [];
  const cell = (v: unknown, k: string) => {
    let s = v === null || v === undefined ? "" : String(v);
    if ((k.endsWith("_at") || k === "occurred_at") && typeof v === "number") s = fmt(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const csv = "﻿" + [cols.join(","), ...results.map((row) => cols.map((k) => cell(row[k], k)).join(","))].join("\r\n");
  return new Response(csv, {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="intent-trace-${type}.csv"` }
  });
});

export default r;
