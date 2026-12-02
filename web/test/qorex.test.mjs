import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import ts from "typescript";

const directory = new URL("../.review/tests/", import.meta.url);
await mkdir(directory, { recursive: true });
const source = await readFile(new URL("../src/qorex.ts", import.meta.url), "utf8");
const result = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } });
await writeFile(new URL("qorex.js", directory), result.outputText);

const { QOREX_MISSING_MESSAGE, detectQorexProvider, isQorexMissing, rewindQorexWallet, setQorexMissing } = await import(new URL("qorex.js", directory));

function createMockWindow({ eip6963Provider, injectedEvm } = {}) {
  const listeners = new Map();
  let currentEip6963 = eip6963Provider;
  const win = {
    qorex: injectedEvm ? { evm: injectedEvm } : undefined,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(event) {
      if (event.type === "eip6963:requestProvider" && currentEip6963) {
        for (const fn of listeners.get("eip6963:announceProvider") ?? []) {
          fn({ detail: { info: { rdns: "network.qore.qorex" }, provider: currentEip6963 } });
        }
      }
      return true;
    },
    setEip6963Provider(provider) { currentEip6963 = provider; },
  };
  return win;
}

describe("QoreX connect-time detection (offline)", () => {
  it("detects a provider announced early via EIP-6963 or window.qorex.evm", () => {
    const eipProvider = { request: async () => [], on() {}, removeListener() {} };
    const earlyEip = createMockWindow({ eip6963Provider: eipProvider });
    assert.equal(detectQorexProvider(earlyEip), eipProvider);

    const evmProvider = { isQoreX: true, request: async () => [], on() {}, removeListener() {} };
    const earlyInjected = createMockWindow({ injectedEvm: evmProvider });
    assert.equal(detectQorexProvider(earlyInjected), evmProvider);
  });

  it("never blocks connect with installed=false and detects a provider announced late", () => {
    const wallet = rewindQorexWallet();
    assert.equal(wallet.installed, undefined);

    const lateWin = createMockWindow();
    assert.equal(detectQorexProvider(lateWin), undefined);

    const lateProvider = { request: async () => [], on() {}, removeListener() {} };
    lateWin.setEip6963Provider(lateProvider);
    assert.equal(detectQorexProvider(lateWin), lateProvider);

    const lateInjectedWin = createMockWindow();
    assert.equal(detectQorexProvider(lateInjectedWin), undefined);
    const evm = { isQoreX: true, request: async () => [], on() {}, removeListener() {} };
    lateInjectedWin.qorex = { evm };
    assert.equal(detectQorexProvider(lateInjectedWin), evm);
  });

  it("returns undefined and surfaces a clear retryable error when no provider is found on connect", async () => {
    const emptyWin = createMockWindow();
    assert.equal(detectQorexProvider(emptyWin), undefined);

    setQorexMissing(false);
    const wallet = rewindQorexWallet();
    const create = wallet.createConnector({
      rkDetails: { id: "qorex", name: "QoreX", iconUrl: "", iconBackground: "#fff", groupName: "Recommended", groupIndex: 0, index: 0, isRainbowKitConnector: true },
    });
    const connector = create({ emitter: { emit() {}, uid: "test" }, chains: [], storage: undefined });
    await assert.rejects(connector.connect(), (error) => error.message === QOREX_MISSING_MESSAGE);
    assert.equal(isQorexMissing(), true);
    setQorexMissing(false);
  });
});
