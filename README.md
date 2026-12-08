# ExitGuard

[Live app](https://exitguard.vercel.app) · [Hosted judge demo and deployment guide](DEPLOYMENT.md)

A universal perp management workspace on Solana. Bring GMTrade and Phoenix-backed accounts into one view, inspect loose take-profit/stop-loss orders, review protection gaps, and manage the next action.

ExitGuard is a standalone interface over existing protocols. The initial integrations cover **GMTrade**, **Phoenix Trade**, and **Solflare Perps**. Phoenix and Solflare share the Phoenix protocol, so their shared accounts, positions, and orders are counted once. The workspace cannot infer which interface originally opened a Phoenix position.

The original loose-order cleanup problem remains central. The workspace also surfaces missing or partial stop coverage, protection sizes that need review, frozen orders, and incomplete venue data. A finding is a reason to review an account, not proof that a protocol is faulty or a guarantee that a stop will execute.

## Integration capabilities

| Integration | Live data | Management from ExitGuard |
| --- | --- | --- |
| GMTrade | On-chain positions and orders on devnet or mainnet | Guided close, verified cleanup of reviewed leftover TP/SL orders, recovery, and receipts inside the shared workspace |
| Phoenix Trade | Mainnet account, position, open-order, and conditional-order data from Phoenix's public REST service | Public-network account review and official-venue handoffs; native close and exact TP/SL cancellation in the separate local test environment |
| Solflare Perps | Isolated Phoenix-backed accounts, without double counting | Public-network review and Solflare handoffs; the same isolated Phoenix accounts support native local test actions |

Public Phoenix data is an **indexer snapshot**, labeled separately from GMTrade's direct on-chain account reads. ExitGuard's public Phoenix/Solflare adapter supports Mainnet; it has no verified public-devnet integration. Public-network close, cancellation, and protection editing use venue handoffs. **Local test** separately executes real Phoenix instructions in a private LiteSVM exchange with fake collateral. It is neither Phoenix public devnet nor a transaction through Solflare's app. "Universal" describes the shared workspace and adapter model; it does not mean every Solana perp DEX is integrated.

## Run locally

Requirements: Node.js 22.12+ and npm.

```sh
npm ci
npm run dev
```

Open [the local app](http://127.0.0.1:5173). The web app runs on port 5173; its local API runs on port 4311.

The landing page is at `/`; **Open ExitGuard** opens the universal workspace at `/app`. GMTrade exit and cleanup reviews open inside that workspace and use the same wallet, network, and saved workflow. Older `/app/gmtrade` links redirect to `/app`, preserving their query parameters and recovery rules.

Switching Mainnet/Devnet keeps the selected address and connected wallet, then reads fresh data for that network. Portfolio totals cover all available apps; app filters narrow the positions, orders, and findings below. Phoenix/Solflare reads are currently Mainnet-only in ExitGuard, so their Devnet panels offer **Switch to Mainnet** using the same wallet. Missing venue data never asks an already-selected wallet to reconnect. Wallet, help, and review dialogs support outside-click dismissal while idle.

For real devnet data to film, open [the three-position watch-only view](http://127.0.0.1:5173/app?network=devnet&owner=9cHVzbDqAAVk7XHbp4KisNYrqY3CVUrAKh1sbHPF87HK) and follow [the recording guide](RECORDING.md). The isolated wallet fixture contains a $5 SOL long, a $5 BTC long, and a $5 ETH short, with six linked TP/SL orders and two deliberately retained unmatched SOL orders. **All three are GMTrade devnet positions**, not positions on three different venues. The fixture was created after acceptance testing and left active for recording. Inspection does not connect a signing wallet. Select a GMTrade position to review its exit, or review the loose orders for cleanup, without leaving the workspace.

Open `/app?mode=demo` for the repeatable **Demo** workspace without a wallet or RPC. Its cross-venue accounts, including Phoenix examples, are explicitly sample data. Select a GMTrade position and try a complete exit; its sample position and reviewed orders update in the combined portfolio. Use **Reset demo**, then enable **Simulate interrupted cleanup** in the review dialog to test recovery. **Exit receipts** shows the latest verified result. All demo balances, actions, and receipts are simulated.

For GMTrade network scans, copy `.env.example` to `.env`. Set `SOLANA_DEVNET_RPC_URL` for devnet and `SOLANA_RPC_URL` for mainnet. Each RPC must support filtered `getProgramAccounts`, account reads, simulation, and transaction submission. Public Solana endpoints are the defaults and may reject or rate limit scans. Phoenix mainnet reads use its separate public REST service. Restart the API after changing environment variables. Keep RPC credentials on the server.

Switch to **Live** and select **Devnet · test funds** or **Mainnet · real funds**. Inspect a wallet address, or connect Phantom, Solflare, or a compatible Wallet Standard wallet. Inspecting an address is read-only. A connected owner wallet must approve every transaction; ExitGuard never receives a private key. Devnet and mainnet portfolios are separate: funding the recording wallet with test SOL does not create mainnet positions.

Here, **Live** means reading the configured real account source rather than sample data. Each integration identifies its source, freshness, and availability. **Devnet** uses test tokens; it is a separate cluster from Solana Testnet.

### Native Phoenix local test

Open [Local test](http://127.0.0.1:5173/app?environment=local), or choose **Local test** in the workspace. Start the separate runtime first using [the Linux setup](local-phoenix/README.md). On the prepared Windows demo machine, reuse the existing VM cache with:

```powershell
powershell -ExecutionPolicy Bypass -File .\local-phoenix\start-windows.ps1
# If the prepared cache is elsewhere, add: -VmDirectory "C:\path\to\phoenix-vm"
```

The Windows launcher requires the prepared QEMU VM and cache; those large machine-specific files are excluded from the source bundle. It does not provision a fresh machine. The normal app/API must also be running with `npm run dev`; the API forwards local actions to port 4320 (`PHOENIX_LOCAL_URL` in `.env.example`).

The private exchange starts with six BTC/ETH/SOL positions across cross margin and isolated subaccounts, plus twelve native TP/SL directions. Review a close or an exact cancellation, inspect its simulation, then choose **Approve local transaction**. A dedicated no-value fixture signer signs inside the service; your browser wallet is not used. The service executes the Phoenix program with signature checks enabled, re-reads account state, and creates a receipt with signature, message hash, logs, and before/after state. **Reset local test** restores the exchange for another take. Receipt history belongs to the current VM run; reset clears it, and a service restart seeds a new exchange. Download receipts before resetting. The Solflare filter shows only the same isolated Phoenix accounts, without adding their exposure twice.

Local receipts are VM execution evidence and have no public explorer link. The native acceptance run passed ten signed actions and fifteen checks; a separate unmocked browser run passed a SOL close and isolated ETH stop cancellation. See [the evidence](VERIFICATION.md) and [recording steps](RECORDING.md). These results establish local Phoenix program execution, not public-network Phoenix or Solflare execution.

```sh
npm test
npm run build
# With npm run dev running:
npm run test:e2e
# Serve the compiled app and API together:
npm start
```

The compiled app is available at [port 4311](http://127.0.0.1:4311) after building and starting the server. The server binds to localhost by default.

## Workspace and health checks

- Venue filters retain protocol identity. A Phoenix position shown through the Solflare filter remains the same position and is never added twice to aggregate exposure.
- Loose-order findings require a verified absence of matching open exposure in a sufficiently complete snapshot. Missing order or position data produces a data-gap state, not an automatic cleanup recommendation.
- Stop coverage considers active stop-loss orders associated with the exact position. Missing, partial, and oversized protection are review signals; an order's presence is not a fill guarantee.
- Phoenix's term "orphaned conditional order" means detached from a filled parent entry order. It is not by itself proof of a leftover order from a closed position. Reduce-only semantics and account/market association must be retained.
- Each integration reports capabilities separately. An external venue link is a handoff to that venue; it is not an ExitGuard-signed trade or cancellation.

## GMTrade integration and state checks

- Official `@gmsol-labs/gmsol-sdk` version 0.11.0 builds user-signed transactions; the SDK's original WASM bindings load on the API server.
- Program: `Gmso1uvJnLbawvw7yezdfCDcPydwW2s2iqG3w6MDucLo`; store: `CTDLvGGXnoxvqLyTpGzdGLg9pD6JexKxKXSV8tqqo8bN`.
- The server verifies the RPC genesis hash before network operations. Reads, prepared actions, wallet signing requests, confirmations, setup recovery, and receipts retain the selected network. An unfinished workflow prevents switching networks; explorer links use the receipt's original network.
- Devnet prices come from GMTrade's devnet keeper feed, matched to on-chain token mints and decimals. Stale or invalid prices are rejected; devnet never falls back to mainnet prices.
- Portfolio scans filter on-chain accounts by program, store, and wallet. Strict decoders reject unsupported layouts. Protection orders link by the exact position public key, not a ticker alone.
- Throttled JSON-RPC reads can retry once when the server supplies a `Retry-After` of up to 15 seconds. The request has a 35-second deadline; simulations and transaction submissions are never retried by this transport.
- A market-decrease request is followed by signature confirmation and fresh position reads. Cleanup begins only after exposure is zero; a retained zero-size position account is supported.
- Each cancellation is preceded by another exposure and association check. Only the TP/SL orders included in the review can be canceled. Newly appearing linked orders require another review.
- Required account setup is simulated and confirmed before the action is prepared again. A setup simulation never stands in for an action simulation.
- The relay checks the exact prepared message, verifies all required signatures, and simulates the signed transaction again before broadcasting.
- Signed action bytes and their signature are saved before relay. Recovery follows the original submission; only an authoritative on-chain failure or expiry permits a fresh action. Setup recovery is tracked separately.
- Receipts describe the reviewed position and orders. They separately count all reviewed orders verified absent and cancellations confirmed through ExitGuard; keeper removal is not credited as an ExitGuard cancellation. Other wallet positions may remain open.

```mermaid
flowchart LR
  A[Review position and protection] --> B[Wallet approves close request]
  B --> C[Wait for execution and read position]
  C -->|Exposure remains| C
  C -->|Zero exposure| D[Recheck and cancel reviewed orders]
  D --> E[Verify position and orders]
  E --> F[Save receipt]
```

## Scope and verification limits

The workspace integrates two protocols across three named interfaces, with the capability differences listed above. GMTrade supports the native close and cleanup workflow on devnet and mainnet. Public Phoenix/Solflare integration provides mainnet account review and venue handoffs; Local test adds native Phoenix close and exact cancellation in a private VM. Demo mode includes sample cross-venue data and a repeatable GMTrade workflow. The app does not route trades across exchanges or deploy a custom Solana program, so Solana Playground is not required.

Live prices and gross PnL are indicative. Values supplied by a venue or derived from its snapshot are not a full accounting of fees, funding, or liquidation risk. A stop order's presence or size is coverage information, not a fill guarantee. Unavailable or unsupported venue reads stay visible; a partial cross-venue scan must not be presented as a complete wallet assessment.

Close and cleanup are multiple transactions. Fresh checks reduce races, but another application can reopen a position between a check and a cancellation. The MVP does not claim atomic close-and-cleanup. A live transaction also needs the wallet's SOL for fees/rent and any GMTrade execution fee.

The existing automated and signed acceptance evidence is described in [VERIFICATION.md](VERIFICATION.md). GMTrade real network reads and unsigned transaction simulations passed on both supported clusters. Signed devnet acceptance passed in two separate scenarios: a $5 SOL position close with keeper execution and read-only receipt recovery, and cancellation of two retained protection orders against a zero-exposure account. Fresh RPC reads corroborated both final states. The browser used a Wallet Standard test adapter whose key stayed in the Node test process; this does not establish Phantom or Solflare extension coverage. Phoenix native execution has separate local VM evidence. No mainnet transaction has been signed or broadcast.

GMTrade's keeper automatically removed both protection orders after the first test position account closed; ExitGuard did not sign those cancellations. In the second test, ExitGuard signed both cancellations. That fixture deliberately retained a zero-exposure position account and two protection orders; it demonstrates the cleanup path, not how often ordinary GMTrade exits leave orders. Present simulated actions, unsigned simulations, keeper cleanup, and ExitGuard-signed cancellations as separate evidence.

## Devnet acceptance test

1. Use a separate devnet wallet and obtain test SOL from [Solana's faucet](https://faucet.solana.com/). The programmatic public RPC faucet returned `410` during development; manual funding subsequently supplied the isolated acceptance wallet with 5 test SOL.
2. Open [GMTrade devnet](https://devnet.gmtrade.xyz/), connect that wallet, and create a small position with linked TP/SL orders. The enabled `SOL/USD[WSOL-WSOL]` pool accepts wrapped test SOL as collateral, avoiding test USDC funding. Its market token is `xiLDzynfr7JEoYinAEunZtdz9ubjVAqa5Ap7gJ9y43L`; the configuration checked on 7 December had $1 minimum position and collateral values. Reserve test SOL for rent, transaction fees, and execution fees. Order execution requires GMTrade's keepers.
3. In ExitGuard's `/app` workspace, select **Live → Devnet · test funds** and inspect the same owner wallet. Connect the owner wallet, select its GMTrade position, inspect the exact linked orders, and open **Review exit**. Allow any account setup to confirm before approving the freshly prepared action.
4. Wait for the position to reach zero exposure, approve any remaining reviewed order cancellations, then inspect the devnet transaction links and download the receipt. Record actual signatures and final account state before claiming an end-to-end on-chain result.

ExitGuard's inline GMTrade workflow closes positions and cleans up reviewed protection; position creation remains in GMTrade. Public-network Phoenix and Solflare trading actions use their respective interface handoffs. Native local Phoenix actions use the private fixture described above. The supplied hackathon brief does not state a mainnet requirement, but that interpretation is not an explicit organizer confirmation of devnet eligibility.

## Project map

- `src/UniversalWorkspace.tsx`, `src/universal-types.ts`: universal account workspace, venue identity, availability, and capability model.
- `src/useUniversalWorkspace.ts`: combines venue scans with the shared wallet and workflow controller.
- `src/GmtradeWorkflow.tsx`: inline wallet approval, exit/cleanup review, recovery, and receipt components.
- `src/styles.css`: shared styling for the native review dialogs and wallet controls.
- `src/useExitGuard.ts`: wallet, portfolio, persistence, and transport controller.
- `src/workflow.ts`: resumable close/verify/cleanup state machine.
- `src/wallet.ts`: Wallet Standard and injected-wallet signing.
- `server/protocol.ts`: strict account readers and official SDK transaction preparation.
- `server/phoenix.ts`: Phoenix mainnet REST account and order normalization.
- `server/phoenix-actions.ts`, `server/phoenix-local-verification.ts`: exact native Phoenix action builders and independent local post-state checks.
- `src/PhoenixLocalWorkspace.tsx`, `local-phoenix/`: local review UI and the separate signature-verifying LiteSVM service, official test fixture, and setup instructions.
- `server/network.ts`, `server/rpc-transport.ts`, `server/transactions.ts`, `server/index.ts`: network verification, bounded read retries, exact-message relay, validation, and local API.
- `tests/`: workflow, protocol, relay, and browser checks.
- `HACKATHON.md`: submission draft and demonstration script.
- `VERIFICATION.md`, `verification/live-checks.json`, `verification/devnet-checks.json`: automated results and timestamped unsigned network evidence.
- `verification/devnet-signed-checks.json`, `verification/devnet-close-receipt.json`, `verification/devnet-cleanup-receipt.json`: signed devnet acceptance evidence and separate receipts for the close and cleanup scenarios.
- `verification/phoenix-local-runtime.json`, `verification/phoenix-local-browser.json`, `programs/provenance.json`: native local acceptance receipts, unmocked browser evidence, and read-only mainnet program artifact hashes/slots.

## Sources and open-source components

The [GMTrade trading guide](https://docs.gmtrade.xyz/about/trading) describes position and TP/SL management. The current protocol also has keeper cleanup when a position account disappears, as observed during the devnet test. Integration references are the [official GMX Solana repository](https://github.com/gmsol-labs/gmx-solana) and [published SDK](https://www.npmjs.com/package/@gmsol-labs/gmsol-sdk). Mainnet indicative pair metadata comes from [GMX Solana's pair feed](https://solana.gmxapi.io/v1/pairs); devnet uses the separate keeper endpoint published by [GMTrade devnet](https://devnet.gmtrade.xyz/).

Phoenix integration references are its [official TP/SL lifecycle documentation](https://docs.phoenix.trade/phoenix/matching-engine/take-profit-stop-loss), [Rise public SDK](https://github.com/Ellipsis-Labs/rise-public), and [LiteSVM testing guide](https://docs.phoenix.trade/sdk/litesvm-testing). The local service adapts the official MIT-licensed Rise test harness and retains its license in `local-phoenix/vendor/LICENSE`. Solflare documents its role as a [Phoenix-backed interface](https://help.solflare.com/en/articles/16198174-getting-started-with-solflare-perps). These interfaces have different order rules; the app does not assert that all protocols have the GMTrade-documented manual-close behavior.

Built with React, Vite, TypeScript, Express, Solana web3.js, Wallet Standard, Lucide, and Playwright. Their licenses and the SDK license remain with their respective packages. ExitGuard is an independent prototype; no affiliation or endorsement is claimed.

### Phoenix account scope

The Phoenix reader currently scans `traderPdaIndex=0` and every cross-margin and isolated subaccount returned in that snapshot. Additional trader PDA indices are not discovered automatically. Solflare’s filter shows isolated accounts supported by its interface; Phoenix’s filter shows all returned Phoenix accounts. Indexer errors, unknown order states, and unknown percentage-based sizes remain explicit review items rather than proof that an account is empty or unprotected. See [the public nonempty reader check](verification/phoenix-live-checks.json).
