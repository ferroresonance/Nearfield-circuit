import { ethers } from "ethers";

export const LUKSO_CHAIN_ID = BigInt(42);
export const LUKSO_RPC = "https://rpc.mainnet.lukso.network";

export const PROFILE = "0xa5118f0524c14EF9BFB7CeEC73D5CBDC2838DFe0";
export const KEY_MANAGER = "0xe246E30775295EC158F8b803433b0Cbbe83aB53c";
export const TOKEN = "0x7956f433F7e5A6e084E9A0B1C90958af0842f1Fb";
export const TOKEN_ID =
  "0x55f710a08312579d9377a506325df03ac4225849894077ebd973431dff43bef7";
export const CHIP = "0x8958Af8E9F9721C52323882d6d18f13098E905e5";
export const TOKEN_NAME = "Near Field Circuit";
export const TOKEN_SYMBOL = "NFC1";

const CONTROLLER_ARRAY_KEY =
  "0xdf30dba06db6a30e65354d9a64c609861f089545ca58c6b4dbe31a5f338cb0e3";

export const PERMISSION_CHOICES = [
  { id: "add", bit: BigInt(0x02), label: "Add a controller" },
  { id: "edit", bit: BigInt(0x04), label: "Edit a controller's permissions" },
  { id: "data", bit: BigInt(0x40000), label: "Change profile data" },
  { id: "call", bit: BigInt(0x800), label: "Call contracts" },
  { id: "lyx", bit: BigInt(0x200), label: "Send LYX" },
  { id: "relay", bit: BigInt(0x400000), label: "Sign instructions for a browser wallet to send" },
] as const;

export type PermissionChoiceId = (typeof PERMISSION_CHOICES)[number]["id"];

export function encodePermissionBits(bits: bigint): string {
  return ethers.zeroPadValue(ethers.toBeHex(bits), 32);
}

export function permissionBits(value: string): bigint {
  if (!value || value === "0x") return BigInt(0);
  return BigInt(value);
}

export function bitsForChoices(selected: readonly string[]): bigint {
  return PERMISSION_CHOICES.reduce(
    (bits, choice) => (selected.includes(choice.id) ? bits | choice.bit : bits),
    BigInt(0),
  );
}

export const RECOVERY_PERMISSIONS = encodePermissionBits(
  PERMISSION_CHOICES.reduce((bits, choice) => bits | choice.bit, BigInt(0)),
);

export const RECOVERY_PERMISSION_LABELS = PERMISSION_CHOICES.map((choice) => choice.label);

const PROFILE_ABI = [
  "function getData(bytes32 dataKey) view returns (bytes)",
  "function setDataBatch(bytes32[] dataKeys, bytes[] dataValues)",
  "function owner() view returns (address)",
];

const TOKEN_ABI = [
  "function tokenOwnerOf(bytes32 tokenId) view returns (address)",
  "function tokenIdToChipId(bytes32 tokenId) view returns (address)",
];

const KEY_MANAGER_ABI = [
  "function getNonce(address from, uint128 channelId) view returns (uint256)",
  "function executeRelayCall(bytes signature, uint256 nonce, uint256 validityTimestamps, bytes payload) payable returns (bytes)",
];

function addressPermissionKey(name: string, controller: string): string {
  const first = ethers.dataSlice(
    ethers.keccak256(ethers.toUtf8Bytes("AddressPermissions")),
    0,
    6,
  );
  const second = ethers.dataSlice(ethers.keccak256(ethers.toUtf8Bytes(name)), 0, 4);
  return ethers.hexlify(
    ethers.concat([first, second, "0x0000", ethers.getAddress(controller)]),
  );
}

export function permissionsKey(controller: string): string {
  return addressPermissionKey("Permissions", controller);
}

export function allowedCallsKey(controller: string): string {
  return addressPermissionKey("AllowedCalls", controller);
}

const ANY_LYX_RECIPIENT = "0xFFfFfFffFFfffFFfFFfFFFFFffFFFffffFfFFFfF";

export function lyxTransferAllowance(recipient: string): string {
  const entry = ethers.concat([
    "0x00000001",
    ethers.getAddress(recipient),
    "0xffffffff",
    "0xffffffff",
  ]);
  return ethers.hexlify(ethers.concat(["0x0020", entry]));
}

export function lyxRecipients(allowance: string): string[] {
  if (!allowance || allowance === "0x") return [];
  const bytes = ethers.getBytes(allowance);
  const recipients: string[] = [];
  let offset = 0;
  while (offset + 2 <= bytes.length) {
    const length = (bytes[offset] << 8) | bytes[offset + 1];
    offset += 2;
    if (length < 24 || offset + length > bytes.length) break;
    const callType = bytes[offset + 3];
    const recipient = ethers.getAddress(ethers.hexlify(bytes.slice(offset + 4, offset + 24)));
    offset += length;
    if ((callType & 0x03) === 0) continue;
    recipients.push(recipient);
  }
  return recipients;
}

export function allowsLyxRecipient(allowance: string, recipient: string): boolean {
  const target = ethers.getAddress(recipient);
  return lyxRecipients(allowance).some(
    (allowed) => sameAddress(allowed, target) || sameAddress(allowed, ANY_LYX_RECIPIENT),
  );
}

