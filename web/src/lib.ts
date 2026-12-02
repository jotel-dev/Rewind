import { decodeErrorResult, formatEther, getAddress, isHex, size, type Address, type Hex } from "viem";
import { classifyEvmWindowRejection } from "@qorechain/evm";
import { evmWindowStatus, type EvmWindow, type WindowFetchLike } from "@qorechain/evm/window";
import { rewindAbi } from "./abi/rewind.js";

export const states = ["None", "Funded", "Fulfilled", "Released", "Refunded"] as const;
export type SettlementAction = "release" | "refund";
export type Agreement = { buyer: Address; seller: Address; amount: bigint; termsHash: Hex; fulfilBy: bigint; state: number };
export class InputError extends Error {}
export const short = (value: string, count = 6) => `${value.slice(0, count + 2)}…${value.slice(-count)}`;
export const qor = (amount: bigint) => formatEther(amount);
export const utc = (timestamp: bigint) => new Date(Number(timestamp) * 1000).toLocaleString("en-GB", { timeZone: "UTC", dateStyle: "medium", timeStyle: "short" }) + " UTC";
export const sameAddress = (a: string | undefined, b: string) => a?.toLowerCase() === b.toLowerCase();
export function paymentId(value: string): bigint | undefined {
  if (!/^[0-9]{1,78}$/.test(value)) return;
  const id = BigInt(value);
  return id > 0n && id < 1n << 256n ? id : undefined;
}

/** Never display provider messages: they may contain calldata or wallet request details. */
export function safeError(error: unknown): string {
  if (error instanceof InputError) return error.message;
  const window = classifyEvmWindowRejection(error);
  if (window) return ({ "no-window": "Open an EVM authorisation window for this account before sending.", "no-pqc-key": "Register this account's ML-DSA-87 key before sending.", exhausted: "The EVM window does not admit this transaction. Check its target, block, transaction and fee allowances.", invalid: "The chain refused the EVM window. Check its configuration." })[window];
  const queue = [error]; const visited = new Set<unknown>();
  for (let n = 0; queue.length && n < 30; n++) {
    const node = queue.shift();
    if (!node || typeof node !== "object" || visited.has(node)) continue;
    visited.add(node);
    const item = node as Record<string, unknown>;
    if (typeof item.errorName === "string" && rewindAbi.some((entry) => entry.type === "error" && entry.name === item.errorName)) return `The contract returned ${item.errorName}.`;
    if (item.code === 4001 || item.name === "UserRejectedRequestError") return "Cancelled in the wallet.";
    if (item.code === 4902) return "Select QoreChain testnet (9800) in your wallet, then reconnect.";
    for (const data of [item.data, item.raw]) {
      if (typeof data === "string" && isHex(data)) {
        try { return `The contract returned ${decodeErrorResult({ abi: rewindAbi, data }).errorName}.`; } catch { /* Only ABI-recognized errors are shown. */ }
      }
    }
    queue.push(item.cause, item.error, item.data);
  }
  return "The request could not be completed. Check the testnet connection and wallet support, then retry. If a transaction was sent, check its hash before retrying.";
}

export interface ImportedSignature { signature: Hex; validUntil?: bigint; digest?: Hex; id?: bigint; action?: SettlementAction }
/** Accept only the public signature format. Never retain arbitrary pasted text. */
export function parseSignature(text: string, id: bigint, action: SettlementAction): ImportedSignature {
  if (text.length > 14000) throw new InputError("Paste only the exported signature JSON or the complete 0x signature.");
  const input = text.trim();
  let signature: unknown = input;
  let metadata: Omit<ImportedSignature, "signature"> = {};
  if (input.startsWith("{")) {
    let value: Record<string, unknown>;
    try { value = JSON.parse(input) as Record<string, unknown>; } catch { throw new InputError("The signature JSON is not valid."); }
    if (!value || Array.isArray(value) || Object.keys(value).sort().join(",") !== "action,digest,id,signature,validUntil") throw new InputError("Import only the five-field JSON from the sign command. Signing credentials are never accepted.");
    if (String(value.id) !== id.toString() || value.action !== action) throw new InputError("The signature file's agreement ID or action does not match this payment.");
    if (typeof value.validUntil !== "string" || !/^[0-9]{1,78}$/.test(value.validUntil) || BigInt(value.validUntil) <= 0n || BigInt(value.validUntil) >= 1n << 256n) throw new InputError("The signature file's expiry is invalid.");
    if (typeof value.digest !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(value.digest)) throw new InputError("The signature file must include its exact 32-byte digest.");
    signature = value.signature;
    metadata = { id, action, validUntil: BigInt(value.validUntil), digest: value.digest as Hex };
  }
  if (typeof signature !== "string" || !/^0x[0-9a-fA-F]{9254}$/.test(signature) || size(signature as Hex) !== 4627) throw new InputError("Expected a 4,627-byte 0x signature. Keys and phrases are never accepted.");
  return { ...metadata, signature: signature as Hex };
}

export const TESTNET_CHAIN_ID = 9800;
const verifiedClients = new WeakMap<object, Promise<void>>();

export function assertTestnetRpc(client: { getChainId: () => Promise<number> }): Promise<void> {
  const existing = verifiedClients.get(client);
  if (existing) return existing;
  const check = (async () => {
    const chainId = await client.getChainId();
    if (chainId !== TESTNET_CHAIN_ID) {
      throw new InputError(`The configured RPC is on chain ${chainId}, not QoreChain testnet (${TESTNET_CHAIN_ID}).`);
    }
  })().catch((error) => {
    verifiedClients.delete(client);
    throw error;
  });
  verifiedClients.set(client, check);
  return check;
}

