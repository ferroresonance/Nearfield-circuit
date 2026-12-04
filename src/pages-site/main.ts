import { ethers } from "ethers";
import {
  addressFromPublicKey,
  haloProblem,
  passwordIssue,
} from "../lib/chipPassword";
import {
  LUKSO_CHAIN_ID,
  LUKSO_RPC,
  PERMISSION_CHOICES,
  RECOVERY_PERMISSIONS,
  TOKEN,
  TOKEN_NAME,
  TOKEN_SYMBOL,
  addLyxRecipient,
  allowedCallsKey,
  allowsLyxRecipient,
  bitsForChoices,
  controllerUpdate,
  encodePermissionBits,
  executeRelayCallCalldata,
  encodeStoredAddress,
  findOwnedChips,
  findPasswordController,
  keyManagerExecuteCalldata,
  passwordKeyRecordKey,
  lyxTransferPayload,
  keyManagerContract,
  lsp25Digest,
  readCoinState,
  readPermissionBits,
  readProfileIdentity,
  recordedPasswordKey,
  searchProfiles,
  sameAddress,
  setDataBatchCalldata,
  shortAddress,
  type CoinState,
  type OwnedChip,
  type ProfileMatch,
} from "../lib/coinRecovery";

type PreparedRecovery = {
  chip: string;
  replacement: string;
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
  publicKeys?: Record<string, string>;
  publicKey?: string;
  needsConfirmPK?: boolean;
  keyState?: { isPasswordProtected?: boolean };
  signature?: { ether?: string; raw?: { r: string; s: string; v: number } };
};

let state: CoinState | null = null;
let status = "Connect a Universal Profile. The page looks up the chip that profile holds.";
let account = "";
let profileCard: { address: string; name: string; avatar: string } | null = null;
let ownedChips: OwnedChip[] = [];
let selectedTokenId = "";
let replacement = "";
let payTo = "";
let recipientHits: ProfileMatch[] = [];
let chosenRecipient: ProfileMatch | null = null;
let recipientTimer = 0;
let recipientSearch = 0;
let payAmount = "";
let prepared: PreparedRecovery | null = null;
let busy = false;
let setupStep: SetupStep = "read";
let statusPlace: StatusPlace = "connect";
let followStatus = false;
const CHIP_FEE_LYX = "0.005";
let slot3Address = "";
let slot3PublicKey = "";
let slot3PasswordOn = false;
let passwordAddressRecorded = false;
let addressSaveFailed = false;
let pendingPublicKey = "";
let chipPassword = "";
let chipPasswordConfirm = "";
let passwordSettingsOpen = false;
let changeStep: "unset" | "set" = "unset";
let currentPassword = "";
let nextPassword = "";
let nextPasswordConfirm = "";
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
  const current = document.querySelector<HTMLInputElement>("#current-password");
  const upcoming = document.querySelector<HTMLInputElement>("#next-password");
  const upcomingConfirm = document.querySelector<HTMLInputElement>("#next-password-confirm");
  const next = document.querySelector<HTMLInputElement>("#replacement");
  const recipient = document.querySelector<HTMLInputElement>("#pay-to");
  const amount = document.querySelector<HTMLInputElement>("#pay-amount");
  if (confirm) chipPasswordConfirm = confirm.value;
  if (current) currentPassword = current.value;
  if (upcoming) nextPassword = upcoming.value;
  if (upcomingConfirm) nextPasswordConfirm = upcomingConfirm.value;
  if (next) replacement = next.value;
  if (recipient) payTo = recipient.value;
  if (amount) payAmount = amount.value;
}

function parseLyxAmount(text: string): bigint {
  const trimmed = text.trim();
  if (!/^\d+(\.\d{1,18})?$/.test(trimmed)) {
    throw new Error("Enter the amount of LYX to send.");
  }
  const amount = ethers.parseEther(trimmed);
  if (amount <= 0n) throw new Error("Enter the amount of LYX to send.");
  return amount;
}

function paymentRecipient(): string {
  const typed = payTo.trim();
  if (ethers.isAddress(typed)) return ethers.getAddress(typed);
  if (chosenRecipient && typed.toLowerCase() === chosenRecipient.name.toLowerCase()) {
    return chosenRecipient.address;
  }
  throw new Error("Choose a profile from the list, or enter an address.");
}

function recipientChoices(): string {
  if (!recipientHits.length) return "";
  return `<ul class="hits" id="recipient-hits">${recipientHits
    .map(
      (hit) =>
        `<li><button type="button" data-recipient="${hit.address}">${
          hit.avatar ? `<img class="avatar" src="${escapeHtml(hit.avatar)}" alt="" />` : ""
        }<span><strong>${escapeHtml(hit.name)}</strong><small>${escapeHtml(shortAddress(hit.address))}</small></span></button></li>`,
    )
    .join("")}</ul>`;
}

function chosenRecipientHtml(): string {
  if (!chosenRecipient) return "";
  return `<p class="chosen" id="recipient-chosen">${
    chosenRecipient.avatar ? `<img class="avatar" src="${escapeHtml(chosenRecipient.avatar)}" alt="" />` : ""
  }<span>${escapeHtml(chosenRecipient.name)}</span></p>`;
}

