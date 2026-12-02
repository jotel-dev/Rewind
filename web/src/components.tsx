import { useState, type ReactNode } from "react";
import { ConnectButton } from "@rainbow-me/rainbowkit";
import { useAccount, useSendTransaction } from "wagmi";
import { type Hex, type TransactionReceipt } from "viem";
import { CONTRACT, publicClient, transactionUrl } from "./config.js";
import { useReadiness } from "./chain.js";
import { InputError, assertTestnetRpc, isUnsupportedWalletMethod, safeError, states, switchOrAddTestnetChain } from "./lib.js";

export function Icon({ name = "arrow", size = 18 }: { name?: string; size?: number }) {
  const shapes: Record<string, ReactNode> = {
    menu: <path d="M4 6h16M4 12h16M4 18h16" />, close: <path d="m6 6 12 12M18 6 6 18" />,
    arrow: <path d="M5 12h14m-5-5 5 5-5 5" />, lock: <><rect x="5" y="10" width="14" height="11" rx="1" /><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 4v3" /></>,
    sun: <><circle cx="12" cy="12" r="4" /><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5" /></>,
    moon: <path d="M20 14a8 8 0 0 1-10-10 8 8 0 1 0 10 10Z" />,
    code: <path d="m8 5-7 7 7 7m8-14 7 7-7 7m-3-16-2 18" />, plus: <path d="M12 5v14M5 12h14" />,
    shield: <><path d="m12 2 8 4v6c0 5-8 10-8 10S4 17 4 12V6Z" /><path d="m8 12 3 3 5-6" /></>,
    wallet: <><rect x="3" y="5" width="18" height="15" rx="1" /><path d="M3 9h18m-5 4h5m-4 3h1" /></>,
    check: <path d="m5 12 4 4L19 6" />, external: <><path d="M14 3h7v7m0-7L10 14" /><path d="M10 3H3v18h18v-7" /></>,
    clock: <><circle cx="12" cy="12" r="9" /><path d="M12 6v6l4 2" /></>,
  };
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{shapes[name] ?? shapes.arrow}</svg>;
}
export function Badge({ state }: { state: number }) { return <span className={`badge state-${state}`}>{states[state] ?? "Unknown"}</span>; }
export function Notice({ children, error = false }: { children: ReactNode; error?: boolean }) { return <div className="notice" role={error ? "alert" : "status"}><Icon name="shield" /><div>{children}</div></div>; }
export function Empty({ title, children }: { title: string; children: ReactNode }) { return <div className="empty"><span className="empty-icon"><Icon name="wallet" size={26} /></span><h3>{title}</h3><div className="empty-copy">{children}</div></div>; }
export function ChainText({ children }: { children: ReactNode }) { return <code className="chain-text">{children}</code>; }

