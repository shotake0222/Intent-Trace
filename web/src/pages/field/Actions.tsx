import { useState } from "react";
import { useApi } from "../../lib/hooks";
import { ApiError, isNetworkError, post, uploadFile } from "../../lib/api";
import { Alert, Badge, Button, Card, Empty, Field, Spinner, Textarea } from "../../components/ui";
import { PhotoPicker, type Photo } from "../../components/PhotoPicker";
import { fmtDate } from "../../lib/format";

export interface FieldAction {
  id: string;
  title: string;
  detail: string | null;
  priority: string;
  due_at: number | null;
  status: string;
  site_name: string;
  equipment_id: string | null;
  equipment_name: string | null;
  assignee_name: string | null;
  mine: boolean;
  beforePhotos: string[];
}

export default function Actions() {
  const { data, reload, error } = useApi<FieldAction[]>("/actions");
  const [open, setOpen] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  if (error && !data) return <Alert tone="amber">読み込めませんでした。電波の届く場所でもう一度開いてください。</Alert>;
  if (!data) return <div className="py-20 text-center"><Spinner /></div>;
  const groups: [string, FieldAction[]][] = [
    ["自分の担当", data.filter((a) => a.status === "open" && a.mine)],
    ["ほかの未対応", data.filter((a) => a.status === "open" && !a.mine)],
    ["最近完了したもの", data.filter((a) => a.status !== "open")]
  ];
  return (
    <div className="space-y-5">
      <h1 className="text-xl font-bold">是正対応</h1>
      {msg && <Alert tone="green">{msg}</Alert>}
      {!data.length && <Empty>対応が必要なものはありません</Empty>}
      {groups.map(([label, list]) =>
        list.length ? (
          <section key={label} className="space-y-3">
            <h2 className="text-sm font-bold text-slate-600">{label}（{list.length}）</h2>
            {list.map((a) => {
              const late = a.status === "open" && !!a.due_at && a.due_at < Date.now();
              return (
                <Card key={a.id}>
                  <div className="flex items-start justify-between gap-2">
                    <div className="font-bold">{a.title}</div>
                    {a.status !== "open" ? <Badge tone="green">完了</Badge> : late ? <Badge tone="red">期限切れ</Badge> : a.priority === "high" ? <Badge tone="amber">優先</Badge> : null}
                  </div>
                  <div className="mt-1 text-xs text-slate-500">
                    {a.site_name} ・ 期限 {fmtDate(a.due_at)} ・ 担当 {a.assignee_name ?? "未定"}
                  </div>
                  {a.detail && <p className="mt-2 text-sm whitespace-pre-wrap">{a.detail}</p>}
                  {a.beforePhotos.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-2">
                      {a.beforePhotos.map((p) => (
                        <img key={p} src={`/api/files/${p}`} className="h-20 w-20 rounded-xl object-cover" alt="対応前の写真" />
                      ))}
                    </div>
                  )}
                  {a.status === "open" &&
                    (open === a.id ? (
                      <DoneForm
                        action={a}
                        onDone={(onSite) => {
                          setOpen(null);
                          setMsg(onSite ? "完了報告を送りました（現地で記録）" : "完了報告を送りました");
                          void reload();
                        }}
                      />
                    ) : (
                      <Button className="mt-3 w-full" onClick={() => setOpen(a.id)}>
                        完了を報告する
                      </Button>
                    ))}
                </Card>
              );
            })}
          </section>
        ) : null
      )}
    </div>
  );
}

function DoneForm({ action, onDone }: { action: FieldAction; onDone: (onSite: boolean) => void }) {
  const [note, setNote] = useState("");
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <div className="mt-3 space-y-3 border-t border-slate-100 pt-3">
      {action.equipment_id && <p className="text-xs text-slate-500">先に「{action.equipment_name}」のタグにタッチしておくと、「現地で記録」と表示されます（30分以内）。</p>}
      <Field label="対応した内容">
        <Textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="例: パッキンを交換し、漏れが止まったことを確認" />
      </Field>
      <PhotoPicker photos={photos} onChange={setPhotos} />
      {err && <Alert>{err}</Alert>}
      <Button
        variant="accent"
        size="lg"
        className="w-full"
        disabled={busy || !note.trim()}
        onClick={async () => {
          setBusy(true);
          setErr(null);
          try {
            const photoKeys: string[] = [];
            for (const p of photos) photoKeys.push((await uploadFile(p.blob, p.name, { kind: "photo" })).id);
            const r = await post<{ onSite: boolean }>(`/actions/${action.id}/done`, { note, photoKeys });
            onDone(r.onSite);
          } catch (e) {
            setErr(isNetworkError(e) ? "電波が届いていません。届く場所でもう一度送信してください（入力内容はこのまま残ります）" : e instanceof ApiError ? e.message : String(e));
            setBusy(false);
          }
        }}
      >
        {busy ? "送信中…" : "完了を報告"}
      </Button>
    </div>
  );
}
