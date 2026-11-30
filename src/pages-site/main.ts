import { ethers } from "ethers";
import {
  addressFromPublicKey,
  haloProblem,
  passwordIssue,
} from "../lib/chipPassword";
import {
  CHIP,
  KEY_MANAGER,
  LUKSO_RPC,
  PERMISSION_CHOICES,
  PROFILE,
  RECOVERY_PERMISSIONS,
  TOKEN,
  TOKEN_NAME,
  TOKEN_SYMBOL,
  allowedCallsKey,
  bitsForChoices,
  controllerUpdate,
  encodePermissionBits,
  executeRelayCallCalldata,
  lyxTransferAllowance,
  lyxTransferPayload,
  keyManagerContract,
  lsp25Digest,
  readCoinState,
  readPermissionBits,
  sameAddress,
  setDataBatchCalldata,
  shortAddress,
  type CoinState,
} from "../lib/coinRecovery";

type PreparedRecovery = {
  chip: string;
  replacement: string;
  nonce: bigint;
  payload: string;
  digest: string;
  signature: string;
};

type PreparedTransfer = {
  chip: string;
  recipient: string;
  amount: bigint;
  nonce: bigint;
  payload: string;
  digest: string;
  signature: string;
};

type StatusPlace = "setup" | "connect" | "add" | "sign" | "test";

function pageRoot(): HTMLElement {
  const found = document.querySelector<HTMLElement>("#app");
  if (!found) throw new Error("Missing #app");
  return found;
}

type SetupStep = "read" | "generate" | "confirm" | "finalize" | "set-password" | "check" | "ready";

type HaloResult = {
  etherAddresses?: Record<string, string>;
  publicKey?: string;
  needsConfirmPK?: boolean;
  keyState?: { isPasswordProtected?: boolean };
  signature?: { ether?: string; raw?: { r: string; s: string; v: number } };
};

let state: CoinState | null = null;
let status = "Reading Nearfield Circuit Genesis on your profile.";
let account = "";
let replacement = "";
let prepared: PreparedRecovery | null = null;
let busy = false;
let setupStep: SetupStep = "read";
let statusPlace: StatusPlace = "setup";
let testRecipient = PROFILE;
let testAmount = "0.001";
let preparedTransfer: PreparedTransfer | null = null;
let slot3Address = "";
let slot3PublicKey = "";
let slot3PasswordOn = false;
let pendingPublicKey = "";
let chipPassword = "";
let chipPasswordConfirm = "";
let grantedBits = BigInt(0);
let permissionChoiceTouched = false;
const permissionChoice: Record<string, boolean> = {
  add: false,
  edit: false,
  data: false,
  call: false,
  lyx: true,
  relay: false,
};

const HALO_URL = "https://esm.sh/@arx-research/libhalo@1.22.0/api/web";
const SLOT_MEMORY = "nearfield-slot3";

type ProfileSession = {
  signer: ethers.Signer;
  account: string;
};

type LuksoHandle = {
  showSignInModal: () => void;
  wagmiConfig: import("@wagmi/core").Config;
};

let luksoHandle: LuksoHandle | null = null;
let connectorPromise: Promise<LuksoHandle> | null = null;
let connectWait: {
  resolve: (session: ProfileSession) => void;
  reject: (error: Error) => void;
} | null = null;
let connectPlace: "connect" | "add" | "sign" | "test" = "connect";

function captureFields() {
  const passwords = [...document.querySelectorAll<HTMLInputElement>("input[data-chip-password]")];
  const typed = passwords.filter((field) => field.value !== "");
  if (typed.length > 0) {
    chipPassword = (typed.find((field) => field.value !== chipPassword) ?? typed[0]).value;
  } else if (passwords.length > 0) {
    chipPassword = "";
  }
  const confirm = document.querySelector<HTMLInputElement>("#chip-password-confirm");
  const next = document.querySelector<HTMLInputElement>("#replacement");
  const recipient = document.querySelector<HTMLInputElement>("#test-recipient");
  const amount = document.querySelector<HTMLInputElement>("#test-amount");
  if (confirm) chipPasswordConfirm = confirm.value;
  if (recipient) testRecipient = recipient.value;
  if (amount) testAmount = amount.value;
  if (next) replacement = next.value;
}

