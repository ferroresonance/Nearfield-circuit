import { ethers } from "ethers";

export const LUKSO_CHAIN_ID = BigInt(42);
export const LUKSO_RPC = "https://rpc.mainnet.lukso.network";

export const TOKEN = "0x7956f433F7e5A6e084E9A0B1C90958af0842f1Fb";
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
  "function tokenIdsOf(address tokenOwner) view returns (bytes32[])",
  "function tokenOwnerOf(bytes32 tokenId) view returns (address)",
  "function tokenIdToChipId(bytes32 tokenId) view returns (address)",
];

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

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
  profileAddress: string,
  controller: string,
): Promise<bigint> {
  const profile = new ethers.Contract(profileAddress, PROFILE_ABI, provider);
  const raw = (await profile.getData(permissionsKey(controller))) as string;
  return permissionBits(raw);
}

const PASSWORD_KEY_MASK = PERMISSION_CHOICES.reduce((bits, choice) => bits | choice.bit, BigInt(0));
const PASSWORD_KEY_TRANSFER = PERMISSION_CHOICES.find((choice) => choice.id === "lyx")?.bit ?? BigInt(0);

const LSP3_PROFILE_KEY =
  "0x5ef83ad9559033e6e941db7d7c495acdce616347d28e90c7ce47cbfcfcad3bc5";

export function verifiableUri(raw: string): string {
  if (!raw || raw === "0x") return "";
  const bytes = ethers.getBytes(raw);
  if (bytes.length < 8) return "";
  const hashLength = (bytes[6] << 8) | bytes[7];
  const start = 8 + hashLength;
  if (start >= bytes.length) return "";
  return new TextDecoder().decode(bytes.slice(start));
}

