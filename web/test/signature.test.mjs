import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import ts from "typescript";
// Compile the pure browser helpers with the existing compiler; no network or env files.
await mkdir(new URL("../.review/tests/abi/", import.meta.url), { recursive: true });
for (const file of ["lib", "abi/rewind"]) {
  const source = await readFile(new URL(`../src/${file}.ts`, import.meta.url), "utf8");
  const result = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } });
  await writeFile(new URL(`../.review/tests/${file}.js`, import.meta.url), result.outputText);
}
const { assertFreshExpiry, assertTestnetRpc, formatCountdown, parseSignature, paymentId, resolveRpcUrl, safeError } = await import("../.review/tests/lib.js");
const signature = `0x${"ab".repeat(4627)}`;
const digest = `0x${"cd".repeat(32)}`;
const exported = { id: "2", action: "refund", validUntil: "1800000000", digest, signature };
describe("Public signature import", () => {
  it("imports exactly the CLI format and its own expiry", () => {
    const result = parseSignature(JSON.stringify(exported), 2n, "refund");
    assert.deepEqual(result, { id: 2n, action: "refund", validUntil: 1800000000n, digest, signature });
  });
  it("rejects mismatched agreement or action before accepting any signature", () => {
    assert.throws(() => parseSignature(JSON.stringify(exported), 1n, "refund"), /does not match/);
    assert.throws(() => parseSignature(JSON.stringify(exported), 2n, "release"), /does not match/);
  });
  it("checks length and format for raw signatures without inventing metadata", () => {
    assert.deepEqual(parseSignature(signature, 2n, "refund"), { signature });
    for (const value of ["0x", signature.slice(0, -2), signature + "ab", "0x" + "zz".repeat(4627)]) assert.throws(() => parseSignature(value, 2n, "refund"));
  });
  it("refuses extra fields, missing metadata, malformed expiries and oversized input", () => {
    for (const payload of [{ ...exported, extra: "unexpected" }, { ...exported, digest: "0x01" },
      { ...exported, validUntil: "-1" }, { ...exported, validUntil: (1n << 256n).toString() },
      { signature }, { ...exported, signature: "0x01" }]) assert.throws(() => parseSignature(JSON.stringify(payload), 2n, "refund"));
    assert.throws(() => parseSignature("x".repeat(14001), 2n, "refund"));
  });
  it("never echoes arbitrary pasted or provider text in errors", () => {
    const taint = "PRIVATE_TEST_MARKER_NOT_A_REAL_CREDENTIAL";
    assert.throws(() => parseSignature(taint, 2n, "refund"), (error) => !error.message.includes(taint));
    assert.equal(safeError({ message: taint }).includes(taint), false);
    assert.match(safeError({ code: 4001 }), /cancelled/i);
    assert.match(safeError({ cause: { data: { errorName: "AgreementNotFound", args: [taint] } } }), /AgreementNotFound/);
    assert.equal(safeError({ data: { errorName: taint } }).includes(taint), false);
  });
  it("bounds payment IDs to positive uint256 values", () => {
    assert.equal(paymentId("2"), 2n);
    for (const value of ["0", "-1", "1.5", "bad", (1n << 256n).toString()]) assert.equal(paymentId(value), undefined);
  });
  it("formats countdowns from chain timestamps rather than wall-clock time", () => {
    assert.equal(formatCountdown(1000n, 1000n), "Deadline passed");
    assert.equal(formatCountdown(1000n, 1005n), "Deadline passed");
    assert.equal(formatCountdown(90061n, 0n), "1d 1h 1m 1s remaining");
    assert.equal(formatCountdown(3665n, 3600n), "0h 1m 5s remaining");
  });
  it("checks the latest block timestamp before sending and refuses expired signatures", async () => {
    let blockTime = 2000n;
    const client = { getChainId: async () => 9800, getBlock: async () => ({ timestamp: blockTime }) };
    await assertFreshExpiry(client, 2000n);
    blockTime = 2001n;
    await assert.rejects(assertFreshExpiry(client, 2000n), (error) => safeError(error).includes("validUntil expiry has passed"));
    const wrongChain = { getChainId: async () => 1, getBlock: async () => ({ timestamp: 1000n }) };
    await assert.rejects(assertFreshExpiry(wrongChain, 2000n), (error) => safeError(error).includes("9800"));
  });
  it("caches the chain ID 9800 check per client and clears failed checks for retry", async () => {
    let calls = 0;
    let chain = 1;
    const client = { getChainId: async () => { calls++; return chain; } };
    await assert.rejects(assertTestnetRpc(client), (error) => safeError(error).includes("9800"));
    assert.equal(calls, 1);
    chain = 9800;
    await assertTestnetRpc(client);
    await assertTestnetRpc(client);
    assert.equal(calls, 2);
  });
  it("resolves relative VITE_RPC_URL against origin while keeping absolute URLs working", () => {
    assert.equal(resolveRpcUrl("/rpc", "https://rewind.vercel.app"), "https://rewind.vercel.app/rpc");
    assert.equal(resolveRpcUrl("https://evm-testnet.qore.host", "https://rewind.vercel.app"), "https://evm-testnet.qore.host");
    assert.equal(resolveRpcUrl(undefined, "https://rewind.vercel.app"), "https://evm-testnet.qore.host");
    assert.throws(() => resolveRpcUrl("rpc", "https://rewind.vercel.app"), /root-relative/);
  });
});
