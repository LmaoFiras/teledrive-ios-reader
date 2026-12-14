import { TelegramClient } from "teleproto";
import { MemorySession } from "teleproto/sessions";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const connectForm = $("connect-form") as HTMLFormElement;
const authArea = $("auth-area");
const authForm = $("auth-form") as HTMLFormElement;
const authPrompt = $("auth-prompt");
const authLabel = $("auth-label");
const authInput = $("auth-input") as HTMLInputElement;
const status = $("status");
const connectButton = $("connect") as HTMLButtonElement;

let client: TelegramClient | undefined;
let pendingResolve: ((value: string) => void) | undefined;
let pendingKind = "";

function ask(kind: string, prompt: string, label: string, inputType = "text"): Promise<string> {
  pendingKind = kind;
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
  if (client) {
    status.textContent = "A Telegram session is already active in this page.";
    return;
  }
  const apiId = Number(($("api-id") as HTMLInputElement).value.trim());
  const apiHash = ($("api-hash") as HTMLInputElement).value.trim();
  if (!Number.isSafeInteger(apiId) || apiId <= 0 || !apiHash) {
    status.textContent = "Enter a valid API ID and API hash.";
    return;
  }
  connectButton.disabled = true;
  status.textContent = "Opening a direct encrypted Telegram connection…";
  try {
    const session = new MemorySession();
    client = new TelegramClient(session, apiId, apiHash, { connectionRetries: 3 });
    await client.start({
      phoneNumber: () => ask("phone", "Enter your Telegram phone number with country code.", "Phone number"),
      phoneCode: () => ask("code", "Enter the login code Telegram sends you.", "Login code"),
      password: () => ask("password", "Enter your Telegram two-step verification password, if requested.", "2-step password", "password"),
      emailAddress: () => ask("email", "Telegram requested an email address.", "Email address", "email"),
      emailVerification: () => ask("email-code", "Enter the email verification code.", "Email code"),
      onError: error => { status.textContent = `Telegram sign-in: ${String(error)}`; }
    });
    const me = await client.getMe();
    status.textContent = `Connected to Telegram as ${"username" in me && me.username ? "@"+me.username : "your account"}. Archive scanning is not included in this prototype yet.`;
    connectForm.hidden = true;
  } catch (error) {
    client = undefined;
    status.textContent = `Could not connect: ${error instanceof Error ? error.message : String(error)}`;
    connectButton.disabled = false;
  }
});

window.addEventListener("pagehide", () => {
  void client?.disconnect();
});
