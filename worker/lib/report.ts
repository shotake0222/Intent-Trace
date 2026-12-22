// 月次報告書: 作成（プレビュー）と発行（内容を固定し、QRで誰でも照合できるようにする）
import { audit, fail, newId, now, parseJson } from "./app";
import { randomToken, sha256Hex } from "./crypto";
import { GENESIS, ledgerHead, recordsHash, sealAll } from "./ledger";
import { qrSvg } from "./qr";
import { scheduleStats, settleSlots } from "./schedule";
import { DAY, jstMonth, jstParts, monthRange } from "./time";
import { emailTemplate, getNotifyConfig, notify } from "./notify";

export const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);
export const fmt = (ms: number | null | undefined) => (ms ? new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", dateStyle: "short", timeStyle: "short" }).format(new Date(ms)) : "—");
const fmtDay = (ms: number | null | undefined) => (ms ? new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", dateStyle: "short" }).format(new Date(ms)) : "—");

const RESULT: Record<string, string> = { ok: "異常なし", ng: "異常あり", needs_followup: "要フォロー" };
const ASSURANCE: Record<string, string> = { high: "高（暗号検証）", medium: "中（UID照合）", low: "低（QR・URL）" };
const SEV: Record<string, string> = { info: "情報", warning: "注意", danger: "危険" };
const SOURCE: Record<string, string> = { ble: "接近検知", manual: "報告", deadman: "生存確認", interlock: "手順違反" };
const ACTION: Record<string, string> = { open: "未対応", done: "完了報告済", closed: "確認済" };

export interface ReportSummary {
  inspections: number;
  ng: number;
  patrols: number;
  patrolsCompleted: number;
  incidents: number;
  taps: number;
  tapsHigh: number;
  scheduleDone: number;
  scheduleMissed: number;
  scheduleRate: number | null;
  actionsOpened: number;
  actionsOpen: number;
  actionsClosed: number;
}

type Row = Record<string, string | number | null>;
interface Seal {
  id: string;
  number: number;
  issuedAt: number;
  records: number;
  recordsHash: string;
  headSeq: number;
  verifyUrl: string;
}

async function collect(env: Env, siteId: string, from: number, to: number) {
  const q = (sql: string) => env.DB.prepare(sql).bind(siteId, from, to).all<Row>().then((r) => r.results);
  const [insp, patrols, incidents, missed, actions, tapStats, sched] = await Promise.all([
    q(`SELECT i.completed_at, i.started_at, i.result, i.note, i.photo_keys_json, e.name AS equipment, us.name AS user_name, te.assurance
         FROM inspections i JOIN equipment e ON e.id=i.equipment_id JOIN users us ON us.id=i.user_id LEFT JOIN tap_events te ON te.id=i.tap_event_id
        WHERE i.site_id=? AND i.completed_at BETWEEN ? AND ? ORDER BY i.completed_at`),
    q(`SELECT r.started_at, r.finished_at, r.status, pr.name AS route, us.name AS user_name,
              (SELECT COUNT(*) FROM patrol_run_visits v WHERE v.run_id=r.id) visited, (SELECT COUNT(*) FROM patrol_route_points p WHERE p.route_id=r.route_id) total
         FROM patrol_runs r JOIN patrol_routes pr ON pr.id=r.route_id JOIN users us ON us.id=r.user_id
        WHERE pr.site_id=? AND r.started_at BETWEEN ? AND ? ORDER BY r.started_at`),
    q(`SELECT i.occurred_at, i.source, i.severity, i.title, i.note, us.name AS user_name, z.name AS zone
         FROM incidents i LEFT JOIN users us ON us.id=i.user_id LEFT JOIN zones z ON z.id=i.zone_id
        WHERE i.site_id=? AND i.occurred_at BETWEEN ? AND ? ORDER BY i.occurred_at`),
    q(`SELECT sl.due_from, sl.due_to, sl.status, sl.note, s.name FROM schedule_slots sl JOIN schedules s ON s.id=sl.schedule_id
        WHERE sl.site_id=? AND sl.due_from BETWEEN ? AND ? AND sl.status IN ('missed','excused') ORDER BY sl.due_from`),
    q(`SELECT a.created_at, a.title, a.status, a.due_at, a.done_at, a.done_note, a.done_on_site, a.closed_at, ua.name AS assignee, ud.name AS done_by
         FROM actions a LEFT JOIN users ua ON ua.id=a.assignee_id LEFT JOIN users ud ON ud.id=a.done_by
        WHERE a.site_id=?1 AND a.created_at <= ?3 AND (a.created_at >= ?2 OR a.status='open' OR a.done_at >= ?2) ORDER BY a.created_at`),
    env.DB.prepare("SELECT COUNT(*) n, COALESCE(SUM(assurance='high'),0) high, COALESCE(SUM(assurance='medium'),0) medium, COALESCE(SUM(assurance='low'),0) low FROM tap_events WHERE site_id=? AND occurred_at BETWEEN ? AND ?")
      .bind(siteId, from, to)
      .first<{ n: number; high: number; medium: number; low: number }>(),
    scheduleStats(env, siteId, from, to)
  ]);
  return { insp, patrols, incidents, missed, actions, taps: tapStats ?? { n: 0, high: 0, medium: 0, low: 0 }, sched };
}

export async function buildReport(env: Env, orgId: string, siteId: string, month: string, seal?: Seal) {
  const { from, to } = monthRange(month);
  const site = await env.DB.prepare("SELECT s.name, s.address, o.name AS org_name FROM sites s JOIN organizations o ON o.id = s.org_id WHERE s.id = ? AND s.org_id = ?")
    .bind(siteId, orgId)
    .first<{ name: string; address: string | null; org_name: string }>();
  if (!site) fail(404, "現場が見つかりません");
  const d = await collect(env, siteId, from, to);
  const summary: ReportSummary = {
    inspections: d.insp.length,
    ng: d.insp.filter((i) => i.result !== "ok").length,
    patrols: d.patrols.length,
    patrolsCompleted: d.patrols.filter((p) => p.status === "completed").length,
    incidents: d.incidents.length,
    taps: d.taps.n,
    tapsHigh: d.taps.high,
    scheduleDone: d.sched.done,
    scheduleMissed: d.sched.missed,
    scheduleRate: d.sched.rate,
    actionsOpened: d.actions.filter((a) => (a.created_at as number) >= from).length,
    actionsOpen: d.actions.filter((a) => a.status === "open").length,
    actionsClosed: d.actions.filter((a) => a.status !== "open").length
  };
  const table = (head: string[], rows: string[]) => `<table><tr>${head.map((h) => `<th>${h}</th>`).join("")}</tr>${rows.join("") || `<tr><td colspan="${head.length}">記録なし</td></tr>`}</table>`;
  const tr = (...cells: string[]) => `<tr>${cells.map((c) => (c.startsWith("<td") ? c : `<td>${c}</td>`)).join("")}</tr>`;
  const mark = (bad: boolean, s: string) => `<td${bad ? ' class="ng"' : ""}>${s}</td>`;
  const partial = to > now();

  const html = `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(site.name)} 月次報告書 ${esc(month)}</title>
<style>
  body{font-family:"Hiragino Sans","Noto Sans JP",sans-serif;color:#111;margin:32px;font-size:12px}
  h1{font-size:20px;margin:0 0 4px} h2{font-size:14px;border-left:4px solid #0f172a;padding-left:8px;margin-top:28px}
  .meta{color:#555;margin-bottom:16px} table{width:100%;border-collapse:collapse;margin-top:8px}
  th,td{border:1px solid #ccc;padding:4px 6px;text-align:left;vertical-align:top} th{background:#f1f5f9} tr{break-inside:avoid}
  .kpi{display:flex;gap:12px;flex-wrap:wrap} .kpi div{border:1px solid #ccc;border-radius:6px;padding:8px 12px;min-width:110px}
  .kpi b{display:block;font-size:18px} .ng{color:#b91c1c;font-weight:bold} .note{color:#555;font-size:11px}
  .seal{display:flex;gap:14px;align-items:center;border:1px solid #0f172a;border-radius:8px;padding:10px 14px;margin:0 0 16px;break-inside:avoid}
  .seal svg{width:88px;height:88px;flex:none} .seal b{font-size:13px} .mono{font-family:ui-monospace,monospace;font-size:10px;word-break:break-all}
  .draft{border:1px dashed #b45309;color:#92400e;border-radius:8px;padding:8px 12px;margin:0 0 16px}
  @media print{.noprint{display:none} body{margin:12mm}} @media(max-width:640px){body{margin:12px} table{display:block;overflow-x:auto}}
</style></head><body>
${seal ? "" : `<button class="noprint" onclick="print()" style="float:right;padding:6px 12px">印刷 / PDF保存</button>`}
<h1>巡回・点検 月次報告書（${esc(month)}）${seal && seal.number > 1 ? ` 第${seal.number}版` : ""}</h1>
<div class="meta">${esc(site.org_name)}　現場: ${esc(site.name)}${site.address ? `（${esc(site.address)}）` : ""}　${seal ? "発行" : "出力"}日時: ${esc(fmt(seal?.issuedAt ?? now()))}${partial ? "　※月の途中の集計です" : ""}</div>
${
  seal
    ? `<div class="seal">${qrSvg(seal.verifyUrl, { margin: 0 })}<div><b>この報告書は、QRコードから原本と照合できます</b><div>発行時の内容と、もとになった記録 ${seal.records} 件が、あとから書き換えられていないかをその場で確認できます。</div><div class="mono">${esc(seal.verifyUrl)}</div><div class="mono">照合コード ${esc(seal.recordsHash.slice(0, 16))} ／ 封印番号 ${seal.headSeq}</div></div></div>`
    : `<div class="draft">これは確認用のプレビューです。提出するときは「報告書を発行」を使うと、受け取った側がQRコードで原本と照合できる報告書になります。</div>`
}
<div class="kpi">
  <div>予定の実施率<b class="${summary.scheduleMissed ? "ng" : ""}">${summary.scheduleRate === null ? "—" : `${summary.scheduleRate}%`}</b><span class="note">${summary.scheduleRate === null ? "予定の登録なし" : `実施 ${summary.scheduleDone} ／ 未実施 ${summary.scheduleMissed}`}</span></div>
  <div>点検件数<b>${summary.inspections}</b></div>
  <div>異常・要フォロー<b class="${summary.ng ? "ng" : ""}">${summary.ng}</b></div>
  <div>巡回完了<b>${summary.patrolsCompleted} / ${summary.patrols}</b></div>
  <div>ヒヤリハット<b>${summary.incidents}</b></div>
  <div>是正対応<b>${summary.actionsClosed} / ${d.actions.length}</b><span class="note">完了 ／ 対象</span></div>
  <div>タッチ・読取の記録<b>${d.taps.n}</b><span class="note">高 ${d.taps.high} ／ 中 ${d.taps.medium} ／ 低 ${d.taps.low}</span></div>
</div>
<p class="note">※ 証明レベルは、現地にいたことをどの程度確かめられるかの目安です。「高」はタグの暗号チップがタッチのたびに作る一回限りの署名を確認したもの、「中」はタグ固有番号の一致を確認したもの、「低」はQRコードまたはURLからの記録です。</p>

${
  summary.scheduleRate !== null || d.missed.length
    ? `<h2>予定どおりに実施できなかったもの</h2>${
        d.missed.length ? table(["予定", "期限", "状態", "理由・補足"], d.missed.map((m) => tr(`${esc(fmt(m.due_from as number))}<br>${esc(m.name)}`, esc(fmt(m.due_to as number)), mark(m.status === "missed", m.status === "missed" ? "未実施" : "対象外"), esc(m.note)))) : `<p>すべて期限内に実施しました。</p>`
      }`
    : ""
}

<h2>是正対応</h2>
${table(
  ["発生", "内容", "担当", "期限", "状態", "対応内容"],
  d.actions.map((a) =>
    tr(esc(fmtDay(a.created_at as number)), esc(a.title), esc(a.assignee ?? "未定"), esc(fmtDay(a.due_at as number)), mark(a.status === "open", esc(ACTION[a.status as string])), a.done_at ? `${esc(fmt(a.done_at as number))} ${esc(a.done_by)}${a.done_on_site ? "（現地で記録）" : ""}<div class="note">${esc(a.done_note)}</div>` : "—")
  )
)}

<h2>点検記録</h2>
${table(
  ["日時", "設備", "結果", "担当", "所要", "証明", "所見"],
  d.insp.map((i) =>
    tr(
      esc(fmt(i.completed_at as number)),
      esc(i.equipment),
      mark(i.result !== "ok", esc(RESULT[i.result as string] ?? i.result)),
      esc(i.user_name),
      i.started_at ? `${Math.max(1, Math.round(((i.completed_at as number) - (i.started_at as number)) / 60000))}分` : "—",
      esc(ASSURANCE[i.assurance as string] ?? "—"),
      `${esc(i.note)}${parseJson<string[]>(i.photo_keys_json as string, []).length ? `<div class="note">写真 ${parseJson<string[]>(i.photo_keys_json as string, []).length}枚</div>` : ""}`
    )
  )
)}

<h2>巡回記録</h2>
${table(
  ["開始", "終了", "ルート", "担当", "到達地点", "状態"],
  d.patrols.map((p) => tr(esc(fmt(p.started_at as number)), esc(fmt(p.finished_at as number)), esc(p.route), esc(p.user_name), `${p.visited}/${p.total}`, mark(p.status !== "completed", p.status === "completed" ? "完了" : p.status === "abandoned" ? "中断" : "実施中")))
)}

<h2>ヒヤリハット・安全イベント</h2>
${table(
  ["日時", "区分", "重要度", "内容", "関係者", "場所"],
  d.incidents.map((i) => tr(esc(fmt(i.occurred_at as number)), esc(SOURCE[i.source as string] ?? i.source), mark(i.severity === "danger", esc(SEV[i.severity as string])), `${esc(i.title)}${i.note ? `<div class="note">${esc(i.note)}</div>` : ""}`, esc(i.user_name ?? "—"), esc(i.zone ?? "—")))
)}
<p class="note" style="margin-top:24px">Intent-Trace により自動生成</p>
</body></html>`;
  return { html, summary, siteName: site.name, orgName: site.org_name };
}

export interface IssueRow {
  id: string;
  org_id: string;
  site_id: string;
  month: string;
  number: number;
  r2_key: string;
  doc_hash: string;
  records_hash: string;
  records: number;
  head_seq: number;
  summary_json: string;
  auto: number;
  issued_at: number;
  revoked_at: number | null;
}

/** 発行: 記録を封印 → 対象記録のハッシュを計算 → 報告書を保存 */
export async function issueReport(env: Env, a: { orgId: string; siteId: string; month: string; userId: string | null; origin: string; auto?: boolean }) {
  const { from, to } = monthRange(a.month);
  if (from > now()) fail(422, "まだ始まっていない月の報告書は発行できません");
  await settleSlots(env, a.orgId);
  if (!(await sealAll(env))) fail(409, "記録の封印処理が混み合っています。10分ほどおいてからもう一度お試しください", "sealing");
  const head = await ledgerHead(env, a.orgId);
  const rec = await recordsHash(env, a.siteId, from, to, head.seq);
  const prev = await env.DB.prepare("SELECT MAX(number) AS n FROM report_issues WHERE site_id = ? AND month = ?").bind(a.siteId, a.month).first<{ n: number | null }>();
  const seal: Seal = { id: randomToken(16), number: (prev?.n ?? 0) + 1, issuedAt: now(), records: rec.count, recordsHash: rec.hash, headSeq: head.seq, verifyUrl: "" };
  seal.verifyUrl = `${a.origin}/v/${seal.id}`;
  const r = await buildReport(env, a.orgId, a.siteId, a.month, seal);
  const key = `org/${a.orgId}/issued/${newId()}.html`;
  await env.FILES.put(key, r.html, { httpMetadata: { contentType: "text/html; charset=utf-8" }, customMetadata: { orgId: a.orgId } });
  await env.DB.prepare(
    `INSERT INTO report_issues (id, org_id, site_id, month, number, r2_key, doc_hash, records_hash, records, head_seq, head_hash, summary_json, auto, issued_by, issued_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
  )
    .bind(seal.id, a.orgId, a.siteId, a.month, seal.number, key, await sha256Hex(r.html), rec.hash, rec.count, head.seq, head.hash === GENESIS ? null : head.hash, JSON.stringify(r.summary), a.auto ? 1 : 0, a.userId, seal.issuedAt)
    .run();
  await audit(env, a.orgId, a.userId, "report.issue", "report", seal.id, { siteId: a.siteId, month: a.month, number: seal.number, auto: !!a.auto });
  return { id: seal.id, number: seal.number, url: seal.verifyUrl, siteName: r.siteName, orgName: r.orgName, summary: r.summary };
}

/** 発行済み報告書の照合 */
export async function verifyIssue(env: Env, id: string) {
  const i = await env.DB.prepare(
    `SELECT r.*, s.name AS site_name, o.name AS org_name, (SELECT MAX(number) FROM report_issues x WHERE x.site_id = r.site_id AND x.month = r.month AND x.revoked_at IS NULL) AS latest
       FROM report_issues r JOIN sites s ON s.id = r.site_id JOIN organizations o ON o.id = r.org_id WHERE r.id = ?`
  )
    .bind(id)
    .first<IssueRow & { site_name: string; org_name: string; latest: number | null }>();
  if (!i) return null;
  const base = { orgName: i.org_name, siteName: i.site_name, month: i.month, number: i.number, issuedAt: i.issued_at, auto: !!i.auto, revokedAt: i.revoked_at, latest: i.latest, records: i.records, code: i.records_hash.slice(0, 16), headSeq: i.head_seq };
  if (i.revoked_at) return { ...base, summary: null, documentOk: null, recordsOk: null };
  const { from, to } = monthRange(i.month);
  const obj = await env.FILES.get(i.r2_key);
  const [docHash, rec] = await Promise.all([obj ? obj.text().then(sha256Hex) : Promise.resolve(null), recordsHash(env, i.site_id, from, to, i.head_seq)]);
  return { ...base, summary: parseJson<ReportSummary | null>(i.summary_json, null), documentOk: docHash === i.doc_hash, recordsOk: rec.count === i.records && rec.hash === i.records_hash };
}

/** 毎月1日8時以降: 前月分を発行し、登録された宛先へメールで送る（1回の実行で2現場まで） */
export async function autoSendReports(env: Env) {
  const t = now();
  const p = jstParts(t);
  if (p.d > 5 || (p.d === 1 && p.h < 8)) return 0;
  const cfg = await getNotifyConfig(env);
  if (!cfg.baseUrl || cfg.provider === "none" || !cfg.emailApiKey || !cfg.from) return 0;
  const month = jstMonth(monthRange(jstMonth(t)).from - DAY);
  const { results } = await env.DB.prepare(
    `SELECT rr.site_id, rr.org_id, json_group_array(json_object('email', rr.email, 'name', rr.name)) AS rcpt
       FROM report_recipients rr JOIN organizations o ON o.id = rr.org_id JOIN plans p ON p.code = o.plan
      WHERE o.status = 'active' AND p.features_json LIKE '%"auto_report"%'
        AND NOT EXISTS (SELECT 1 FROM notification_outbox n WHERE n.event_type = 'monthly_report' AND n.ref_id = rr.site_id || ':' || ?)
      GROUP BY rr.site_id LIMIT 2`
  )
    .bind(month)
    .all<{ site_id: string; org_id: string; rcpt: string }>();
  for (const s of results) {
    const r = await issueReport(env, { orgId: s.org_id, siteId: s.site_id, month, userId: null, origin: cfg.baseUrl, auto: true });
    const m = r.summary;
    const [y, mm] = month.split("-");
    const title = `${r.siteName} ${y}年${Number(mm)}月 巡回・点検報告書`;
    const tpl = emailTemplate(
      cfg,
      title,
      [
        `${r.orgName} より、${r.siteName} の月次報告書をお届けします。`,
        "",
        m.scheduleRate === null ? "" : `予定の実施率: ${m.scheduleRate}%（実施 ${m.scheduleDone} ／ 未実施 ${m.scheduleMissed}）`,
        `点検: ${m.inspections}件（異常・要フォロー ${m.ng}件）　巡回: ${m.patrolsCompleted}件完了`,
        `是正対応: 完了 ${m.actionsClosed}件 ／ 未対応 ${m.actionsOpen}件`,
        "",
        `配信の停止は、${r.orgName} のご担当者へお申し付けください。`
      ].filter((l, i, a) => l || a[i - 1]),
      { label: "報告書を開く", url: r.url }
    );
    await notify(
      env,
      (JSON.parse(s.rcpt) as { email: string; name: string | null }[]).map((x) => ({ orgId: s.org_id, channel: "email" as const, to: x.email, toLabel: x.name, eventType: "monthly_report", refId: `${s.site_id}:${month}`, subject: `【${r.orgName}】${title}`, body: tpl.text, html: tpl.html })),
      cfg
    );
  }
  return results.length;
}
