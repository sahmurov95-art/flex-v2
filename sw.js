/* Flex service worker: shows push notifications. Pushes have no payload — we fetch what is waiting. */
/* App shell (owner 2026-12-22 'Flex basan kimi açılsın, bəzən heç açmır'): the page and its code files are kept on the
   phone, so the home-screen app opens from the device at once — even on a slow, dropped or deploying network.
   - "/" (the app page): served from the phone and refreshed in the background (next launch = newest build);
     "/?fresh=…" = network first (after a deploy or a missing code file), phone copy only if offline.
   - /assets/*: hashed, never change → phone first, network once. Old builds' files stay, so an app that is still
     open after a deploy can load its screens. Trimmed to the newest 400 files.
   - /api, /s/<id>, media, other sites: untouched (always network). */
const SHELL = "flex-shell-v1";
const ASSETS = "flex-assets-v1";

self.addEventListener("install", (e) => {
  self.skipWaiting();
  e.waitUntil(
    caches
      .open(SHELL)
      .then((c) => fetch("/", { cache: "no-store", credentials: "same-origin" }).then((r) => (r.ok ? c.put("/", r) : null)))
      .catch(() => {})
  );
});
self.addEventListener("activate", (e) =>
  e.waitUntil(
    (async () => {
      for (const k of await caches.keys()) if (k.startsWith("flex-") && k !== SHELL && k !== ASSETS) await caches.delete(k);
      await self.clients.claim();
    })()
  )
);

const fromNetwork = async (req) => {
  const r = await fetch(req, { cache: "no-store" });
  if (r.ok && r.type === "basic") {
    const copy = r.clone();
    caches.open(SHELL).then((c) => c.put("/", copy)).catch(() => {});
  }
  return r;
};

async function shell(event, url) {
  const cached = await caches.match("/", { cacheName: SHELL });
  if (url.searchParams.has("fresh") || !cached) {
    try {
      return await fromNetwork(event.request);
    } catch (err) {
      if (cached) return cached;
      throw err;
    }
  }
  event.waitUntil(fromNetwork(event.request).catch(() => {}));
  return cached;
}

async function asset(req) {
  const c = await caches.open(ASSETS);
  const hit = await c.match(req);
  if (hit) return hit;
  const r = await fetch(req);
  if (r.ok && r.type === "basic") {
    await c.put(req, r.clone()).catch(() => {});
    c.keys().then((keys) => keys.slice(0, Math.max(0, keys.length - 400)).forEach((k) => c.delete(k))).catch(() => {});
  }
  return r;
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (req.mode === "navigate" && (url.pathname === "/" || url.pathname === "/index.html")) {
    event.respondWith(shell(event, url));
  } else if (url.pathname.startsWith("/assets/")) {
    event.respondWith(asset(req));
  }
});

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