function paintRecipientChoices() {
  const field = document.querySelector<HTMLInputElement>("#pay-to");
  const existing = document.getElementById("recipient-hits");
  const markup = recipientChoices();
  if (!markup) existing?.remove();
  else if (existing) existing.outerHTML = markup;
  else field?.insertAdjacentHTML("afterend", markup);
  document.querySelectorAll<HTMLButtonElement>("#recipient-hits button").forEach((button) => {
    button.addEventListener("click", () => chooseRecipient(button.dataset.recipient || ""));
  });
  const chosen = document.getElementById("recipient-chosen");
  const chosenMarkup = chosenRecipientHtml();
  if (!chosenMarkup) {
    chosen?.remove();
    return;
  }
  if (chosen) {
    chosen.outerHTML = chosenMarkup;
    return;
  }
  const list = document.getElementById("recipient-hits");
  if (list) list.insertAdjacentHTML("afterend", chosenMarkup);
  else field?.insertAdjacentHTML("afterend", chosenMarkup);
}

function chooseRecipient(address: string) {
  const hit = recipientHits.find((item) => sameAddress(item.address, address));
  if (!hit) return;
  chosenRecipient = hit;
  payTo = hit.name;
  const field = document.querySelector<HTMLInputElement>("#pay-to");
  if (field) field.value = hit.name;
  recipientHits = [];
  paintRecipientChoices();
}

async function lookupRecipients(term: string) {
  const search = ++recipientSearch;
  try {
    const hits = await searchProfiles(term);
    if (search !== recipientSearch || payTo.trim() !== term) return;
    recipientHits = hits;
    paintRecipientChoices();
  } catch {
    if (search !== recipientSearch) return;
    recipientHits = [];
    paintRecipientChoices();
  }
}

function paymentTarget(): { recipient: string; amount: bigint } {
  return { recipient: paymentRecipient(), amount: parseLyxAmount(payAmount) };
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

function slotStore(): Storage | null {
  try {
    if (typeof localStorage !== "undefined") return localStorage;
  } catch {
    /* private browsing can reject storage */
  }
  try {
    if (typeof sessionStorage !== "undefined") return sessionStorage;
  } catch {
    /* storage is unavailable */
  }
  return null;
}

function saveSlot() {
  const store = slotStore();
  if (!store || !state?.chip || !slot3PublicKey) return;
  store.setItem(
    SLOT_MEMORY,
    JSON.stringify({
      chip: state.chip,
      address: slot3Address,
      publicKey: slot3PublicKey,
      passwordOn: slot3PasswordOn,
    }),
  );
}

function restoreSlotForChip(chip: string) {
  if (slot3Address) return;
  const store = slotStore();
  const raw =
    store?.getItem(SLOT_MEMORY) ||
    (typeof sessionStorage !== "undefined" ? sessionStorage.getItem(SLOT_MEMORY) : "");
  if (!raw) return;
  const saved = JSON.parse(raw) as {
    chip?: string;
    address?: string;
    publicKey?: string;
    passwordOn?: boolean;
  };
  if (!saved.chip || !sameAddress(saved.chip, chip)) return;
  if (saved.address) slot3Address = saved.address;
  if (saved.publicKey) slot3PublicKey = saved.publicKey;
  slot3PasswordOn = Boolean(saved.passwordOn);
}

function clearSlot() {
  slot3Address = "";
  slot3PublicKey = "";
  slot3PasswordOn = false;
  passwordAddressRecorded = false;
  addressSaveFailed = false;
  pendingPublicKey = "";
  setupStep = "read";
  grantedBits = BigInt(0);
  permissionChoiceTouched = false;
  prepared = null;
}

function hideScanPrompt() {
  const popup = document.getElementById("__libhalo_popup");
  if (popup) popup.style.display = "none";
}

function placeStatus(place: StatusPlace, next: string) {
  statusPlace = place;
  status = next;
  followStatus = true;
}

function statusHtml(place: StatusPlace): string {
  if (statusPlace !== place || !status) return "";
  const done =
    status.startsWith("The password on the chip is changed") ||
    status.startsWith("The password key now has the selected controls") ||
    status.startsWith("Password saved") ||
    status.startsWith("The password key is ") ||
    (status.startsWith("The password key ") && status.includes(" sent "));
  return `<p class="status${done ? " is-done" : ""}" data-status="${place}">${escapeHtml(status)}</p>`;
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
        connectors: { upMobile: true, upExtension: true, eoa: false },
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
          const next = ethers.getAddress(connection.address);
          const changed = !account || !sameAddress(account, next);
          account = next;
          if (connectWait) {
            void finishConnect();
            return;
          }
          if (changed) {
            void lookupConnectedProfile();
            return;
          }
          if (!busy) render();
        },
      });
      const existing = await sessionFromWagmi();
      if (existing) {
        account = existing.account;
        void lookupConnectedProfile();
      }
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
  account = session.account;
  return session;
}

