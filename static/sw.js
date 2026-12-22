"use strict";
// Keeps the pages and the last data on this device, for when there is no connection.
// The server always comes first, so an update shows up right away.

const CACHE = "study-desk";
const PAGES = ["/", "/ui.js", "/words.js", "/timer.js", "/app.js", "/style.css", "/manifest.webmanifest", "/icon-180.png", "/icon-192.png"];
const WAIT = 4000;

addEventListener("install", (event) => {
  skipWaiting();
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(PAGES)));
});
addEventListener("activate", (event) => event.waitUntil(clients.claim()));

addEventListener("fetch", (event) => {
  const { pathname, origin } = new URL(event.request.url);
  if (event.request.method !== "GET" || origin !== location.origin) return;
  if (PAGES.includes(pathname) || pathname === "/api/state") event.respondWith(serverFirst(event, pathname));
});

async function serverFirst(event, key) {
  const cache = await caches.open(CACHE);
  const fromServer = fetch(event.request).then(async (response) => {
    if (response.ok) await cache.put(key, response.clone());
    return response;
  });
  event.waitUntil(fromServer.catch(() => {}));
  const kept = await cache.match(key);
  if (!kept) return fromServer;
  // A very slow connection counts as none.
  const slow = new Promise((resolve) => setTimeout(resolve, WAIT));
  const response = await Promise.race([fromServer.catch(() => null), slow]);
  if (response && response.status < 500) return response;
  const headers = new Headers(kept.headers);
  headers.set("X-From-Cache", "1");
  return new Response(kept.body, { status: kept.status, headers });
}
