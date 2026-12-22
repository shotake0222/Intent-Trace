import { cx } from "./ui";

const jstDate = (ms: number) => new Date(ms + 9 * 3600_000).getUTCDate();
const LABEL: Record<string, string> = { done: "実施", missed: "未実施", pending: "これから", excused: "対象外" };

/** 1か月の実施状況。色だけでなく記号でも区別する */
export function DayGrid({ month, slots }: { month: string; slots: { name: string; due_from: number; status: string }[] }) {
  const y = Number(month.slice(0, 4));
  const m = Number(month.slice(5));
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const first = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
  const by = new Map<number, typeof slots>();
  for (const s of slots) by.set(jstDate(s.due_from), [...(by.get(jstDate(s.due_from)) ?? []), s]);
  return (
    <div>
      <div className="grid grid-cols-7 gap-1 text-center text-xs">
        {["日", "月", "火", "水", "木", "金", "土"].map((w) => (
          <div key={w} className="py-1 text-slate-500">
            {w}
          </div>
        ))}
        {Array.from({ length: first }, (_, i) => (
          <div key={`b${i}`} />
        ))}
        {Array.from({ length: days }, (_, i) => {
          const list = by.get(i + 1) ?? [];
          const n = (st: string) => list.filter((s) => s.status === st).length;
          const st = n("missed") ? "missed" : n("pending") ? "pending" : n("done") ? "done" : "none";
          return (
            <div
              key={i}
              title={list.map((s) => `${s.name}: ${LABEL[s.status]}`).join("\n")}
              className={cx("rounded-lg py-1.5 leading-tight", st === "missed" ? "bg-red-100 font-bold text-red-800" : st === "done" ? "bg-emerald-100 text-emerald-900" : st === "pending" ? "bg-slate-100 text-slate-600" : "text-slate-400")}
            >
              <div>{i + 1}</div>
              <div className="text-sm">{{ missed: `✕${n("missed")}`, done: "✓", pending: "…", none: "\u00a0" }[st]}</div>
            </div>
          );
        })}
      </div>
      <div className="mt-2 flex flex-wrap gap-4 text-xs text-slate-500">
        <span>✓ すべて実施</span>
        <span>✕ 未実施あり（件数）</span>
        <span>… これから</span>
      </div>
    </div>
  );
}
