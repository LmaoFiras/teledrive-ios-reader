import { TelegramClient } from "teleproto";
import { MemorySession } from "teleproto/sessions";
import { readPlainRange, scanTeleDriveArchive, type ArchiveScanResult } from "./archive";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const connectForm = $("connect-form") as HTMLFormElement;
const authArea = $("auth-area");
const authForm = $("auth-form") as HTMLFormElement;
const authPrompt = $("auth-prompt");
const authLabel = $("auth-label");
const authInput = $("auth-input") as HTMLInputElement;
const status = $("status");
const connectButton = $("connect") as HTMLButtonElement;
const scanArea = $("scan-area");
const scanForm = $("scan-form") as HTMLFormElement;
const scanButton = $("scan-button") as HTMLButtonElement;
const scanStatus = $("scan-status");
const videoList = $("video-list");
const playerArea = $("player-area");
const player = $("video-player") as HTMLVideoElement;

let lastStreamMeta = "not received";
async function inspectMp4(readRange: (offset: number, count: number) => Promise<Uint8Array>, totalSize: number): Promise<string> {
  const view32 = (bytes: Uint8Array, offset: number) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(offset, false);
  const readU64 = (bytes: Uint8Array, offset: number) => {
    const value = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getBigUint64(offset, false);
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('MP4 box size exceeds safe integer range.');
    return Number(value);
  };
  const boxes: Array<{type:string; offset:number; size:number; header:number}> = [];
  let offset = 0;
  while (offset + 8 <= totalSize && boxes.length < 256) {
    const header = await readRange(offset, 8);
    let size = view32(header, 0);
    const type = String.fromCharCode(...header.subarray(4, 8));
    let headerSize = 8;
    if (size === 1) { const extended = await readRange(offset, 16); size = readU64(extended, 8); headerSize = 16; }
    else if (size === 0) size = totalSize - offset;
    if (size < headerSize || offset + size > totalSize) throw new Error('Invalid MP4 box ' + type + ' at byte ' + offset + ' (size ' + size + ').');
    boxes.push({type, offset, size, header:headerSize});
    offset += size;
  }
  const moov = boxes.find(box => box.type === 'moov');
  if (!moov) return 'MP4 boxes: ' + boxes.map(b => b.type).join(', ') + '; moov not found in top-level scan.';
  if (moov.size > 8 * 1024 * 1024) return 'MP4 boxes: ' + boxes.map(b => b.type).join(', ') + '; moov is unusually large (' + moov.size + ' bytes).';
  const payload = new Uint8Array(moov.size);
  for (let done = 0; done < moov.size; done += 1024 * 1024) { const count = Math.min(1024 * 1024, moov.size - done); payload.set(await readRange(moov.offset + done, count), done); }
  const known = ['avc1','avc3','hvc1','hev1','mp4v','vp09','av01','mp4a','ac-3','ec-3','Opus','alac','avcC','hvcC','av1C','esds','vpcC'];
  const found = known.filter(code => { const needle = [...code].map(c => c.charCodeAt(0)); outer: for (let i=0;i<=payload.length-needle.length;i++) { for(let j=0;j<needle.length;j++) if(payload[i+j]!==needle[j]) continue outer; return true; } return false; });
  return 'MP4 boxes: ' + boxes.map(b => b.type + '@' + b.offset + ':' + b.size).join(', ') + '; moov=' + moov.size + ' bytes; codec/sample-entry markers: ' + (found.join(', ') || 'none recognized') + '.';
}
player.addEventListener("loadedmetadata", () => {
  const duration = Number.isFinite(player.duration) ? Math.round(player.duration) : 0;
  scanStatus.textContent = duration > 0
    ? `Video metadata loaded · ${Math.floor(duration / 60)}:${String(duration % 60).padStart(2, "0")} duration.`
    : "Video metadata loaded, but the browser did not report a duration.";
});
player.addEventListener("error", () => {
  const code = player.error?.code;
  const detail = code === 2 ? "network error while fetching decrypted video bytes"
    : code === 3 ? "browser could not decode the decrypted video format"
    : code === 4 ? "browser rejected the stream MIME type, container, or codec"
    : "unknown media playback error";
  const browserMessage = player.error?.message?.trim();
  scanStatus.textContent = `Playback failed: ${detail} (media error ${code ?? "n/a"}).${browserMessage ? " Browser: " + browserMessage + "." : ""} Stream probe: ${lastStreamMeta}. Network state: ${player.networkState}; ready state: ${player.readyState}.`;
});

let client: TelegramClient | undefined;
let archive: ArchiveScanResult | undefined;
let pendingResolve: ((value: string) => void) | undefined;

