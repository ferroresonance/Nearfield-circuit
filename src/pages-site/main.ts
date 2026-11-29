import { ethers } from "ethers";
import {
  CHIP,
  KEY_MANAGER,
  LUKSO_CHAIN_ID,
  LUKSO_RPC,
  PROFILE,
  RECOVERY_PERMISSION_LABELS,
  TOKEN,
  TOKEN_NAME,
  TOKEN_SYMBOL,
  controllerUpdate,
  keyManagerContract,
  lsp25Digest,
  profileContract,
  readCoinState,
  sameAddress,
  setDataBatchCalldata,
  shortAddress,
  type CoinState,
} from "../lib/coinRecovery";

type Injected = {
  request: (args: { method: string; params?: unknown[] }) => Promise<unknown>;
};

type PreparedRecovery = {
  chip: string;
  replacement: string;
  nonce: bigint;
  payload: string;
  digest: string;
  signature: string;
};

function pageRoot(): HTMLElement {
  const found = document.querySelector<HTMLElement>("#app");
  if (!found) throw new Error("Missing #app");
  return found;
}

let state: CoinState | null = null;
let status = "Reading the coin on your profile.";
let account = "";
let replacement = "";
let prepared: PreparedRecovery | null = null;
let busy = false;

function injectedProvider(): Injected | null {
  const browser = window as Window & { lukso?: Injected; ethereum?: Injected };
  return browser.lukso || browser.ethereum || null;
}

function errorText(error: unknown): string {
  if (error && typeof error === "object" && "shortMessage" in error) {
    const shortMessage = (error as { shortMessage?: string }).shortMessage;
    if (shortMessage) return shortMessage;
  }
  if (error instanceof Error) return error.message;
  return "Something went wrong.";
}

async function connectOnLukso(): Promise<{
  signer: ethers.Signer;
  account: string;
}> {
  const injected = injectedProvider();
  if (!injected) throw new Error("No wallet was found in this browser.");
  const provider = new ethers.BrowserProvider(injected);
  let network = await provider.getNetwork();
  if (network.chainId !== LUKSO_CHAIN_ID) {
    try {
      await injected.request({
        method: "wallet_switchEthereumChain",
        params: [{ chainId: "0x2a" }],
      });
    } catch {
      throw new Error("Switch the wallet to LUKSO.");
    }
    network = await provider.getNetwork();
    if (network.chainId !== LUKSO_CHAIN_ID) {
      throw new Error("Switch the wallet to LUKSO.");
    }
  }
  const accounts = (await provider.send("eth_requestAccounts", [])) as string[];
  const connected = accounts[0];
  if (!connected) throw new Error("The wallet did not return an account.");
  const signer = await provider.getSigner(connected);
  return { signer, account: ethers.getAddress(connected) };
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function render() {
  const chip = state?.chip ?? CHIP;
  const owner = !state
    ? "Reading"
    : sameAddress(state.tokenOwner, PROFILE)
      ? "This profile"
      : state.tokenOwner;
  const controllerClass = state?.chipIsController ? "ok" : "wait";
  const controllerText = !state
    ? "Reading"
    : state.chipIsController
      ? "Already added"
      : "Not added yet";
  const addLabel = state?.chipIsController
    ? "Update the coin's permissions"
    : "Add the coin as a recovery controller";
  pageRoot().innerHTML = `
    <main class="page">
      <p class="kicker">Universal Profile</p>
      <h1>Coin recovery</h1>
      <p class="lede">${TOKEN_NAME} sits on your profile as ${TOKEN_SYMBOL}. Its chip address can be added as a recovery controller. The coin signs from an Android phone in Chrome. Until then, this page can add the address that is already written on the token.</p>
      <section class="card">
        <h2>The coin</h2>
        <dl class="row">
          <dt>Profile</dt>
          <dd><a href="https://universaleverything.io/${PROFILE}">${PROFILE}</a></dd>
          <dt>Token</dt>
          <dd><a href="https://explorer.execution.mainnet.lukso.network/address/${TOKEN}">${TOKEN_NAME}</a></dd>
          <dt>Owner</dt>
          <dd>${escapeHtml(owner)}</dd>
          <dt>Chip</dt>
          <dd>${escapeHtml(chip)}</dd>
          <dt>Controller</dt>
          <dd class="${controllerClass}">${controllerText}</dd>
        </dl>
      </section>
      <section class="card">
        <h2>Add the coin</h2>
        <p>Connect the profile above. This gives the chip address a recovery set, and no permission to change the profile owner or to delegate call.</p>
        <ul class="list">${RECOVERY_PERMISSION_LABELS.map((label) => `<li>${label}</li>`).join("")}</ul>
        <div class="actions">
          <button type="button" id="add" ${busy || !state ? "disabled" : ""}>${addLabel}</button>
        </div>
      </section>
      <section class="card">
        <h2>Sign with the coin</h2>
        <p>After the coin is a controller, name the address that should take over and hold the coin to an Android phone in Chrome. The coin signs a relay call. Any LUKSO wallet with a little LYX can submit it, because the chip itself cannot pay the fee.</p>
        <label for="replacement">New controller</label>
        <input id="replacement" value="${escapeHtml(replacement)}" placeholder="0x" spellcheck="false" autocapitalize="none" autocorrect="off" />
        <div class="actions">
          <button type="button" id="sign" ${busy || !state?.chipIsController ? "disabled" : ""}>Sign with the coin</button>
          <button type="button" id="submit" ${busy || !prepared || !state?.chipIsController ? "disabled" : ""}>Submit the signed call</button>
        </div>
        ${
          prepared
            ? `<p class="status">Signed for ${shortAddress(prepared.replacement)}. Digest ${shortAddress(prepared.digest)}.</p>`
            : ""
        }
      </section>
      <p class="status">${escapeHtml(status)}${account ? ` Connected ${escapeHtml(shortAddress(account))}.` : ""}</p>
    </main>
  `;
  document.querySelector<HTMLButtonElement>("#add")?.addEventListener("click", () => {
    void addCoin();
  });
  document.querySelector<HTMLButtonElement>("#sign")?.addEventListener("click", () => {
    void signWithCoin();
  });
  document.querySelector<HTMLButtonElement>("#submit")?.addEventListener("click", () => {
    void submitRecovery();
  });
  const input = document.querySelector<HTMLInputElement>("#replacement");
  input?.addEventListener("input", () => {
    replacement = input.value;
  });
}

async function refresh() {
  const provider = new ethers.JsonRpcProvider(LUKSO_RPC);
  state = await readCoinState(provider);
  status = state.chipIsController
    ? "The coin is already a controller on this profile."
    : "The coin is on the profile, and it is not a controller yet.";
  render();
  return state;
}

async function addCoin() {
  if (!state) return;
  busy = true;
  status = "Connecting your profile.";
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
      controller: latest.chip,
    });
    status = "Confirm the controller update in your wallet.";
    busy = true;
    render();
    const profile = profileContract(connected.signer);
    const tx = await profile.setDataBatch(update.keys, update.values);
    status = "Waiting for the profile to accept the coin.";
    render();
    await tx.wait();
    prepared = null;
    await refresh();
    status = "The coin is now a recovery controller.";
  } catch (error) {
    status = errorText(error);
  } finally {
    busy = false;
    render();
  }
}

