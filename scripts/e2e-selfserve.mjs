#!/usr/bin/env node
// LPからのお申し込み（有料）・QRから始める導入・モニター割引の結合テスト（ローカル、seed-demo・e2e-ops 後）
import { client } from "./lib.mjs";

const base = process.argv[2] ?? "http://127.0.0.1:5173";
let pass = 0, failed = 0;
const check = (n, ok, x) => (ok ? (pass++, console.log(`  ✓ ${n}`)) : (failed++, console.log(`  ✗ ${n}`, x === undefined ? "" : JSON.stringify(x))));
const ip = { "cf-connecting-ip": `198.51.100.${Math.floor(Math.random() * 250) + 1}` };

const ops = client(base);
await ops.post("/api/ops/login", { email: "ops@straid.example", password: "ops-password-123" });

console.log("セルフ登録");
const st = await client(base).get("/api/signup/status");
check("受付中・選べるのはスタンダードとプロ", st.open === true && st.plans.map((p) => p.code).join() === "standard,pro" && !!st.termsVersion, st);
const email = `self-${Date.now()}@example.com`;
const form = { companyName: "セルフ登録テスト株式会社", name: "山田 花子", email, password: "self-pass-1234", industry: "ビルメンテナンス・清掃", agree: true, termsVersion: st.termsVersion };
const anon = client(base);
check("同意なしは拒否", (await anon.req("POST", "/api/signup", { ...form, agree: false }, ip)).status === 422);
check("ボット欄に入力があれば拒否", (await anon.req("POST", "/api/signup", { ...form, website: "spam" }, ip)).status === 422);
check("古い規約の版は拒否", (await anon.req("POST", "/api/signup", { ...form, termsVersion: "1999-01-01" }, ip)).status === 409);
const t = client(base);
const r = await t.req("POST", "/api/signup", form, ip);
check("登録できる", r.status === 200 && /^T[A-Z2-9]{5}$/.test(r.data.orgCode), r.data);
const me = await t.get("/api/auth/me");
check("申込月から契約中（スタンダード）で管理者ログイン", me.role === "admin" && me.orgStatus === "active" && me.planName === "スタンダード" && me.termsAccepted === true && !me.trialEndsAt, me);
const pro = client(base);
const rp = await pro.req("POST", "/api/signup", { ...form, email: `pro-${Date.now()}@example.com`, plan: "pro" }, ip);
check("プランを選んで申し込める", rp.status === 200 && (await pro.get("/api/auth/me")).planName === "プロ", rp.data);
check("トライアル・エンタープライズは選べない", (await client(base).req("POST", "/api/signup", { ...form, email: `x${Date.now()}@example.com`, plan: "enterprise" }, ip)).status === 422);
check("同じメールは重複登録できない", (await client(base).req("POST", "/api/signup", form, ip)).status === 409);

console.log("はじめての設定");
let ob = await t.get("/api/admin/onboarding");
check("初期状態", ob.tags === 0 && ob.workers === 0 && ob.org_code === r.data.orgCode, ob);
const { sites } = await t.get("/api/admin/sites");
const bulk = await t.post("/api/admin/tags/bulk", { siteId: sites[0].id, labels: ["1F エントランス", "2F 給湯室", "屋上", "2F 給湯室"] });
check("QRをまとめて作成（重複は1件に）", bulk.count === 3, bulk);
const labels = await t.req("GET", `/api/admin/tags/labels?ids=${bulk.ids.join(",")}`);
check("ラベルを印刷できる", labels.status === 200 && typeof labels.data === "string" && labels.data.includes("2F 給湯室"));
const orgRow = (await ops.get("/api/ops/tenants")).find((x) => x.code === r.data.orgCode);
await ops.must("PATCH", `/api/ops/tenants/${orgRow.id}`, { maxTagsOverride: 5 });
check("上限を超える一括作成は拒否", (await t.req("POST", "/api/admin/tags/bulk", { siteId: sites[0].id, labels: ["a", "b", "c"] })).status === 403);
await ops.must("PATCH", `/api/ops/tenants/${orgRow.id}`, { maxTagsOverride: null });
check("他社の現場には作れない", (await t.req("POST", "/api/admin/tags/bulk", { siteId: "other-site", labels: ["x"] })).status === 404);
await t.post("/api/admin/users", { role: "worker", name: "作業員A", employeeCode: "W1", secret: "2468" });
const w = client(base);
await w.post("/api/auth/worker-login", { orgCode: r.data.orgCode.toLowerCase(), employeeCode: "W1", pin: "2468" });
const tap = await w.req("POST", "/api/tap", { tagId: bulk.ids[0], clientEventId: crypto.randomUUID(), occurredAt: Date.now(), source: "pwa_qr" });
check("QRで記録できる（証明レベル低）", tap.status === 200 && tap.data.assurance === "low", tap.data);
ob = await t.get("/api/admin/onboarding");
check("進み具合に反映", ob.tags === 3 && ob.workers === 1 && ob.taps === 1, ob);

console.log("運営側");
const list = await ops.get("/api/ops/tenants");
const row = list.find((x) => x.code === r.data.orgCode);
check("一覧にセルフ登録として表示", row?.signup_source === "self" && row.industry === "ビルメンテナンス・清掃", row);
const log = await ops.get("/api/ops/notifications");
check("運営へ申込通知", log.some((l) => l.event_type === "ops_signup" && l.subject.includes("新規お申し込み")), log.slice(0, 3).map((l) => l.event_type));
check("申込者へ案内メール", log.some((l) => l.event_type === "welcome" || (l.to_address === email)), log.filter((l) => l.to_address === email).map((l) => l.event_type));

console.log("モニター割引");
await ops.must("PATCH", `/api/ops/tenants/${row.id}`, { plan: "standard", status: "active", discountPct: 50, discountUntil: Date.now() + 180 * 86400_000, discountNote: "モニター割引" });
let d = await ops.get(`/api/ops/tenants/${row.id}`);
const disc = d.estimate.items.find((i) => i.label.startsWith("モニター割引"));
check("請求見込に値引き行", disc && disc.amount === -4900 && d.estimate.subtotal === 4900, d.estimate);
await ops.must("PATCH", `/api/ops/tenants/${row.id}`, { discountUntil: Date.now() - 1000 });
d = await ops.get(`/api/ops/tenants/${row.id}`);
check("期限切れなら値引きしない", d.estimate.subtotal === 9800, d.estimate);

console.log("受付の停止");
await ops.must("PUT", "/api/ops/settings", { self_signup: "off" });
check("停止中は status が閉", (await client(base).get("/api/signup/status")).open === false);
check("停止中は登録できない", (await client(base).req("POST", "/api/signup", { ...form, email: `x-${Date.now()}@example.com` }, ip)).status === 403);
await ops.must("PUT", "/api/ops/settings", { self_signup: "on" });

console.log(`\n結果: ${pass} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
