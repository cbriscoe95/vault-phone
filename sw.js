// Service worker for the on-phone Vault. Two jobs: keep a copy of the app
// itself so it opens with no internet, and pass media from the vault worker
// to <img> and <video>. It never holds a key and never stores media.
const VERSION = "27462387824c6931";
const FILES = ["./","./icon-180.png","./icon.svg","./manifest.webmanifest","./assets/index-Bk1R4sVo.js","./assets/index-BE2EG4j0.css","./assets/worker-CnEWeNxS.js"];
const CACHE = `vault-app-${VERSION}`;

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches
      .open(CACHE)
      .then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: "reload" }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((ks) => Promise.all(ks.filter((k) => k.startsWith("vault-app-") && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  const scope = new URL(self.registration.scope);
  if (url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname) || e.request.method !== "GET") return;
  // Without a vault name, it's a page from the first version that is still open.
  const m = /^api\/(?:(vault(?:-[0-9a-f]{16})?)\/)?items\/([0-9a-f]{32})\/(content|thumb)$/.exec(url.pathname.slice(scope.pathname.length));
  if (m) return e.respondWith(media(e, m[1], m[2], m[3]));
  e.respondWith(
    caches.open(CACHE).then(async (c) => (await c.match(e.request.mode === "navigate" ? "./" : e.request, { ignoreSearch: true })) || fetch(e.request)),
  );
});

function ask(client, msg) {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    const t = setTimeout(() => resolve(null), 10000);
    port1.onmessage = (ev) => {
      clearTimeout(t);
      resolve({ port: port1, head: ev.data });
    };
    client.postMessage(msg, [port2]);
  });
}

async function media(e, vault, id, what) {
  // Media requests don't always say which page they came from.
  const own = e.clientId && (await self.clients.get(e.clientId));
  const pages = own ? [own] : await self.clients.matchAll({ type: "window" });
  const msg = { type: "vault-media", vault, id, what, range: e.request.headers.get("range") };
  const answers = await Promise.all(pages.map((p) => ask(p, msg)));
  const a = answers.find((x) => x && x.head.status < 300) || answers.find(Boolean);
  if (!a) return new Response(null, { status: 503 });
  const { port, head } = a;
  if (head.status >= 300) return new Response(null, { status: head.status });
  const headers = { "content-type": head.mime, "cache-control": "no-store", "x-content-type-options": "nosniff" };
  if (head.body) return new Response(head.body, { headers });

  headers["accept-ranges"] = "bytes";
  headers["content-length"] = String(head.size ? head.end - head.start + 1 : 0);
  if (head.status === 206) headers["content-range"] = `bytes ${head.start}-${head.end}/${head.size}`;
  const body = new ReadableStream(
    {
      pull(ctl) {
        return new Promise((resolve) => {
          port.onmessage = (ev) => {
            if (ev.data.part) ctl.enqueue(new Uint8Array(ev.data.part));
            else if (ev.data.done) ctl.close();
            else ctl.error(new Error("Vault is locked or the file can't be read"));
            resolve();
          };
          port.postMessage("next");
        });
      },
      cancel() {
        port.postMessage("stop");
      },
    },
    { highWaterMark: 1 },
  );
  return new Response(body, { status: head.status, headers });
}
