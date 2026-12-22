// 日本時間の日付計算（サーバーはUTCで動くため、+9時間ずらした値で暦を扱う）
export const DAY = 86400_000;
const JST = 9 * 3600_000;

/** その時刻を含む日の 0:00(JST) */
export const jstDayStart = (ms: number) => Math.floor((ms + JST) / DAY) * DAY - JST;
export const jstParts = (ms: number) => {
  const d = new Date(ms + JST);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), wd: d.getUTCDay(), h: d.getUTCHours() };
};
export const jstMonth = (ms: number) => new Date(ms + JST).toISOString().slice(0, 7);
export const jstDate = (ms: number) => new Date(ms + JST).toISOString().slice(0, 10);
export const isMonth = (s: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(s);
export function monthRange(month: string) {
  const [y, m] = month.split("-").map(Number);
  return { from: Date.UTC(y, m - 1, 1) - JST, to: Date.UTC(y, m, 1) - JST - 1 };
}

export interface Recurrence {
  freq: "weekly" | "monthly";
  weekdays: number;
  month_day: number | null;
  start_min: number;
  window_min: number;
}
/** dayStart(JST 0:00) の日に予定があるか */
export function occursOn(s: Recurrence, dayStart: number) {
  const p = jstParts(dayStart);
  if (s.freq === "weekly") return !!(s.weekdays & (1 << p.wd));
  const last = new Date(Date.UTC(p.y, p.m, 0)).getUTCDate();
  return p.d === Math.min(s.month_day ?? 1, last);
}
