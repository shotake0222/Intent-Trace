import { useEffect, useState } from "react";
import { disablePush, enablePush, pushState, type PushState } from "../lib/push";
import { useAuth } from "../lib/auth";
import { post } from "../lib/api";
import { Alert, Button, Card } from "./ui";

/** この端末で通知を受け取る設定。compact はホーム画面用（設定済みなら出さない） */
export function PushCard({ compact }: { compact?: boolean }) {
  const { me } = useAuth();
  const [st, setSt] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "red" | "green"; text: string } | null>(null);
  const [hidden, setHidden] = useState(() => {
    try {
      return localStorage.getItem("it:push-hidden") === "1";
    } catch {
      return false;
    }
  });
  useEffect(() => void pushState().then(setSt).catch(() => setSt("unsupported")), []);
  if (!st || me?.impersonatedBy) return null;
  if (compact && (st === "on" || st === "unsupported" || hidden)) return null;
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    setMsg(null);
    try {
      await fn();
      const s = await pushState();
      setSt(s);
      if (s !== "denied") setMsg({ tone: "green", text: ok });
    } catch (e) {
      setMsg({ tone: "red", text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };
  const worker = me?.role === "worker";
  return (
    <Card
      title="この端末で通知を受け取る"
      action={
        compact ? (
          <button
            className="text-xs text-slate-500 underline"
            onClick={() => {
              setHidden(true);
              try {
                localStorage.setItem("it:push-hidden", "1");
              } catch {
                /* noop */
              }
            }}
          >
            閉じる
          </button>
        ) : undefined
      }
    >
      <p className="text-sm text-slate-600">
        {worker ? "是正対応の割り当て、予定の期限、単独作業の応答遅れを、画面を閉じていても知らせます。" : "生存確認の応答なし、予定の抜け、点検の異常などを、画面を閉じていても知らせます。追加の契約や費用はかかりません。"}
      </p>
      <div className="mt-3 space-y-3">
        {st === "off" && (
          <Button variant="accent" disabled={busy} onClick={() => void run(enablePush, "登録しました。確認の通知を送りました")}>
            {busy ? "設定中…" : "通知を受け取る"}
          </Button>
        )}
        {st === "on" && (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(() => post("/push/test"), "確認の通知を送りました")}>
              確認の通知を送る
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(disablePush, "この端末の通知を止めました")}>
              この端末では受け取らない
            </Button>
          </div>
        )}
        {st === "ios-install" && <Alert tone="blue">iPhone・iPadでは、Safariの共有ボタンから「ホーム画面に追加」し、追加されたアイコンから開くと通知を設定できます。</Alert>}
        {st === "denied" && <Alert tone="amber">通知がブロックされています。端末またはブラウザの設定で、このサイトの通知を許可してください。</Alert>}
        {st === "unsupported" && <Alert tone="amber">このブラウザは通知に対応していません。</Alert>}
        {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
      </div>
    </Card>
  );
}
