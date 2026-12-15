import { Api, type TelegramClient } from "teleproto";
import { FileDownloader } from "teleproto/client/files/FileDownloader";
import { decodeKeyBackup, decodeManifest, decryptFrame, encryptedFrameOffset, streamSalt, TELEDRIVE_CHUNK_SIZE, type Manifest } from "./crypto";

export interface ArchivePart {
  index: number;
  plaintextOffset: number;
  plaintextSize: number;
  storedSize: number;
  messageId: number;
  document: Api.Document;
}
export interface ArchiveVideo {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  partCount: number;
  parts: ArchivePart[];
}
interface Group { manifest: Manifest; parts: ArchivePart[]; }
export interface ArchiveScanResult {
  videos: ArchiveVideo[];
  contentKey: Uint8Array;
  ownDriveKey?: Uint8Array;
  sharedKey?: Uint8Array;
  channelTitle: string;
  channel: Api.Channel;
  saltCache: Map<number, Uint8Array>;
  frameCache: Map<string, Uint8Array>;
  framePromises: Map<string, Promise<Uint8Array>>;
}

function asNumber(value: {toJSNumber?: () => number} | number | undefined): number {
  if (typeof value === "number") return value;
  return value?.toJSNumber?.() ?? 0;
}
function getDocument(message: Api.Message): Api.Document | undefined {
  const media = message.media;
  return media instanceof Api.MessageMediaDocument && media.document instanceof Api.Document
    ? media.document : undefined;
}
function filename(document: Api.Document): string {
  const attribute = document.attributes.find(a => a instanceof Api.DocumentAttributeFilename);
  return attribute instanceof Api.DocumentAttributeFilename ? attribute.fileName : "unnamed";
}
function inputLocation(document: Api.Document): Api.InputDocumentFileLocation {
  return new Api.InputDocumentFileLocation({
    id: document.id,
    accessHash: document.accessHash,
    fileReference: document.fileReference,
    thumbSize: ""
  });
}

export async function scanTeleDriveArchive(client: TelegramClient, passphrase: string): Promise<ArchiveScanResult> {
  const dialogs = await client.getDialogs({ limit: 1000 });
  let storageChannel: Api.Channel | undefined;
  for (const dialog of dialogs) {
    if (dialog.title !== "TeleDrive" || !(dialog.entity instanceof Api.Channel)) continue;
    const channel = dialog.entity;
    if (!channel.accessHash) continue;
    const activeNames = channel.usernames?.filter(u => u.active) ?? [];
    if (!channel.broadcast || !channel.creator || channel.username || activeNames.length) continue;
    try {
      const full = await client.invoke(new Api.channels.GetFullChannel({
        channel: new Api.InputChannel({ channelId: channel.id, accessHash: channel.accessHash })
      }));
      if (full.fullChat instanceof Api.ChannelFull && full.fullChat.about.includes("#teledrive-storage")) {
        storageChannel = channel;
        break;
      }
    } catch {
      // Ignore candidates that cannot be fully verified.
    }
  }
  if (!storageChannel) throw new Error("No private TeleDrive channel matching the official storage marker was found. Nothing was changed.");

  const history = await client.getMessages(storageChannel, { limit: 10_000 });
  const messages = Array.from(history).filter((m): m is Api.Message => m instanceof Api.Message && getDocument(m) !== undefined);
  const backupMessage = messages.find(m => m.message.includes("#teledrive-keybackup"));
  if (!backupMessage) throw new Error("The TeleDrive key-backup message was not found in the verified channel.");
  const backupBytes = await client.downloadMedia(backupMessage);
  if (!(backupBytes instanceof Uint8Array)) throw new Error("Telegram did not return the small key-backup bytes in memory.");
  const restored = await decodeKeyBackup(new Uint8Array(backupBytes), passphrase);
  const ownDriveKey = restored.isOwnDriveKey ? restored.key : undefined;
  const sharedKey = restored.isOwnDriveKey ? undefined : restored.key;

  const grouped = new Map<string, Group>();
  for (const message of messages) {
    if (message.id === backupMessage.id) continue;
    const document = getDocument(message);
    if (!document) continue;
    let manifest: Manifest;
    try { manifest = await decodeManifest(message.message, sharedKey, ownDriveKey); }
    catch { continue; }
    const name = filename(document);
    const mime = manifest.m ?? document.mimeType;
    const isVideo = mime.toLowerCase().startsWith("video/") || /\.(mp4|mov|m4v|webm)$/i.test(name);
    if (!isVideo || manifest.e !== true) continue;
    const partCount = manifest.pc && manifest.pc > 0 ? manifest.pc : 1;
    const part: ArchivePart = {
      index: manifest.pi ?? 0,
      plaintextOffset: manifest.po ?? 0,
      plaintextSize: manifest.ps && manifest.ps > 0 ? manifest.ps : (manifest.s ?? 0),
      storedSize: asNumber(document.size),
      messageId: message.id,
      document
    };
    const group = grouped.get(manifest.id) ?? { manifest: { ...manifest, pc: partCount }, parts: [] };
    group.parts.push(part);
    grouped.set(manifest.id, group);
  }

  const videos: ArchiveVideo[] = [];
  for (const [id, group] of grouped) {
    const parts = group.parts.sort((a, b) => a.index - b.index);
    const expectedCount = group.manifest.pc ?? 1;
    if (parts.length !== expectedCount || parts.some((p, i) => p.index !== i)) continue;
    let nextOffset = 0;
    let complete = true;
    for (const part of parts) {
      if (part.plaintextOffset !== nextOffset || part.plaintextSize <= 0) { complete = false; break; }
      nextOffset += part.plaintextSize;
    }
    if (!complete || nextOffset !== (group.manifest.s ?? 0)) continue;
    videos.push({
      id, name: group.manifest.n, mimeType: group.manifest.m ?? "video/mp4",
      size: group.manifest.s ?? 0, partCount: expectedCount, parts
    });
  }
  videos.sort((a, b) => a.name.localeCompare(b.name));
  return {
    videos, contentKey: restored.key, ownDriveKey, sharedKey,
    channelTitle: storageChannel.title, channel: storageChannel,
    saltCache: new Map(), frameCache: new Map(), framePromises: new Map()
  };
}

