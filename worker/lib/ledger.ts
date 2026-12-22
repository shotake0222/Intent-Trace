// 記録の封印: 会社ごとに、記録のハッシュを1本の鎖としてつなぐ。
// あとから記録を書き換え・削除すると、鎖または発行済み報告書のハッシュと合わなくなる。
import { sha256Hex } from "./crypto";
import { now } from "./app";

export type SealKind = "tap" | "inspection" | "incident" | "action";

interface Source {
  table: string;
  at: string;
  /** 封印対象の列。順番を変えると過去の封印と合わなくなるため、追加・並べ替えはしないこと */
  cols: string[];
}
const SRC: Record<SealKind, Source> = {
  tap: { table: "tap_events", at: "occurred_at", cols: ["id", "org_id", "site_id", "zone_id", "tag_id", "user_id", "source", "assurance", "purpose", "occurred_at", "received_at", "offline"] },
  inspection: { table: "inspections", at: "completed_at", cols: ["id", "org_id", "site_id", "equipment_id", "user_id", "tap_event_id", "result", "checklist_json", "note", "photo_keys_json", "started_at", "completed_at"] },
  incident: { table: "incidents", at: "occurred_at", cols: ["id", "org_id", "site_id", "zone_id", "source", "severity", "user_id", "equipment_id", "title", "note", "photo_keys_json", "occurred_at", "received_at"] },
  action: { table: "action_events", at: "at", cols: ["id", "action_id", "org_id", "site_id", "type", "user_id", "note", "photo_keys_json", "at"] }
};
export const SEAL_KINDS = Object.keys(SRC) as SealKind[];

const jsonExpr = (k: SealKind, alias: string) => `json_array('${k}',${SRC[k].cols.map((c) => `${alias}.${c}`).join(",")})`;
export const chainHash = (prev: string, seq: number, recordHash: string) => sha256Hex(`${prev}|${seq}|${recordHash}`);
export const GENESIS = "0".repeat(64);

/** 未封印の記録を封印する。1回あたり limit 件ずつ（各種類） */
export async function sealRecords(env: Env, limit = 150): Promise<number> {
  let total = 0;
  for (const kind of SEAL_KINDS) {
    const s = SRC[kind];
    const { results } = await env.DB.prepare(
      `SELECT r.rowid AS rid, r.id, r.org_id, r.site_id, r.${s.at} AS at, ${jsonExpr(kind, "r")} AS j
         FROM ${s.table} r
        WHERE r.rowid > (SELECT last_rowid FROM ledger_marks WHERE kind = '${kind}')
          AND NOT EXISTS (SELECT 1 FROM ledger l WHERE l.kind = '${kind}' AND l.ref_id = r.id)
        ORDER BY r.rowid LIMIT ?`
    )
      .bind(limit)
      .all<{ rid: number; id: string; org_id: string; site_id: string; at: number; j: string }>();
    if (!results.length) continue;
    const { results: heads } = await env.DB.prepare(
      `SELECT l.org_id, l.seq, l.hash FROM json_each(?) o JOIN ledger l ON l.org_id = o.value AND l.seq = (SELECT MAX(seq) FROM ledger WHERE org_id = o.value)`
    )
      .bind(JSON.stringify([...new Set(results.map((r) => r.org_id))]))
      .all<{ org_id: string; seq: number; hash: string }>();
    const head = new Map(heads.map((h) => [h.org_id, h]));
    const rows: unknown[][] = [];
    for (const r of results) {
      const h = head.get(r.org_id) ?? { org_id: r.org_id, seq: 0, hash: GENESIS };
      const recordHash = await sha256Hex(r.j);
      const seq = h.seq + 1;
      const hash = await chainHash(h.hash, seq, recordHash);
      rows.push([r.org_id, seq, r.site_id, r.id, r.at, recordHash, hash]);
      head.set(r.org_id, { org_id: r.org_id, seq, hash });
    }
    try {
      // 連番の一意制約により、同時に2つ動いても片方は全体が取り消される
      await env.DB.batch([
        env.DB.prepare(
          `INSERT INTO ledger (org_id, seq, site_id, kind, ref_id, at, record_hash, hash, sealed_at)
           SELECT json_extract(value,'$[0]'), json_extract(value,'$[1]'), json_extract(value,'$[2]'), '${kind}', json_extract(value,'$[3]'), json_extract(value,'$[4]'), json_extract(value,'$[5]'), json_extract(value,'$[6]'), ?
             FROM json_each(?)`
        ).bind(now(), JSON.stringify(rows)),
        env.DB.prepare(`UPDATE ledger_marks SET last_rowid = MAX(last_rowid, ?) WHERE kind = '${kind}'`).bind(results[results.length - 1].rid)
      ]);
      total += results.length;
    } catch (e) {
      if (!String(e).includes("UNIQUE")) throw e;
    }
  }
  return total;
}

