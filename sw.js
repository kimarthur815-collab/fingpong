// 큰 파일(자세 인식 모델·wasm·라이브러리)을 기기에 저장해 두고 다음부터 바로 씀.
// 이 파일들은 안 바뀌므로 저장본을 먼저 씀. 바꿀 땐 이름(v1)을 올리면 새로 받음.
const CACHE = 'fingpong-assets-v1';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
  await self.clients.claim();
})()));
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || !/\/(models|vendor)\//.test(u.pathname)) return;
  e.respondWith((async () => {
    const c = await caches.open(CACHE);
    const hit = await c.match(e.request, { ignoreSearch: true });
    if (hit) return hit;
    const r = await fetch(e.request);
    if (r.ok) c.put(e.request, r.clone()).catch(() => {});
    return r;
  })());
});
