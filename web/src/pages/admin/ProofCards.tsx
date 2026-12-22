import { useState } from "react";
import { Link } from "react-router";
import { TEMPLATES, templateTagCount } from "../../../../shared/templates";
import { useApi } from "../../lib/hooks";
import { ApiError, post } from "../../lib/api";
import { Alert, Button, Card } from "../../components/ui";
import { Modal } from "../../components/Modal";
import { fmtDateTime } from "../../lib/format";

/** ダッシュボード上部: いま手を打つべきこと */
export function TodoStrip({ siteId }: { siteId: string }) {
  const actions = useApi<{ status: string; due_at: number | null; assignee_id: string | null }[]>(`/manage/actions?siteId=${siteId}&open=1`);
  const slots = useApi<{ slots: { status: string; due_from: number }[] }>(`/manage/slots?siteId=${siteId}`);
  const a = actions.data ?? [];
  const items = [
    { n: (slots.data?.slots ?? []).filter((s) => s.status === "missed").length, label: "直近7日の予定の抜け", to: "/admin/schedule" },
    { n: a.filter((x) => x.status === "open" && x.due_at && x.due_at < Date.now()).length, label: "期限切れの是正対応", to: "/admin/actions" },
    { n: a.filter((x) => x.status === "open" && !x.assignee_id).length, label: "担当が決まっていない是正対応", to: "/admin/actions" },
    { n: a.filter((x) => x.status === "done").length, label: "確認待ちの完了報告", to: "/admin/actions" }
  ].filter((x) => x.n > 0);
  if (!items.length) return null;
  return (
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      {items.map((x) => (
        <Link key={x.label} to={x.to} className="flex items-center justify-between gap-2 rounded-2xl bg-amber-50 p-4 text-amber-950 ring-1 ring-amber-200 hover:bg-amber-100">
          <span className="text-sm font-semibold">{x.label}</span>
          <span className="text-2xl font-bold tabular-nums">{x.n}</span>
        </Link>
      ))}
    </div>
  );
}

export function FlagsCard({ siteId }: { siteId: string }) {
  const { data, reload } = useApi<{ available: boolean; flags: { id: string; site_id: string; message: string; at: number; user_name: string | null }[] }>("/manage/flags");
  const list = (data?.flags ?? []).filter((f) => f.site_id === siteId);
  if (!list.length) return null;
  return (
    <Card title={`確認をおすすめする記録（${list.length}）`}>
      <p className="mb-2 text-xs text-slate-500">ふだんと違う点がある記録です。不正と決まったものではありません。本人に事情を聞いてから判断してください。</p>
      <ul className="divide-y divide-slate-100">
        {list.slice(0, 10).map((f) => (
          <li key={f.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
            <div>
              <div>{f.message}</div>
              <div className="text-xs text-slate-500">
                {f.user_name} ・ {fmtDateTime(f.at)}
              </div>
            </div>
            <Button
              size="sm"
              variant="outline"
              onClick={async () => {
                const note = prompt("確認した結果（任意）", "本人に確認済み");
                if (note === null) return;
                await post(`/manage/flags/${f.id}/review`, { note });
                await reload();
              }}
            >
              確認済みにする
            </Button>
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** 業種テンプレートを選んで、場所・設備・ルート・予定をまとめて作る */
export function TemplatePicker({ siteId, onDone }: { siteId: string; onDone: () => void }) {
  const [code, setCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [tagIds, setTagIds] = useState<string[] | null>(null);
  const t = TEMPLATES.find((x) => x.code === code);
  const close = () => {
    setCode(null);
    setErr(null);
    if (tagIds) {
      setTagIds(null);
      onDone();
    }
  };
  return (
    <>
      <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
        {TEMPLATES.map((x) => (
          <button key={x.code} onClick={() => setCode(x.code)} className="rounded-xl border border-slate-200 bg-white p-3 text-left hover:border-slate-400">
            <div className="font-bold">{x.name}</div>
            <div className="text-xs text-slate-500">{x.description}</div>
          </button>
        ))}
      </div>
      {t && (
        <Modal open onClose={close} title={`「${t.name}」の一式を用意`}>
          {tagIds ? (
            <div className="space-y-4">
              <Alert tone="green">用意できました。ラベルを印刷して貼れば、今日から始められます。</Alert>
              <a href={`/api/admin/tags/labels?ids=${tagIds.join(",")}`} target="_blank" rel="noreferrer">
                <Button size="lg" className="w-full">
                  QRラベルを印刷する（{tagIds.length}枚）
                </Button>
              </a>
              <Button variant="ghost" className="w-full" onClick={close}>
                閉じる
              </Button>
            </div>
          ) : (
            <div className="space-y-4 text-sm">
              <div>
                <b>巡回する場所（{t.points.length}）</b>
                <p className="text-slate-600">{t.points.map((p) => p.label).join("、")}</p>
              </div>
              <div>
                <b>点検する設備（{t.equipment.length}）</b>
                <p className="text-slate-600">{t.equipment.map((e) => `${e.name}（${e.checklist.length}項目）`).join("、")}</p>
              </div>
              <div>
                <b>巡回の予定</b>
                <p className="text-slate-600">{t.schedule.name}。期限までに終わらなければ知らせます。</p>
              </div>
              <p className="text-xs text-slate-500">タグを {templateTagCount(t)} 枚分使います。点検項目は一般的な例です。法令や契約で決められた項目に合わせて、あとから直してください。</p>
              {err && <Alert>{err}</Alert>}
              <Button
                size="lg"
                className="w-full"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  setErr(null);
                  try {
                    setTagIds((await post<{ tagIds: string[] }>("/manage/templates/apply", { code: t.code, siteId })).tagIds);
                  } catch (e) {
                    setErr(e instanceof ApiError ? e.message : String(e));
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                {busy ? "作成中…" : "この内容で用意する"}
              </Button>
            </div>
          )}
        </Modal>
      )}
    </>
  );
}