/** Fetches only the requested encrypted range. FileDownloader handles Telegram DC migration and CDN redirects. */
/** Fetches Telegram-aligned blocks, then slices the exact encrypted byte range locally.
 * Telegram requires precise offsets in 1 KiB units and limits that divide a 1 MiB fragment.
 * Requests use the maximum valid 1 MiB precise window, internally split into
 * Telegram's maximum 512 KiB transfer parts.
 */
export async function readEncryptedRange(
  client: TelegramClient, channel: Api.Channel, part: ArchivePart, offset: number, count: number
): Promise<Uint8Array> {
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(count) ||
      offset < 0 || count <= 0 || count > 1_100_000 || offset + count > part.storedSize) {
    throw new Error("Invalid encrypted Telegram byte range.");
  }

  // Telegram precise downloads are limited to one 1 MiB fragment per request.
  // Telegram's precise getFile window can be 1 MiB; teleproto schedules it
  // as two maximum-size 512 KiB transfer parts.
  const FRAGMENT = 1024 * 1024;
  const requestedEnd = offset + count;
  const result = new Uint8Array(count);
  const covered = new Uint8Array(count);
  let coveredBytes = 0;

  // Telegram precise limits must divide 1 MiB. Use the smallest valid
  // limit that can contain this fragment's requested portion: tiny metadata
  // and frame-marker reads should not trigger a full 1 MiB transfer.
  const validLimits = [1024, 4096, 16 * 1024, 64 * 1024, 256 * 1024, FRAGMENT];

  const fragments: Array<{ offset: number; limit: number }> = [];
  for (let fragmentOffset = Math.floor(offset / FRAGMENT) * FRAGMENT;
       fragmentOffset < requestedEnd;
       fragmentOffset += FRAGMENT) {
    const fragmentEnd = Math.min(fragmentOffset + FRAGMENT, part.storedSize);
    const needed = Math.min(requestedEnd, fragmentEnd) - fragmentOffset;
    const limit = validLimits.find(value => value >= needed);
    if (!limit) throw new Error("Requested encrypted range exceeds a Telegram fragment.");
    fragments.push({ offset: fragmentOffset, limit });
  }

  // A TDE frame is just over 1 MiB, so it commonly spans two Telegram
  // fragments. Fetch those fragments concurrently instead of making the
  // second request wait for the first fragment's full transfer.
  await Promise.all(fragments.map(async ({ offset: fragmentOffset, limit }) => {
    const downloader = new FileDownloader(client._files, {
      location: inputLocation(part.document),
      dcId: part.document.dcId,
      kind: "download",
      size: part.storedSize,
      partSize: Math.min(512 * 1024, limit),
      offset: fragmentOffset,
      limit,
      precise: true,
      cdn: true,
      priority: 32,
      sink: {
        write: (position, data) => {
          const bytes = new Uint8Array(data);
          const from = Math.max(position, offset);
          const to = Math.min(position + bytes.length, requestedEnd);
          if (to <= from) return;
          const destination = from - offset;
          const slice = bytes.subarray(from - position, to - position);
          result.set(slice, destination);
          for (let i = 0; i < slice.length; i++) {
            if (covered[destination + i] === 0) {
              covered[destination + i] = 1;
              coveredBytes++;
            }
          }
        }
      },
      refreshLocation: async () => {
        const [fresh] = await client.getMessages(channel, { ids: part.messageId });
        if (!fresh || !(fresh instanceof Api.Message)) return undefined;
        const doc = getDocument(fresh);
        if (!doc || !doc.id.eq(part.document.id)) return undefined;
        return inputLocation(doc);
      }
    });
    await downloader.run();
  }));

  if (coveredBytes !== count) {
    throw new Error(`Telegram returned an incomplete aligned encrypted range (${coveredBytes}/${count} bytes).`);
  }
  return result;
}

