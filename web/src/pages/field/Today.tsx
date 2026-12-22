import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { useApi, useInterval } from "../../lib/hooks";
import { ApiError, post } from "../../lib/api";
import { Alert, Badge, Button, Card, cx } from "../../components/ui";
import { fmtTime } from "../../lib/format";

interface Slot {
  id: string;
  name: string;
  kind: string;
  route_id: string | null;
  equipment_name: string | null;
  site_name: string;
  due_from: number;
  due_to: number;
  status: string;
  done_at: number | null;
  done_by_name: string | null;
}

/** 今日やることと、自分に割り当てられた是正対応 */
export function Today() {
  const { data, reload } = useApi<{ slots: Slot[]; actions: { mine: number; open: number; overdue: number } | null }>("/today");
  const nav = useNavigate();
  const [err, setErr] = useState<string | null>(null);
  useInterval(() => void reload(), 60_000);
  if (!data) return null;
  const { slots, actions } = data;
  const left = slots.filter((s) => s.status !== "done").length;
  return (
    <>
      {actions && actions.open > 0 && (
        <Link to="/actions" className={cx("flex items-center justify-between rounded-2xl p-4 font-bold", actions.overdue ? "bg-red-600 text-white" : "bg-amber-100 text-amber-950")}>
          <span>{actions.mine ? `自分が担当の是正対応 ${actions.mine}件${actions.overdue ? `（期限切れ ${actions.overdue}件）` : ""}` : `未対応の是正 ${actions.open}件`}</span>
          <span>→</span>
        </Link>
      )}
      {slots.length > 0 && (
        <Card title="今日の予定" action={<Badge tone={left ? "amber" : "green"}>{left ? `残り ${left}` : "すべて完了"}</Badge>}>
          {err && <Alert>{err}</Alert>}
          <ul className="divide-y divide-slate-100">
            {slots.map((s) => (
              <li key={s.id} className="flex items-center justify-between gap-3 py-2.5">
                <div className="min-w-0">
                  <div className={cx("font-semibold", s.status === "done" && "text-slate-400 line-through")}>{s.name}</div>
                  <div className="text-xs text-slate-500">
                    {s.status === "done" ? `${fmtTime(s.done_at)} ${s.done_by_name ?? ""} が完了` : `${fmtTime(s.due_from)}〜${fmtTime(s.due_to)}${s.equipment_name ? ` ・ 「${s.equipment_name}」のタグにタッチ` : ""}`}
                  </div>
                </div>
                {s.status === "missed" ? (
                  <Badge tone="red">期限切れ</Badge>
                ) : s.status === "done" ? (
                  <Badge tone="green">済</Badge>
                ) : s.kind === "patrol" && s.due_from <= Date.now() ? (
                  <Button
                    size="sm"
                    onClick={async () => {
                      setErr(null);
                      try {
                        const cur = await fetch("/api/patrol/current").then((r) => r.json());
                        if (cur && !confirm("実施中の巡回を中断して、この巡回を始めますか？")) return;
                        await post("/patrol/runs", { routeId: s.route_id });
                        void nav("/patrol");
                      } catch (e) {
                        setErr(e instanceof ApiError ? e.message : "通信エラー");
                      }
                    }}
                  >
                    開始
                  </Button>
                ) : (
                  <span className="text-xs text-slate-400">{s.due_from > Date.now() ? "このあと" : "未実施"}</span>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}
    </>
  );
}
