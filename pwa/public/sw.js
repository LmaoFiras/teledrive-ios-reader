const STREAM_PREFIX = new URL("__tdstream/", self.registration.scope).pathname;
const CHUNK = 1024 * 1024;
const PREFETCH_CHUNKS = 3;

function rangeBounds(header, size) {
  if (!header) return { start: 0, end: size - 1, status: 200 };
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return null;
  let start = match[1] ? Number(match[1]) : NaN;
  let end = match[2] ? Number(match[2]) : NaN;
  if (Number.isNaN(start)) {
    const suffix = end;
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return null;
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else if (Number.isNaN(end)) {
    end = size - 1;
  }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || start >= size) return null;
  return { start, end: Math.min(end, size - 1), status: 206 };
}

async function askPage(event, payload) {
  const client = event.clientId ? await self.clients.get(event.clientId) : null;
  if (!client) throw new Error("The page that requested this stream is no longer available. Reload the reader page and try again.");
  const channel = new MessageChannel();
  const result = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      channel.port1.close();
      reject(new Error("Reader page did not respond within 120 seconds. The Telegram frame read may be stalled; keep the reader page open and retry."));
    }, 120000);
    channel.port1.onmessage = event => {
      clearTimeout(timeout);
      channel.port1.close();
      const data = event.data;
      if (data?.error) reject(new Error(data.error));
      else resolve(data);
    };
    channel.port1.onmessageerror = () => {
      clearTimeout(timeout);
      channel.port1.close();
      reject(new Error("Could not receive decrypted bytes from the reader page."));
    };
  });
  client.postMessage(payload, [channel.port2]);
  return result;
}

async function streamResponse(event, videoId) {
  const meta = await askPage(event, { type: "td-meta", videoId });
  const size = Number(meta.size);
  if (!Number.isSafeInteger(size) || size <= 0) return new Response("Invalid media size.", { status: 500 });
  const bounds = rangeBounds(event.request.headers.get("Range"), size);
  if (!bounds) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
  const length = bounds.end - bounds.start + 1;
  let cursor = bounds.start;
  let nextToSchedule = bounds.start;
  const pending = new Map();
  const scheduleAhead = () => {
    while (pending.size < PREFETCH_CHUNKS && nextToSchedule <= bounds.end) {
      const offset = nextToSchedule;
      const count = Math.min(CHUNK, bounds.end - offset + 1);
      const request = askPage(event, { type: "td-range", videoId, offset, count }).then(response => {
        const bytes = new Uint8Array(response.bytes);
        if (bytes.length !== count) throw new Error("The decrypted range was incomplete.");
        return bytes;
      });
      // A later prefetch may fail before pull() reaches it; keep that rejection
      // attached until its turn is consumed, avoiding an unhandled rejection.
      void request.catch(() => {});
      pending.set(offset, request);
      nextToSchedule += count;
    }
  };
  const body = new ReadableStream({
    start() {
      // ReadableStream serializes pull() calls. highWaterMark alone therefore
      // does not make range requests concurrent; explicitly launch them here.
      scheduleAhead();
    },
    async pull(controller) {
      try {
        if (cursor > bounds.end) {
          controller.close();
          return;
        }
        const request = pending.get(cursor);
        if (!request) throw new Error("The next decrypted range was not scheduled.");
        const bytes = await request;
        pending.delete(cursor);
        controller.enqueue(bytes);
        cursor += bytes.length;
        if (cursor > bounds.end) controller.close();
        else scheduleAhead();
      } catch (error) {
        pending.clear();
        controller.error(error);
      }
    },
    cancel() {
      pending.clear();
    }
  }, { highWaterMark: PREFETCH_CHUNKS });
  const headers = new Headers({
    "Accept-Ranges": "bytes",
    "Content-Type": meta.mimeType || "video/mp4",
    "Content-Length": String(length),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  });
  if (new URL(event.request.url).searchParams.get("download") === "1") headers.set("Content-Disposition", "attachment; filename=\"teledrive-video\"");
  if (bounds.status === 206) headers.set("Content-Range", `bytes ${bounds.start}-${bounds.end}/${size}`);
  return new Response(body, { status: bounds.status, headers });
}

self.addEventListener("install", event => event.waitUntil(self.skipWaiting()));
self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));
self.addEventListener("fetch", event => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || !url.pathname.startsWith(STREAM_PREFIX)) return;
  const videoId = decodeURIComponent(url.pathname.slice(STREAM_PREFIX.length));
  event.respondWith(streamResponse(event, videoId).catch(error =>
    new Response(error instanceof Error ? error.message : "Stream failed.", { status: 502 })
  ));
});