export async function readPlainRange(
  client: TelegramClient, archive: ArchiveScanResult, video: ArchiveVideo, offset: number, count: number
): Promise<Uint8Array> {
  if (offset < 0 || count < 0 || offset + count > video.size || count > 1_100_000) {
    throw new Error("Invalid plaintext video range.");
  }
  const output = new Uint8Array(count);
  let cursor = offset;
  let written = 0;
  while (cursor < offset + count) {
    const part = video.parts.find(p => cursor >= p.plaintextOffset && cursor < p.plaintextOffset + p.plaintextSize);
    if (!part) throw new Error("A required TeleDrive video part is missing.");
    const withinPart = cursor - part.plaintextOffset;
    const frameIndex = Math.floor(withinPart / TELEDRIVE_CHUNK_SIZE);
    const framePlainStart = frameIndex * TELEDRIVE_CHUNK_SIZE;
    const frameOffset = withinPart - framePlainStart;
    const frameKey = `${video.id}:${part.index}:${frameIndex}`;
    let plaintext = archive.frameCache.get(frameKey);
    if (!plaintext) {
      // Safari can issue overlapping byte ranges while probing and buffering.
      // Share one Telegram fetch/decrypt operation for each encrypted frame.
      let framePromise = archive.framePromises.get(frameKey);
      if (!framePromise) {
        framePromise = (async () => {
          let salt = archive.saltCache.get(part.index);
          if (!salt) {
            const header = await readEncryptedRange(client, archive.channel, part, 0, 13);
            salt = streamSalt(header);
            archive.saltCache.set(part.index, salt);
          }
          const encryptedOffset = encryptedFrameOffset(frameIndex);
          const frameBytes = Math.min(4 + TELEDRIVE_CHUNK_SIZE + 16, part.storedSize - encryptedOffset);
          if (frameBytes < 20) throw new Error("Encrypted frame is truncated.");
          const frame = await readEncryptedRange(client, archive.channel, part, encryptedOffset, frameBytes);
          const marker = new DataView(frame.buffer, frame.byteOffset, 4).getUint32(0, false);
          const sealedLength = marker & 0x7fffffff;
          if (sealedLength < 16 || sealedLength > TELEDRIVE_CHUNK_SIZE + 16 || frame.length < 4 + sealedLength) {
            throw new Error("Invalid or incomplete encrypted frame marker.");
          }
          return decryptFrame(archive.contentKey, salt, frameIndex, frame);
        })();
        archive.framePromises.set(frameKey, framePromise);
        // Remove failed promises so a later Safari range can retry the frame.
        void framePromise.catch(() => {
          if (archive.framePromises.get(frameKey) === framePromise) archive.framePromises.delete(frameKey);
        });
      }
      plaintext = await framePromise;
      archive.frameCache.set(frameKey, plaintext);
      if (archive.frameCache.size > 4) {
        const oldest = archive.frameCache.keys().next().value;
        if (oldest && oldest !== frameKey) archive.frameCache.delete(oldest);
      }
      if (archive.framePromises.get(frameKey) === framePromise) archive.framePromises.delete(frameKey);
    }
    if (frameOffset >= plaintext.length) throw new Error("Encrypted frame is shorter than the requested video offset.");
    const available = Math.min(plaintext.length - frameOffset, part.plaintextSize - withinPart, offset + count - cursor);
    output.set(plaintext.subarray(frameOffset, frameOffset + available), written);
    cursor += available;
    written += available;
  }
  return output;
}
