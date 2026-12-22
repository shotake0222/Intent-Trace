import { useState } from "react";
import { useAdmin } from "./AdminLayout";
import { useApi } from "../../lib/hooks";
import { ApiError, post } from "../../lib/api";
import { Alert, Badge, Button, Card, Empty, Field, Input, Select, Stat, cx } from "../../components/ui";
import { DayGrid } from "../../components/DayGrid";
import { Modal } from "../../components/Modal";
import { fmtDateTime, fmtTime, jstMonthNow, monthLabel, shiftMonth } from "../../lib/format";

interface ScheduleRow {
  id: string;
  site_id: string;
  kind: string;
  name: string;
  freq: string;
  weekdays: number;
  month_day: number | null;
  start_min: number;
  window_min: number;
  route_name: string | null;
  equipment_name: string | null;
  done30: number;
  missed30: number;
}
interface Slot {
  id: string;
  name: string;
  due_from: number;
  due_to: number;
  status: string;
  done_at: number | null;
  done_by_name: string | null;
  note: string | null;
}
const WD = ["日", "月", "火", "水", "木", "金", "土"];
const hm = (m: number) => `${Math.floor(m / 60) % 24}:${String(m % 60).padStart(2, "0")}`;
const ruleText = (s: ScheduleRow) => {
  const day = s.freq === "monthly" ? `毎月${s.month_day}日` : s.weekdays === 127 ? "毎日" : s.weekdays === 62 ? "平日" : `毎週 ${WD.filter((_, i) => s.weekdays & (1 << i)).join("・")}`;
  const end = s.start_min + s.window_min;
  const days = Math.floor(end / 1440);
  return `${day} ${hm(s.start_min)}〜${days === 0 ? hm(end) : days === 1 ? `翌${hm(end)}` : `${days}日後の${hm(end)}`}`;
};
const monthMs = (m: string) => {
  const [y, mm] = m.split("-").map(Number);
  return { from: Date.UTC(y, mm - 1, 1) - 9 * 3600_000, to: Date.UTC(y, mm, 1) - 9 * 3600_000 - 1 };
};