export function ipfsToHttp(url: string): string {
  if (!url.startsWith("ipfs://")) return url;
  const cid = url.slice("ipfs://".length).replace(/^ipfs\//, "");
  return `https://api.universalprofile.cloud/ipfs/${cid}`;
}

export type ProfileIdentity = { name: string; avatar: string };

export async function readProfileIdentity(
  provider: ethers.Provider,
  profileAddress: string,
): Promise<ProfileIdentity> {
  const profile = new ethers.Contract(profileAddress, PROFILE_ABI, provider);
  const raw = (await profile.getData(LSP3_PROFILE_KEY)) as string;
  const url = verifiableUri(raw);
  if (!url) return { name: "", avatar: "" };
  const response = await fetch(ipfsToHttp(url));
  if (!response.ok) return { name: "", avatar: "" };
  const body = (await response.json()) as {
    LSP3Profile?: { name?: string; profileImage?: { url?: string }[] };
    name?: string;
    profileImage?: { url?: string }[];
  };
  const lsp3 = body.LSP3Profile ?? body;
  const images = Array.isArray(lsp3.profileImage) ? lsp3.profileImage : [];
  const avatar = images.find((image) => image?.url)?.url ?? "";
  return {
    name: typeof lsp3.name === "string" ? lsp3.name : "",
    avatar: avatar ? ipfsToHttp(avatar) : "",
  };
}

export type ProfileMatch = { address: string; name: string; avatar: string };

const PROFILE_INDEX_URL = "https://envio.lukso-mainnet.universal.tech/v1/graphql";

type IndexImage = { src?: string | null; url?: string | null; error?: string | null };
type IndexProfile = {
  id?: string | null;
  name?: string | null;
  fullName?: string | null;
  profileImages?: IndexImage[] | null;
  profile?: IndexProfile | null;
};

function profileImageUrl(images: IndexImage[] | null | undefined): string {
  const image = (images ?? []).find((item) => item.error == null && (item.src || item.url));
  const url = image?.src || image?.url || "";
  return url ? ipfsToHttp(url) : "";
}

function profileMatch(row: IndexProfile | null | undefined): ProfileMatch | null {
  if (!row) return null;
  const profile = row.profile ?? row;
  const raw = String(profile.id || row.id || "");
  if (!ethers.isAddress(raw)) return null;
  const address = ethers.getAddress(raw);
  const name = String(profile.name || row.name || profile.fullName || row.fullName || "").trim();
  return {
    address,
    name: name || shortAddress(address),
    avatar: profileImageUrl(profile.profileImages),
  };
}

export function rankProfileMatches(query: string, rows: Array<IndexProfile | null | undefined>): ProfileMatch[] {
  const needle = query.trim().toLowerCase();
  const found = new Map<string, ProfileMatch>();
  for (const row of rows) {
    const match = profileMatch(row);
    if (!match) continue;
    const name = match.name.toLowerCase();
    const address = match.address.toLowerCase();
    if (needle && !ethers.isAddress(query) && !name.includes(needle) && !address.includes(needle)) continue;
    const key = address;
    const existing = found.get(key);
    if (!existing) {
      found.set(key, match);
      continue;
    }
    found.set(key, {
      address: match.address,
      name: match.name.length >= existing.name.length ? match.name : existing.name,
      avatar: match.avatar || existing.avatar,
    });
  }
  const rank = (name: string) => {
    const value = name.toLowerCase();
    if (value === needle) return 0;
    if (value.startsWith(needle)) return 1;
    return 2;
  };
  return [...found.values()]
    .sort((left, right) => rank(left.name) - rank(right.name) || left.name.localeCompare(right.name))
    .slice(0, 8);
}

async function askProfileIndex(query: string, variables: Record<string, unknown>) {
  const response = await fetch(PROFILE_INDEX_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  if (!response.ok) throw new Error(`Profile search did not answer (${response.status}).`);
  return (await response.json()) as { data?: Record<string, unknown>; errors?: unknown[] };
}

export async function searchProfiles(term: string): Promise<ProfileMatch[]> {
  const search = term.trim();
  if (search.length < 2) return [];
  const limit = 30;
  const queries: Array<{ query: string; variables: Record<string, unknown>; rows: (data: Record<string, unknown> | undefined) => IndexProfile[] }> = [
    {
      query: `query ($search: String!, $limit: Int!) {
        search_profiles(args: { search: $search }, limit: $limit) { id name fullName profileImages { src url error } }
      }`,
      variables: { search, limit },
      rows: (data) => (data?.search_profiles as IndexProfile[]) ?? [],
    },
    {
      query: `query ($search: String!, $limit: Int!) {
        search_profiles_v2(args: { search_query: $search, limit_count: $limit }) {
          id name fullName
          profile { id name fullName profileImages { src url error } }
        }
      }`,
      variables: { search, limit },
      rows: (data) => (data?.search_profiles_v2 as IndexProfile[]) ?? [],
    },
    {
      query: `query ($query: String!, $limit: Int!) {
        Profile(where: { _or: [{ name: { _ilike: $query } }, { fullName: { _ilike: $query } }] }, limit: $limit) {
          id name fullName profileImages { src url error }
        }
      }`,
      variables: { query: `%${search}%`, limit },
      rows: (data) => (data?.Profile as IndexProfile[]) ?? [],
    },
  ];
  const settled = await Promise.allSettled(queries.map((item) => askProfileIndex(item.query, item.variables)));
  const rows: IndexProfile[] = [];
  let answered = false;
  settled.forEach((result, index) => {
    if (result.status !== "fulfilled") return;
    answered = true;
    rows.push(...queries[index].rows(result.value.data));
  });
  if (!answered) throw new Error("Profile search did not answer.");
  return rankProfileMatches(search, rows);
}

export function passwordKeyRecordKey(chip: string): string {
  return ethers.keccak256(
    ethers.solidityPacked(
      ["string", "address"],
      ["NearfieldCircuitPasswordKey", ethers.getAddress(chip)],
    ),
  );
}

export function encodeStoredAddress(address: string): string {
  return ethers.zeroPadValue(ethers.getAddress(address), 32);
}

export function storedAddress(raw: string): string {
  if (!raw || raw === "0x") return "";
  const bytes = ethers.getBytes(raw);
  if (bytes.length < 20) return "";
  const address = ethers.getAddress(ethers.hexlify(bytes.slice(-20)));
  return address === ZERO_ADDRESS ? "" : address;
}

export function choosePasswordController(
  chip: string,
  controllers: { address: string; bits: bigint }[],
): string {
  const limited = controllers.filter(
    (item) =>
      !sameAddress(item.address, chip) &&
      item.bits !== BigInt(0) &&
      (item.bits & ~PASSWORD_KEY_MASK) === BigInt(0),
  );
  const sending = limited.filter((item) => (item.bits & PASSWORD_KEY_TRANSFER) === PASSWORD_KEY_TRANSFER);
  if (sending.length === 1) return sending[0].address;
  if (limited.length === 1) return limited[0].address;
  return "";
}

export async function recordedPasswordKey(
  provider: ethers.Provider,
  profileAddress: string,
  chip: string,
): Promise<string> {
  const profile = new ethers.Contract(profileAddress, PROFILE_ABI, provider);
  return storedAddress((await profile.getData(passwordKeyRecordKey(chip))) as string);
}

export async function findPasswordController(
  provider: ethers.Provider,
  state: CoinState,
): Promise<string> {
  const recorded = await recordedPasswordKey(provider, state.profile, state.chip);
  if (recorded) return recorded;
  const checked = await Promise.all(
    state.controllers
      .filter((controller) => !sameAddress(controller, state.chip))
      .map(async (controller) => ({
        address: controller,
        bits: await readPermissionBits(provider, state.profile, controller),
      })),
  );
  return choosePasswordController(state.chip, checked);
}

export type OwnedChip = {
  tokenId: string;
  chip: string;
};

export type CoinState = {
  profile: string;
  keyManager: string;
  tokenId: string;
  tokenOwner: string;
  chip: string;
  controllers: string[];
  chipIsController: boolean;
};

export async function findOwnedChips(
  provider: ethers.Provider,
  profileAddress: string,
): Promise<OwnedChip[]> {
  const token = new ethers.Contract(TOKEN, TOKEN_ABI, provider);
  const ids = (await token.tokenIdsOf(ethers.getAddress(profileAddress))) as string[];
  const chips = await Promise.all(
    ids.map(async (tokenId) => {
      const chip = (await token.tokenIdToChipId(tokenId)) as string;
      return { tokenId, chip: ethers.getAddress(chip) };
    }),
  );
  return chips.filter((item) => item.chip.toLowerCase() !== ZERO_ADDRESS);
}

export async function readCoinState(
  provider: ethers.Provider,
  profileAddress: string,
  tokenId: string,
): Promise<CoinState> {
  const profileAddressChecked = ethers.getAddress(profileAddress);
  const profile = new ethers.Contract(profileAddressChecked, PROFILE_ABI, provider);
  const token = new ethers.Contract(TOKEN, TOKEN_ABI, provider);
  const [tokenOwner, chip, keyManager, lengthRaw] = await Promise.all([
    token.tokenOwnerOf(tokenId) as Promise<string>,
    token.tokenIdToChipId(tokenId) as Promise<string>,
    profile.owner() as Promise<string>,
    profile.getData(CONTROLLER_ARRAY_KEY) as Promise<string>,
  ]);
  const length = Number(BigInt(lengthRaw));
  const controllers: string[] = [];
  for (let index = 0; index < length; index += 1) {
    const raw = (await profile.getData(controllerSlotKey(index))) as string;
    controllers.push(ethers.getAddress(raw));
  }
  const chipAddress = ethers.getAddress(chip);
  if (chipAddress.toLowerCase() === ZERO_ADDRESS) {
    throw new Error("This token does not have a chip.");
  }
  return {
    profile: profileAddressChecked,
    keyManager: ethers.getAddress(keyManager),
    tokenId,
    tokenOwner: ethers.getAddress(tokenOwner),
    chip: chipAddress,
    controllers,
    chipIsController: controllers.some(
      (controller) => controller.toLowerCase() === chipAddress.toLowerCase(),
    ),
  };
}

export function profileContract(
  profileAddress: string,
  signerOrProvider: ethers.Signer | ethers.Provider,
) {
  return new ethers.Contract(profileAddress, PROFILE_ABI, signerOrProvider);
}

export function keyManagerContract(
  keyManager: string,
  signerOrProvider: ethers.Signer | ethers.Provider,
) {
  return new ethers.Contract(keyManager, KEY_MANAGER_ABI, signerOrProvider);
}

export function shortAddress(address: string): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

export function sameAddress(left: string, right: string): boolean {
  return left.toLowerCase() === right.toLowerCase();
}
