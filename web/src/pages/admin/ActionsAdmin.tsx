import { useState } from "react";
import { useAdmin } from "./AdminLayout";
import { useApi } from "../../lib/hooks";
import { ApiError, patch, post } from "../../lib/api";
import { Alert, Badge, Button, Card, Empty, Field, Input, Select, Textarea, cx } from "../../components/ui";
import { Modal } from "../../components/Modal";
import { fmtDate, fmtDateTime } from "../../lib/format";

interface ActionRow {
  id: string;
  title: string;
  detail: string | null;
  source: string;
  priority: string;
  status: string;
  due_at: number | null;
  created_at: number;
  assignee_id: string | null;
  assignee_name: string | null;
  done_note: string | null;
  done_at: number | null;
  done_by_name: string | null;
  done_on_site: number | null;
  beforePhotos: string[];
  donePhotos: string[];
}
const SRC: Record<string, string> = { inspection: "点検", incident: "ヒヤリハット", manual: "手動" };
const EV: Record<string, string> = { created: "起票", assigned: "担当・期限を変更", done: "完了報告", closed: "確認して完了", reopened: "差し戻し" };
const toDate = (ms: number | null) => (ms ? new Date(ms + 9 * 3600_000).toISOString().slice(0, 10) : "");
const fromDate = (s: string) => (s ? Date.parse(`${s}T23:59:59+09:00`) : null);

export default function ActionsAdmin() {
  const { siteId } = useAdmin();
  const [tab, setTab] = useState<"open" | "all">("open");
  const { data, reload } = useApi<ActionRow[]>(`/manage/actions?siteId=${siteId}${tab === "open" ? "&open=1" : ""}`);
  const users = useApi<{ id: string; name: string; active: number }[]>("/admin/users");
  const [creating, setCreating] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const act = async (fn: () => Promise<unknown>) => {
    setErr(null);
    try {
      await fn();
      await reload();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : String(e));
    }
  };
  const people = (users.data ?? []).filter((u) => u.active);
  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">是正対応</h1>
        <Button onClick={() => setCreating(true)}>＋ 追加</Button>
      </div>
      <p className="text-sm text-slate-600">点検の異常と、注意・危険のヒヤリハットは自動でここに入ります。担当と期限を決めると、作業員のスマホに表示されます。</p>
      <div className="flex w-fit rounded-xl bg-white p-1 text-sm font-semibold ring-1 ring-slate-200">
        {(["open", "all"] as const).map((k) => (
          <button key={k} onClick={() => setTab(k)} className={cx("rounded-lg px-3 py-1.5", tab === k ? "bg-slate-900 text-white" : "text-slate-600")}>
            {k === "open" ? "対応中・確認待ち" : "すべて"}
          </button>
        ))}
      </div>
      {err && <Alert>{err}</Alert>}
      {data && !data.length && (
        <Card>
          <Empty>対応が必要なものはありません</Empty>
        </Card>
      )}
      <div className="grid gap-4 xl:grid-cols-2">
        {data?.map((a) => {
          const late = a.status === "open" && !!a.due_at && a.due_at < Date.now();
          return (
            <Card key={a.id}>
              <div className="flex items-start justify-between gap-2">
                <div className="font-bold">{a.title}</div>
                <Badge tone={a.status === "done" ? "blue" : a.status === "closed" ? "green" : late ? "red" : "amber"}>{a.status === "done" ? "確認待ち" : a.status === "closed" ? "完了" : late ? "期限切れ" : "対応中"}</Badge>
              </div>
              <div className="mt-0.5 text-xs text-slate-500">
                {SRC[a.source]} ・ {fmtDateTime(a.created_at)}
                {a.priority === "high" ? " ・ 優先" : ""}
              </div>
              {a.detail && <p className="mt-2 text-sm whitespace-pre-wrap">{a.detail}</p>}
              <Photos label="対応前" ids={a.beforePhotos} />
              {a.status === "open" && (
                <div className="mt-3 grid grid-cols-2 gap-2">
                  <Field label="担当">
                    <Select value={a.assignee_id ?? ""} onChange={(e) => void act(() => patch(`/manage/actions/${a.id}`, { assigneeId: e.target.value || null }))} className="py-1.5 text-sm">
                      <option value="">未定</option>
                      {people.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.name}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label="期限">
                    <Input type="date" value={toDate(a.due_at)} onChange={(e) => void act(() => patch(`/manage/actions/${a.id}`, { dueAt: fromDate(e.target.value) }))} className="py-1.5 text-sm" />
                  </Field>
                </div>
              )}
              {a.done_at && (
                <div className="mt-3 rounded-xl bg-emerald-50 p-3 text-sm">
                  <div className="text-xs font-semibold text-emerald-900">
                    {fmtDateTime(a.done_at)} {a.done_by_name} が報告{a.done_on_site ? "（現地で記録）" : ""}
                  </div>
                  <p className="mt-1 whitespace-pre-wrap">{a.done_note}</p>
                  <Photos label="対応後" ids={a.donePhotos} />
                </div>
              )}
              <div className="mt-3 flex flex-wrap gap-2">
                {a.status === "done" && (
                  <Button size="sm" onClick={() => void act(() => post(`/manage/actions/${a.id}/close`))}>
                    確認して完了
                  </Button>
                )}
                {a.status !== "open" && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      const note = prompt("差し戻す理由");
                      if (note !== null) void act(() => post(`/manage/actions/${a.id}/reopen`, { note }));
                    }}
                  >
                    差し戻し
                  </Button>
                )}
                {a.status === "open" && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      const note = prompt("完了報告がないまま閉じる理由（例: 対応不要と判断）");
                      if (note) void act(() => post(`/manage/actions/${a.id}/close`, { note }));
                    }}
                  >
                    対応不要で閉じる
                  </Button>
                )}
                <History id={a.id} />
              </div>
            </Card>
          );
        })}
      </div>
      {creating && <NewAction siteId={siteId} people={people} onClose={() => setCreating(false)} onSaved={() => (setCreating(false), void reload())} />}
    </div>
  );
}

