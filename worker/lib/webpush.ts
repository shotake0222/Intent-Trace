// プッシュ通知（RFC 8291 / 8292）。外部サービスの契約なしで、登録した端末へ直接届く。
import { b64url, b64urlDecode, enc, openSecret, sealSecret } from "./crypto";
import { newId, now } from "./app";

const concat = (...a: Uint8Array[]) => {
  const out = new Uint8Array(a.reduce((n, x) => n + x.length, 0));
  let o = 0;
  for (const x of a) {
    out.set(x, o);
    o += x.length;
  }
  return out;
};
async function hmac(key: Uint8Array, data: Uint8Array) {
  const k = await crypto.subtle.importKey("raw", key as BufferSource, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, data as BufferSource));
}
const ECDH = { name: "ECDH", namedCurve: "P-256" } as const;

/** 本文を購読端末だけが読める形に暗号化（aes128gcm） */
export async function encryptPayload(plain: Uint8Array, p256dh: string, auth: string, test?: { salt: Uint8Array; keys: CryptoKeyPair }) {
  const uaPublic = b64urlDecode(p256dh);
  const salt = test?.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const keys = test?.keys ?? ((await crypto.subtle.generateKey(ECDH, true, ["deriveBits"])) as CryptoKeyPair);
  const asPublic = new Uint8Array((await crypto.subtle.exportKey("raw", keys.publicKey)) as ArrayBuffer);
  const uaKey = await crypto.subtle.importKey("raw", uaPublic as BufferSource, ECDH, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey } as unknown as SubtleCryptoDeriveKeyAlgorithm, keys.privateKey, 256));
  const ikm = await hmac(await hmac(b64urlDecode(auth), shared), concat(enc.encode("WebPush: info\0"), uaPublic, asPublic, new Uint8Array([1])));
  const prk = await hmac(salt, ikm);
  const cek = (await hmac(prk, enc.encode("Content-Encoding: aes128gcm\0\x01"))).slice(0, 16);
  const nonce = (await hmac(prk, enc.encode("Content-Encoding: nonce\0\x01"))).slice(0, 12);
  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, concat(plain, new Uint8Array([2])) as BufferSource));
  return concat(salt, new Uint8Array([0, 0, 16, 0]), new Uint8Array([asPublic.length]), asPublic, ct);
}

interface Vapid {
  publicKey: string;
  jwk: JsonWebKey;
}
/** サーバーの署名鍵。初回に自動生成し、秘密鍵は封印して保存 */
export async function getVapid(env: Env): Promise<Vapid> {
  const read = () => env.DB.prepare("SELECT value FROM platform_settings WHERE key = 'secret:vapid'").first<{ value: string }>();
  let row = await read();
  if (!row) {
    const k = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const v: Vapid = { publicKey: b64url(new Uint8Array((await crypto.subtle.exportKey("raw", k.publicKey)) as ArrayBuffer)), jwk: (await crypto.subtle.exportKey("jwk", k.privateKey)) as JsonWebKey };
    await env.DB.prepare("INSERT OR IGNORE INTO platform_settings (key, value) VALUES ('secret:vapid', ?)").bind(await sealSecret(JSON.stringify(v), env.TAG_KEY_SECRET)).run();
    row = await read();
  }
  return JSON.parse(await openSecret(row!.value, env.TAG_KEY_SECRET)) as Vapid;
}

export async function vapidHeader(v: Vapid, endpoint: string, sub: string) {
  const part = (o: unknown) => b64url(enc.encode(JSON.stringify(o)));
  const data = `${part({ typ: "JWT", alg: "ES256" })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub })}`;
  const key = await crypto.subtle.importKey("jwk", { kty: "EC", crv: "P-256", x: v.jwk.x, y: v.jwk.y, d: v.jwk.d }, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, enc.encode(data)));
  return `vapid t=${data}.${b64url(sig)}, k=${v.publicKey}`;
}

/** 送信先はブラウザ各社の配信サーバーに限る（任意のURLへ送らせない） */
export function isPushEndpoint(url: string) {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && !u.port && /(^|\.)(fcm\.googleapis\.com|push\.services\.mozilla\.com|push\.apple\.com|notify\.windows\.com)$/.test(u.hostname);
  } catch {
    return false;
  }
}

