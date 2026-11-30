# Independent AI code review, 30 November 2026

Contract changes were deliberately deferred because any contract edit requires a redeploy that would invalidate the on-chain testnet evidence and the audited v1 source. In particular, the deployed contract (`Rewind.sol`) currently accepts a zero `termsHash` in `createAgreement`.

| Finding | Kind | Status | Reason |
| --- | --- | --- | --- |
| `Countdown` in `web/src/Payment.tsx` used browser `Date.now()` instead of chain time | Bug | fixed in web | Updated `Countdown` to use `head.data?.timestamp` and tick per second from chain time. |
| `SignaturePanel` checked `validUntil` only against 15s-cached `useHead()` before sending | Bug | fixed in web | `settle()` now reads the latest block timestamp via `assertFreshExpiry` and refuses to send if `validUntil` has passed. |
| `useAgreement`, `useTimeline`, and `enumerateAgreements` did not assert RPC chain ID `9800` | Bug | fixed in web | Added shared `assertTestnetRpc` cached per client in `WeakMap` across all read paths, surfacing a clear error state on wrong chain. |
| Authorisation lifetime cap | Contract hardening | deferred to v2 | Requires redeploying `Rewind.sol`, which would invalidate v1 on-chain evidence and the audited source. |
| Post-fulfilment timeout | Contract hardening | deferred to v2 | Requires redeploying `Rewind.sol`, which would invalidate v1 on-chain evidence and the audited source. |
| Pull-payment | Contract hardening | deferred to v2 | Requires redeploying `Rewind.sol`, which would invalidate v1 on-chain evidence and the audited source. |
| PQ-signed `markFulfilled` | Contract hardening | deferred to v2 | Requires redeploying `Rewind.sol`, which would invalidate v1 on-chain evidence and the audited source. |
| Reject zero `termsHash` | Contract hardening | deferred to v2 | Verified `createAgreement` accepts `bytes32(0)`; changing it requires a redeploy that would invalidate v1 evidence and audited source. |

*Note: Only the three web issues above were supplied for verification in this session; all three were reproduced and fixed in `web/`.*
