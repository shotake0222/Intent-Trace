// プッシュ通知の受信と、タップ時に該当画面を開く処理（Service Worker に読み込まれる）
self.addEventListener("push", (event) => {
  let m = {};
  try {
    m = event.data ? event.data.json() : {};
  } catch {
    /* noop */
  }
  event.waitUntil(
    self.registration.showNotification(m.title || "Intent-Trace", {
      body: m.body || "",
      icon: "/icon-192.png",
      badge: "/icon-192.png",
      tag: m.tag || undefined,
      renotify: !!m.tag,
      requireInteraction: !!m.urgent,
      vibrate: m.urgent ? [400, 150, 400, 150, 400] : [200],
      data: { url: m.url || "/" }
    })
  );
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL((event.notification.data && event.notification.data.url) || "/", self.location.origin);
  if (url.origin !== self.location.origin) return;
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(async (list) => {
      const c = list.find((x) => new URL(x.url).pathname === url.pathname);
      if (c) return c.focus();
      return self.clients.openWindow(url.href);
    })
  );
});
