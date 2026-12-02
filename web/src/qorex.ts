import { getQorexEip1193Provider, qorexWallet } from "@qorechain/qorex-rainbowkit";
import { createConnector } from "wagmi";

type Provider = NonNullable<ReturnType<typeof getQorexEip1193Provider>>;
type QorexWindow = {
  qorex?: { evm?: Partial<Provider> & { isQoreX?: unknown } };
  addEventListener?: (type: string, listener: (event: unknown) => void) => void;
  removeEventListener?: (type: string, listener: (event: unknown) => void) => void;
  dispatchEvent?: (event: Event) => boolean;
};

const QOREX_RDNS = "network.qore.qorex";
export const QOREX_MISSING_MESSAGE = "QoreX not detected. Unlock QoreX, then retry.";

let qorexMissing = false;
const missingListeners = new Set<() => void>();
export function setQorexMissing(missing: boolean) {
  if (qorexMissing === missing) return;
  qorexMissing = missing;
  for (const listener of missingListeners) listener();
}
export function isQorexMissing() { return qorexMissing; }
export function subscribeQorexMissing(listener: () => void) {
  missingListeners.add(listener);
  return () => { missingListeners.delete(listener); };
}

export function detectQorexProvider(win: QorexWindow | undefined = typeof window !== "undefined" ? window as unknown as QorexWindow : undefined): Provider | undefined {
  if (!win) return undefined;
  let announced: Provider | undefined;
  if (typeof win.addEventListener === "function" && typeof win.removeEventListener === "function" && typeof win.dispatchEvent === "function") {
    const onAnnounce = (event: unknown) => {
      const detail = (event as { detail?: { info?: { rdns?: unknown }; provider?: Partial<Provider> } } | null)?.detail;
      if (detail?.info?.rdns === QOREX_RDNS && detail.provider && typeof detail.provider.request === "function") {
        announced ??= detail.provider as Provider;
      }
    };
    win.addEventListener("eip6963:announceProvider", onAnnounce);
    try {
      const req = typeof Event === "function" ? new Event("eip6963:requestProvider") : ({ type: "eip6963:requestProvider" } as Event);
      win.dispatchEvent(req);
    } finally {
      win.removeEventListener("eip6963:announceProvider", onAnnounce);
    }
  }
  if (announced) return announced;
  const evm = win.qorex?.evm;
  return evm && evm.isQoreX === true && typeof evm.request === "function" ? evm as Provider : undefined;
}

async function requestWithTimeout(provider: Provider, args: Parameters<Provider["request"]>[0], ms: number) {
  const started = performance.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      provider.request(args),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(
          "QoreX did not respond. Open and unlock the extension, check for a pending connection prompt, then retry.",
        )), ms);
      }),
    ]);
    if (args.method === "eth_requestAccounts" && (!Array.isArray(result) || result.length === 0)) {
      throw new Error("QoreX returned no accounts. Unlock it and approve the connection.");
    }
    return result;
  } catch (error) {
    // RainbowKit switches to the selected wallet panel on a short timer.
    // An immediate rejection can otherwise be cleared by that transition.
    const remaining = 200 - (performance.now() - started);
    if (remaining > 0) await new Promise<void>((resolve) => setTimeout(resolve, remaining));
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function reconnectableProvider(provider: Provider): Provider {
  return {
    isQoreX: true,
    on: provider.on.bind(provider),
    removeListener: provider.removeListener.bind(provider),
    async request(args) {
      // The documented QoreX bridge supports account requests directly.
      // Let wagmi skip its optional permissions probe and open that prompt.
      if (args.method === "wallet_requestPermissions") {
        throw Object.assign(new Error("QoreX does not support wallet_requestPermissions."), { code: 4200 });
      }
      if (args.method === "eth_requestAccounts") {
        return requestWithTimeout(provider, args, 30_000);
      }
      if (args.method === "eth_accounts" || args.method === "eth_chainId") {
        return requestWithTimeout(provider, args, 5_000);
      }
      return provider.request(args);
    },
  };
}

export function rewindQorexWallet(): ReturnType<typeof qorexWallet> {
  const wallet = qorexWallet({ pollAccountsOnFocus: true });
  return {
    ...wallet,
    // Keep ready=true so a late-injected extension is never blocked by a stale load-time check.
    installed: undefined,
    createConnector: (details) => {
      const createQorex = wallet.createConnector(details);
      return createConnector((config) => {
        const connector = createQorex(config);
        return {
          ...connector,
          async getProvider(parameters) {
            const provider = (await connector.getProvider(parameters) as Provider | undefined) ?? detectQorexProvider();
            return provider && reconnectableProvider(provider);
          },
          async connect(parameters) {
            const detected = detectQorexProvider() ?? (await connector.getProvider() as Provider | undefined);
            if (!detected) {
              setQorexMissing(true);
              throw new Error(QOREX_MISSING_MESSAGE);
            }
            setQorexMissing(false);
            return connector.connect(parameters);
          },
        };
      });
    },
  };
}