export async function assertFreshExpiry(
  client: { getChainId: () => Promise<number>; getBlock: () => Promise<{ timestamp: bigint }> },
  validUntil: bigint,
): Promise<void> {
  await assertTestnetRpc(client);
  const block = await client.getBlock();
  if (validUntil < block.timestamp) {
    throw new InputError("This signature's validUntil expiry has passed on-chain. Generate a new signature before sending.");
  }
}

export function formatCountdown(deadline: bigint, now: bigint): string {
  const seconds = Number(deadline - now);
  if (seconds <= 0) return "Deadline passed";
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return `${days ? `${days}d ` : ""}${hours}h ${minutes}m ${seconds % 60}s remaining`;
}

export function resolveRpcUrl(
  value: string | undefined,
  origin = typeof window !== "undefined" ? window.location.origin : undefined,
): string {
  const raw = value?.trim() || "https://evm-testnet.qore.host";
  if (/^https?:\/\//i.test(raw)) {
    new URL(raw);
    return raw;
  }
  if (!raw.startsWith("/")) {
    throw new Error("VITE_RPC_URL must be an http(s) URL or a root-relative path starting with /.");
  }
  return origin ? new URL(raw, origin).toString() : raw;
}

export const QORECHAIN_TESTNET_ADD_PARAMS = {
  chainId: "0x2648",
  chainName: "QoreChain Testnet",
  nativeCurrency: { name: "QOR", symbol: "QOR", decimals: 18 },
  rpcUrls: ["https://evm-testnet.qore.host"],
  blockExplorerUrls: ["https://dashboard.qorechain.io/explorer"],
} as const;

function hasErrorCode(error: unknown, code: number): boolean {
  const queue = [error];
  const visited = new Set<unknown>();
  for (let n = 0; queue.length && n < 30; n++) {
    const node = queue.shift();
    if (!node || typeof node !== "object" || visited.has(node)) continue;
    visited.add(node);
    const item = node as Record<string, unknown>;
    if (item.code === code) return true;
    queue.push(item.cause, item.error, item.data);
  }
  return false;
}

export function isUnsupportedWalletMethod(error: unknown): boolean {
  const queue = [error];
  const visited = new Set<unknown>();
  for (let n = 0; queue.length && n < 30; n++) {
    const node = queue.shift();
    if (!node || typeof node !== "object" || visited.has(node)) continue;
    visited.add(node);
    const item = node as Record<string, unknown>;
    if (item.code === 4200 || item.name === "UnsupportedProviderMethodError" || item.name === "MethodNotSupportedRpcError") return true;
    if (typeof item.message === "string" && (
      /^QoreX: EVM method \S+ not yet supported/.test(item.message) ||
      /eth_sendTransaction.*not (?:yet )?supported|unsupported method/i.test(item.message)
    )) return true;
    queue.push(item.cause, item.error, item.data);
  }
  return false;
}

export async function switchOrAddTestnetChain(provider: {
  request: (args: { method: string; params?: unknown[] }) => Promise<unknown>;
}): Promise<void> {
  try {
    await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0x2648" }] });
  } catch (error) {
    if (hasErrorCode(error, 4902)) {
      await provider.request({ method: "wallet_addEthereumChain", params: [QORECHAIN_TESTNET_ADD_PARAMS] });
      return;
    }
    throw error;
  }
}

export const PQC_KEY_STATUS_ADDRESS = "0x0000000000000000000000000000000000000A02" as const;
export const pqcKeyStatusAbi = [{
  type: "function",
  name: "pqcKeyStatus",
  stateMutability: "view",
  inputs: [{ name: "account", type: "address" }],
  outputs: [
    { name: "registered", type: "bool" },
    { name: "algorithmId", type: "uint8" },
    { name: "pubkey", type: "bytes" },
    { name: "possessionProven", type: "bool" },
  ],
}] as const;

export type AccountReadiness = {
  keyRegistered: boolean;
  algorithmId: number;
  keyBytes: number;
  possessionProven: boolean;
  keyReady: boolean;
  window: EvmWindow;
  ready: boolean;
};

export async function readAccountReadiness(
  client: {
    getChainId: () => Promise<number>;
    readContract: (request: {
      address: Address;
      abi: typeof pqcKeyStatusAbi;
      functionName: "pqcKeyStatus";
      args: readonly [Address];
    }) => Promise<readonly [boolean, number, Hex, boolean]>;
  },
  restBase: string,
  account: Address,
  fetchFn?: WindowFetchLike,
): Promise<AccountReadiness> {
  await assertTestnetRpc(client);
  const [[registered, algorithmId, pubkey, possessionProven], window] = await Promise.all([
    client.readContract({
      address: PQC_KEY_STATUS_ADDRESS,
      abi: pqcKeyStatusAbi,
      functionName: "pqcKeyStatus",
      args: [account],
    }),
    evmWindowStatus({ rest: restBase, address: account, ...(fetchFn ? { fetch: fetchFn } : {}) }),
  ]);
  const keyBytes = size(pubkey);
  const keyReady = Boolean(registered) && Boolean(possessionProven) && Number(algorithmId) === 1 && keyBytes === 2592;
  return {
    keyRegistered: Boolean(registered),
    algorithmId: Number(algorithmId),
    keyBytes,
    possessionProven: Boolean(possessionProven),
    keyReady,
    window,
    ready: keyReady && window.live,
  };
}

export function validatedParty(value: string): Address {
  try { return getAddress(value); } catch { throw new InputError("Enter a valid seller 0x address."); }
}