if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
  void navigator.serviceWorker.register(new URL("sw.js?v=2026-12-15-r7", document.baseURI), { scope: new URL("./", document.baseURI).pathname, updateViaCache: "none" })
    .then(registration => registration.update())
    .catch(error => { scanStatus.textContent = `Safari streaming worker could not be registered: ${String(error)}`; });
}

navigator.serviceWorker?.addEventListener("message", async event => {
  const port = event.ports[0];
  const request = event.data as { type?: string; videoId?: string; offset?: number; count?: number };
  if (!port) return;
  if (!archive || !client || !request.videoId) {
    port.postMessage({ error: "Reader is not ready to serve this stream. Reconnect to Telegram and scan the archive again." });
    return;
  }
  const video = archive.videos.find(item => item.id === request.videoId);
  if (!video) {
    port.postMessage({ error: "This video is not in the verified archive index." });
    return;
  }
  if (request.type === "td-meta") {
    try {
      const header = await readPlainRange(client, archive, video, 0, Math.min(16, video.size));
      const ascii = (start: number, end: number) => String.fromCharCode(...header.subarray(start, end));
      const hex = [...header.subarray(0, 12)].map(byte => byte.toString(16).padStart(2, "0")).join(" ");
      let mimeType = "";
      if (header.length >= 8 && ascii(4, 8) === "ftyp") {
        const brand = ascii(8, 12);
        mimeType = brand === "qt  " ? "video/quicktime" : "video/mp4";
      } else if (header.length >= 4 && header[0] === 0x1a && header[1] === 0x45 && header[2] === 0xdf && header[3] === 0xa3) {
        mimeType = "video/webm";
      } else if (header.length >= 4 && ascii(0, 4) === "OggS") {
        mimeType = "video/ogg";
      } else {
        throw new Error("Decrypted bytes do not have a recognized browser-playable video signature (first bytes: " + hex + "; manifest MIME: " + (video.mimeType || "missing") + "). The stream may use an unsupported container or the TeleDrive decryption layout may be incorrect.");
      }
      let containerDiagnostic = "";
      if (mimeType === "video/mp4") containerDiagnostic = await inspectMp4((offset, count) => readPlainRange(client!, archive!, video, offset, count), video.size);
      lastStreamMeta = `container=${mimeType}, size=${video.size}, header=${hex}. ${containerDiagnostic}`;
      port.postMessage({ size: video.size, mimeType });
    } catch (error) {
      port.postMessage({ error: error instanceof Error ? error.message : String(error) });
    }
    return;
  }
  if (request.type === "td-range" && Number.isSafeInteger(request.offset) && Number.isSafeInteger(request.count)) {
    try {
      const bytes = await readPlainRange(client, archive, video, request.offset!, request.count!);
      const buffer = bytes.buffer as ArrayBuffer;
      port.postMessage({ bytes: buffer }, [buffer]);
    } catch (error) {
      port.postMessage({ error: error instanceof Error ? error.message : String(error) });
    }
  }
});

function ask(prompt: string, label: string, inputType = "text"): Promise<string> {
  authPrompt.textContent = prompt;
  authLabel.firstChild && (authLabel.firstChild.textContent = label);
  authInput.type = inputType;
  authInput.value = "";
  authArea.hidden = false;
  authInput.focus();
  return new Promise(resolve => { pendingResolve = resolve; });
}

authForm.addEventListener("submit", event => {
  event.preventDefault();
  if (!pendingResolve || !authInput.value.trim()) return;
  const resolve = pendingResolve;
  pendingResolve = undefined;
  resolve(authInput.value.trim());
  authArea.hidden = true;
});

connectForm.addEventListener("submit", async event => {
  event.preventDefault();
  if (client) return;
  const apiId = Number(($("api-id") as HTMLInputElement).value.trim());
  const apiHashInput = $("api-hash") as HTMLInputElement;
  const apiHash = apiHashInput.value.trim();
  if (!Number.isSafeInteger(apiId) || apiId <= 0 || !apiHash) {
    status.textContent = "Enter a valid API ID and API hash.";
    return;
  }
  connectButton.disabled = true;
  status.textContent = "Opening a direct Telegram connection…";
  try {
    client = new TelegramClient(new MemorySession(), apiId, apiHash, {
      connectionRetries: 3,
      maxConcurrentDownloads: 4,
      downloadPool: {
        partSize: 512 * 1024,
        sessions: 4,
        download: { inFlight: 8, partSize: 512 * 1024 }
      }
    });
    await client.start({
      phoneNumber: () => ask("Enter your Telegram phone number with country code.", "Phone number"),
      phoneCode: () => ask("Enter the login code Telegram sends you.", "Login code"),
      password: () => ask("Enter your Telegram two-step verification password, if requested.", "2-step password", "password"),
      emailAddress: () => ask("Telegram requested an email address.", "Email address", "email"),
      emailVerification: () => ask("Enter the email verification code.", "Email code"),
      onError: error => { status.textContent = `Telegram sign-in: ${String(error)}`; }
    });
    const me = await client.getMe();
    status.textContent = `Connected to Telegram as ${"username" in me && me.username ? "@"+me.username : "your account"}.`;
    connectForm.hidden = true;
    scanArea.hidden = false;
    apiHashInput.value = "";
    ($("api-id") as HTMLInputElement).value = "";
  } catch (error) {
    client = undefined;
    status.textContent = `Could not connect: ${error instanceof Error ? error.message : String(error)}`;
    connectButton.disabled = false;
    apiHashInput.value = "";
  }
});