export function addLyxRecipient(allowance: string, recipient: string): string {
  const target = ethers.getAddress(recipient);
  if (allowsLyxRecipient(allowance, target)) {
    return !allowance || allowance === "0x" ? "0x" : allowance;
  }
  const entry = lyxTransferAllowance(target);
  if (!allowance || allowance === "0x") return entry;
  return ethers.hexlify(ethers.concat([allowance, entry]));
}

export function lyxTransferPayload(recipient: string, amount: bigint): string {
  const iface = new ethers.Interface([
    "function execute(uint256 operationType, address target, uint256 value, bytes data) payable returns (bytes)",
  ]);
  return iface.encodeFunctionData("execute", [
    BigInt(0),
    ethers.getAddress(recipient),
    amount,
    "0x",
  ]);
}

export function keyManagerExecuteCalldata(payload: string): string {
  const iface = new ethers.Interface([
    "function execute(bytes payload) payable returns (bytes)",
  ]);
  return iface.encodeFunctionData("execute", [payload]);
}

export function controllerSlotKey(index: number): string {
  const prefix = ethers.dataSlice(CONTROLLER_ARRAY_KEY, 0, 16);
  return ethers.hexlify(
    ethers.concat([prefix, ethers.zeroPadValue(ethers.toBeHex(index), 16)]),
  );
}

export function encodeControllerLength(length: number): string {
  return ethers.zeroPadValue(ethers.toBeHex(length), 16);
}

export function lsp25Digest(args: {
  keyManager: string;
  nonce: bigint;
  validityTimestamps: bigint;
  value: bigint;
  payload: string;
}): string {
  const message = ethers.solidityPacked(
    ["uint256", "uint256", "uint256", "uint256", "uint256", "bytes"],
    [
      BigInt(25),
      LUKSO_CHAIN_ID,
      args.nonce,
      args.validityTimestamps,
      args.value,
      args.payload,
    ],
  );
  return ethers.keccak256(
    ethers.solidityPacked(
      ["bytes1", "bytes1", "address", "bytes"],
      ["0x19", "0x00", args.keyManager, message],
    ),
  );
}

export function setDataBatchCalldata(keys: string[], values: string[]): string {
  const iface = new ethers.Interface(PROFILE_ABI);
  return iface.encodeFunctionData("setDataBatch", [keys, values]);
}

export function executeRelayCallCalldata(args: {
  signature: string;
  nonce: bigint;
  validityTimestamps: bigint;
  payload: string;
}): string {
  const iface = new ethers.Interface(KEY_MANAGER_ABI);
  return iface.encodeFunctionData("executeRelayCall", [
    args.signature,
    args.nonce,
    args.validityTimestamps,
    args.payload,
  ]);
}

export function controllerUpdate(args: {
  controllers: string[];
  controller: string;
  permissions: string;
}): { keys: string[]; values: string[] } {
  const controller = ethers.getAddress(args.controller);
  const controllers = args.controllers.map((item) => ethers.getAddress(item));
  const existingIndex = controllers.findIndex(
    (item) => item.toLowerCase() === controller.toLowerCase(),
  );
  if (existingIndex === -1) {
    return {
      keys: [
        CONTROLLER_ARRAY_KEY,
        controllerSlotKey(controllers.length),
        permissionsKey(controller),
      ],
      values: [
        encodeControllerLength(controllers.length + 1),
        controller,
        args.permissions,
      ],
    };
  }
  return {
    keys: [permissionsKey(controller)],
    values: [args.permissions],
  };
}

export async function readPermissionBits(
  provider: ethers.Provider,
  controller: string,
): Promise<bigint> {
  const profile = new ethers.Contract(PROFILE, PROFILE_ABI, provider);
  const raw = (await profile.getData(permissionsKey(controller))) as string;
  return permissionBits(raw);
}

export type CoinState = {
  tokenOwner: string;
  chip: string;
  controllers: string[];
  chipIsController: boolean;
};

export async function readCoinState(
  provider: ethers.Provider,
): Promise<CoinState> {
  const profile = new ethers.Contract(PROFILE, PROFILE_ABI, provider);
  const token = new ethers.Contract(TOKEN, TOKEN_ABI, provider);
  const [tokenOwner, chip, lengthRaw] = await Promise.all([
    token.tokenOwnerOf(TOKEN_ID) as Promise<string>,
    token.tokenIdToChipId(TOKEN_ID) as Promise<string>,
    profile.getData(CONTROLLER_ARRAY_KEY) as Promise<string>,
  ]);
  const length = Number(BigInt(lengthRaw));
  const controllers: string[] = [];
  for (let index = 0; index < length; index += 1) {
    const raw = (await profile.getData(controllerSlotKey(index))) as string;
    controllers.push(ethers.getAddress(raw));
  }
  const chipAddress = ethers.getAddress(chip);
  return {
    tokenOwner: ethers.getAddress(tokenOwner),
    chip: chipAddress,
    controllers,
    chipIsController: controllers.some(
      (controller) => controller.toLowerCase() === chipAddress.toLowerCase(),
    ),
  };
}

export function profileContract(
  signerOrProvider: ethers.Signer | ethers.Provider,
) {
  return new ethers.Contract(PROFILE, PROFILE_ABI, signerOrProvider);
}

export function keyManagerContract(
  signerOrProvider: ethers.Signer | ethers.Provider,
) {
  return new ethers.Contract(KEY_MANAGER, KEY_MANAGER_ABI, signerOrProvider);
}

export function shortAddress(address: string): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

export function sameAddress(left: string, right: string): boolean {
  return left.toLowerCase() === right.toLowerCase();
}
