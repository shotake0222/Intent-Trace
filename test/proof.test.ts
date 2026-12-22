import { describe, expect, it } from "vitest";
import { b64url, b64urlDecode } from "../worker/lib/crypto";
import { encryptPayload, isPushEndpoint, vapidHeader } from "../worker/lib/webpush";
import { jstDayStart, jstMonth, monthRange, occursOn } from "../worker/lib/time";
import { TEMPLATES } from "../shared/templates";

const jst = (s: string) => Date.parse(`${s}+09:00`);

describe("プッシュ通知の暗号化", () => {
  it("RFC 8291 付録Aの例と一致する", async () => {
    const pub = b64urlDecode("BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8");
    const jwk = { kty: "EC", crv: "P-256", x: b64url(pub.slice(1, 33)), y: b64url(pub.slice(33)), d: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw", ext: true };
    const alg = { name: "ECDH", namedCurve: "P-256" };
    const privateKey = await crypto.subtle.importKey("jwk", jwk, alg, true, ["deriveBits"]);
    const publicKey = await crypto.subtle.importKey("raw", pub, alg, true, []);
    const out = await encryptPayload(
      new TextEncoder().encode("When I grow up, I want to be a watermelon"),
      "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
      "BTBZMqHH6r4Tts7J_aSIgg",
      { salt: b64urlDecode("DGv6ra1nlYgDCS1FRnbzlw"), keys: { publicKey, privateKey } as CryptoKeyPair }
    );
    expect(b64url(out)).toBe(
      "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN"
    );
  });
  it("署名ヘッダーが検証できる", async () => {
    const k = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const h = await vapidHeader({ publicKey: "PUB", jwk: (await crypto.subtle.exportKey("jwk", k.privateKey)) as JsonWebKey }, "https://fcm.googleapis.com/fcm/send/abc", "https://example.com");
    const [, head, claims, sig] = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=PUB$/.exec(h)!;
    expect(JSON.parse(new TextDecoder().decode(b64urlDecode(claims))).aud).toBe("https://fcm.googleapis.com");
    expect(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, k.publicKey, b64urlDecode(sig), new TextEncoder().encode(`${head}.${claims}`))).toBe(true);
  });
  it("配信サーバー以外へは送らない", () => {
    expect(isPushEndpoint("https://fcm.googleapis.com/fcm/send/x")).toBe(true);
    expect(isPushEndpoint("https://web.push.apple.com/x")).toBe(true);
    expect(isPushEndpoint("https://evil-fcm.googleapis.com.example.com/x")).toBe(false);
    expect(isPushEndpoint("http://fcm.googleapis.com/x")).toBe(false);
    expect(isPushEndpoint("https://169.254.169.254/x")).toBe(false);
  });
});

describe("日本時間の予定", () => {
  const w = (weekdays: number) => ({ freq: "weekly" as const, weekdays, month_day: null, start_min: 0, window_min: 60 });
  const m = (d: number) => ({ freq: "monthly" as const, weekdays: 127, month_day: d, start_min: 0, window_min: 60 });
  it("日付の境目は日本時間の0時", () => {
    expect(jstDayStart(jst("2026-12-23T00:00:00"))).toBe(jst("2026-12-23T00:00:00"));
    expect(jstDayStart(jst("2026-12-23T08:59:00"))).toBe(jst("2026-12-23T00:00:00"));
    expect(jstMonth(jst("2027-01-01T00:30:00"))).toBe("2027-01");
    expect(monthRange("2026-12")).toEqual({ from: jst("2026-12-01T00:00:00"), to: jst("2027-01-01T00:00:00") - 1 });
  });
  it("曜日と月末", () => {
    expect(occursOn(w(62), jst("2026-12-23T00:00:00"))).toBe(true); // 水
    expect(occursOn(w(62), jst("2026-12-27T00:00:00"))).toBe(false); // 日
    expect(occursOn(m(31), jst("2027-02-28T00:00:00"))).toBe(true);
    expect(occursOn(m(31), jst("2027-03-30T00:00:00"))).toBe(false);
    expect(occursOn(m(31), jst("2027-03-31T00:00:00"))).toBe(true);
  });
});

describe("業種テンプレート", () => {
  it("場所の参照が正しく、名前が重複しない", () => {
    for (const t of TEMPLATES) {
      const z = new Set(t.zones.map((x) => x.name));
      for (const p of [...t.points, ...t.equipment]) expect(z.has(p.zone), `${t.code} ${p.zone}`).toBe(true);
      expect(new Set(t.points.map((p) => p.label)).size).toBe(t.points.length);
      expect(t.schedule.windowMin).toBeLessThanOrEqual(1440);
    }
  });
});
