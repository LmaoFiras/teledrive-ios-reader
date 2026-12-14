import { TelegramClient } from "teleproto";
import { MemorySession } from "teleproto/sessions";
import { scanTeleDriveArchive } from "./archive";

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

let client: TelegramClient | undefined;
let pendingResolve: ((value: string) => void) | undefined;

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
    client = new TelegramClient(new MemorySession(), apiId, apiHash, { connectionRetries: 3 });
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
  try {
    const result = await scanTeleDriveArchive(client, passphrase);
    scanStatus.textContent = `Verified ${result.channelTitle}. Found ${result.videos.length} complete encrypted video(s). Playback is the next integration step.`;
    for (const video of result.videos) {
      const item = document.createElement("li");
      const size = video.size >= 1_073_741_824
        ? (video.size / 1_073_741_824).toFixed(2) + " GB"
        : (video.size / 1_048_576).toFixed(1) + " MB";
      item.textContent = `${video.name} · ${size}`;
      videoList.append(item);
    }
  } catch (error) {
    scanStatus.textContent = error instanceof Error ? error.message : String(error);
  } finally {
    scanButton.disabled = false;
  }
});

window.addEventListener("pagehide", () => {
  void client?.disconnect();
});