export function useTransaction() {
  const { address, chainId, connector } = useAccount();
  const send = useSendTransaction();
  const [stage, setStage] = useState<"idle" | "wallet" | "pending" | "confirmed" | "failed" | "unsupported">("idle");
  const [hash, setHash] = useState<Hex>();
  const [error, setError] = useState("");
  const [receipt, setReceipt] = useState<TransactionReceipt>();
  async function submit(data: Hex, value = 0n) {
    setError(""); setHash(undefined); setReceipt(undefined); setStage("wallet");
    try {
      if (!address || chainId !== 9800) throw new InputError("Switch to QoreChain testnet (9800) before sending.");
      await assertTestnetRpc(publicClient);
      await publicClient.call({ account: address, to: CONTRACT, data, value });
      const tx = await send.sendTransactionAsync({ account: address, chainId: 9800, to: CONTRACT, data, value });
      setHash(tx); setStage("pending");
      const mined = await publicClient.waitForTransactionReceipt({ hash: tx, timeout: 120_000 });
      setReceipt(mined);
      if (mined.status !== "success") throw new InputError("The transaction reverted on-chain. Gas and window allowances may have been consumed.");
      setStage("confirmed");
      return mined;
    } catch (failure) {
      if (isUnsupportedWalletMethod(failure)) {
        setStage("unsupported");
        setError("");
        return undefined;
      }
      setStage("failed");
      setError(safeError(failure));
    }
  }
  const busy = stage === "wallet" || stage === "pending";
  const qorex = connector?.id.toLowerCase().includes("qorex") || connector?.name.toLowerCase().includes("qorex");
  return { submit, stage, hash, error, receipt, busy, qorex };
}
export function SwitchTestnetButton({ className = "inline-button" }: { className?: string }) {
  const { connector } = useAccount();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function handleSwitch() {
    setError("");
    setBusy(true);
    try {
      const provider = (await connector?.getProvider?.()) as { request?: (args: { method: string; params?: unknown[] }) => Promise<unknown> } | undefined;
      if (!provider?.request) throw new InputError("Select QoreChain testnet (9800) in your wallet.");
      await switchOrAddTestnetChain({ request: provider.request.bind(provider) });
    } catch (failure) {
      setError(safeError(failure));
    } finally {
      setBusy(false);
    }
  }
  return <>
    <button type="button" className={className} onClick={() => void handleSwitch()} disabled={busy}>
      {busy ? "Switching…" : "Add or switch to QoreChain Testnet"}
    </button>
    {error && <span role="alert"> {error}</span>}
  </>;
}
export function ReadinessPanel() {
  const { address } = useAccount();
  const readiness = useReadiness(address);
  if (!address) return null;
  if (readiness.isPending) {
    return <Notice>Checking post-quantum key and EVM window for <code>{address}</code>…</Notice>;
  }
  if (readiness.error) {
    return <Notice error>Could not check account readiness. {safeError(readiness.error)} <button type="button" className="inline-button" onClick={() => void readiness.refetch()}>Check again</button></Notice>;
  }
  const data = readiness.data;
  if (!data) return null;
  const budgetQor = (Number(data.window.remainingValue) / 1_000_000).toFixed(4);
  return <section className="notice readiness-panel" aria-label="Account readiness">
    <div>
      <p className="eyebrow">ACCOUNT READINESS · {data.ready ? "READY TO SEND" : "NOT READY"}</p>
      <p>
        Post-quantum key: <strong>{data.keyReady ? "registered and proven" : data.keyRegistered ? "unproven or unsupported format" : "not registered"}</strong>.
        {" "}EVM window: <strong>{data.window.live ? "live" : data.window.found ? "expired or exhausted" : "not open"}</strong>
        {data.window.found && <> · {data.window.remainingBlocks.toString()} blocks · {data.window.remainingTxs.toString()} txs · {budgetQor} QOR ({data.window.remainingValue.toString()} uqor) left</>}
        .
      </p>
      {!data.ready && <p>Register your post-quantum key and open an EVM window for this account in QoreX or with the CLI, then check again.</p>}
      <p><button type="button" className="inline-button" onClick={() => void readiness.refetch()} disabled={readiness.isFetching}>{readiness.isFetching ? "Checking…" : "Check again"}</button></p>
    </div>
  </section>;
}
export function TransactionStatus({ tx, cliCommand }: { tx: ReturnType<typeof useTransaction>; cliCommand?: string }) {
  const [copied, setCopied] = useState(false);
  if (tx.stage === "idle") return null;
  if (tx.stage === "unsupported") {
    return <Notice>
      <p><strong>This QoreX build can't send EVM transactions yet.</strong></p>
      <p>You can connect an injected EVM wallet, or run the matching CLI command from your terminal:</p>
      <p><ConnectButton.Custom>{({ openConnectModal }) => <button type="button" className="inline-button" onClick={openConnectModal}>Connect injected EVM wallet</button>}</ConnectButton.Custom></p>
      {cliCommand && <>
        <pre className="command">{cliCommand}</pre>
        <p><button type="button" className="inline-button" onClick={() => { void navigator.clipboard?.writeText(cliCommand).then(() => setCopied(true)); }}>{copied ? "Copied command" : "Copy command"}</button></p>
      </>}
    </Notice>;
  }
  return <div className="transaction-status" aria-live="polite">
    <p className="mono">{({ idle: "", wallet: "AWAITING WALLET APPROVAL", pending: "PENDING ON TESTNET", confirmed: "CONFIRMED ON TESTNET", failed: "TRANSACTION FAILED OR UNCONFIRMED" })[tx.stage]}</p>
    {tx.hash && <a href={transactionUrl(tx.hash)} target="_blank" rel="noreferrer" className="hash-link">View transaction <Icon name="external" size={13} /><ChainText>{tx.hash}</ChainText></a>}
    {tx.receipt && <p>Gas used: <code>{tx.receipt.gasUsed.toString()}</code></p>}
    {tx.error && <p role="alert">{tx.error}</p>}
  </div>;
}