function Photos({ label, ids }: { label: string; ids: string[] }) {
  if (!ids.length) return null;
  return (
    <div className="mt-2 flex flex-wrap gap-2">
      {ids.map((p) => (
        <a key={p} href={`/api/files/${p}`} target="_blank" rel="noreferrer">
          <img src={`/api/files/${p}`} className="h-20 w-20 rounded-xl bg-slate-100 object-cover" loading="lazy" alt={`${label}の写真`} />
        </a>
      ))}
    </div>
  );
}

function History({ id }: { id: string }) {
  const [open, setOpen] = useState(false);
  const { data } = useApi<{ type: string; note: string | null; at: number; user_name: string | null }[]>(open ? `/manage/actions/${id}/events` : null);
  return (
    <>
      <Button size="sm" variant="ghost" onClick={() => setOpen(!open)}>
        {open ? "経過を閉じる" : "経過"}
      </Button>
      {open && (
        <ol className="w-full space-y-1 border-l-2 border-slate-200 pl-3 text-xs text-slate-600">
          {data?.map((e, i) => (
            <li key={i}>
              {fmtDateTime(e.at)} <b>{EV[e.type] ?? e.type}</b> {e.user_name}
              {e.note && e.type !== "created" ? ` — ${e.note}` : ""}
            </li>
          ))}
        </ol>
      )}
    </>
  );
}

function NewAction({ siteId, people, onClose, onSaved }: { siteId: string; people: { id: string; name: string }[]; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ title: "", detail: "", assigneeId: "", due: toDate(Date.now() + 14 * 86400_000), high: false });
  const [err, setErr] = useState<string | null>(null);
  return (
    <Modal open onClose={onClose} title="是正対応を追加">
      <div className="space-y-4">
        <Field label="内容 *">
          <Input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="例: 2F 廊下の照明が切れている" />
        </Field>
        <Field label="詳細">
          <Textarea rows={3} value={f.detail} onChange={(e) => setF({ ...f, detail: e.target.value })} />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="担当">
            <Select value={f.assigneeId} onChange={(e) => setF({ ...f, assigneeId: e.target.value })}>
              <option value="">未定</option>
              {people.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="期限">
            <Input type="date" value={f.due} onChange={(e) => setF({ ...f, due: e.target.value })} />
          </Field>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={f.high} onChange={(e) => setF({ ...f, high: e.target.checked })} /> 優先して対応する
        </label>
        <p className="text-xs text-slate-500">期限: {fmtDate(fromDate(f.due))}</p>
        {err && <Alert>{err}</Alert>}
        <Button
          className="w-full"
          disabled={!f.title.trim()}
          onClick={async () => {
            try {
              await post("/manage/actions", { siteId, title: f.title, detail: f.detail || null, assigneeId: f.assigneeId || null, dueAt: fromDate(f.due), priority: f.high ? "high" : "normal" });
              onSaved();
            } catch (e) {
              setErr(e instanceof ApiError ? e.message : String(e));
            }
          }}
        >
          追加
        </Button>
      </div>
    </Modal>
  );
}
