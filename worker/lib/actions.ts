// 是正対応: 点検の異常・ヒヤリハットを「誰が・いつまでに・どう直したか」まで追う
import { newId, now, raiseAlert } from "./app";
import { DAY } from "./time";
import { pushToUser } from "./webpush";

export interface NewAction {
  orgId: string;
  siteId: string;
  source: "inspection" | "incident" | "manual";
  sourceId: string | null;
  equipmentId: string | null;
  title: string;
  detail: string | null;
  priority: "normal" | "high";
  assigneeId?: string | null;
  dueAt?: number | null;
  beforePhotos: string[];
  createdBy: string | null;
}

export const defaultDue = (p: "normal" | "high") => now() + (p === "high" ? 3 : 14) * DAY;

/** 元になる記録と同じ batch で実行し、記録が保存されたときだけ是正対応も作られるようにする */
export function actionStatements(env: Env, a: NewAction): { id: string; stmts: D1PreparedStatement[] } {
  const id = newId();
  const t = now();
  const src = a.source === "inspection" ? "inspections" : a.source === "incident" ? "incidents" : null;
  const guard = src ? `WHERE EXISTS (SELECT 1 FROM ${src} WHERE id = ?)` : "";
  const g = src ? [a.sourceId] : [];
  const photos = JSON.stringify(a.beforePhotos);
  return {
    id,
    stmts: [
      env.DB.prepare(
        `INSERT INTO actions (id, org_id, site_id, source, source_id, equipment_id, title, detail, priority, assignee_id, due_at, before_photos_json, created_by, created_at)
         SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,? ${guard}`
      ).bind(id, a.orgId, a.siteId, a.source, a.sourceId, a.equipmentId, a.title.slice(0, 200), a.detail, a.priority, a.assigneeId ?? null, a.dueAt === undefined ? defaultDue(a.priority) : a.dueAt, photos, a.createdBy, t, ...g),
      env.DB.prepare(`INSERT INTO action_events (id, action_id, org_id, site_id, type, user_id, note, photo_keys_json, at) SELECT ?,?,?,?,'created',?,?,?,? ${guard}`).bind(newId(), id, a.orgId, a.siteId, a.createdBy, a.title.slice(0, 200), photos, t, ...g)
    ]
  };
}

export const eventStatement = (env: Env, e: { actionId: string; orgId: string; siteId: string; type: string; userId: string; note?: string | null; photos?: string[] }) =>
  env.DB.prepare("INSERT INTO action_events (id, action_id, org_id, site_id, type, user_id, note, photo_keys_json, at) VALUES (?,?,?,?,?,?,?,?,?)").bind(newId(), e.actionId, e.orgId, e.siteId, e.type, e.userId, e.note ?? null, JSON.stringify(e.photos ?? []), now());

export async function notifyAssignee(env: Env, userId: string, title: string, dueAt: number | null) {
  const due = dueAt ? `期限 ${new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric" }).format(dueAt)}` : "期限なし";
  await pushToUser(env, userId, { title: "是正対応の担当になりました", body: `${title}（${due}）`, url: "/actions", tag: "action" });
}

/** 期限を過ぎた是正対応を現場ごとに1通で知らせる（1件につき1回） */
export async function alertOverdueActions(env: Env, maxSites = 5) {
  const { results } = await env.DB.prepare(
    `SELECT a.id, a.org_id, a.site_id, a.title, a.assignee_id FROM actions a JOIN organizations o ON o.id = a.org_id
      WHERE a.status = 'open' AND a.due_at < ? AND a.overdue_alerted_at IS NULL AND o.status IN ('active','trial') ORDER BY a.due_at LIMIT 100`
  )
    .bind(now())
    .all<{ id: string; org_id: string; site_id: string; title: string; assignee_id: string | null }>();
  const bySite = new Map<string, typeof results>();
  for (const r of results) bySite.set(r.site_id, [...(bySite.get(r.site_id) ?? []), r]);
  for (const [siteId, list] of [...bySite].slice(0, maxSites)) {
    await env.DB.prepare("UPDATE actions SET overdue_alerted_at = ? WHERE id IN (SELECT value FROM json_each(?))").bind(now(), JSON.stringify(list.map((l) => l.id))).run();
    await raiseAlert(env, {
      orgId: list[0].org_id,
      siteId,
      type: "action_overdue",
      severity: "warning",
      refId: list[0].id,
      message: `是正対応が期限を過ぎています: ${list.slice(0, 3).map((l) => `「${l.title}」`).join("、")}${list.length > 3 ? ` ほか${list.length - 3}件` : ""}`
    });
    for (const uid of [...new Set(list.map((l) => l.assignee_id).filter((x): x is string => !!x))].slice(0, 3))
      await pushToUser(env, uid, { title: "是正対応の期限を過ぎています", body: list.filter((l) => l.assignee_id === uid).map((l) => l.title).join("、"), url: "/actions", tag: "action-overdue" });
  }
}
