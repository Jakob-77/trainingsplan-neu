const CACHE_NAME = "trainingsplaner-v32";
const SHELL_FILES = [
  "/",
  "/style.css",
  "/app.js",
  "/i18n.js",
  "/manifest.json",
  "/fonts/sofia-sans.woff2",
  "/fonts/sofia-sans-condensed.woff2",
  "/icons/club-logo.png",
  "/icons/icon-192.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_FILES)).catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

// API-Aufrufe: immer aus dem Netz (aktuelle Daten). Eigene Dateien: Netz zuerst, sonst Cache.
// Fremde Bilder (z. B. Gegner-Logos) laufen unveraendert am Cache vorbei.
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || url.origin !== self.location.origin) return;

  if (url.pathname.startsWith("/api/")) {
    event.respondWith(fetch(event.request).catch(() => new Response(JSON.stringify({ error: "Offline" }), { status: 503, headers: { "Content-Type": "application/json" } })));
    return;
  }

  event.respondWith(
    fetch(event.request)
      .then((res) => {
        if (res.ok) { // Fehlerseiten nie merken
          const copy = res.clone();
          event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy)).catch(() => {}));
        }
        return res;
      })
      .catch(async () => (await caches.match(event.request)) || (event.request.mode === "navigate" && (await caches.match("/"))) || Response.error())
  );
});

// ---------- Benachrichtigungen (Web-Push) ----------
// Jede eingehende Nachricht MUSS angezeigt werden (Vorgabe von iOS/Chrome), sonst entzieht das System die Erlaubnis.
self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (e) {
    data = { body: event.data ? event.data.text() : "" };
  }
  event.waitUntil(
    self.registration.showNotification(data.title || "Trainingsplaner", {
      body: data.body || "",
      icon: "/icons/icon-192.png",
      badge: "/icons/badge-96.png",
      tag: data.tag || undefined,
      data: { url: data.url || "/" },
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || "/";
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      for (const client of list) {
        if ("focus" in client) return client.focus();
      }
      return self.clients.openWindow(url);
    })
  );
});
