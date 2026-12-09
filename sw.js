/* Flex service worker: shows push notifications. Pushes have no payload — we fetch what is waiting. */
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  event.waitUntil(
    (async () => {
      let items = [];
      let repeat = false;
      try {
        const sub = await self.registration.pushManager.getSubscription();
        if (sub) {
          const r = await fetch("/api/push/pending", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ endpoint: sub.endpoint }),
          });
          if (r.ok) {
            const j = await r.json();
            items = j.items || [];
            repeat = !!j.repeat;
            // Red number on the home-screen icon (admins: new support messages).
            if (typeof j.badge === "number" && self.navigator.setAppBadge) {
              if (j.badge > 0) self.navigator.setAppBadge(j.badge).catch(() => {});
              else if (self.navigator.clearAppBadge) self.navigator.clearAppBadge().catch(() => {});
            }
          }
        }
      } catch (_) {
        /* offline */
      }
      // A push must always show something (iOS revokes permission otherwise).
      if (!items.length) items = [{ id: "flex", title: "Flex", body: "Yeni bildiriş var", url: "/" }];
      await Promise.all(
        items.map((n) =>
          self.registration.showNotification(n.title, {
            body: n.body,
            tag: n.id,
            icon: "/icon-192.png",
            badge: "/icon-192.png",
            data: { url: n.url || "/" },
            renotify: false,
            silent: repeat,
          })
        )
      );
    })()
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL((event.notification.data && event.notification.data.url) || "/", self.location.origin).href;
  event.waitUntil(
    (async () => {
      const all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const c of all) {
        if ("focus" in c) {
          await c.focus();
          if ("navigate" in c) await c.navigate(url).catch(() => {});
          return;
        }
      }
      await self.clients.openWindow(url);
    })()
  );
});