function randomEntropy(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function recordValue(record: Record<string, string> | undefined, key: string): string {
  if (!record) return "";
  return record[key] || record[Number(key)] || "";
}

function phoneHasWebNfc(): boolean {
  const browser = window as Window & { NDEFReader?: unknown };
  return typeof browser.NDEFReader === "function";
}

async function halo(command: Record<string, unknown>): Promise<HaloResult> {
  const module = (await import(HALO_URL)) as {
    execHaloCmdWeb: (
      command: Record<string, unknown>,
      options?: { method?: string },
    ) => Promise<HaloResult>;
  };
  const method = phoneHasWebNfc() ? "webnfc" : "credential";
  return module.execHaloCmdWeb(command, { method });
}

function rememberSlot3(publicKey: string, passwordOn: boolean) {
  slot3PublicKey = publicKey.startsWith("0x") ? publicKey : `0x${publicKey}`;
  slot3Address = addressFromPublicKey(slot3PublicKey);
  slot3PasswordOn = passwordOn;
  saveSlot();
}

function saveSlot() {
  if (typeof sessionStorage === "undefined") return;
  sessionStorage.setItem(
    SLOT_MEMORY,
    JSON.stringify({
      address: slot3Address,
      publicKey: slot3PublicKey,
      passwordOn: slot3PasswordOn,
    }),
  );
}

function loadSlot() {
  if (typeof sessionStorage === "undefined") return;
  const raw = sessionStorage.getItem(SLOT_MEMORY);
  if (!raw) return;
  const saved = JSON.parse(raw) as {
    address?: string;
    publicKey?: string;
    passwordOn?: boolean;
  };
  if (saved.address) slot3Address = saved.address;
  if (saved.publicKey) slot3PublicKey = saved.publicKey;
  slot3PasswordOn = Boolean(saved.passwordOn);
}

function hideScanPrompt() {
  const popup = document.getElementById("__libhalo_popup");
  if (popup) popup.style.display = "none";
}

function placeStatus(place: StatusPlace, next: string) {
  statusPlace = place;
  status = next;
}

function statusHtml(place: StatusPlace): string {
  if (statusPlace !== place || !status) return "";
  const connected = account ? ` Connected ${escapeHtml(shortAddress(account))}.` : "";
  return `<p class="status" data-status="${place}">${escapeHtml(status)}${connected}</p>`;
}

function setupLabel(): string {
  if (setupStep === "generate") return "Create the password key";
  if (setupStep === "confirm") return "Confirm the new key";
  if (setupStep === "finalize" || setupStep === "set-password") return "Save the password on the chip";
  if (setupStep === "check") return "Check the password";
  if (setupStep === "ready") return "Read the chip again";
  return "Read the chip";
}

function errorText(error: unknown): string {
  if (error && typeof error === "object" && "shortMessage" in error) {
    const shortMessage = (error as { shortMessage?: string }).shortMessage;
    if (shortMessage) return shortMessage;
  }
  if (error instanceof Error) return error.message;
  return "Something went wrong.";
}

const UP_APP_SCHEME = "io.universaleverything.universalprofiles://";
const UP_MOBILE_DEEP_LINK_PREFIX = `${UP_APP_SCHEME}wallet-connect/`;

function navigateToUPApp(value: unknown): boolean {
  const href = String(value || "");
  if (!href.startsWith(UP_MOBILE_DEEP_LINK_PREFIX)) return false;
  window.location.href = href;
  return true;
}

function openPairedUniversalProfileApp() {
  window.location.href = UP_APP_SCHEME;
}

function mobilePopupProxy(nativeOpen: typeof window.open): Window {
  const locationProxy = {
    get href() {
      return "";
    },
    set href(value: string) {
      if (!navigateToUPApp(value) && value) nativeOpen(value, "_blank");
    },
  };
  let proxyClosed = false;
  return {
    get closed() {
      return proxyClosed;
    },
    close() {
      proxyClosed = true;
    },
    focus() {},
    location: locationProxy,
  } as unknown as Window;
}

let restoreInjectedWallet = () => {};

function hideNonProfileWallet() {
  restoreInjectedWallet();
  const browser = window as Window & { ethereum?: unknown; lukso?: unknown };
  if (browser.lukso || !browser.ethereum) return;
  const saved = browser.ethereum;
  delete browser.ethereum;
  restoreInjectedWallet = () => {
    if (!browser.ethereum) browser.ethereum = saved;
    restoreInjectedWallet = () => {};
  };
}

function allowUniversalProfileLink() {
  const browser = window as Window & { __nearfieldOpen?: typeof window.open };
  if (browser.__nearfieldOpen) return;
  const nativeOpen = window.open.bind(window);
  browser.__nearfieldOpen = nativeOpen;
  window.open = ((url, target, features) => {
    const href = url == null ? "" : String(url);
    if (target === "_blank" && (navigateToUPApp(href) || !href)) return mobilePopupProxy(nativeOpen);
    return nativeOpen(url, target, features);
  }) as typeof window.open;
}

function failConnect(error: Error) {
  restoreInjectedWallet();
  const waiting = connectWait;
  connectWait = null;
  waiting?.reject(error);
}

async function sessionFromWagmi(): Promise<ProfileSession | null> {
  if (!luksoHandle) return null;
  const { getConnection, getConnectorClient } = await import("@wagmi/core");
  const connection = getConnection(luksoHandle.wagmiConfig);
  if (!connection.isConnected || !connection.address) return null;
  const client = await getConnectorClient(luksoHandle.wagmiConfig);
  const provider = new ethers.BrowserProvider({
    request: (args) => client.request(args),
  });
  const address = ethers.getAddress(connection.address);
  const signer = await provider.getSigner(address);
  return { signer, account: address };
}

async function sendFromConnectedProfile(args: {
  to: string;
  data: string;
  gas: bigint;
}): Promise<string> {
  if (!luksoHandle) throw new Error("Connect the Universal Profile first.");
  const { sendTransaction, waitForTransactionReceipt } = await import("@wagmi/core");
  const pending = sendTransaction(luksoHandle.wagmiConfig, {
    to: args.to as `0x${string}`,
    data: args.data as `0x${string}`,
    gas: args.gas,
  });
  const opener = window.setTimeout(openPairedUniversalProfileApp, 400);
  try {
    const hash = await pending;
    window.clearTimeout(opener);
    await waitForTransactionReceipt(luksoHandle.wagmiConfig, { hash });
    return hash;
  } catch (error) {
    window.clearTimeout(opener);
    throw error;
  }
}

async function finishConnect() {
  try {
    const session = await sessionFromWagmi();
    if (!session) return;
    restoreInjectedWallet();
    account = session.account;
    const waiting = connectWait;
    connectWait = null;
    if (waiting) waiting.resolve(session);
    else render();
  } catch (error) {
    failConnect(error instanceof Error ? error : new Error(errorText(error)));
  }
}

function loadConnector(): Promise<LuksoHandle> {
  if (!connectorPromise) {
    connectorPromise = (async () => {
      allowUniversalProfileLink();
      const { setupLuksoConnector } = await import("@lukso/up-modal");
      const connector = await setupLuksoConnector({
        theme: "light",
        storage: { key: "nearfield-up" },
        connectors: { upMobile: true, upExtension: false, eoa: false },
        onConnect: () => {
          void finishConnect();
        },
        onError: (event) => {
          const detail = event.detail as { error?: unknown } | undefined;
          failConnect(new Error(errorText(detail?.error ?? "The Universal Profile connection failed.")));
        },
        onClose: () => {
          window.setTimeout(() => {
            if (!connectWait || !luksoHandle) return;
            void import("@wagmi/core").then(({ getConnection }) => {
              if (!luksoHandle || !connectWait) return;
              const current = getConnection(luksoHandle.wagmiConfig);
              if (current.isConnected) {
                void finishConnect();
                return;
              }
              failConnect(new Error("The Universal Profile window was closed."));
            });
          }, 400);
        },
      });
      luksoHandle = connector;
      const { watchConnection } = await import("@wagmi/core");
      watchConnection(connector.wagmiConfig, {
        onChange(connection) {
          if (!connection.isConnected || !connection.address) return;
          account = ethers.getAddress(connection.address);
          if (connectWait) {
            void finishConnect();
            return;
          }
          placeStatus("connect", `Connected ${shortAddress(account)}.`);
          if (!busy) render();
        },
      });
      const existing = await sessionFromWagmi();
      if (existing) account = existing.account;
      return connector;
    })();
  }
  return connectorPromise;
}

async function connectOnLukso(): Promise<ProfileSession> {
  const connector = await loadConnector();
  let session = await sessionFromWagmi();
  if (!session) {
    const pending = new Promise<ProfileSession>((resolve, reject) => {
      connectWait = { resolve, reject };
    });
    hideNonProfileWallet();
    allowUniversalProfileLink();
    connector.showSignInModal();
    session = await pending;
  }
  if (!sameAddress(session.account, PROFILE)) {
    const { disconnect } = await import("@wagmi/core");
    await disconnect(connector.wagmiConfig);
    account = "";
    throw new Error(
      `Connect ${shortAddress(PROFILE)}. This wallet is ${shortAddress(session.account)}.`,
    );
  }
  account = session.account;
  return session;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function render() {
  captureFields();
  const chip = state?.chip ?? CHIP;
  const owner = !state
    ? "Reading"
    : sameAddress(state.tokenOwner, PROFILE)
      ? "This profile"
      : state.tokenOwner;
  const passwordKeyOnProfile = Boolean(
    state && slot3Address && state.controllers.some((controller) => sameAddress(controller, slot3Address)),
  );
  const controllerClass = passwordKeyOnProfile ? "ok" : "wait";
  const grantedLabels = PERMISSION_CHOICES.filter(
    (choice) => (grantedBits & choice.bit) === choice.bit,
  ).map((choice) => choice.label);
  const controllerText = !slot3Address
    ? "Read the chip"
    : passwordKeyOnProfile
      ? grantedLabels.join(", ")
      : "Password key not added yet";
  const chosen = PERMISSION_CHOICES.filter((choice) => permissionChoice[choice.id]);
  const addLabel = passwordKeyOnProfile
    ? "Update the selected controls"
    : "Add the password key";
  pageRoot().innerHTML = `
    <main class="page">
      <p class="kicker">Universal Profile</p>
      <h1>Nearfield Circuit Genesis</h1>
      <p class="lede">${TOKEN_NAME} is the ${TOKEN_SYMBOL} token on this profile. The factory key inside the chip signs for anyone who taps it. This page can create a second key, in slot 3, that signs only when the chip is given a password. That second address is the one to add as a controller.</p>
      <section class="card">
        <h2>Nearfield Circuit Genesis</h2>
        <dl class="row">
          <dt>Profile</dt>
          <dd><a href="https://universaleverything.io/${PROFILE}">${PROFILE}</a></dd>
          <dt>Token</dt>
          <dd><a href="https://explorer.execution.mainnet.lukso.network/address/${TOKEN}">${TOKEN_NAME}</a></dd>
          <dt>Owner</dt>
          <dd>${escapeHtml(owner)}</dd>
          <dt>Factory key</dt>
          <dd>${escapeHtml(chip)}</dd>
          <dt>Password key</dt>
          <dd>${slot3Address ? escapeHtml(slot3Address) : "Not created yet"}</dd>
          <dt>Controller</dt>
          <dd class="${controllerClass}">${controllerText}</dd>
        </dl>
      </section>
      <section class="card">
        <h2>Universal Profile</h2>
        <p>Connect the profile before adding the password key. Choose Mobile Application. That opens the UP app from this page.</p>
        <div class="actions">
          <button type="button" id="connect" ${busy ? "disabled" : ""}>${account ? `Connected ${escapeHtml(shortAddress(account))}` : "Connect UP"}</button>
        </div>
        ${statusHtml("connect")}
      </section>
      <section class="card">
        <h2>Password on the chip</h2>
        <p>Choose a password of 6 to 32 bytes and keep this page open until the chip has saved it. Each button press is one tap. If the phone loses the tap, hold Nearfield Circuit Genesis steady and press the same button again. The password is sent only to the chip. This page does not store it, and the chip will not show it again.</p>
        <label for="chip-password">Chip password</label>
        <input id="chip-password" data-chip-password type="password" value="${escapeHtml(chipPassword)}" autocomplete="off" spellcheck="false" />
        <label for="chip-password-confirm">Repeat the password</label>
        <input id="chip-password-confirm" type="password" value="${escapeHtml(chipPasswordConfirm)}" autocomplete="off" spellcheck="false" />
        <div class="actions">
          <button type="button" id="setup" ${busy ? "disabled" : ""}>${setupLabel()}</button>
        </div>
        ${statusHtml("setup")}
        ${
          state?.chipIsController
            ? `<p class="status">The factory key is already a controller. That key can still sign without a password.</p>`
            : ""
        }
      </section>
      <section class="card">
        <h2>Add the password key</h2>
        <p>Tick the controls to give the password key. Send LYX starts selected so you can test with that alone, then tick the others and press the button again. It cannot change the profile owner.</p>
        <ul class="choices">
          ${PERMISSION_CHOICES.map(
            (choice) => `<li><label><input type="checkbox" data-permission="${choice.id}" ${permissionChoice[choice.id] ? "checked" : ""} />${escapeHtml(choice.label)}</label></li>`,
          ).join("")}
        </ul>
        <div class="actions">
          <button type="button" id="add" ${busy || !state || !slot3Address || !slot3PasswordOn || chosen.length === 0 ? "disabled" : ""}>${addLabel}</button>
        </div>
        ${statusHtml("add")}
      </section>
      <section class="card">
        <h2>Test a transfer</h2>
        <p>The password key can sign a LYX transfer, and the connected profile pays the fee. Send LYX also needs one allowed recipient. The recipient starts as this profile, so the test amount stays here and only the fee is spent.</p>
        <label for="test-amount">Amount in LYX</label>
        <input id="test-amount" value="${escapeHtml(testAmount)}" inputmode="decimal" spellcheck="false" />
        <label for="test-recipient">Recipient</label>
        <input id="test-recipient" value="${escapeHtml(testRecipient)}" spellcheck="false" autocapitalize="none" autocorrect="off" />
        <label for="test-password">Chip password</label>
        <input id="test-password" data-chip-password type="password" value="${escapeHtml(chipPassword)}" autocomplete="off" spellcheck="false" />
        <div class="actions">
          <button type="button" id="allow-transfer" ${busy || !state || !slot3Address || !slot3PasswordOn ? "disabled" : ""}>Allow this recipient</button>
          <button type="button" id="sign-transfer" ${busy || !passwordKeyOnProfile ? "disabled" : ""}>Sign the test transfer</button>
        </div>
        ${statusHtml("test")}
        ${
          preparedTransfer
            ? `<p class="status" data-status="test">Signed ${escapeHtml(ethers.formatEther(preparedTransfer.amount))} LYX. The app is not waiting yet.</p>`
            : ""
        }
        <div class="actions">
          <button type="button" id="submit-transfer" ${busy || !preparedTransfer ? "disabled" : ""}>${preparedTransfer ? "Open the UP app and submit" : "Submit the test transfer"}</button>
        </div>
      </section>
      <section class="card">
        <h2>Add another controller</h2>
        <p>Type the address that should become a controller. Hold Nearfield Circuit Genesis to the phone. The password key signs the instruction, so it needs Add a controller, Edit a controller's permissions, and Sign instructions selected above. Submit opens the Universal Profile app, which pays the LYX fee.</p>
        <label for="replacement">New controller</label>
        <input id="replacement" value="${escapeHtml(replacement)}" placeholder="0x" spellcheck="false" autocapitalize="none" autocorrect="off" />
        <label for="sign-password">Chip password</label>
        <input id="sign-password" data-chip-password type="password" value="${escapeHtml(chipPassword)}" autocomplete="off" spellcheck="false" />
        <div class="actions">
          <button type="button" id="sign" ${busy || !passwordKeyOnProfile ? "disabled" : ""}>Sign with the password key</button>
          <button type="button" id="submit" ${busy || !prepared || !passwordKeyOnProfile ? "disabled" : ""}>Submit the signed call</button>
        </div>
        ${statusHtml("sign")}
        ${
          prepared
            ? `<p class="status">Signed for ${shortAddress(prepared.replacement)}. Digest ${shortAddress(prepared.digest)}.</p>`
            : ""
        }
      </section>
    </main>
  `;
  document.querySelector<HTMLButtonElement>("#connect")?.addEventListener("click", () => {
    void connectProfile();
  });
  document.querySelector<HTMLButtonElement>("#setup")?.addEventListener("click", () => {
    void advanceSetup();
  });
  document.querySelectorAll<HTMLInputElement>("input[data-permission]").forEach((box) => {
    box.addEventListener("change", () => {
      const id = box.dataset.permission;
      if (!id) return;
      permissionChoiceTouched = true;
      permissionChoice[id] = box.checked;
      const add = document.querySelector<HTMLButtonElement>("#add");
      if (!add) return;
      const anyChecked = PERMISSION_CHOICES.some((choice) => permissionChoice[choice.id]);
      add.disabled = busy || !state || !slot3Address || !slot3PasswordOn || !anyChecked;
    });
  });
  document.querySelector<HTMLButtonElement>("#add")?.addEventListener("click", () => {
    void addCoin();
  });
  document.querySelectorAll<HTMLInputElement>("input[data-chip-password]").forEach((box) => {
    box.addEventListener("input", () => {
      chipPassword = box.value;
      document.querySelectorAll<HTMLInputElement>("input[data-chip-password]").forEach((other) => {
        if (other !== box) other.value = box.value;
      });
    });
  });
  document.querySelector<HTMLButtonElement>("#allow-transfer")?.addEventListener("click", () => {
    void allowTransfer();
  });
  document.querySelector<HTMLButtonElement>("#sign-transfer")?.addEventListener("click", () => {
    void signTransfer();
  });
  document.querySelector<HTMLButtonElement>("#submit-transfer")?.addEventListener("click", () => {
    void submitTransfer();
  });
  document.querySelector<HTMLButtonElement>("#sign")?.addEventListener("click", () => {
    void signWithCoin();
  });
  document.querySelector<HTMLButtonElement>("#submit")?.addEventListener("click", () => {
    void submitRecovery();
  });
  const signedButton = document.querySelector<HTMLButtonElement>("#submit-transfer:not([disabled])");
  (signedButton ?? document.querySelector(`[data-status="${statusPlace}"]`))?.scrollIntoView({
    block: "center",
  });
  const input = document.querySelector<HTMLInputElement>("#replacement");
  input?.addEventListener("input", () => {
    replacement = input.value;
  });
}

async function refresh() {
  const provider = new ethers.JsonRpcProvider(LUKSO_RPC);
  state = await readCoinState(provider);
  if (slot3Address) {
    grantedBits = await readPermissionBits(provider, slot3Address);
    const onProfile = state.controllers.some((controller) => sameAddress(controller, slot3Address));
    if (onProfile && !permissionChoiceTouched) {
      for (const choice of PERMISSION_CHOICES) {
        permissionChoice[choice.id] = (grantedBits & choice.bit) === choice.bit;
      }
    }
  }
  return state;
}

function selectedPermissions(): string {
  const bits = bitsForChoices(
    PERMISSION_CHOICES.filter((choice) => permissionChoice[choice.id]).map((choice) => choice.id),
  );
  if (bits === BigInt(0)) throw new Error("Choose at least one control.");
  return encodePermissionBits(bits);
}

function profileStatus(): string {
  if (!state) return "Reading Nearfield Circuit Genesis on your profile.";
  const passwordOnProfile =
    slot3Address && state.controllers.some((controller) => sameAddress(controller, slot3Address));
  if (passwordOnProfile) return "The password key is a controller on this profile.";
  if (state.chipIsController) {
    return "The factory key is a controller. It can sign without a password.";
  }
  return "Nearfield Circuit Genesis is on the profile. The password key is not a controller yet.";
}

async function advanceSetup() {
  captureFields();
  if (setupStep === "ready") setupStep = "read";
  if (setupStep !== "read" && setupStep !== "check") {
    const issue = passwordIssue(chipPassword, chipPasswordConfirm);
    if (issue) {
      status = issue;
      render();
      return;
    }
  }
  busy = true;
  status =
    setupStep === "read"
      ? "Hold Nearfield Circuit Genesis to the phone to read it."
      : "Hold Nearfield Circuit Genesis to the phone for the next step.";
  render();
  try {
    if (setupStep === "read") {
      const keys = await halo({ name: "get_pkeys" });
      const seen = ethers.getAddress(recordValue(keys.etherAddresses, "1"));
      const expected = state?.chip ?? CHIP;
      if (!sameAddress(seen, expected)) {
        throw new Error(
          `This device signs as ${shortAddress(seen)}. The token is bound to ${shortAddress(expected)}.`,
        );
      }
      const third = recordValue(keys.etherAddresses, "3");
      if (third) {
        slot3Address = ethers.getAddress(third);
        setupStep = "check";
        status = "Slot 3 already has a key. Tap again to see whether a password is saved.";
      } else {
        setupStep = "generate";
        status = "Slot 3 is empty. Tap again to create the password key. Keep this page open until the password is saved.";
      }
      return;
    }
    if (setupStep === "generate") {
      const created = await halo({ name: "gen_key", keyNo: 3, entropy: randomEntropy() });
      if (created.needsConfirmPK) {
        if (!created.publicKey) throw new Error("The chip did not return the new public key.");
        pendingPublicKey = created.publicKey;
        setupStep = "confirm";
        status = "The chip started the new key. Tap again to confirm it.";
      } else {
        setupStep = "finalize";
        status = "The chip started the new key. Tap again to save the password.";
      }
      return;
    }
    if (setupStep === "confirm") {
      await halo({ name: "gen_key_confirm", keyNo: 3, publicKey: pendingPublicKey });
      setupStep = "finalize";
      status = "The new key is confirmed. Tap again to save the password.";
      return;
    }
    if (setupStep === "finalize") {
      const done = await halo({
        name: "gen_key_finalize",
        keyNo: 3,
        password: chipPassword,
      });
      if (!done.publicKey) throw new Error("The chip did not return the password key.");
      rememberSlot3(done.publicKey, true);
      setupStep = "check";
      status = "Password saved. Tap once more so the chip can confirm it is locked.";
      return;
    }
    if (setupStep === "set-password") {
      await halo({ name: "set_password", keyNo: 3, password: chipPassword });
      slot3PasswordOn = true;
      saveSlot();
      setupStep = "check";
      status = "Password saved. Tap once more so the chip can confirm it is locked.";
      return;
    }
    const info = await halo({ name: "get_key_info", keyNo: 3 });
    if (!info.publicKey) throw new Error("Slot 3 has no key yet.");
    const protectedKey = Boolean(info.keyState?.isPasswordProtected);
    rememberSlot3(info.publicKey, protectedKey);
    if (!protectedKey) {
      setupStep = "set-password";
      status = "Slot 3 has a key with no password. Tap again to save the password.";
      return;
    }
    setupStep = "ready";
    status = `The password key is ${shortAddress(slot3Address)}. You can add it to the profile.`;
  } catch (error) {
    const problem = haloProblem(error, chipPassword);
    if (problem.includes("already has a key")) setupStep = "check";
    status = problem;
  } finally {
    busy = false;
    render();
  }
}

async function connectProfile() {
  hideScanPrompt();
  busy = true;
  connectPlace = "connect";
  placeStatus("connect", "Choose Mobile Application in the Universal Profile window.");
  render();
  try {
    const connected = await connectOnLukso();
    placeStatus("connect", `Connected ${shortAddress(connected.account)}.`);
  } catch (error) {
    placeStatus("connect", errorText(error));
  } finally {
    busy = false;
    render();
  }
}

async function addCoin() {
  hideScanPrompt();
  if (!state || !slot3Address || !slot3PasswordOn) return;
  busy = true;
  connectPlace = "add";
  placeStatus(
    "add",
    account
      ? "Connected. Confirm the selected controls in the Universal Profile app."
      : "Choose Mobile Application in the Universal Profile window.",
  );
  render();
  try {
    const connected = await connectOnLukso();
    account = connected.account;
    if (!sameAddress(account, PROFILE)) {
      throw new Error(
        `Connect ${shortAddress(PROFILE)}. This wallet is ${shortAddress(account)}.`,
      );
    }
    const latest = await refresh();
    const update = controllerUpdate({
      controllers: latest.controllers,
      controller: slot3Address,
      permissions: selectedPermissions(),
    });
    placeStatus("add", "Confirm the selected controls in the Universal Profile app.");
    busy = true;
    render();
    await sendFromConnectedProfile({
      to: PROFILE,
      data: setDataBatchCalldata(update.keys, update.values),
      gas: 300_000n,
    });
    prepared = null;
    permissionChoiceTouched = false;
    await refresh();
    status = "The password key now has the selected controls.";
  } catch (error) {
    placeStatus("add", errorText(error));
  } finally {
    busy = false;
    render();
  }
}

function parseTestRecipient(): string {
  try {
    return ethers.getAddress(testRecipient.trim());
  } catch {
    throw new Error("Enter the recipient address.");
  }
}

function parseTestAmount(): bigint {
  let amount: bigint;
  try {
    amount = ethers.parseEther(testAmount.trim());
  } catch {
    throw new Error("Enter the amount in LYX, such as 0.001.");
  }
  if (amount <= BigInt(0)) throw new Error("Enter an amount greater than 0.");
  if (amount > ethers.parseEther("1")) throw new Error("Keep the test at 1 LYX or less.");
  return amount;
}

function requireTransferControls() {
  const lyx = PERMISSION_CHOICES.find((choice) => choice.id === "lyx");
  const relay = PERMISSION_CHOICES.find((choice) => choice.id === "relay");
  if (!lyx || !relay) throw new Error("The transfer controls are missing.");
  if ((grantedBits & lyx.bit) !== lyx.bit || (grantedBits & relay.bit) !== relay.bit) {
    throw new Error("Tick Send LYX and Sign instructions, then update the selected controls.");
  }
}

async function readAllowance(controller: string): Promise<string> {
  const provider = new ethers.JsonRpcProvider(LUKSO_RPC);
  const profile = new ethers.Contract(
    PROFILE,
    ["function getData(bytes32 dataKey) view returns (bytes)"],
    provider,
  );
  const raw = (await profile.getData(allowedCallsKey(controller))) as string;
  return raw && raw !== "0x" ? raw.toLowerCase() : "0x";
}

async function allowTransfer() {
  captureFields();
  hideScanPrompt();
  if (!slot3Address || !slot3PasswordOn) return;
  busy = true;
  connectPlace = "test";
  placeStatus(
    "test",
    account
      ? "Connected. Confirm the allowed recipient in the Universal Profile app."
      : "Choose Mobile Application in the Universal Profile window.",
  );
  render();
  try {
    const recipient = parseTestRecipient();
    const latest = await refresh();
    if (!latest.controllers.some((controller) => sameAddress(controller, slot3Address))) {
      throw new Error("Add the password key before allowing a recipient.");
    }
    requireTransferControls();
    const allowance = lyxTransferAllowance(recipient);
    if ((await readAllowance(slot3Address)) === allowance.toLowerCase()) {
      placeStatus("test", "This recipient is already allowed. Sign the test transfer with the chip.");
      return;
    }
    await connectOnLukso();
    placeStatus("test", "Confirm the allowed recipient in the Universal Profile app.");
    render();
    await sendFromConnectedProfile({
      to: PROFILE,
      data: setDataBatchCalldata([allowedCallsKey(slot3Address)], [allowance]),
      gas: 300_000n,
    });
    placeStatus("test", "This recipient can receive the test. Sign it with the chip.");
  } catch (error) {
    placeStatus("test", errorText(error));
  } finally {
    busy = false;
    render();
  }
}

async function signTransfer() {
  captureFields();
  if (!slot3Address || !slot3PasswordOn || !slot3PublicKey) {
    placeStatus("test", "Read the password key before asking it to sign.");
    render();
    return;
  }
  if (!chipPassword) {
    placeStatus("test", "Type the chip password in this card. It is sent only to the chip.");
    render();
    document.querySelector<HTMLInputElement>("#test-password")?.focus();
    return;
  }
  let recipient: string;
  let amount: bigint;
  try {
    recipient = parseTestRecipient();
    amount = parseTestAmount();
  } catch (error) {
    placeStatus("test", errorText(error));
    render();
    return;
  }
  const latest = await refresh();
  if (!latest.controllers.some((controller) => sameAddress(controller, slot3Address))) {
    placeStatus("test", "Add the password key before signing a transfer.");
    render();
    return;
  }
  try {
    requireTransferControls();
  } catch (error) {
    placeStatus("test", errorText(error));
    render();
    return;
  }
  if ((await readAllowance(slot3Address)) !== lyxTransferAllowance(recipient).toLowerCase()) {
    placeStatus("test", "Allow this recipient before signing the transfer.");
    render();
    return;
  }
  busy = true;
  prepared = null;
  preparedTransfer = null;
  placeStatus("test", "Hold Nearfield Circuit Genesis against the phone.");
  render();
  try {
    const keys = await halo({ name: "get_pkeys" });
    const seen = ethers.getAddress(recordValue(keys.etherAddresses, "1"));
    if (!sameAddress(seen, latest.chip)) {
      throw new Error(
        `This device signs as ${shortAddress(seen)}. The token is bound to ${shortAddress(latest.chip)}.`,
      );
    }
    const third = recordValue(keys.etherAddresses, "3");
    if (!third || !sameAddress(ethers.getAddress(third), slot3Address)) {
      throw new Error("This chip's password key does not match the one read earlier.");
    }
    const payload = lyxTransferPayload(recipient, amount);
    const reader = new ethers.JsonRpcProvider(LUKSO_RPC);
    const nonce = (await keyManagerContract(reader).getNonce(slot3Address, 0)) as bigint;
    const digest = lsp25Digest({
      keyManager: KEY_MANAGER,
      nonce,
      validityTimestamps: BigInt(0),
      value: BigInt(0),
      payload,
    });
    status = "Hold Nearfield Circuit Genesis against the phone again. The page sends the password to the chip with the signature.";
    render();
    const signed = await halo({
      name: "sign",
      keyNo: 3,
      digest: digest.slice(2),
      password: chipPassword,
      publicKeyHex: slot3PublicKey.replace(/^0x/, ""),
    });
    if (!signed.signature) throw new Error("The chip did not return a signature.");
    const signature = normalizeSignature(signed.signature, digest);
    const recovered = ethers.recoverAddress(digest, signature);
    if (!sameAddress(recovered, slot3Address)) {
      throw new Error("The chip signed, but the signature does not recover to the password key.");
    }
    preparedTransfer = {
      chip: slot3Address,
      recipient,
      amount,
      nonce,
      payload,
      digest,
      signature,
    };
    status = "The password key signed the transfer. Press Open the UP app and submit on this page. The app has nothing to confirm until you do.";
  } catch (error) {
    placeStatus("test", haloProblem(error, chipPassword));
  } finally {
    busy = false;
    render();
  }
}

async function submitTransfer() {
  if (!preparedTransfer) return;
  busy = true;
  connectPlace = "test";
  placeStatus("test", "Confirm the fee in the Universal Profile window. On this phone, choose Mobile Application.");
  render();
  try {
    await connectOnLukso();
    const reader = new ethers.JsonRpcProvider(LUKSO_RPC);
    const nonceNow = (await keyManagerContract(reader).getNonce(preparedTransfer.chip, 0)) as bigint;
    if (nonceNow !== preparedTransfer.nonce) {
      throw new Error("The signature is out of date. Sign the test transfer again.");
    }
    placeStatus("test", "Confirm the test transfer in the Universal Profile app.");
    render();
    const hash = await sendFromConnectedProfile({
      to: KEY_MANAGER,
      data: executeRelayCallCalldata({
        signature: preparedTransfer.signature,
        nonce: preparedTransfer.nonce,
        validityTimestamps: BigInt(0),
        payload: preparedTransfer.payload,
      }),
      gas: 500_000n,
    });
    const amount = ethers.formatEther(preparedTransfer.amount);
    const recipient = shortAddress(preparedTransfer.recipient);
    preparedTransfer = null;
    await refresh();
    status = `The test transfer was sent. ${amount} LYX to ${recipient}. Transaction ${hash}.`;
  } catch (error) {
    placeStatus("test", errorText(error));
  } finally {
    busy = false;
    render();
  }
}

async function signWithCoin() {
  captureFields();
  if (!slot3Address || !slot3PasswordOn || !slot3PublicKey) {
    placeStatus("sign", "Read the password key before asking it to sign.");
    render();
    return;
  }
  if (!chipPassword) {
    placeStatus("sign", "Type the chip password in this card. It is sent only to the chip.");
    render();
    document.querySelector<HTMLInputElement>("#sign-password")?.focus();
    return;
  }
  const latest = await refresh();
  const onProfile = latest.controllers.some((controller) => sameAddress(controller, slot3Address));
  if (!onProfile) {
    placeStatus("sign", "Add the password key as a controller before asking it to sign.");
    render();
    return;
  }
  let nextController: string;
  try {
    nextController = ethers.getAddress(replacement.trim());
  } catch {
    placeStatus("sign", "Enter the address that should become the new controller.");
    render();
    return;
  }
  if (sameAddress(nextController, slot3Address) || sameAddress(nextController, latest.chip)) {
    placeStatus("sign", "The new controller has to be a different address.");
    render();
    return;
  }
  busy = true;
  prepared = null;
  preparedTransfer = null;
  placeStatus("sign", "Hold Nearfield Circuit Genesis against the phone.");
  render();
  try {
    const keys = await halo({ name: "get_pkeys" });
    const seen = ethers.getAddress(recordValue(keys.etherAddresses, "1"));
    if (!sameAddress(seen, latest.chip)) {
      throw new Error(
        `This device signs as ${shortAddress(seen)}. The token is bound to ${shortAddress(latest.chip)}.`,
      );
    }
    const third = recordValue(keys.etherAddresses, "3");
    if (!third || !sameAddress(ethers.getAddress(third), slot3Address)) {
      throw new Error("This chip's password key does not match the one read earlier.");
    }
    const update = controllerUpdate({
      controllers: latest.controllers,
      controller: nextController,
      permissions: RECOVERY_PERMISSIONS,
    });
    const payload = setDataBatchCalldata(update.keys, update.values);
    const reader = new ethers.JsonRpcProvider(LUKSO_RPC);
    const nonce = (await keyManagerContract(reader).getNonce(slot3Address, 0)) as bigint;
    const digest = lsp25Digest({
      keyManager: KEY_MANAGER,
      nonce,
      validityTimestamps: BigInt(0),
      value: BigInt(0),
      payload,
    });
    status = "Hold Nearfield Circuit Genesis against the phone again. The page sends the password to the chip with the signature.";
    render();
    const signed = await halo({
      name: "sign",
      keyNo: 3,
      digest: digest.slice(2),
      password: chipPassword,
      publicKeyHex: slot3PublicKey.replace(/^0x/, ""),
    });
    if (!signed.signature) throw new Error("The chip did not return a signature.");
    const signature = normalizeSignature(signed.signature, digest);
    const recovered = ethers.recoverAddress(digest, signature);
    if (!sameAddress(recovered, slot3Address)) {
      throw new Error("The chip signed, but the signature does not recover to the password key.");
    }
    prepared = {
      chip: slot3Address,
      replacement: nextController,
      nonce,
      payload,
      digest,
      signature,
    };
    status = "The password key signed. Submit it from a browser wallet that has LYX.";
  } catch (error) {
    placeStatus("sign", haloProblem(error, chipPassword));
  } finally {
    busy = false;
    render();
  }
}

async function submitRecovery() {
  if (!prepared) return;
  busy = true;
  connectPlace = "sign";
  placeStatus("sign", "Confirm the fee in the Universal Profile window. On this phone, choose Mobile Application.");
  render();
  try {
    const connected = await connectOnLukso();
    account = connected.account;
    const reader = new ethers.JsonRpcProvider(LUKSO_RPC);
    const nonceNow = (await keyManagerContract(reader).getNonce(prepared.chip, 0)) as bigint;
    if (nonceNow !== prepared.nonce) {
      throw new Error("The signature is out of date. Sign with Nearfield Circuit Genesis again.");
    }
    placeStatus("sign", "Confirm the relay call in the Universal Profile app.");
    render();
    const hash = await sendFromConnectedProfile({
      to: KEY_MANAGER,
      data: executeRelayCallCalldata({
        signature: prepared.signature,
        nonce: prepared.nonce,
        validityTimestamps: BigInt(0),
        payload: prepared.payload,
      }),
      gas: 800_000n,
    });
    prepared = null;
    await refresh();
    status = `The new controller was added. Transaction ${hash}.`;
  } catch (error) {
    placeStatus("sign", errorText(error));
  } finally {
    busy = false;
    render();
  }
}

function normalizeSignature(
  signature: { ether?: string; raw?: { r: string; s: string; v: number } },
  digest: string,
): string {
  if (signature.ether) {
    const hex = signature.ether.startsWith("0x")
      ? signature.ether
      : `0x${signature.ether}`;
    return ethers.Signature.from(hex).serialized;
  }
  if (!signature.raw) throw new Error("Nearfield Circuit Genesis did not return a signature.");
  return ethers.Signature.from(signature.raw).serialized;
}

loadSlot();
void loadConnector();
render();
refresh()
  .then(() => {
    status = profileStatus();
    render();
  })
  .catch((error: unknown) => {
    status = errorText(error);
    render();
  });
