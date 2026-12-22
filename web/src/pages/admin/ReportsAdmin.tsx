import { useState, type ReactNode } from "react";
import { useAdmin } from "./AdminLayout";
import { useAuth } from "../../lib/auth";
import { useApi } from "../../lib/hooks";
import { ApiError, del, get, post } from "../../lib/api";
import { Alert, Badge, Button, Card, Empty, Field, Input, Select } from "../../components/ui";
import { fmtAgo, fmtDate, fmtDateTime, jstMonthNow, monthLabel, shiftMonth } from "../../lib/format";

interface Issue {
  id: string;
  month: string;
  number: number;
  auto: number;
  issued_at: number;
  revoked_at: number | null;
  records: number;
  issued_by_name: string | null;
}
interface Share {
  id: string;
  site_id: string;
  label: string;
  url: string;
  show_names: number;
  show_photos: number;
  expires_at: number | null;
  views: number;
  last_viewed_at: number | null;
}

export default function ReportsAdmin() {
  const { siteId, sites } = useAdmin();
  const { me } = useAuth();
  const isAdmin = me?.role === "admin";
  const site = sites.find((s) => s.id === siteId);
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold">報告書・共有</h1>
      <IssueCard siteId={siteId} isAdmin={isAdmin} />
      <div className="grid gap-6 xl:grid-cols-2">
        <ShareCard siteId={siteId} siteName={site?.name ?? ""} isAdmin={isAdmin} />
        <div className="space-y-6">
          <RecipientCard siteId={siteId} isAdmin={isAdmin} enabled={!!me?.features.includes("auto_report")} />
          <LedgerCard />
        </div>
      </div>
    </div>
  );
}

function Copy({ text, children = "リンクをコピー" }: { text: string; children?: ReactNode }) {
  const [ok, setOk] = useState(false);
  return (
    <Button
      size="sm"
      variant="outline"
      onClick={() =>
        void navigator.clipboard.writeText(text).then(
          () => (setOk(true), setTimeout(() => setOk(false), 2000)),
          () => prompt("コピーしてください", text)
        )
      }
    >
      {ok ? "コピーしました" : children}
    </Button>
  );
}

