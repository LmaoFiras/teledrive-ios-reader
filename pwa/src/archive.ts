import { Api, type TelegramClient } from "teleproto";
import { decodeKeyBackup, decodeManifest, type Manifest } from "./crypto";

export interface ArchiveVideo {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  partCount: number;
}
interface StoredPart {
  index: number;
  plaintextOffset: number;
  plaintextSize: number;
  storedSize: number;
  document: Api.Document;
}
interface Group {
  manifest: Manifest;
  parts: StoredPart[];
}
export interface ArchiveScanResult {
  videos: ArchiveVideo[];
  contentKey: Uint8Array;
  ownDriveKey?: Uint8Array;
  sharedKey?: Uint8Array;
  channelTitle: string;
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
      // A candidate channel that cannot be fully verified is ignored.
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
    try {
      manifest = await decodeManifest(message.message, sharedKey, ownDriveKey);
    } catch {
      continue;
    }
    const name = filename(document);
    const mime = manifest.m ?? document.mimeType;
    const isVideo = mime.toLowerCase().startsWith("video/") || /\.(mp4|mov|m4v|webm)$/i.test(name);
    if (!isVideo || manifest.e !== true) continue;
    const partCount = manifest.pc && manifest.pc > 0 ? manifest.pc : 1;
    const partSize = manifest.ps && manifest.ps > 0 ? manifest.ps : (manifest.s ?? 0);
    const part: StoredPart = {
      index: manifest.pi ?? 0,
      plaintextOffset: manifest.po ?? 0,
      plaintextSize: partSize,
      storedSize: asNumber(document.size),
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
      id,
      name: group.manifest.n,
      mimeType: group.manifest.m ?? "video/mp4",
      size: group.manifest.s ?? 0,
      partCount: expectedCount
    });
  }
  videos.sort((a, b) => a.name.localeCompare(b.name));
  return { videos, contentKey: restored.key, ownDriveKey, sharedKey, channelTitle: storageChannel.title };
}
