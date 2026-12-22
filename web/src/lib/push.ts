import { get, post } from "./api";

export type PushState = "unsupported" | "ios-install" | "denied" | "off" | "on";

const supported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
const isIos = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
/** 開発中など Service Worker が無い環境で待ち続けないようにする */
const registration = async () => (await navigator.serviceWorker.getRegistration()) ?? null;

export async function pushState(): Promise<PushState> {
  if (!supported()) return isIos() ? "ios-install" : "unsupported";
  if (Notification.permission === "denied") return "denied";
  const sub = await (await registration())?.pushManager.getSubscription();
  return sub && Notification.permission === "granted" ? "on" : "off";
}

const toBytes = (b64: string) => Uint8Array.from(atob(b64.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(b64.length / 4) * 4, "=")), (c) => c.charCodeAt(0));

export async function enablePush(): Promise<PushState> {
  if ((await Notification.requestPermission()) !== "granted") return pushState();
  const reg = await registration();
  if (!reg) throw new Error("アプリの準備がまだ終わっていません。画面を再読み込みしてからお試しください");
  const { publicKey } = await get<{ publicKey: string }>("/push");
  // 以前の鍵で登録されていると失敗するため、いったん解除してから登録する
  await (await reg.pushManager.getSubscription())?.unsubscribe();
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: toBytes(publicKey) });
  const j = sub.toJSON();
  await post("/push/subscribe", { endpoint: j.endpoint, keys: j.keys });
  await post("/push/test");
  return "on";
}

export async function disablePush() {
  const sub = await (await registration())?.pushManager.getSubscription();
  if (!sub) return;
  await post("/push/unsubscribe", { endpoint: sub.endpoint }).catch(() => {});
  await sub.unsubscribe();
}
