import { useEffect, useState, type FormEvent } from "react";
import { Link, Navigate, useNavigate } from "react-router";
import { get, post, ApiError } from "../lib/api";
import { useAuth } from "../lib/auth";
import { Alert, Button, Field, Input, Select } from "../components/ui";

const INDUSTRIES = ["ビルメンテナンス・清掃", "警備", "物流・倉庫", "製造・工場", "建設", "介護・医療施設", "その他"];

interface PlanRow {
  code: string;
  name: string;
  monthly_fee: number;
  included_tags: number;
  included_users: number;
  fee_per_tag: number;
  fee_per_user: number;
}
type Status = { open: boolean; plans: PlanRow[]; termsVersion: string };

/** LP からのお申し込み（有料・申込月から課金） */
export default function Signup() {
  const { me, refresh } = useAuth();
  const nav = useNavigate();
  const [status, setStatus] = useState<Status | null>(null);
  const [f, setF] = useState({ companyName: "", name: "", email: "", password: "", phone: "", industry: "", siteName: "", website: "", plan: "standard" });
  const [agree, setAgree] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    get<Status>("/signup/status").then(setStatus, () => setStatus({ open: false, plans: [], termsVersion: "" }));
  }, []);
  if (me) return <Navigate to={me.role === "worker" ? "/" : "/admin"} replace />;
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await post("/signup", { ...f, phone: f.phone || undefined, industry: f.industry || undefined, siteName: f.siteName || undefined, website: f.website || undefined, agree, termsVersion: status?.termsVersion ?? "" });
      await refresh();
      nav("/admin?welcome=1", { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "通信できませんでした。時間をおいて再度お試しください");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen bg-slate-900 px-4 py-10 text-white">
      <div className="mx-auto max-w-lg">
        <a href="/lp/" className="mb-6 flex items-center gap-3">
          <img src="/icon.svg" alt="" className="h-10 w-10" />
          <div>
            <div className="text-xl font-bold tracking-tight">Intent-Trace</div>
            <div className="text-xs text-slate-400">空間・設備・安全の統合マネジメント</div>
          </div>
        </a>
        <h1 className="text-2xl font-bold">お申し込み</h1>
        <p className="mt-2 text-sm text-slate-300">
          お申し込みの月から月額料金が発生します。毎月、請求書をメールでお送りします（銀行振込）。初期費用は0円、最低契約期間はなく、いつでも解約できます。お申し込み後すぐに管理画面が開き、紙のQRラベルを印刷してその日から使えます。
        </p>
        {status && !status.open ? (
          <div className="mt-6 space-y-3 rounded-2xl bg-white p-5 text-slate-900">
            <Alert tone="amber">現在、こちらからのお申し込みを停止しています。お手数ですがお問い合わせフォームからご連絡ください。</Alert>
            <a href="/lp/#contact" className="text-sm text-indigo-700 underline">
              お問い合わせフォームへ
            </a>
          </div>
        ) : (
          <form onSubmit={submit} className="mt-6 space-y-4 rounded-2xl bg-white p-5 text-slate-900">
            <div>
              <span className="mb-1 block text-sm font-semibold text-slate-700">プラン *</span>
              <div className="grid gap-2 sm:grid-cols-2">
                {(status?.plans ?? []).map((p) => (
                  <label key={p.code} className={`cursor-pointer rounded-xl border-2 p-3 text-sm ${f.plan === p.code ? "border-indigo-600 bg-indigo-50" : "border-slate-200"}`}>
                    <input type="radio" name="plan" value={p.code} checked={f.plan === p.code} onChange={set("plan")} className="mr-2" />
                    <b>{p.name}</b>
                    <div className="mt-1 text-lg font-bold">¥{p.monthly_fee.toLocaleString("ja-JP")}<span className="text-xs font-normal text-slate-500"> /月（税抜）</span></div>
                    <div className="text-xs text-slate-500">
                      タグ{p.included_tags}枚・ユーザー{p.included_users}名まで含む（超過はタグ¥{p.fee_per_tag}・ユーザー¥{p.fee_per_user}/月）
                    </div>
                  </label>
                ))}
              </div>
            </div>
            <Field label="会社名 *">
              <Input value={f.companyName} onChange={set("companyName")} autoComplete="organization" required />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="お名前 *">
                <Input value={f.name} onChange={set("name")} autoComplete="name" required />
              </Field>
              <Field label="電話番号">
                <Input value={f.phone} onChange={set("phone")} type="tel" autoComplete="tel" />
              </Field>
            </div>
            <Field label="メールアドレス（ログインに使います）*">
              <Input value={f.email} onChange={set("email")} type="email" autoComplete="username" required />
            </Field>
            <Field label="パスワード（8文字以上）*">
              <Input value={f.password} onChange={set("password")} type="password" autoComplete="new-password" minLength={8} required />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="業種">
                <Select value={f.industry} onChange={set("industry")}>
                  <option value="">選択してください</option>
                  {INDUSTRIES.map((x) => (
                    <option key={x}>{x}</option>
                  ))}
                </Select>
              </Field>
              <Field label="最初の現場名" hint="後から変更できます">
                <Input value={f.siteName} onChange={set("siteName")} placeholder="本社" />
              </Field>
            </div>
            <input type="text" name="website" value={f.website} onChange={set("website")} className="hidden" tabIndex={-1} autoComplete="off" aria-hidden="true" />
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-1" checked={agree} onChange={(e) => setAgree(e.target.checked)} />
              <span>
                上記の料金と、
                <a href="/lp/terms" target="_blank" rel="noreferrer" className="text-indigo-700 underline">
                  利用規約
                </a>
                と
                <a href="/lp/privacy" target="_blank" rel="noreferrer" className="text-indigo-700 underline">
                  プライバシーポリシー
                </a>
                に、会社を代表して同意します
              </span>
            </label>
            {error && <Alert>{error}</Alert>}
            <Button type="submit" size="lg" className="w-full" disabled={busy || !agree || !status}>
              {busy ? "送信中…" : "料金に同意して申し込む"}
            </Button>
            <p className="text-center text-xs text-slate-500">
              すでにアカウントをお持ちの方は
              <Link to="/login?next=/admin" className="text-indigo-700 underline">
                ログイン
              </Link>
            </p>
          </form>
        )}
      </div>
    </div>
  );
}