function requireProfile(): CoinState {
  if (!state) {
    throw new Error("Connect a Universal Profile that holds a Near Field Circuit.");
  }
  if (!sameAddress(state.profile, account)) {
    throw new Error("Connect the profile that holds this chip.");
  }
  return state;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function passwordCard(passwordKeyOnProfile: boolean): string {
  const creating =
    setupStep === "generate" ||
    setupStep === "confirm" ||
    setupStep === "finalize" ||
    setupStep === "set-password" ||
    setupStep === "check";
  const passwordSaved = slot3PasswordOn || passwordAddressRecorded || passwordKeyOnProfile;
  const showCreate = !passwordSaved || creating;
  const gear = `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="3"/><path d="M12 3.5v2.2M12 18.3v2.2M3.5 12h2.2M18.3 12h2.2M6 6l1.6 1.6M16.4 16.4 18 18M18 6l-1.6 1.6M7.6 16.4 6 18"/></svg>`;
  const settings = passwordSaved
    ? `<button type="button" id="password-settings" class="icon-button" aria-label="Change the password" aria-pressed="${passwordSettingsOpen ? "true" : "false"}">${gear}</button>`
    : "";
  const create = showCreate
    ? `<p>Choose a password of 6 to 32 bytes and keep this page open until the chip has saved it. Each button press is one tap. If the phone loses the tap, hold Nearfield Circuit Genesis steady and press the same button again. The password is sent only to the chip. This page does not store it, and the chip will not show it again. When the key is created, its address is written to the profile so the next connection can show it. That write does not add any controls.</p>
        <label for="chip-password">Chip password</label>
        <input id="chip-password" data-chip-password type="password" value="${escapeHtml(chipPassword)}" autocomplete="off" spellcheck="false" />
        <label for="chip-password-confirm">Repeat the password</label>
        <input id="chip-password-confirm" type="password" value="${escapeHtml(chipPasswordConfirm)}" autocomplete="off" spellcheck="false" />
        <div class="actions">
          <button type="button" id="setup" ${busy || !state ? "disabled" : ""}>${setupLabel()}</button>
        </div>`
    : `<p>A password is already saved on this chip.</p>
        ${
          addressSaveFailed && !passwordAddressRecorded && state && slot3Address
            ? `<p>The key address still needs to be written to the profile, so the next connection can show it. That write does not add any controls.</p>
        <div class="actions"><button type="button" id="save-address" ${busy ? "disabled" : ""}>Write the key address</button></div>`
            : ""
        }`;
  const changeLabel = changeStep === "set" ? "Save the new password" : "Change the password";
  const change = passwordSettingsOpen
    ? `<label for="current-password">Current password</label>
        <input id="current-password" type="password" value="${escapeHtml(currentPassword)}" autocomplete="off" spellcheck="false" ${changeStep === "set" ? "disabled" : ""} />
        <label for="next-password">New password</label>
        <input id="next-password" type="password" value="${escapeHtml(nextPassword)}" autocomplete="off" spellcheck="false" />
        <label for="next-password-confirm">Repeat the new password</label>
        <input id="next-password-confirm" type="password" value="${escapeHtml(nextPasswordConfirm)}" autocomplete="off" spellcheck="false" />
        <p>Each press is one tap. The chip removes the current password, then saves the new one. Keep this page open until both taps finish.</p>
        <div class="actions">
          <button type="button" id="change-password" ${busy || !state ? "disabled" : ""}>${changeLabel}</button>
        </div>`
    : "";
  return `<section class="card card-quiet">
        <div class="card-head">
          <h2>Password on the chip</h2>
          ${settings}
        </div>
        ${create}
        ${change}
        ${statusHtml("setup")}
        ${
          state?.chipIsController
            ? `<p class="status">The factory key is already a controller. That key can still sign without a password.</p>`
            : ""
        }
      </section>`;
}

function profileIdentity(address: string): string {
  const known = profileCard && sameAddress(profileCard.address, address) ? profileCard : null;
  const name = known?.name || shortAddress(address);
  const avatar = known?.avatar ? `<img class="avatar" src="${escapeHtml(known.avatar)}" alt="" />` : "";
  return `<div class="who">${avatar}<span><strong>${escapeHtml(name)}</strong><a href="https://universaleverything.io/${address}">${address}</a></span></div>`;
}

async function loadProfileIdentity(address: string) {
  const target = ethers.getAddress(address);
  if (profileCard && sameAddress(profileCard.address, target) && (profileCard.name || profileCard.avatar)) return;
  try {
    const identity = await readProfileIdentity(new ethers.JsonRpcProvider(LUKSO_RPC), target);
    if (!sameAddress(account, target)) return;
    profileCard = { address: target, name: identity.name, avatar: identity.avatar };
  } catch {
    if (!sameAddress(account, target)) return;
    profileCard = { address: target, name: "", avatar: "" };
  }
  render();
}

function quietChipError(error: unknown): string {
  return [chipPassword, chipPasswordConfirm, currentPassword, nextPassword, nextPasswordConfirm].reduce(
    (text, secret) => (secret ? text.split(secret).join("the password") : text),
    haloProblem(error, ""),
  );
}

function render() {
  captureFields();
  const passwordKeyOnProfile = Boolean(
    state && slot3Address && state.controllers.some((controller) => sameAddress(controller, slot3Address)),
  );
  const controllerClass = passwordKeyOnProfile ? "ok" : "wait";
  const grantedLabels = PERMISSION_CHOICES.filter(
    (choice) => (grantedBits & choice.bit) === choice.bit,
  ).map((choice) => choice.label);
  const controllerText = !slot3Address
    ? "Not added yet"
    : passwordKeyOnProfile
      ? grantedLabels.join(", ")
      : "Not added yet";
  const owner =
    state && !sameAddress(state.tokenOwner, state.profile)
      ? `<dt>Owner</dt><dd>${escapeHtml(state.tokenOwner)}</dd>`
      : "";
  const chipChoices =
    ownedChips.length > 1
      ? `<label for="chip-choice">Chip</label><select id="chip-choice">${ownedChips
          .map(
            (item) =>
              `<option value="${item.tokenId}"${item.tokenId === selectedTokenId ? " selected" : ""}>${escapeHtml(shortAddress(item.chip))}</option>`,
          )
          .join("")}</select>`
      : "";
  const details = !state
    ? `<p>${
        account && !busy
          ? "This profile does not hold a Near Field Circuit."
          : "Connect a Universal Profile above. The page then shows the Nearfield Circuit Genesis keys on that profile."
      }</p>`
    : `${chipChoices}<dl class="row">
          <dt>Token</dt>
          <dd><a href="https://explorer.execution.mainnet.lukso.network/address/${TOKEN}">${TOKEN_NAME}</a></dd>
          ${owner}
          <dt>Factory key</dt>
          <dd>${escapeHtml(state.chip)}</dd>
          <dt>Password key</dt>
          <dd>${slot3Address ? escapeHtml(slot3Address) : "Not saved yet"}</dd>
          <dt>Controller</dt>
          <dd class="${controllerClass}">${controllerText}</dd>
        </dl>`;
  const chosen = PERMISSION_CHOICES.filter((choice) => permissionChoice[choice.id]);
  const addLabel = passwordKeyOnProfile
    ? "Update the selected controls"
    : "Add the password key";
  pageRoot().innerHTML = `
    <div class="backdrop" aria-hidden="true"></div>
    <main class="page${account ? " is-ready" : ""}">
      <header class="hero">
        <h1>Nearfield Circuit Genesis</h1>
        <p class="lede">Hold the circuit to the phone. The password key signs the send.</p>
        <ol class="flow" aria-label="How a tap sends">
          <li><i>1</i><b>Tap</b><span>The phone reads the chip</span></li>
          <li><i>2</i><b>Sign</b><span>The password key signs</span></li>
          <li><i>3</i><b>Send</b><span>LYX leaves the profile</span></li>
        </ol>
        <section class="card card-primary">
          ${
            account
              ? profileIdentity(account)
              : `<h2>Universal Profile</h2>
          <p>Connect the profile that holds this chip.</p>`
          }
          <div class="actions">
            <button type="button" id="connect" ${busy ? "disabled" : ""}>${account ? "Connected" : "Connect UP"}</button>
          </div>
          ${statusHtml("connect")}
        </section>
      </header>
      <div class="work">
      <section class="card card-quiet">
        <h2>Nearfield Circuit Genesis</h2>
        ${details}
      </section>
      ${passwordCard(passwordKeyOnProfile)}
      <section class="card card-quiet">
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
      <section class="card card-quiet">
        <h2>Send LYX</h2>
        <p>Type a profile name or an address, and how much. Allow that address once in the Universal Profile app. The chip then signs the payment, and this page sends it. The password key needs ${CHIP_FEE_LYX} LYX of its own for the fee. The LYX itself comes from the profile.</p>
        <label for="pay-to">Recipient</label>
        <input id="pay-to" value="${escapeHtml(payTo)}" placeholder="Profile name or 0x address" spellcheck="false" autocapitalize="none" autocorrect="off" />
        ${recipientChoices()}
        ${chosenRecipientHtml()}
        <label for="pay-amount">Amount in LYX</label>
        <input id="pay-amount" value="${escapeHtml(payAmount)}" inputmode="decimal" placeholder="0.001" spellcheck="false" />
        <label for="test-password">Chip password</label>
        <input id="test-password" data-chip-password type="password" value="${escapeHtml(chipPassword)}" autocomplete="off" spellcheck="false" />
        <div class="actions">
          <button type="button" id="allow-recipient" ${busy || !passwordKeyOnProfile || !slot3PasswordOn ? "disabled" : ""}>Allow this recipient</button>
          <button type="button" id="fund-chip" ${busy || !state || !slot3Address || !slot3PasswordOn ? "disabled" : ""}>Put ${CHIP_FEE_LYX} LYX on the password key</button>
          <button type="button" id="send-chip" ${busy || !passwordKeyOnProfile || !slot3PasswordOn || !slot3PublicKey ? "disabled" : ""}>Sign and send</button>
        </div>
        ${statusHtml("test")}
      </section>
      <section class="card card-quiet">
        <h2>Add another controller</h2>
        <p>Type the address that should become a controller. Hold Nearfield Circuit Genesis to the phone. The password key signs the instruction, so it needs Add a controller, Edit a controller's permissions, and Sign instructions selected above. Submit opens the Universal Profile app, which pays the LYX fee.</p>
        <label for="replacement">New controller</label>
        <input id="replacement" value="${escapeHtml(replacement)}" placeholder="0x" spellcheck="false" autocapitalize="none" autocorrect="off" />
        <label for="sign-password">Chip password</label>
        <input id="sign-password" data-chip-password type="password" value="${escapeHtml(chipPassword)}" autocomplete="off" spellcheck="false" />
        <div class="actions">
          <button type="button" id="sign" ${busy || !passwordKeyOnProfile || !slot3PasswordOn || !slot3PublicKey ? "disabled" : ""}>Sign with the password key</button>
          <button type="button" id="submit" ${busy || !prepared || !passwordKeyOnProfile || !slot3PasswordOn ? "disabled" : ""}>Submit the signed call</button>
        </div>
        ${statusHtml("sign")}
        ${
          prepared
            ? `<p class="status">Signed for ${shortAddress(prepared.replacement)}. Digest ${shortAddress(prepared.digest)}.</p>`
            : ""
        }
      </section>
      </div>
    </main>
  `;
  document.querySelector<HTMLButtonElement>("#connect")?.addEventListener("click", () => {
    void connectProfile();
  });
  document.querySelector<HTMLSelectElement>("#chip-choice")?.addEventListener("change", (event) => {
    const next = (event.currentTarget as HTMLSelectElement).value;
    if (!next || next === selectedTokenId) return;
    selectedTokenId = next;
    clearSlot();
    void refresh()
      .then(() => {
        statusPlace = "connect";
        status = "Showing the selected chip.";
        followStatus = false;
      })
      .catch((error: unknown) => {
        placeStatus("connect", errorText(error));
      })
      .finally(() => {
        render();
      });
  });
  document.querySelector<HTMLButtonElement>("#setup")?.addEventListener("click", () => {
    void advanceSetup();
  });
  document.querySelector<HTMLButtonElement>("#save-address")?.addEventListener("click", () => {
    void recordPasswordAddress();
  });
  document.querySelector<HTMLButtonElement>("#password-settings")?.addEventListener("click", () => {
    if (changeStep === "set") return;
    passwordSettingsOpen = !passwordSettingsOpen;
    render();
  });
  document.querySelector<HTMLButtonElement>("#change-password")?.addEventListener("click", () => {
    void changePassword();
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
  document.querySelector<HTMLButtonElement>("#allow-recipient")?.addEventListener("click", () => {
    void allowRecipient();
  });
  document.querySelector<HTMLButtonElement>("#fund-chip")?.addEventListener("click", () => {
    void fundChip();
  });
  document.querySelector<HTMLButtonElement>("#send-chip")?.addEventListener("click", () => {
    void sendFromChip();
  });
  document.querySelector<HTMLButtonElement>("#sign")?.addEventListener("click", () => {
    void signWithCoin();
  });
  document.querySelector<HTMLButtonElement>("#submit")?.addEventListener("click", () => {
    void submitRecovery();
  });
  if (followStatus) {
    document.querySelector(`[data-status="${statusPlace}"]`)?.scrollIntoView({ block: "center" });
  }
  const input = document.querySelector<HTMLInputElement>("#replacement");
  input?.addEventListener("input", () => {
    replacement = input.value;
  });
  const recipient = document.querySelector<HTMLInputElement>("#pay-to");
  recipient?.addEventListener("input", () => {
    payTo = recipient.value;
    const typed = payTo.trim();
    const stillChosen =
      chosenRecipient &&
      (typed.toLowerCase() === chosenRecipient.name.toLowerCase() ||
        (ethers.isAddress(typed) && sameAddress(typed, chosenRecipient.address)));
    if (!stillChosen) chosenRecipient = null;
    window.clearTimeout(recipientTimer);
    if (typed.length < 2 || ethers.isAddress(typed)) {
      recipientHits = [];
      paintRecipientChoices();
      return;
    }
    recipientTimer = window.setTimeout(() => {
      void lookupRecipients(typed);
    }, 280);
  });
  document.querySelectorAll<HTMLButtonElement>("#recipient-hits button").forEach((button) => {
    button.addEventListener("click", () => chooseRecipient(button.dataset.recipient || ""));
  });
}

async function refresh() {
  if (!account) throw new Error("Connect a Universal Profile first.");
  const provider = new ethers.JsonRpcProvider(LUKSO_RPC);
  const profile = ethers.getAddress(account);
  if (!ownedChips.length || !state || !sameAddress(state.profile, profile)) {
    ownedChips = await findOwnedChips(provider, profile);
  }
  if (!ownedChips.length) throw new Error("This profile does not hold a Near Field Circuit.");
  if (!ownedChips.some((item) => item.tokenId === selectedTokenId)) {
    selectedTokenId = ownedChips[0].tokenId;
    clearSlot();
  }
  const previousChip = state?.chip ?? "";
  state = await readCoinState(provider, profile, selectedTokenId);
  if (previousChip && !sameAddress(previousChip, state.chip)) clearSlot();
  restoreSlotForChip(state.chip);
  if (!slot3Address) {
    const recognized = await findPasswordController(provider, state);
    if (recognized) slot3Address = recognized;
  }
  const recorded = await recordedPasswordKey(provider, state.profile, state.chip);
  passwordAddressRecorded = Boolean(
    recorded && slot3Address && sameAddress(recorded, slot3Address),
  );
  if (slot3Address) {
    grantedBits = await readPermissionBits(provider, state.profile, slot3Address);
    const onProfile = state.controllers.some((controller) => sameAddress(controller, slot3Address));
    if (onProfile && !permissionChoiceTouched) {
      for (const choice of PERMISSION_CHOICES) {
        permissionChoice[choice.id] = (grantedBits & choice.bit) === choice.bit;
      }
    }
  }
  return state;
}

let lookupQueue: Promise<void> = Promise.resolve();

function lookupConnectedProfile(): Promise<void> {
  const job = lookupQueue.then(() => runLookup());
  lookupQueue = job.then(
    () => undefined,
    () => undefined,
  );
  return job;
}

async function runLookup() {
  if (!account) return;
  const requested = account;
  busy = true;
  statusPlace = "connect";
  status = "Looking up the chip.";
  render();
  try {
    if (state && !sameAddress(state.profile, requested)) {
      ownedChips = [];
      selectedTokenId = "";
      clearSlot();
      state = null;
      profileCard = null;
    }
    await refresh();
    if (!sameAddress(account, requested)) return;
    void loadProfileIdentity(requested);
    statusPlace = "connect";
    const found =
      ownedChips.length === 1
        ? "Found the chip."
        : `Found ${ownedChips.length} chips. Choose one below.`;
    const onProfile = Boolean(
      state &&
        slot3Address &&
        state.controllers.some((controller) => sameAddress(controller, slot3Address)),
    );
    const knownKey = !slot3Address
      ? " No password key yet."
      : onProfile
        ? ` Password key ${shortAddress(slot3Address)}.`
        : ` Password key ${shortAddress(slot3Address)}. It has no controls yet.`;
    status = `${found}${knownKey}`;
  } catch (error) {
    if (!sameAddress(account, requested)) return;
    state = null;
    ownedChips = [];
    placeStatus("connect", errorText(error));
  } finally {
    busy = false;
    render();
  }
}

function selectedPermissions(): string {
  const bits = bitsForChoices(
    PERMISSION_CHOICES.filter((choice) => permissionChoice[choice.id]).map((choice) => choice.id),
  );
  if (bits === BigInt(0)) throw new Error("Choose at least one control.");
  return encodePermissionBits(bits);
}

async function changePassword() {
  captureFields();
  if (changeStep === "unset") {
    const currentSize = new TextEncoder().encode(currentPassword).length;
    if (currentSize < 6 || currentSize > 32) {
      placeStatus("setup", "The current password must be 6 to 32 bytes.");
      render();
      return;
    }
  }
  const issue = passwordIssue(nextPassword, nextPasswordConfirm);
  if (issue) {
    placeStatus("setup", issue);
    render();
    return;
  }
  busy = true;
  placeStatus(
    "setup",
    changeStep === "set"
      ? "Hold Nearfield Circuit Genesis to the phone to save the new password."
      : "Hold Nearfield Circuit Genesis to the phone to remove the current password.",
  );
  render();
  try {
    if (!slot3PublicKey) {
      const info = await halo({ name: "get_key_info", keyNo: 3 });
      if (!info.publicKey) throw new Error("Slot 3 has no key yet.");
      rememberSlot3(info.publicKey, Boolean(info.keyState?.isPasswordProtected));
      if (!slot3PasswordOn) throw new Error("This chip has no password to change.");
      status = "The chip was read. Tap again to remove the current password.";
      return;
    }
    if (changeStep === "unset") {
      await halo({
        name: "unset_password",
        keyNo: 3,
        password: currentPassword,
        publicKeyHex: slot3PublicKey.replace(/^0x/, ""),
      });
      changeStep = "set";
      slot3PasswordOn = false;
      saveSlot();
      status = "The current password is removed. Tap again to save the new password. Keep this page open.";
      return;
    }
    await halo({ name: "set_password", keyNo: 3, password: nextPassword });
    chipPassword = nextPassword;
    chipPasswordConfirm = nextPassword;
    currentPassword = "";
    nextPassword = "";
    nextPasswordConfirm = "";
    changeStep = "unset";
    slot3PasswordOn = true;
    saveSlot();
    passwordSettingsOpen = false;
    status = "The password on the chip is changed.";
  } catch (error) {
    status = quietChipError(error);
  } finally {
    busy = false;
    render();
  }
}

async function recordPasswordAddress() {
  if (!state || !slot3Address) return;
  const provider = new ethers.JsonRpcProvider(LUKSO_RPC);
  const existing = await recordedPasswordKey(provider, state.profile, state.chip);
  if (existing && sameAddress(existing, slot3Address)) {
    passwordAddressRecorded = true;
    addressSaveFailed = false;
    return;
  }
  busy = true;
  connectPlace = "setup";
  placeStatus(
    "setup",
    "Confirm the key address in the Universal Profile app. This only stores the address so the page can show the key. It does not add any controls.",
  );
  render();
  try {
    await connectOnLukso();
    const holder = requireProfile();
    await sendFromConnectedProfile({
      to: holder.profile,
      data: setDataBatchCalldata(
        [passwordKeyRecordKey(holder.chip)],
        [encodeStoredAddress(slot3Address)],
      ),
      gas: 200_000n,
    });
    passwordAddressRecorded = true;
    addressSaveFailed = false;
    await refresh();
    statusPlace = "setup";
    status = `The password key ${shortAddress(slot3Address)} is saved on the profile. It has no controls until you add them.`;
  } catch (error) {
    addressSaveFailed = true;
    placeStatus("setup", errorText(error));
  } finally {
    busy = false;
    render();
  }
}

async function advanceSetup() {
  captureFields();
  if (setupStep === "ready" && slot3Address && slot3PasswordOn && !passwordAddressRecorded) {
    await recordPasswordAddress();
    return;
  }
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
  let shouldRecord = false;
  try {
    if (setupStep === "read") {
      const keys = await halo({ name: "get_pkeys" });
      const seen = ethers.getAddress(recordValue(keys.etherAddresses, "1"));
      const expected = requireProfile().chip;
      if (!sameAddress(seen, expected)) {
        throw new Error(
          `This device signs as ${shortAddress(seen)}. The token is bound to ${shortAddress(expected)}.`,
        );
      }
      const third = recordValue(keys.etherAddresses, "3");
      const thirdKey = recordValue(keys.publicKeys, "3");
      if (third) {
        const found = ethers.getAddress(third);
        if (!slot3Address || !sameAddress(slot3Address, found)) {
          slot3PublicKey = "";
          slot3PasswordOn = false;
        }
        slot3Address = found;
        if (thirdKey) {
          const hex = thirdKey.startsWith("0x") ? thirdKey : `0x${thirdKey}`;
          if (sameAddress(addressFromPublicKey(hex), found)) slot3PublicKey = hex;
        }
        if (slot3PublicKey) saveSlot();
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
    shouldRecord = !passwordAddressRecorded;
    status = shouldRecord
      ? `The password key is ${shortAddress(slot3Address)}. Its address is written to the profile next, so this page can show it without adding controls.`
      : `The password key is ${shortAddress(slot3Address)}. You can add its controls.`;
  } catch (error) {
    const problem = haloProblem(error, chipPassword);
    if (problem.includes("already has a key")) setupStep = "check";
    status = problem;
  } finally {
    busy = false;
    render();
  }
  if (shouldRecord) await recordPasswordAddress();
}

async function connectProfile() {
  hideScanPrompt();
  busy = true;
  connectPlace = "connect";
  placeStatus("connect", "On a computer, choose Browser Extension. On a phone, choose Mobile Application.");
  render();
  try {
    await connectOnLukso();
    await lookupConnectedProfile();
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
      : "On a computer, choose Browser Extension. On a phone, choose Mobile Application.",
  );
  render();
  try {
    const connected = await connectOnLukso();
    account = connected.account;
    const latest = await refresh();
    requireProfile();
    const update = controllerUpdate({
      controllers: latest.controllers,
      controller: slot3Address,
      permissions: selectedPermissions(),
    });
    update.keys.push(passwordKeyRecordKey(latest.chip));
    update.values.push(encodeStoredAddress(slot3Address));
    placeStatus("add", "Confirm the selected controls in the Universal Profile app.");
    busy = true;
    render();
    await sendFromConnectedProfile({
      to: latest.profile,
      data: setDataBatchCalldata(update.keys, update.values),
      gas: 450_000n,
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

const CHIP_GAS_LIMIT = 200_000n;

function requireSendLyx() {
  const lyx = PERMISSION_CHOICES.find((choice) => choice.id === "lyx");
  if (!lyx || (grantedBits & lyx.bit) !== lyx.bit) {
    throw new Error("Tick Send LYX, then update the selected controls.");
  }
}

async function readAllowance(controller: string): Promise<string> {
  const provider = new ethers.JsonRpcProvider(LUKSO_RPC);
  const holder = requireProfile();
  const profile = new ethers.Contract(
    holder.profile,
    ["function getData(bytes32 dataKey) view returns (bytes)"],
    provider,
  );
  const raw = (await profile.getData(allowedCallsKey(controller))) as string;
  return raw && raw !== "0x" ? raw.toLowerCase() : "0x";
}

async function allowRecipient() {
  captureFields();
  hideScanPrompt();
  let recipient: string;
  try {
    recipient = paymentRecipient();
  } catch (error) {
    placeStatus("test", errorText(error));
    render();
    document.querySelector<HTMLInputElement>("#pay-to")?.focus();
    return;
  }
  if (!slot3Address || !slot3PasswordOn) return;
  busy = true;
  connectPlace = "test";
  placeStatus("test", "Confirm this recipient in the Universal Profile app.");
  render();
  try {
    const latest = await refresh();
    if (!latest.controllers.some((controller) => sameAddress(controller, slot3Address))) {
      throw new Error("Add the password key before allowing a recipient.");
    }
    requireSendLyx();
    const current = await readAllowance(slot3Address);
    if (allowsLyxRecipient(current, recipient)) {
      placeStatus("test", `${shortAddress(recipient)} can already receive LYX.`);
      return;
    }
    await connectOnLukso();
    const holder = requireProfile();
    await sendFromConnectedProfile({
      to: holder.profile,
      data: setDataBatchCalldata(
        [allowedCallsKey(slot3Address)],
        [addLyxRecipient(current, recipient)],
      ),
      gas: 300_000n,
    });
    placeStatus(
      "test",
      `${shortAddress(recipient)} can receive LYX. Sign and send when the amount is ready.`,
    );
  } catch (error) {
    placeStatus("test", errorText(error));
  } finally {
    busy = false;
    render();
  }
}

async function fundChip() {
  hideScanPrompt();
  if (!slot3Address || !slot3PasswordOn) return;
  busy = true;
  connectPlace = "test";
  placeStatus(
    "test",
    "The phone controller places the fee on the password key. Confirm it in the Universal Profile app.",
  );
  render();
  try {
    const latest = await refresh();
    if (!latest.controllers.some((controller) => sameAddress(controller, slot3Address))) {
      throw new Error("Add the password key before placing the fee on it.");
    }
    requireSendLyx();
    await connectOnLukso();
    const holder = requireProfile();
    await sendFromConnectedProfile({
      to: holder.profile,
      data: lyxTransferPayload(slot3Address, ethers.parseEther(CHIP_FEE_LYX)),
      gas: 300_000n,
    });
    const provider = new ethers.JsonRpcProvider(LUKSO_RPC);
    const balance = await provider.getBalance(slot3Address);
    placeStatus(
      "test",
      `The password key holds ${ethers.formatEther(balance)} LYX for fees. Sign and send from the chip.`,
    );
  } catch (error) {
    placeStatus("test", errorText(error));
  } finally {
    busy = false;
    render();
  }
}

async function sendFromChip() {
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
    ({ recipient, amount } = paymentTarget());
  } catch (error) {
    placeStatus("test", errorText(error));
    render();
    return;
  }
  const latest = await refresh();
  if (!latest.controllers.some((controller) => sameAddress(controller, slot3Address))) {
    placeStatus("test", "Add the password key before sending from it.");
    render();
    return;
  }
  try {
    requireSendLyx();
  } catch (error) {
    placeStatus("test", errorText(error));
    render();
    return;
  }
  if (!allowsLyxRecipient(await readAllowance(slot3Address), recipient)) {
    placeStatus("test", "Allow this recipient before the chip signs the payment.");
    render();
    return;
  }
  busy = true;
  placeStatus("test", "Hold Nearfield Circuit Genesis against the phone until the signature is done.");
  render();
  try {
    const provider = new ethers.JsonRpcProvider(LUKSO_RPC);
    const balance = await provider.getBalance(slot3Address);
    const fee = await provider.getFeeData();
    const maxPriorityFeePerGas = fee.maxPriorityFeePerGas ?? 100_000_000n;
    const maxFeePerGas = (fee.maxFeePerGas ?? fee.gasPrice ?? 2_000_000_000n) * 2n;
    const feeCost = CHIP_GAS_LIMIT * maxFeePerGas;
    if (balance < feeCost) {
      throw new Error(
        `The password key holds ${ethers.formatEther(balance)} LYX. Put ${CHIP_FEE_LYX} LYX on it first.`,
      );
    }
    const holder = requireProfile();
    const profileBalance = await provider.getBalance(holder.profile);
    if (profileBalance < amount) {
      throw new Error(`The profile holds ${ethers.formatEther(profileBalance)} LYX.`);
    }
    const nonce = await provider.getTransactionCount(slot3Address);
    const unsigned = ethers.Transaction.from({
      type: 2,
      chainId: LUKSO_CHAIN_ID,
      nonce,
      to: holder.keyManager,
      data: keyManagerExecuteCalldata(lyxTransferPayload(recipient, amount)),
      value: 0,
      gasLimit: CHIP_GAS_LIMIT,
      maxFeePerGas,
      maxPriorityFeePerGas,
    });
    const signed = await halo({
      name: "sign",
      keyNo: 3,
      digest: unsigned.unsignedHash.slice(2),
      password: chipPassword,
      publicKeyHex: slot3PublicKey.replace(/^0x/, ""),
    });
    if (!signed.signature) throw new Error("The chip did not return a signature.");
    const signature = ethers.Signature.from(normalizeSignature(signed.signature, unsigned.unsignedHash));
    unsigned.signature = ethers.Signature.from({
      r: signature.r,
      s: signature.s,
      yParity: signature.yParity,
    });
    const recovered = ethers.recoverAddress(unsigned.unsignedHash, unsigned.signature);
    if (!sameAddress(recovered, slot3Address)) {
      throw new Error("The chip signed, but the signature does not recover to the password key.");
    }
    placeStatus("test", "The password key signed. Sending its transaction.");
    render();
    const sent = await provider.broadcastTransaction(unsigned.serialized);
    const receipt = await sent.wait();
    if (!receipt || receipt.status !== 1) throw new Error("The password key's transaction failed.");
    status = `The password key ${shortAddress(slot3Address)} sent ${ethers.formatEther(amount)} LYX to ${shortAddress(recipient)}: ${sent.hash}.`;
  } catch (error) {
    placeStatus("test", haloProblem(error, chipPassword));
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
    const holder = requireProfile();
    const nonce = (await keyManagerContract(holder.keyManager, reader).getNonce(slot3Address, 0)) as bigint;
    const digest = lsp25Digest({
      keyManager: holder.keyManager,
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
  placeStatus("sign", "Confirm the fee in the Universal Profile window. On a computer, choose Browser Extension. On a phone, choose Mobile Application.");
  render();
  try {
    const connected = await connectOnLukso();
    account = connected.account;
    const reader = new ethers.JsonRpcProvider(LUKSO_RPC);
    const holder = requireProfile();
    const nonceNow = (await keyManagerContract(holder.keyManager, reader).getNonce(prepared.chip, 0)) as bigint;
    if (nonceNow !== prepared.nonce) {
      throw new Error("The signature is out of date. Sign with Nearfield Circuit Genesis again.");
    }
    placeStatus("sign", "Confirm the relay call in the Universal Profile app.");
    render();
    const hash = await sendFromConnectedProfile({
      to: holder.keyManager,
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

void loadConnector();
render();