export interface PushMessage {
  title: string;
  body: string;
  url: string;
  tag?: string;
  urgent?: boolean;
}

interface SubRow {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

async function pushOne(env: Env, vapid: Vapid, contact: string, s: SubRow, m: PushMessage) {
  const body = await encryptPayload(enc.encode(JSON.stringify(m)), s.p256dh, s.auth);
  const send = async () =>
    fetch(s.endpoint, {
      method: "POST",
      headers: { authorization: await vapidHeader(vapid, s.endpoint, contact), "content-encoding": "aes128gcm", "content-type": "application/octet-stream", ttl: m.urgent ? "3600" : "43200", urgency: m.urgent ? "high" : "normal" },
      body: body as BodyInit,
      signal: AbortSignal.timeout(6000)
    });
  try {
    let r = await send();
    if (r.status >= 500 || r.status === 429) r = await send();
    if (r.status === 404 || r.status === 410) {
      await env.DB.prepare("DELETE FROM push_subscriptions WHERE id = ?").bind(s.id).run();
      return false;
    }
    if (!r.ok) throw new Error(`${r.status} ${(await r.text()).slice(0, 200)}`);
    await env.DB.prepare("UPDATE push_subscriptions SET last_ok_at = ?, last_error = NULL WHERE id = ?").bind(now(), s.id).run();
    return true;
  } catch (e) {
    await env.DB.prepare("UPDATE push_subscriptions SET last_error = ? WHERE id = ?").bind(String(e).slice(0, 300), s.id).run();
    return false;
  }
}

async function pushRows(env: Env, rows: SubRow[], m: PushMessage) {
  if (!rows.length) return { targets: 0, sent: 0 };
  const vapid = await getVapid(env);
  const base = await env.DB.prepare("SELECT value FROM platform_settings WHERE key = 'app_base_url'").first<{ value: string }>();
  const res = await Promise.all(rows.map((s) => pushOne(env, vapid, base?.value || "https://intent-trace.example", s, m)));
  return { targets: rows.length, sent: res.filter(Boolean).length };
}

const MAX = 15;
/** 指定した人の端末へ（通知の失敗で本処理は止めない） */
export async function pushToUser(env: Env, userId: string, m: PushMessage) {
  try {
    const { results } = await env.DB.prepare("SELECT p.id, p.endpoint, p.p256dh, p.auth FROM push_subscriptions p JOIN users u ON u.id = p.user_id WHERE p.user_id = ? AND u.active = 1 ORDER BY p.created_at DESC LIMIT 5").bind(userId).all<SubRow>();
    return await pushRows(env, results, m);
  } catch (e) {
    console.error("pushToUser failed", e);
    return { targets: 0, sent: 0 };
  }
}
/** 会社の管理者・現場監督の端末へ */
export const pushToManagers = (env: Env, orgId: string, m: PushMessage) => pushToRoles(env, orgId, "'admin','manager'", m);
export const pushToWorkers = (env: Env, orgId: string, m: PushMessage) => pushToRoles(env, orgId, "'worker'", m);

async function pushToRoles(env: Env, orgId: string, roles: "'admin','manager'" | "'worker'", m: PushMessage) {
  try {
    const { results } = await env.DB.prepare(
      `SELECT p.id, p.endpoint, p.p256dh, p.auth FROM push_subscriptions p JOIN users u ON u.id = p.user_id
        WHERE p.org_id = ? AND u.active = 1 AND u.role IN (${roles}) ORDER BY p.last_ok_at DESC LIMIT ${MAX}`
    )
      .bind(orgId)
      .all<SubRow>();
    return await pushRows(env, results, m);
  } catch (e) {
    console.error("pushToRoles failed", e);
    return { targets: 0, sent: 0 };
  }
}

export async function saveSubscription(env: Env, u: { id: string; orgId: string }, s: { endpoint: string; p256dh: string; auth: string; label: string | null }) {
  await env.DB.prepare(
    `INSERT INTO push_subscriptions (id, org_id, user_id, endpoint, p256dh, auth, label, created_at) VALUES (?,?,?,?,?,?,?,?)
     ON CONFLICT(endpoint) DO UPDATE SET org_id = excluded.org_id, user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, label = excluded.label, last_error = NULL`
  )
    .bind(newId(), u.orgId, u.id, s.endpoint, s.p256dh, s.auth, s.label, now())
    .run();
}