/** 報告書の発行前など、溜まっている分をまとめて封印する */
export async function sealAll(env: Env, maxRounds = 12) {
  for (let i = 0; i < maxRounds; i++) if (!(await sealRecords(env, 500))) return true;
  return false;
}

export async function ledgerHead(env: Env, orgId: string) {
  return (await env.DB.prepare("SELECT seq, hash, sealed_at FROM ledger WHERE org_id = ? ORDER BY seq DESC LIMIT 1").bind(orgId).first<{ seq: number; hash: string; sealed_at: number }>()) ?? { seq: 0, hash: GENESIS, sealed_at: 0 };
}

const recordCase = (l: string) =>
  `CASE ${l}.kind ${SEAL_KINDS.map((k) => `WHEN '${k}' THEN (SELECT ${jsonExpr(k, "r")} FROM ${SRC[k].table} r WHERE r.id = ${l}.ref_id)`).join(" ")} END`;

/** 期間内の封印済み記録（現在の内容）をまとめたハッシュ。1件でも変わる・消えると値が変わる */
export async function recordsHash(env: Env, siteId: string, from: number, to: number, headSeq: number) {
  const { results } = await env.DB.prepare(`SELECT l.seq, ${recordCase("l")} AS j FROM ledger l WHERE l.site_id = ? AND l.at BETWEEN ? AND ? AND l.seq <= ? ORDER BY l.seq`)
    .bind(siteId, from, to, headSeq)
    .all<{ seq: number; j: string | null }>();
  return { count: results.length, hash: await sha256Hex(results.map((r) => `${r.seq}:${r.j ?? "MISSING"}`).join("\n")) };
}

/** 鎖の検査（afterSeq の続きから limit 件）。壊れていれば最初の箇所を返す */
export async function verifyChain(env: Env, orgId: string, afterSeq: number, limit = 400) {
  const prev = afterSeq ? await env.DB.prepare("SELECT hash FROM ledger WHERE org_id = ? AND seq = ?").bind(orgId, afterSeq).first<{ hash: string }>() : { hash: GENESIS };
  const { results } = await env.DB.prepare(`SELECT l.seq, l.kind, l.at, l.record_hash, l.hash, ${recordCase("l")} AS j FROM ledger l WHERE l.org_id = ? AND l.seq > ? ORDER BY l.seq LIMIT ?`)
    .bind(orgId, afterSeq, limit)
    .all<{ seq: number; kind: SealKind; at: number; record_hash: string; hash: string; j: string | null }>();
  let hash = prev?.hash ?? "";
  let seq = afterSeq;
  for (const r of results) {
    const problem =
      r.seq !== seq + 1 ? "封印の抜け" : r.j === null ? "記録の削除" : (await sha256Hex(r.j)) !== r.record_hash ? "記録の書き換え" : (await chainHash(hash, r.seq, r.record_hash)) !== r.hash ? "封印の書き換え" : null;
    if (problem) return { ok: false as const, checked: r.seq, done: true, broken: { seq: r.seq, kind: r.kind, at: r.at, problem } };
    hash = r.hash;
    seq = r.seq;
  }
  return { ok: true as const, checked: seq, done: results.length < limit, broken: null };
}