scanForm.addEventListener("submit", async event => {
  event.preventDefault();
  if (!client) return;
  const passphraseInput = $("passphrase") as HTMLInputElement;
  const passphrase = passphraseInput.value;
  passphraseInput.value = "";
  scanButton.disabled = true;
  scanStatus.textContent = "Verifying the private TeleDrive channel and decrypting its index…";
  videoList.replaceChildren();
  player.pause();
  player.removeAttribute("src");
  playerArea.hidden = true;
  try {
    archive = await scanTeleDriveArchive(client, passphrase);
    scanStatus.textContent = `Verified ${archive.channelTitle}. Found ${archive.videos.length} complete encrypted video(s). Tap Play to stream.`;
    for (const video of archive.videos) {
      const item = document.createElement("li");
      const details = document.createElement("span");
      const size = video.size >= 1_073_741_824
        ? (video.size / 1_073_741_824).toFixed(2) + " GB"
        : (video.size / 1_048_576).toFixed(1) + " MB";
      details.textContent = `${video.name} · ${size}`;
      const play = document.createElement("button");
      play.type = "button";
      play.className = "play-button";
      play.textContent = "Play";
      const download = document.createElement("a");
      download.className = "play-button";
      download.textContent = "Download";
      download.href = new URL("__tdstream/" + encodeURIComponent(video.id) + "?download=1", document.baseURI).href;
      download.download = video.name;
      download.addEventListener("click", () => { scanStatus.textContent = "Starting decrypted download: " + video.name + ". Keep this page open until it finishes."; });
      play.addEventListener("click", async () => {
        await navigator.serviceWorker.ready;
        if (!navigator.serviceWorker.controller) {
          scanStatus.textContent = "Safari has installed the streaming worker. Reload this page once, then scan again.";
          return;
        }
        const streamUrl = new URL(`__tdstream/${encodeURIComponent(video.id)}`, document.baseURI).href;
        scanStatus.textContent = "Checking the Telegram-to-browser stream before opening the player…";
        try {
          const probe = await fetch(streamUrl, {
            headers: { Range: "bytes=0-0" },
            cache: "no-store"
          });
          if (!probe.ok) {
            const detail = (await probe.text()).slice(0, 500);
            throw new Error(`Stream worker returned HTTP ${probe.status}: ${detail || probe.statusText}`);
          }
          const probeBytes = await probe.arrayBuffer();
          if (probe.status !== 206 || probeBytes.byteLength !== 1) {
            throw new Error(`Unexpected stream probe response: HTTP ${probe.status}, ${probeBytes.byteLength} byte(s), Content-Type ${probe.headers.get("Content-Type") || "missing"}.`);
          }
          lastStreamMeta = `${lastStreamMeta}; preflight passed; ${probe.headers.get("Content-Type") || "no MIME"}; 1 byte returned`;
        } catch (error) {
          scanStatus.textContent = `Stream preflight failed: ${error instanceof Error ? error.message : String(error)}`;
          return;
        }
        playerArea.hidden = false;
        player.pause();
        player.src = streamUrl;
        player.load();
        try { await player.play(); }
        catch (error) {
          scanStatus.textContent = error instanceof Error && error.name === "NotAllowedError"
            ? "Tap Play in the video controls to begin."
            : `Playback could not start: ${error instanceof Error ? error.message : String(error)}`;
        }
      });
      item.append(details, play, download);
      videoList.append(item);
    }
  } catch (error) {
    archive = undefined;
    scanStatus.textContent = error instanceof Error ? error.message : String(error);
  } finally {
    scanButton.disabled = false;
  }
});

window.addEventListener("pagehide", () => {
  void client?.disconnect();
});
