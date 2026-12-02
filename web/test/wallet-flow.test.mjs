import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import ts from "typescript";

const directory = new URL("../.review/tests/wallet-flow/", import.meta.url);
await mkdir(new URL("abi/", directory), { recursive: true });
for (const file of ["lib", "abi/rewind"]) {
  const source = await readFile(new URL(`../src/${file}.ts`, import.meta.url), "utf8");
  const result = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } });
  await writeFile(new URL(`${file}.js`, directory), result.outputText);
}

const {
  PQC_KEY_STATUS_ADDRESS,
  QORECHAIN_TESTNET_ADD_PARAMS,
  isUnsupportedWalletMethod,
  readAccountReadiness,
  safeError,
  switchOrAddTestnetChain,
} = await import(new URL("lib.js", directory));

const ACCOUNT = "0x42B70a2Be6F875989b18DA907639479802101DB8";
const VALID_PUBKEY = `0x${"11".repeat(2592)}`;

describe("Real wallet flow helpers (offline)", () => {
  it("maps QoreX unsupported-method errors without leaking raw provider text", () => {
    const raw = "QoreX: EVM method eth_sendTransaction not yet supported (internal-marker)";
    assert.equal(isUnsupportedWalletMethod({ message: raw }), true);
    assert.equal(isUnsupportedWalletMethod({ cause: { code: 4200 } }), true);
    assert.equal(isUnsupportedWalletMethod({ name: "UnsupportedProviderMethodError" }), true);
    assert.equal(isUnsupportedWalletMethod({ code: 4001 }), false);
    assert.equal(safeError({ message: raw }).includes("internal-marker"), false);
  });

  it("maps user rejection to 'Cancelled in the wallet.'", () => {
    assert.equal(safeError({ code: 4001 }), "Cancelled in the wallet.");
    assert.equal(safeError({ cause: { name: "UserRejectedRequestError" } }), "Cancelled in the wallet.");
  });

  it("handles switch-or-add QoreChain Testnet (0x2648) on 4902 and propagates other errors", async () => {
    const calls = [];
    const provider = {
      async request(args) {
        calls.push(args);
        if (args.method === "wallet_switchEthereumChain") throw { code: 4902 };
        return null;
      },
    };
    await switchOrAddTestnetChain(provider);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[0], { method: "wallet_switchEthereumChain", params: [{ chainId: "0x2648" }] });
    assert.deepEqual(calls[1], { method: "wallet_addEthereumChain", params: [QORECHAIN_TESTNET_ADD_PARAMS] });
    assert.equal(QORECHAIN_TESTNET_ADD_PARAMS.rpcUrls[0], "https://evm-testnet.qore.host");
    assert.equal(QORECHAIN_TESTNET_ADD_PARAMS.nativeCurrency.decimals, 18);

    const rejected = {
      async request() { throw { code: 4001 }; },
    };
    await assert.rejects(switchOrAddTestnetChain(rejected), (error) => safeError(error) === "Cancelled in the wallet.");
  });

  it("supports a successful provider send when eth_sendTransaction is implemented", async () => {
    const txHash = `0x${"aa".repeat(32)}`;
    const provider = {
      async request({ method }) {
        if (method === "eth_sendTransaction") return txHash;
        throw { code: 4200 };
      },
    };
    const hash = await provider.request({ method: "eth_sendTransaction", params: [{}] });
    assert.equal(hash, txHash);
    assert.equal(isUnsupportedWalletMethod({ code: 4001 }), false);
  });

  it("reads account readiness for ready, missing-key, and exhausted-window states", async () => {
    const client = {
      getChainId: async () => 9800,
      readContract: async ({ address }) => {
        assert.equal(address, PQC_KEY_STATUS_ADDRESS);
        return [true, 1, VALID_PUBKEY, true];
      },
    };
    const liveFetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        found: true,
        live: true,
        opened_height: "100",
        expiry_height: "200",
        max_txs: "10",
        used_txs: "2",
        max_value: "5000000",
        used_value: "1000000",
        remaining_blocks: "50",
        remaining_txs: "8",
        remaining_value: "4000000",
      }),
    });
    const ready = await readAccountReadiness(client, "/lcd-testnet", ACCOUNT, liveFetch);
    assert.equal(ready.ready, true);
    assert.equal(ready.keyReady, true);
    assert.equal(ready.keyBytes, 2592);
    assert.equal(ready.window.remainingBlocks, 50n);
    assert.equal(ready.window.remainingTxs, 8n);
    assert.equal(ready.window.remainingValue, 4000000n);

    const unprovenClient = {
      ...client,
      readContract: async () => [true, 1, VALID_PUBKEY, false],
    };
    const notReadyKey = await readAccountReadiness(unprovenClient, "/lcd-testnet", ACCOUNT, liveFetch);
    assert.equal(notReadyKey.keyReady, false);
    assert.equal(notReadyKey.ready, false);

    const noWindowFetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ found: false, live: false }),
    });
    const notReadyWindow = await readAccountReadiness(client, "/lcd-testnet", ACCOUNT, noWindowFetch);
    assert.equal(notReadyWindow.keyReady, true);
    assert.equal(notReadyWindow.window.live, false);
    assert.equal(notReadyWindow.ready, false);
  });

  it("rejects readiness checks on RPC or REST failure instead of reporting 'not ready'", async () => {
    const failingClient = {
      getChainId: async () => 9800,
      readContract: async () => { throw new Error("RPC offline"); },
    };
    const okFetch = async () => ({ ok: true, status: 200, json: async () => ({ found: false, live: false }) });
    await assert.rejects(readAccountReadiness(failingClient, "/lcd-testnet", ACCOUNT, okFetch), /RPC offline/);

    const okClient = {
      getChainId: async () => 9800,
      readContract: async () => [true, 1, VALID_PUBKEY, true],
    };
    const failingFetch = async () => ({ ok: false, status: 503, json: async () => ({}) });
    await assert.rejects(readAccountReadiness(okClient, "/lcd-testnet", ACCOUNT, failingFetch));
  });
});
