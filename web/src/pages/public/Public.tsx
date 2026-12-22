// ログイン不要のページ: 報告書の照合（/v/:id）と、オーナー・元請け向けの閲覧専用ページ（/s/:token）
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useParams } from "react-router";
import { useApi } from "../../lib/hooks";
import { Alert, Badge, Button, Card, Empty, Spinner, Stat, resultTone } from "../../components/ui";
import { DayGrid } from "../../components/DayGrid";
import { RESULT_LABEL, fmtDate, fmtDateTime, fmtTime, monthLabel, shiftMonth } from "../../lib/format";

function Shell({ title, sub, children }: { title: ReactNode; sub?: ReactNode; children: ReactNode }) {
  useEffect(() => {
    const m = document.createElement("meta");
    m.name = "robots";
    m.content = "noindex,nofollow";
    document.head.appendChild(m);
    return () => m.remove();
  }, []);
  return (
    <div className="min-h-screen">
      <header className="bg-slate-900 px-4 py-5 text-white">
        <div className="mx-auto max-w-4xl">
          <div className="flex items-center gap-2 text-xs text-slate-400">
            <img src="/icon.svg" className="h-5 w-5" alt="" /> Intent-Trace
          </div>
          <h1 className="mt-2 text-xl font-bold">{title}</h1>
          {sub && <div className="mt-0.5 text-sm text-slate-300">{sub}</div>}
        </div>
      </header>
      <main className="mx-auto max-w-4xl space-y-5 p-4 pb-16">{children}</main>
    </div>
  );
}
const Loading = () => (
  <div className="grid min-h-screen place-items-center">
    <Spinner />
  </div>
);

interface Verify {
  orgName: string;
  siteName: string;
  month: string;
  number: number;
  issuedAt: number;
  revokedAt: number | null;
  latest: number | null;
  records: number;
  code: string;
  headSeq: number;
  documentOk: boolean | null;
  recordsOk: boolean | null;
  summary: { inspections: number; ng: number; patrolsCompleted: number; scheduleRate: number | null; actionsClosed: number; actionsOpen: number; incidents: number } | null;
}

export function VerifyReport() {
  const { id } = useParams();
  const { data: v, error } = useApi<Verify>(`/public/report/${id}`);
  const frame = useRef<HTMLIFrameElement>(null);
  if (error)
    return (
      <Shell title="報告書の照合">
        <Alert>この報告書は確認できませんでした。{error.message}</Alert>
      </Shell>
    );
  if (!v) return <Loading />;
  const s = v.summary;
  const rows: [string, ReactNode][] = [
    ["発行元", <b>{v.orgName}</b>],
    ["現場", <b>{v.siteName}</b>],
    ["対象月", `${monthLabel(v.month)}（第${v.number}版）`],
    ["発行日時", `${fmtDate(v.issuedAt)} ${fmtTime(v.issuedAt)}`],
    ["照合コード", <span className="font-mono text-xs break-all">{v.code}</span>],
    ["封印番号", <span className="font-mono text-xs">{v.headSeq}</span>]
  ];
  if (s)
    rows.push([
      "主な内容",
      `${s.scheduleRate !== null ? `予定の実施率 ${s.scheduleRate}% ／ ` : ""}点検 ${s.inspections}件（異常・要フォロー ${s.ng}件） ／ 巡回完了 ${s.patrolsCompleted}件 ／ ヒヤリハット ${s.incidents}件 ／ 是正 完了${s.actionsClosed}件・未対応${s.actionsOpen}件`
    ]);
  return (
    <Shell title="報告書の照合" sub={`${v.orgName} ・ ${v.siteName} ・ ${monthLabel(v.month)}`}>
      {v.revokedAt ? (
        <Alert>
          <b className="text-base">この報告書は、発行元が取り消しています（{fmtDate(v.revokedAt)}）</b>
          <div>内容の確認は {v.orgName} へお問い合わせください。</div>
        </Alert>
      ) : v.documentOk && v.recordsOk ? (
        <div className="rounded-2xl bg-emerald-700 p-5 text-white">
          <div className="text-lg font-bold">✓ 発行時の内容と一致しています</div>
          <div className="mt-1 text-sm text-emerald-50">
            報告書と、もとになった記録 {v.records} 件は、{fmtDateTime(v.issuedAt)} の発行から書き換えられていません。
          </div>
        </div>
      ) : (
        <Alert>
          <b className="text-base">発行時の内容と一致しません</b>
          <div>{!v.documentOk ? "報告書の内容" : "もとになった記録"}が、発行後に変わっています。発行元へご確認ください。</div>
        </Alert>
      )}
      {!v.revokedAt && !!v.latest && v.latest > v.number && <Alert tone="amber">この月の報告書には、新しい版（第{v.latest}版）があります。</Alert>}
      <Card title="お手元の報告書と見比べてください">
        <dl className="grid grid-cols-[6rem_1fr] gap-y-2 text-sm">
          {rows.map(([k, val]) => (
            <div key={k} className="contents">
              <dt className="text-slate-500">{k}</dt>
              <dd>{val}</dd>
            </div>
          ))}
        </dl>
      </Card>
      {!v.revokedAt && (
        <Card
          title="発行された報告書（原本）"
          action={
            <Button size="sm" variant="outline" onClick={() => frame.current?.contentWindow?.print()}>
              印刷・PDF保存
            </Button>
          }
        >
          <iframe ref={frame} src={`/api/public/report/${id}/doc`} title="報告書の原本" className="h-[70vh] w-full rounded-xl border border-slate-200 bg-white" />
        </Card>
      )}
      <p className="text-xs text-slate-500">このページで確認できるのは「発行後に書き換えられていないこと」です。記録された作業の内容は、発行元の責任で作成されています。</p>
    </Shell>
  );
}