function IssueCard({ siteId, isAdmin }: { siteId: string; isAdmin: boolean }) {
  const [month, setMonth] = useState(() => shiftMonth(jstMonthNow(), -1));
  const { data, reload } = useApi<Issue[]>(`/manage/issues?siteId=${siteId}`);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <Card title="月次報告書">
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-sm">
          <span className="mb-1 block font-semibold text-slate-700">対象月</span>
          <Input type="month" value={month} max={jstMonthNow()} onChange={(e) => e.target.value && setMonth(e.target.value)} className="w-44" />
        </label>
        <a href={`/api/reports/monthly?siteId=${siteId}&month=${month}`} target="_blank" rel="noreferrer">
          <Button variant="outline">プレビュー</Button>
        </a>
        <Button
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setErr(null);
            try {
              await post("/manage/issues", { siteId, month });
              await reload();
            } catch (e) {
              setErr(e instanceof ApiError ? e.message : String(e));
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? "発行中…" : "報告書を発行"}
        </Button>
      </div>
      <p className="mt-2 text-xs text-slate-500">発行すると内容が固定され、QRコードが付きます。受け取った方は、QRコードから「発行後に書き換えられていないこと」を自分で確認できます。</p>
      {err && <div className="mt-3"><Alert>{err}</Alert></div>}
      <div className="mt-4">
        {!data?.length ? (
          <Empty>発行した報告書はまだありません</Empty>
        ) : (
          <ul className="divide-y divide-slate-100 text-sm">
            {data.map((i) => (
              <li key={i.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                <div>
                  <span className="font-semibold">{monthLabel(i.month)}</span> 第{i.number}版 {i.auto ? <Badge tone="blue">自動</Badge> : null} {i.revoked_at ? <Badge tone="red">取消済</Badge> : null}
                  <div className="text-xs text-slate-500">
                    {fmtDateTime(i.issued_at)} {i.issued_by_name ?? ""} ・ 記録 {i.records}件
                  </div>
                </div>
                {!i.revoked_at && (
                  <div className="flex gap-1">
                    <a href={`/v/${i.id}`} target="_blank" rel="noreferrer">
                      <Button size="sm">開く</Button>
                    </a>
                    <Copy text={`${location.origin}/v/${i.id}`} />
                    {isAdmin && (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={async () => {
                          if (!confirm("この報告書を取り消しますか？渡した相手がQRコードを開くと「取消済み」と表示されます。元に戻せません。")) return;
                          await post(`/manage/issues/${i.id}/revoke`);
                          await reload();
                        }}
                      >
                        取消
                      </Button>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Card>
  );
}

function ShareCard({ siteId, siteName, isAdmin }: { siteId: string; siteName: string; isAdmin: boolean }) {
  const { data, reload } = useApi<Share[]>("/manage/shares");
  const [f, setF] = useState({ label: "", names: false, photos: true, days: "365" });
  const [err, setErr] = useState<string | null>(null);
  const list = (data ?? []).filter((s) => s.site_id === siteId);
  return (
    <Card title="オーナー・元請け向けの閲覧専用ページ">
      <p className="text-sm text-slate-600">「{siteName}」の実施状況・異常への対応・報告書を、ログインなしで見てもらえるページです。リンクを知っている人は誰でも開けるため、相手ごとに分けて発行してください。</p>
      {isAdmin && (
        <div className="mt-4 space-y-3 rounded-xl bg-slate-50 p-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="渡す相手">
              <Input value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} placeholder="○○不動産" />
            </Field>
            <Field label="有効期間">
              <Select value={f.days} onChange={(e) => setF({ ...f, days: e.target.value })}>
                <option value="30">30日</option>
                <option value="365">1年</option>
                <option value="">無期限</option>
              </Select>
            </Field>
          </div>
          <div className="flex flex-wrap gap-4 text-sm">
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={f.photos} onChange={(e) => setF({ ...f, photos: e.target.checked })} /> 写真を見せる
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={f.names} onChange={(e) => setF({ ...f, names: e.target.checked })} /> 作業員の名前を見せる
            </label>
          </div>
          <p className="text-xs text-slate-500">発行済みの報告書には、この設定に関わらず担当者名が載ります。</p>
          {err && <Alert>{err}</Alert>}
          <Button
            size="sm"
            disabled={!f.label.trim()}
            onClick={async () => {
              setErr(null);
              try {
                await post("/manage/shares", { siteId, label: f.label, showNames: f.names, showPhotos: f.photos, days: f.days ? Number(f.days) : null });
                setF({ ...f, label: "" });
                await reload();
              } catch (e) {
                setErr(e instanceof ApiError ? e.message : String(e));
              }
            }}
          >
            リンクを作る
          </Button>
        </div>
      )}
      <ul className="mt-3 divide-y divide-slate-100 text-sm">
        {list.map((s) => (
          <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
            <div>
              <div className="font-semibold">
                {s.label} {s.expires_at && s.expires_at < Date.now() ? <Badge tone="red">期限切れ</Badge> : null}
              </div>
              <div className="text-xs text-slate-500">
                {s.expires_at ? `${fmtDate(s.expires_at)} まで` : "無期限"} ・ 閲覧 {s.views}回{s.last_viewed_at ? `（最終 ${fmtAgo(s.last_viewed_at)}）` : ""} ・ 名前{s.show_names ? "あり" : "なし"}・写真{s.show_photos ? "あり" : "なし"}
              </div>
            </div>
            <div className="flex gap-1">
              <a href={s.url} target="_blank" rel="noreferrer">
                <Button size="sm">開く</Button>
              </a>
              <Copy text={s.url} />
              {isAdmin && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={async () => {
                    if (!confirm(`「${s.label}」のリンクを止めますか？相手は開けなくなります。`)) return;
                    await post(`/manage/shares/${s.id}/revoke`);
                    await reload();
                  }}
                >
                  止める
                </Button>
              )}
            </div>
          </li>
        ))}
      </ul>
      {!list.length && <Empty>この現場のリンクはまだありません</Empty>}
    </Card>
  );
}

function RecipientCard({ siteId, isAdmin, enabled }: { siteId: string; isAdmin: boolean; enabled: boolean }) {
  const { data, reload } = useApi<{ id: string; site_id: string; name: string | null; email: string }[]>("/manage/recipients");
  const notif = useApi<{ channels: { email: boolean } }>("/account/notifications");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const list = (data ?? []).filter((r) => r.site_id === siteId);
  return (
    <Card title="報告書の自動送付" action={!enabled ? <Badge tone="amber">プロ</Badge> : undefined}>
      <p className="text-sm text-slate-600">毎月1日の朝に前月分を自動で発行し、登録した宛先へメールで届けます。</p>
      {!enabled ? (
        <p className="mt-3 text-sm text-slate-500">プロプランで利用できます。スタンダードでは、上の「報告書を発行」からリンクを渡してください。</p>
      ) : (
        <div className="mt-3 space-y-3">
          {notif.data && !notif.data.channels.email && <Alert tone="amber">メール送信は運営側で準備中です。宛先の登録はでき、準備が整った月から届きます。</Alert>}
          {isAdmin && (
            <div className="flex flex-wrap items-end gap-2">
              <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="宛名（任意）" className="max-w-40" aria-label="宛名" />
              <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="owner@example.com" className="max-w-60" aria-label="メールアドレス" />
              <Button
                disabled={!email}
                onClick={async () => {
                  setErr(null);
                  try {
                    await post("/manage/recipients", { siteId, name: name || null, email });
                    setName("");
                    setEmail("");
                    await reload();
                  } catch (e) {
                    setErr(e instanceof ApiError ? e.message : String(e));
                  }
                }}
              >
                追加
              </Button>
            </div>
          )}
          {err && <Alert>{err}</Alert>}
          <ul className="divide-y divide-slate-100 text-sm">
            {list.map((r) => (
              <li key={r.id} className="flex items-center justify-between py-2">
                <span>
                  {r.name} <span className="text-slate-500">{r.email}</span>
                </span>
                {isAdmin && (
                  <Button size="sm" variant="ghost" onClick={async () => (await del(`/manage/recipients/${r.id}`), reload())}>
                    外す
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  );
}

interface VerifyRes {
  ok: boolean;
  checked: number;
  done: boolean;
  broken: { seq: number; at: number; problem: string } | null;
}
function LedgerCard() {
  const [state, setState] = useState<{ running: boolean; res: VerifyRes | null; err?: string }>({ running: false, res: null });
  return (
    <Card title="記録の検査">
      <p className="text-sm text-slate-600">タッチ・点検・ヒヤリハット・是正対応の記録は、保存後およそ10分以内に順番に封印されます。封印後に書き換えや削除があると、この検査で見つかります。</p>
      <Button
        className="mt-3"
        size="sm"
        variant="outline"
        disabled={state.running}
        onClick={async () => {
          setState({ running: true, res: null });
          try {
            await get("/manage/ledger");
            let r: VerifyRes = { ok: true, checked: 0, done: false, broken: null };
            while (!r.done) {
              r = await get<VerifyRes>(`/manage/ledger/verify?after=${r.checked}`);
              setState({ running: !r.done, res: r });
            }
          } catch (e) {
            setState({ running: false, res: null, err: e instanceof Error ? e.message : String(e) });
          }
        }}
      >
        {state.running ? `検査中… ${state.res?.checked ?? 0}件` : "すべての記録を検査する"}
      </Button>
      {state.err && <div className="mt-3"><Alert>{state.err}</Alert></div>}
      {state.res?.done && (
        <div className="mt-3">
          {state.res.ok ? (
            <Alert tone="green">✓ 封印済みの {state.res.checked} 件すべてに、書き換え・削除はありません</Alert>
          ) : (
            <Alert>
              {state.res.broken?.seq} 番目（{fmtDateTime(state.res.broken?.at)}）で「{state.res.broken?.problem}」が見つかりました。サポートへご連絡ください。
            </Alert>
          )}
        </div>
      )}
    </Card>
  );
}
