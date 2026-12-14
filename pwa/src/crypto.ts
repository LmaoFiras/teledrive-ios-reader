const CHUNK_SIZE = 1_048_576;
const STREAM_MAGIC = new Uint8Array([0x54, 0x44, 0x45, 0x31]);
const BACKUP_MAGIC = new Uint8Array([0x54, 0x44, 0x4b, 0x42]);

function source(data: Uint8Array): ArrayBuffer {
  return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
}
function u16(data: Uint8Array, offset: number): number {
  return (data[offset] << 8) | data[offset + 1];
}
function u32(data: Uint8Array, offset: number): number {
  return ((data[offset] * 0x1000000) + (data[offset + 1] << 16) + (data[offset + 2] << 8) + data[offset + 3]) >>> 0;
}
function putU32(value: number): Uint8Array {
  return new Uint8Array([(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255]);
}
function concat(...arrays: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(arrays.reduce((n, a) => n + a.length, 0));
  let offset = 0;
  for (const a of arrays) { out.set(a, offset); offset += a.length; }
  return out;
}
function equalPrefix(data: Uint8Array, prefix: Uint8Array): boolean {
  return prefix.every((v, i) => data[i] === v);
}
function b64ToBytes(value: string): Uint8Array {
  const raw = atob(value);
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}
function bytesToB64(value: Uint8Array): string {
  let raw = "";
  for (let i = 0; i < value.length; i += 0x8000) raw += String.fromCharCode(...value.subarray(i, i + 0x8000));
  return btoa(raw);
}
async function importAes(key: Uint8Array): Promise<CryptoKey> {
  if (key.length !== 32) throw new Error("Invalid AES-256 key length.");
  return crypto.subtle.importKey("raw", source(key), "AES-GCM", false, ["decrypt"]);
}

export function streamSalt(header: Uint8Array): Uint8Array {
  if (header.length < 13 || !equalPrefix(header, STREAM_MAGIC) || header[4] !== 1) {
    throw new Error("Invalid TeleDrive encrypted stream header.");
  }
  return header.slice(5, 13);
}

export async function decryptFrame(keyBytes: Uint8Array, salt: Uint8Array, frameIndex: number, frame: Uint8Array): Promise<Uint8Array> {
  if (salt.length !== 8 || frame.length < 20 || !Number.isInteger(frameIndex) || frameIndex < 0) {
    throw new Error("Malformed encrypted frame.");
  }
  const marker = u32(frame, 0);
  const final = (marker & 0x80000000) !== 0;
  const sealedLength = marker & 0x7fffffff;
  if (sealedLength < 16 || sealedLength > CHUNK_SIZE + 16 || frame.length < 4 + sealedLength) {
    throw new Error("Invalid encrypted frame length.");
  }
  const nonce = concat(salt, putU32(frameIndex));
  const aad = concat(putU32(1), putU32(frameIndex), new Uint8Array([final ? 1 : 0]));
  const sealed = frame.slice(4, 4 + sealedLength);
  try {
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: source(nonce), additionalData: source(aad), tagLength: 128 },
      await importAes(keyBytes),
      source(sealed)
    );
    return new Uint8Array(plain);
  } catch {
    throw new Error("Frame authentication failed. The key or encrypted data is invalid.");
  }
}

export async function decryptBlob(keyBytes: Uint8Array, blob: Uint8Array): Promise<Uint8Array> {
  if (blob.length <= 28) throw new Error("Malformed encrypted TeleDrive blob.");
  try {
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: source(blob.slice(0, 12)), tagLength: 128 },
      await importAes(keyBytes),
      source(blob.slice(12))
    );
    return new Uint8Array(plain);
  } catch {
    throw new Error("Encrypted metadata authentication failed.");
  }
}

export async function decodeKeyBackup(blob: Uint8Array, passphrase: string): Promise<{key: Uint8Array; hint?: string; isOwnDriveKey: boolean}> {
  if (blob.length < 55 || !equalPrefix(blob, BACKUP_MAGIC)) throw new Error("Not a TeleDrive key backup.");
  let cursor = 4;
  const version = blob[cursor++];
  let scope = 0;
  if (version === 2) scope = blob[cursor++];
  else if (version !== 1) throw new Error("Unsupported key backup version.");
  const iterations = u32(blob, cursor); cursor += 4;
  if (iterations < 10_000 || iterations > 10_000_000) throw new Error("Invalid key derivation parameters.");
  const salt = blob.slice(cursor, cursor + 16); cursor += 16;
  const hintLength = u16(blob, cursor); cursor += 2;
  if (hintLength > 512 || cursor + hintLength > blob.length) throw new Error("Malformed key backup hint.");
  const hintBytes = blob.slice(cursor, cursor + hintLength); cursor += hintLength;
  const hint = new TextDecoder().decode(hintBytes) || undefined;
  const material = await crypto.subtle.importKey("raw", source(new TextEncoder().encode(passphrase)), "PBKDF2", false, ["deriveKey"]);
  const derived = await crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt: source(salt), iterations },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["decrypt"]
  );
  const encrypted = blob.slice(cursor);
  if (encrypted.length < 28) throw new Error("Malformed key backup payload.");
  try {
    const raw = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: source(encrypted.slice(0, 12)), tagLength: 128 },
      derived,
      source(encrypted.slice(12))
    );
    const key = new Uint8Array(raw);
    if (key.length !== 32) throw new Error("Unexpected drive key length.");
    return { key, hint, isOwnDriveKey: scope === 1 };
  } catch {
    throw new Error("Incorrect passphrase or damaged key backup.");
  }
}

export function encryptedFrameOffset(frameIndex: number): number {
  return 13 + frameIndex * (4 + CHUNK_SIZE + 16);
}
export const TELEDRIVE_CHUNK_SIZE = CHUNK_SIZE;

export interface Manifest {
  v?: number; id: string; n: string; p?: string; fid?: string; m?: string; s?: number;
  h?: string; hd?: boolean; ar?: boolean; fv?: boolean; tr?: number; e?: boolean;
  ct?: number; mt?: number; w?: number; ht?: number; d?: number;
  pc?: number; pi?: number; po?: number; ps?: number; icon?: string;
}
export function decodePlainManifest(json: string): Manifest {
  const value = JSON.parse(json) as Manifest;
  if (!value.id || !value.n) throw new Error("Invalid TeleDrive manifest.");
  return value;
}
export async function decodeManifest(caption: string, sharedKey?: Uint8Array, ownDriveKey?: Uint8Array): Promise<Manifest> {
  let json: string;
  if (caption.startsWith("td1:")) {
    json = caption.slice(4);
  } else if (caption.startsWith("tde1:")) {
    if (!sharedKey) throw new Error("The shared TeleDrive key is not available.");
    json = new TextDecoder().decode(await decryptBlob(sharedKey, b64ToBytes(caption.slice(5))));
  } else if (caption.startsWith("tdk1:")) {
    if (!ownDriveKey) throw new Error("The own-drive key is not available.");
    json = new TextDecoder().decode(await decryptBlob(ownDriveKey, b64ToBytes(caption.slice(5))));
  } else {
    throw new Error("Unrecognized TeleDrive manifest caption.");
  }
  return decodePlainManifest(json);
}
export function decodeBase64(value: string): Uint8Array { return b64ToBytes(value); }
export function encodeBase64(value: Uint8Array): string { return bytesToB64(value); }
