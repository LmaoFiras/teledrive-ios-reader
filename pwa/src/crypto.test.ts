import { describe, expect, it } from "vitest";
import { decodeKeyBackup, decodeManifest, decryptFrame, encryptedFrameOffset, TELEDRIVE_CHUNK_SIZE, encodeBase64 } from "./crypto";

const fixture = "VERLQgIBAAAnEBAREhMUFRYXGBkaGxwdHh8AB2ZpeHR1cmUgISIjJCUmJygpKismmsclT0FxHO4XHrzq8s5IaDbZ5VFhVaZn6gX8nFdro1SuxII0N9nh+aXQvVODlFQ=";
const bytes = (s: string) => Uint8Array.from(atob(s), c => c.charCodeAt(0));

describe("TeleDrive browser crypto", () => {
  it("decodes the upstream v2 key-backup fixture", async () => {
    const restored = await decodeKeyBackup(bytes(fixture), "correct horse battery staple");
    expect([...restored.key]).toEqual(Array.from({ length: 32 }, (_, i) => i));
    expect(restored.hint).toBe("fixture");
    expect(restored.isOwnDriveKey).toBe(true);
  });

  it("rejects a wrong backup passphrase", async () => {
    await expect(decodeKeyBackup(bytes(fixture), "wrong passphrase")).rejects.toThrow(/Incorrect passphrase/);
  });

  it("decrypts an authenticated TDE1 frame", async () => {
    const key = Uint8Array.from({ length: 32 }, (_, i) => i);
    const salt = Uint8Array.from({ length: 8 }, (_, i) => i + 40);
    const plain = new TextEncoder().encode("TeleDrive frame compatibility");
    const index = 3;
    const nonce = new Uint8Array([...salt, 0, 0, 0, index]);
    const aad = new Uint8Array([0, 0, 0, 1, 0, 0, 0, index, 1]);
    const cryptoKey = await crypto.subtle.importKey("raw", key, "AES-GCM", false, ["encrypt"]);
    const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce, additionalData: aad, tagLength: 128 }, cryptoKey, plain));
    const marker = (sealed.length | 0x80000000) >>> 0;
    const frame = new Uint8Array(4 + sealed.length);
    new DataView(frame.buffer).setUint32(0, marker, false);
    frame.set(sealed, 4);
    expect(new TextDecoder().decode(await decryptFrame(key, salt, index, frame))).toBe("TeleDrive frame compatibility");
    frame[frame.length - 1] ^= 1;
    await expect(decryptFrame(key, salt, index, frame)).rejects.toThrow(/authentication failed/i);
  });

  it("decodes encrypted TeleDrive manifest captions locally", async () => {
    const key = new Uint8Array(32).fill(11);
    const nonce = new Uint8Array(12).fill(5);
    const json = JSON.stringify({ id: "video-1", n: "private.mp4", m: "video/mp4", s: 12345, e: true });
    const cryptoKey = await crypto.subtle.importKey("raw", key, "AES-GCM", false, ["encrypt"]);
    const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, cryptoKey, new TextEncoder().encode(json)));
    const caption = "tde1:" + encodeBase64(new Uint8Array([...nonce, ...sealed]));
    const manifest = await decodeManifest(caption, key);
    expect(manifest.id).toBe("video-1");
    expect(manifest.n).toBe("private.mp4");
    expect(manifest.e).toBe(true);
  });

  it("uses the fixed one-megabyte frame layout", () => {
    expect(TELEDRIVE_CHUNK_SIZE).toBe(1_048_576);
    expect(encryptedFrameOffset(1)).toBe(13 + 4 + 1_048_576 + 16);
  });
});