async function signWithCoin() {
  const latest = await refresh();
  if (!latest.chipIsController) {
    status = "Add the coin as a controller before asking it to sign.";
    render();
    return;
  }
  let nextController: string;
  try {
    nextController = ethers.getAddress(replacement.trim());
  } catch {
    status = "Enter the address that should become the new controller.";
    render();
    return;
  }
  if (sameAddress(nextController, latest.chip)) {
    status = "The new controller has to be a different address from the coin.";
    render();
    return;
  }
  busy = true;
  prepared = null;
  status = "Hold the coin against the phone.";
  render();
  try {
    const haloModule = "https://esm.sh/@arx-research/libhalo@1.22.0/api/web";
    const { execHaloCmdWeb } = (await import(haloModule)) as {
      execHaloCmdWeb: (command: {
        name: string;
        keyNo?: number;
        digest?: string;
      }) => Promise<{
        etherAddresses: Record<number, string>;
        signature: { ether?: string; raw?: { r: string; s: string; v: number } };
      }>;
    };
    const keys = await execHaloCmdWeb({ name: "get_pkeys" });
    const seen = ethers.getAddress(keys.etherAddresses[1]);
    if (!sameAddress(seen, latest.chip)) {
      throw new Error(
        `This coin signs as ${shortAddress(seen)}. The token on your profile is bound to ${shortAddress(latest.chip)}.`,
      );
    }
    const update = controllerUpdate({
      controllers: latest.controllers,
      controller: nextController,
    });
    const payload = setDataBatchCalldata(update.keys, update.values);
    const reader = new ethers.JsonRpcProvider(LUKSO_RPC);
    const nonce = (await keyManagerContract(reader).getNonce(latest.chip, 0)) as bigint;
    const digest = lsp25Digest({
      keyManager: KEY_MANAGER,
      nonce,
      validityTimestamps: BigInt(0),
      value: BigInt(0),
      payload,
    });
    status = "Hold the coin against the phone again to sign.";
    render();
    const signed = await execHaloCmdWeb({
      name: "sign",
      keyNo: 1,
      digest: digest.slice(2),
    });
    const signature = normalizeSignature(signed.signature, digest);
    const recovered = ethers.recoverAddress(digest, signature);
    if (!sameAddress(recovered, latest.chip)) {
      throw new Error(
        "The coin signed, but the signature does not recover to its on-chain address.",
      );
    }
    prepared = {
      chip: latest.chip,
      replacement: nextController,
      nonce,
      payload,
      digest,
      signature,
    };
    status = "The coin signed. A wallet with LYX can submit it.";
  } catch (error) {
    status = errorText(error);
  } finally {
    busy = false;
    render();
  }
}

async function submitRecovery() {
  if (!prepared) return;
  busy = true;
  status = "Connecting a wallet that can pay the LUKSO fee.";
  render();
  try {
    const connected = await connectOnLukso();
    account = connected.account;
    const reader = new ethers.JsonRpcProvider(LUKSO_RPC);
    const nonceNow = (await keyManagerContract(reader).getNonce(prepared.chip, 0)) as bigint;
    if (nonceNow !== prepared.nonce) {
      throw new Error("The coin's nonce changed. Sign with the coin again.");
    }
    status = "Confirm the relay call in the wallet.";
    render();
    const manager = keyManagerContract(connected.signer);
    const tx = await manager.executeRelayCall(
      prepared.signature,
      prepared.nonce,
      0,
      prepared.payload,
    );
    status = "Waiting for the relay call.";
    render();
    const receipt = await tx.wait();
    prepared = null;
    await refresh();
    status = `The new controller was added. Transaction ${receipt?.hash}.`;
  } catch (error) {
    status = errorText(error);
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
  if (!signature.raw) throw new Error("The coin did not return a signature.");
  return ethers.Signature.from(signature.raw).serialized;
}

render();
refresh().catch((error: unknown) => {
  status = errorText(error);
  render();
});