export default function ScheduleAdmin() {
  const { siteId } = useAdmin();
  const [month, setMonth] = useState(jstMonthNow);
  const range = monthMs(month);
  const list = useApi<ScheduleRow[]>("/manage/schedules");
  const slots = useApi<{ slots: Slot[]; stats: { done: number; missed: number; excused: number; rate: number | null } }>(`/manage/slots?siteId=${siteId}&from=${range.from}&to=${range.to}`);
  const [creating, setCreating] = useState(false);
  const [noteFor, setNoteFor] = useState<Slot | null>(null);
  const rows = (list.data ?? []).filter((s) => s.site_id === siteId);
  const st = slots.data?.stats;
  const missed = (slots.data?.slots ?? []).filter((s) => s.status === "missed" || s.status === "excused");
  const recent = (slots.data?.slots ?? []).filter((s) => s.status === "done" || (s.status === "pending" && s.due_from <= Date.now()));
  const reload = () => {
    void list.reload();
    void slots.reload();
  };
  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">予定・抜けの確認</h1>
        <Button onClick={() => setCreating(true)}>＋ 予定を追加</Button>
      </div>
      <div className="grid grid-cols-3 gap-3">
        <Stat label="実施率（直近30日）" value={st?.rate == null ? "—" : `${st.rate}%`} tone={st?.missed ? "amber" : undefined} />
        <Stat label="実施" value={st?.done ?? "—"} />
        <Stat label="未実施" value={st?.missed ?? "—"} sub={st?.excused ? `ほかに対象外 ${st.excused}` : undefined} tone={st?.missed ? "red" : undefined} />
      </div>
      <Card title="登録している予定">
        {!rows.length ? (
          <Empty>予定がありません。巡回や点検の「いつまでに」を登録すると、終わっていないものを自動で知らせます。</Empty>
        ) : (
          <ul className="divide-y divide-slate-100">
            {rows.map((s) => (
              <li key={s.id} className="flex items-center justify-between gap-3 py-2.5">
                <div className="min-w-0">
                  <div className="font-semibold">{s.name}</div>
                  <div className="text-xs text-slate-500">
                    {ruleText(s)} ・ {s.kind === "patrol" ? `巡回: ${s.route_name}` : `点検: ${s.equipment_name}`}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {s.missed30 > 0 && <Badge tone="red">未実施 {s.missed30}</Badge>}
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={async () => {
                      if (!confirm(`「${s.name}」をやめますか？これまでの実績は残ります。`)) return;
                      await post(`/manage/schedules/${s.id}/stop`);
                      reload();
                    }}
                  >
                    やめる
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <div className="grid gap-6 xl:grid-cols-2">
        <Card
          title={monthLabel(month)}
          action={
            <div className="flex gap-1">
              <Button size="sm" variant="outline" onClick={() => setMonth(shiftMonth(month, -1))} aria-label="前の月">
                ←
              </Button>
              <Button size="sm" variant="outline" disabled={month >= jstMonthNow()} onClick={() => setMonth(shiftMonth(month, 1))} aria-label="次の月">
                →
              </Button>
            </div>
          }
        >
          <DayGrid month={month} slots={slots.data?.slots ?? []} />
        </Card>
        <Card title={`未実施だったもの（${missed.length}）`}>
          {!missed.length ? (
            <Empty>この月の抜けはありません</Empty>
          ) : (
            <ul className="max-h-96 divide-y divide-slate-100 overflow-y-auto">
              {missed.map((s) => (
                <li key={s.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                  <div className="min-w-0">
                    <div className="font-semibold">{s.name}</div>
                    <div className="text-xs text-slate-500">期限 {fmtDateTime(s.due_to)}</div>
                    {s.note && <div className="text-xs">理由: {s.note}</div>}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <Badge tone={s.status === "missed" ? "red" : "slate"}>{s.status === "missed" ? "未実施" : "対象外"}</Badge>
                    <Button size="sm" variant="outline" onClick={() => setNoteFor(s)}>
                      理由
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-3 text-xs text-slate-500">圏外で実施した記録があとから届くと、自動で「実施」に直ります（8日以内）。</p>
        </Card>
      </div>
      {recent.length > 0 && (
        <Card title="最近の実施">
          <ul className="grid gap-x-6 text-sm md:grid-cols-2">
            {recent.slice(0, 12).map((s) => (
              <li key={s.id} className="flex justify-between gap-2 border-b border-slate-100 py-1.5">
                <span className="truncate">{s.name}</span>
                <span className="shrink-0 text-xs text-slate-500">{s.status === "done" ? `${fmtDateTime(s.done_at)} ${s.done_by_name ?? ""}` : `${fmtTime(s.due_to)} まで・未実施`}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {creating && <ScheduleForm siteId={siteId} onClose={() => setCreating(false)} onSaved={() => (setCreating(false), reload())} />}
      {noteFor && <NoteForm slot={noteFor} onClose={() => setNoteFor(null)} onSaved={() => (setNoteFor(null), reload())} />}
    </div>
  );
}

function ScheduleForm({ siteId, onClose, onSaved }: { siteId: string; onClose: () => void; onSaved: () => void }) {
  const routes = useApi<{ id: string; site_id: string; name: string }[]>("/admin/routes");
  const equipment = useApi<{ id: string; name: string }[]>(`/admin/equipment?siteId=${siteId}`);
  const [kind, setKind] = useState<"patrol" | "inspection">("patrol");
  const [target, setTarget] = useState("");
  const [name, setName] = useState("");
  const [freq, setFreq] = useState<"weekly" | "monthly">("weekly");
  const [weekdays, setWeekdays] = useState(62);
  const [monthDay, setMonthDay] = useState(1);
  const [start, setStart] = useState("09:00");
  const [end, setEnd] = useState("12:00");
  const [span, setSpan] = useState(1);
  const [err, setErr] = useState<string | null>(null);
  const options = kind === "patrol" ? (routes.data ?? []).filter((r) => r.site_id === siteId) : (equipment.data ?? []);
  const mins = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
  let windowMin = mins(end) - mins(start);
  if (freq === "monthly") windowMin += (span - 1) * 1440;
  else if (windowMin <= 0) windowMin += 1440;
  const picked = options.find((o) => o.id === target);
  return (
    <Modal open onClose={onClose} title="予定を追加">
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-2">
          {(["patrol", "inspection"] as const).map((k) => (
            <button key={k} onClick={() => (setKind(k), setTarget(""))} className={cx("rounded-xl py-2.5 text-sm font-bold", kind === k ? "bg-slate-900 text-white" : "bg-slate-100")}>
              {k === "patrol" ? "巡回" : "設備の点検"}
            </button>
          ))}
        </div>
        <Field label={kind === "patrol" ? "巡回ルート" : "設備"} hint={!options.length ? (kind === "patrol" ? "先に「巡回・作業手順」でルートを作ってください" : "先に「設備カルテ」で設備を登録してください") : undefined}>
          <Select value={target} onChange={(e) => setTarget(e.target.value)}>
            <option value="">選んでください</option>
            {options.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="予定の名前（省略可）">
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={picked?.name ?? "夜間巡回"} />
        </Field>
        <Field label="くり返し">
          <Select value={freq} onChange={(e) => setFreq(e.target.value as "weekly" | "monthly")}>
            <option value="weekly">曜日で決める</option>
            <option value="monthly">毎月の日付で決める</option>
          </Select>
        </Field>
        {freq === "weekly" ? (
          <div className="flex gap-1.5">
            {WD.map((w, i) => (
              <button key={w} onClick={() => setWeekdays(weekdays ^ (1 << i))} aria-pressed={!!(weekdays & (1 << i))} className={cx("h-10 flex-1 rounded-lg text-sm font-bold", weekdays & (1 << i) ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-500")}>
                {w}
              </button>
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-3">
            <Field label="毎月の開始日" hint="29〜31日がない月は末日になります">
              <Select value={monthDay} onChange={(e) => setMonthDay(Number(e.target.value))}>
                {Array.from({ length: 31 }, (_, i) => (
                  <option key={i} value={i + 1}>
                    {i + 1}日
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="何日間で行うか">
              <Select value={span} onChange={(e) => setSpan(Number(e.target.value))}>
                {[1, 2, 3, 4, 5, 6, 7].map((n) => (
                  <option key={n} value={n}>
                    {n}日間
                  </option>
                ))}
              </Select>
            </Field>
          </div>
        )}
        <div className="grid grid-cols-2 gap-3">
          <Field label="開始">
            <Input type="time" value={start} onChange={(e) => setStart(e.target.value)} />
          </Field>
          <Field label="期限" hint={freq === "weekly" && mins(end) <= mins(start) ? "翌日の時刻になります" : undefined}>
            <Input type="time" value={end} onChange={(e) => setEnd(e.target.value)} />
          </Field>
        </div>
        {err && <Alert>{err}</Alert>}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            キャンセル
          </Button>
          <Button
            disabled={!target || (freq === "weekly" && !weekdays)}
            onClick={async () => {
              try {
                await post("/manage/schedules", { siteId, kind, routeId: kind === "patrol" ? target : null, equipmentId: kind === "inspection" ? target : null, name: name.trim() || picked?.name, freq, weekdays: weekdays || 127, monthDay: freq === "monthly" ? monthDay : null, startMin: mins(start), windowMin });
                onSaved();
              } catch (e) {
                setErr(e instanceof ApiError ? e.message : String(e));
              }
            }}
          >
            追加
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function NoteForm({ slot, onClose, onSaved }: { slot: Slot; onClose: () => void; onSaved: () => void }) {
  const [note, setNote] = useState(slot.note ?? "");
  const [excused, setExcused] = useState(slot.status === "excused");
  const [err, setErr] = useState<string | null>(null);
  return (
    <Modal open onClose={onClose} title={`「${slot.name}」の理由`}>
      <div className="space-y-4">
        <Field label="理由・補足" hint="報告書の「予定どおりに実施できなかったもの」に載ります">
          <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="例: 台風による閉館のため" />
        </Field>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" checked={excused} onChange={(e) => setExcused(e.target.checked)} />
          <span>
            対象外にする（実施率の計算から外す）
            <br />
            <span className="text-xs text-slate-500">休館など、実施の必要がなかった場合だけ使います。操作は監査ログに残ります。</span>
          </span>
        </label>
        {err && <Alert>{err}</Alert>}
        <Button
          className="w-full"
          disabled={!note.trim()}
          onClick={async () => {
            try {
              await post(`/manage/slots/${slot.id}/note`, { note, excused });
              onSaved();
            } catch (e) {
              setErr(e instanceof ApiError ? e.message : String(e));
            }
          }}
        >
          保存
        </Button>
      </div>
    </Modal>
  );
}