interface Share {
  orgName: string;
  siteName: string;
  label: string;
  month: string;
  currentMonth: string;
  updatedAt: number;
  stats: { done: number; missed: number; rate: number | null };
  counts: { inspections: number; ng: number; patrols: number };
  slots: { name: string; due_from: number; status: string }[];
  inspections: { id: string; completed_at: number; result: string; note: string | null; equipment: string; userName: string | null; photos: string[] }[];
  actions: {
    id: string;
    title: string;
    status: string;
    created_at: number;
    due_at: number | null;
    done_at: number | null;
    done_note: string | null;
    done_on_site: number | null;
    doneBy: string | null;
    beforePhotos: string[];
    donePhotos: string[];
  }[];
  issues: { id: string; month: string; number: number; issued_at: number }[];
}

export function SharePage() {
  const { token } = useParams();
  const [month, setMonth] = useState<string | null>(null);
  const { data: d, error } = useApi<Share>(`/public/share/${token}${month ? `?month=${month}` : ""}`);
  if (error)
    return (
      <Shell title="閲覧専用ページ">
        <Alert>{error.message}</Alert>
      </Shell>
    );
  if (!d) return <Loading />;
  const photos = (list: string[], alt: string) => (
    <div className="flex flex-wrap gap-2">
      {list.map((p) => (
        <a key={p} href={`/api/public/share/${token}/photo/${p}`} target="_blank" rel="noreferrer">
          <img src={`/api/public/share/${token}/photo/${p}`} className="h-24 w-24 rounded-xl bg-slate-100 object-cover" loading="lazy" alt={alt} />
        </a>
      ))}
    </div>
  );
  const open = d.actions.filter((a) => a.status === "open").length;
  return (
    <Shell title={d.siteName} sub={`${d.orgName} の巡回・点検の状況（${d.label} 様向け・閲覧専用）`}>
      <div className="flex items-center justify-between">
        <Button size="sm" variant="outline" onClick={() => setMonth(shiftMonth(d.month, -1))}>
          ← 前の月
        </Button>
        <div className="font-bold">{monthLabel(d.month)}</div>
        <Button size="sm" variant="outline" disabled={d.month >= d.currentMonth} onClick={() => setMonth(shiftMonth(d.month, 1))}>
          次の月 →
        </Button>
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="予定の実施率" value={d.stats.rate === null ? "—" : `${d.stats.rate}%`} sub={d.stats.rate === null ? "対象の予定なし" : `実施 ${d.stats.done} ／ 未実施 ${d.stats.missed}`} tone={d.stats.missed ? "amber" : undefined} />
        <Stat label="巡回完了" value={d.counts.patrols} />
        <Stat label="点検" value={d.counts.inspections} sub={`異常・要フォロー ${d.counts.ng}`} />
        <Stat label="是正の未対応" value={open} sub={`完了 ${d.actions.length - open}`} tone={open ? "amber" : undefined} />
      </div>
      {d.slots.length > 0 && (
        <Card title="日ごとの実施状況">
          <DayGrid month={d.month} slots={d.slots} />
        </Card>
      )}
      <Card title="異常への対応">
        {!d.actions.length ? (
          <Empty>対応が必要な異常はありませんでした</Empty>
        ) : (
          <ul className="divide-y divide-slate-100">
            {d.actions.map((a) => (
              <li key={a.id} className="py-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="font-semibold">{a.title}</div>
                  <Badge tone={a.status === "open" ? "amber" : "green"}>{a.status === "open" ? "対応中" : a.status === "done" ? "対応済" : "確認済"}</Badge>
                </div>
                <div className="text-xs text-slate-500">
                  発生 {fmtDate(a.created_at)} ・ {a.done_at ? `対応 ${fmtDateTime(a.done_at)}${a.doneBy ? ` ${a.doneBy}` : ""}${a.done_on_site ? "（現地で記録）" : ""}` : `期限 ${fmtDate(a.due_at)}`}
                </div>
                {a.done_note && <p className="mt-1 text-sm whitespace-pre-wrap">{a.done_note}</p>}
                <div className="flex flex-wrap gap-5">
                  {(
                    [
                      ["対応前", a.beforePhotos],
                      ["対応後", a.donePhotos]
                    ] as const
                  ).map(([l, p]) =>
                    p.length ? (
                      <div key={l} className="mt-2">
                        <div className="mb-1 text-xs font-semibold text-slate-500">{l}</div>
                        {photos([...p], `${l}の写真`)}
                      </div>
                    ) : null
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card title={`点検記録${d.counts.inspections > 100 ? "（新しい順に100件）" : ""}`}>
        {!d.inspections.length ? (
          <Empty>この月の点検記録はありません</Empty>
        ) : (
          <ul className="divide-y divide-slate-100 text-sm">
            {d.inspections.map((i) => (
              <li key={i.id} className="py-2">
                <div className="flex items-center justify-between gap-2">
                  <span>
                    <b>{i.equipment}</b>{" "}
                    <span className="text-xs text-slate-500">
                      {fmtDateTime(i.completed_at)}
                      {i.userName ? ` ・ ${i.userName}` : ""}
                    </span>
                  </span>
                  <Badge tone={resultTone(i.result)}>{RESULT_LABEL[i.result]}</Badge>
                </div>
                {i.note && <div className="text-slate-600">{i.note}</div>}
                {i.photos.length > 0 && <div className="mt-1">{photos(i.photos, "点検の写真")}</div>}
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card title="発行済みの月次報告書">
        {!d.issues.length ? (
          <Empty>まだ発行されていません</Empty>
        ) : (
          <ul className="divide-y divide-slate-100 text-sm">
            {d.issues.map((i) => (
              <li key={i.id} className="flex items-center justify-between py-2">
                <span>
                  {monthLabel(i.month)}
                  {i.number > 1 ? `（第${i.number}版）` : ""}
                </span>
                <a className="font-semibold text-sky-700 underline" href={`/v/${i.id}`} target="_blank" rel="noreferrer">
                  開く・照合する
                </a>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <p className="text-xs text-slate-500">{fmtDateTime(d.updatedAt)} 時点の記録です。</p>
    </Shell>
  );
}
