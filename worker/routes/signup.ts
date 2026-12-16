// LP からのセルフ登録（30日間の無料トライアル）。運営の手を介さずに管理画面まで入れる
import { z } from "zod";
import { createRouter, body, fail, newId, now, audit } from "../lib/app";
import { issueSession } from "../lib/auth";
import { hashPassword } from "../lib/crypto";
import { sendWelcomeMail } from "../lib/mailers";
import { emailTemplate, notify, type Message } from "../lib/notify";
import { opsRecipients } from "../lib/monitor";
import { TERMS_VERSION } from "../../shared/types";

const r = createRouter();
const DAY = 86400_000;
const TRIAL_DAYS = 30;
const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function orgCode() {
  const b = crypto.getRandomValues(new Uint8Array(5));
  return "T" + Array.from(b, (x) => CODE_CHARS[x % CODE_CHARS.length]).join("");
}

r.get("/status", async (c) => {
  const s = await c.env.DB.prepare("SELECT value FROM platform_settings WHERE key = 'self_signup'").first<{ value: string }>();
  return c.json({ open: (s?.value ?? "on") !== "off", trialDays: TRIAL_DAYS, termsVersion: TERMS_VERSION });
});

r.post("/", async (c) => {
  const s = await c.env.DB.prepare("SELECT value FROM platform_settings WHERE key = 'self_signup'").first<{ value: string }>();
  if ((s?.value ?? "on") === "off") fail(403, "現在、お申し込みフォームからの登録を停止しています。お問い合わせフォームからご連絡ください");
  const b = await body(
    c,
    z.object({
      companyName: z.string().trim().min(1, "会社名を入力してください").max(100),
      name: z.string().trim().min(1, "お名前を入力してください").max(60),
      email: z.string().trim().email("メールアドレスの形式が正しくありません").max(200),
      password: z.string().min(8, "パスワードは8文字以上にしてください").max(128),
      phone: z.string().trim().max(30).optional(),
      industry: z.string().trim().max(40).optional(),
      siteName: z.string().trim().max(60).optional(),
      agree: z.literal(true, { message: "利用規約とプライバシーポリシーへの同意が必要です" }),
      termsVersion: z.string(),
      website: z.string().max(0).optional() // ボット対策（画面には表示しない欄）
    })
  );
  if (b.termsVersion !== TERMS_VERSION) fail(409, "利用規約が更新されています。画面を再読み込みしてください");

  // 同じ接続元からの大量登録を防ぐ（1日5件まで）
  const ip = c.req.header("cf-connecting-ip") ?? "unknown";
  const rk = `rl:signup:${ip}`;
  const n = Number((await c.env.CACHE.get(rk)) ?? 0);
  if (n >= 5) fail(429, "お申し込みが集中しています。時間をおいて再度お試しいただくか、お問い合わせフォームからご連絡ください");
  await c.env.CACHE.put(rk, String(n + 1), { expirationTtl: 86400 });

  const email = b.email.toLowerCase();
  if (await c.env.DB.prepare("SELECT 1 FROM users WHERE email = ?").bind(email).first())
    fail(409, "このメールアドレスは既に登録されています。ログイン画面の「パスワードを忘れた方」から再設定できます");

  const orgId = newId();
  const adminId = newId();
  const t = now();
  const trialEndsAt = t + TRIAL_DAYS * DAY;
  const passwordHash = await hashPassword(b.password);
  let code = "";
  for (let i = 0; i < 5 && !code; i++) {
    const candidate = orgCode();
    try {
      await c.env.DB.batch([
        c.env.DB.prepare(
          `INSERT INTO organizations (id, code, name, plan, status, trial_ends_at, contact_name, contact_email, contact_phone, billing_email, signup_source, industry,
                                      terms_version, terms_accepted_at, terms_accepted_by, created_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
        ).bind(orgId, candidate, b.companyName, "trial", "trial", trialEndsAt, b.name, email, b.phone || null, email, "self", b.industry || null, TERMS_VERSION, t, adminId, t),
        c.env.DB.prepare("INSERT INTO sites (id, org_id, name, created_at) VALUES (?,?,?,?)").bind(newId(), orgId, b.siteName || "本社", t),
        c.env.DB.prepare("INSERT INTO users (id, org_id, role, name, email, employee_code, password_hash, created_at) VALUES (?,?,?,?,?,?,?,?)").bind(
          adminId,
          orgId,
          "admin",
          b.name,
          email,
          "admin",
          passwordHash,
          t
        )
      ]);
      code = candidate;
    } catch (e) {
      // 会社コードの衝突なら再試行。メールの重複（同時登録）は即エラー
      if (await c.env.DB.prepare("SELECT 1 FROM users WHERE email = ?").bind(email).first()) fail(409, "このメールアドレスは既に登録されています");
      if (i === 4) throw e;
    }
  }

  await audit(c.env, orgId, adminId, "org.self_signup", "organization", orgId, { industry: b.industry ?? null, termsVersion: TERMS_VERSION });

  // 案内メール（失敗しても登録は完了させる）と、運営への通知
  const mail = await sendWelcomeMail(c.env, c.req.url, { orgId, to: email, name: b.name, orgName: b.companyName, orgCode: code, password: null, trialEndsAt }).catch(() => "failed");
  try {
    const { cfg, recipients } = await opsRecipients(c.env);
    const tpl = emailTemplate(
      cfg,
      "新しいトライアル登録",
      [`会社名: ${b.companyName}`, `担当者: ${b.name}（${email}）`, `電話: ${b.phone || "-"}`, `業種: ${b.industry || "-"}`, `会社コード: ${code}`, "", "24時間以内にお礼とデモのご案内を送りましょう。"],
      cfg.baseUrl ? { label: "テナントを確認する", url: `${cfg.baseUrl}/ops/tenants/${orgId}` } : undefined
    );
    const msgs: Message[] = recipients.map((r) => ({ orgId: null, channel: "email", to: r.email, toLabel: r.name, eventType: "ops_signup", refId: orgId, subject: `【Intent-Trace 運営】トライアル登録: ${b.companyName}`, body: tpl.text, html: tpl.html }));
    await notify(c.env, msgs, cfg);
  } catch (e) {
    console.error("signup ops notify failed", e);
  }

  await issueSession(c, { id: adminId, orgId, role: "admin", name: b.name }, { tokenVersion: 0 });
  return c.json({ ok: true, orgCode: code, trialEndsAt, mailStatus: mail });
});

export default r;
