# Recording the universal perp workspace

ExitGuard uses one workspace at `/app` for the account overview, GMTrade exit and cleanup reviews, recovery, and receipts. The same wallet and network scope applies throughout. Older `/app/gmtrade` links redirect into this workspace. Public-network Phoenix and Solflare actions hand off to their venue interfaces; **Local test** separately supports signed native Phoenix actions in a private VM.

Network switches keep the wallet/address selected and load that network's accounts. The top cards remain portfolio totals across all available apps while venue filters narrow the panels below. On Devnet, Phoenix/Solflare show **Mainnet only** with a network-switch action; they do not require a different wallet. An unfinished workflow still keeps its original network until it is resolved.

## Cross-venue Demo footage

Open `/app?mode=demo` for repeatable GMTrade and Phoenix sample accounts. The Solflare Perps filter shows Phoenix-backed accounts; shared positions are counted once. These cross-venue sample balances are not on-chain positions.

Suggested sequence:

1. Show the universal overview and its positions, stop coverage, loose orders, and health findings.
2. Filter GMTrade, Phoenix, and Solflare Perps. Explain the shared Phoenix account model instead of presenting these as three independent protocols.
3. Inspect a loose TP/SL finding and a missing or partial stop. Show the integration's source, availability, and action capability.
4. Open a position inspector and its linked orders. A Phoenix or Solflare action link hands off to that venue; it is not a signed ExitGuard action.
5. Select a GMTrade position and choose **Try a complete exit**. Review the position and linked orders in the dialog, then run the demo exit. Show the updated combined portfolio and **Exit receipts**. Use **Reset demo** to repeat, or enable **Simulate interrupted cleanup** in the review dialog to demonstrate recovery. Label every Demo workflow and receipt as simulated.

Live Phoenix data uses the mainnet public REST/indexer service. ExitGuard has no verified public Phoenix devnet integration. Do not present unavailable reads as zero exposure or use the funded GMTrade devnet fixture as evidence of mainnet Phoenix holdings.

## Native Phoenix and Solflare-account execution footage

This is the repeatable native-action recording path. It executes the deployed Phoenix program in LiteSVM, using fake collateral and a dedicated no-value fixture signer. It is separate from sample Demo, public Solana Devnet, Mainnet, and Solflare's own application.

Start the runtime using [the Linux instructions](local-phoenix/README.md). On the prepared Windows demo machine, run this from the project directory:

```powershell
powershell -ExecutionPolicy Bypass -File .\local-phoenix\start-windows.ps1
```

Use `-VmDirectory "C:\path\to\phoenix-vm"` if the prepared cache is elsewhere. The launcher uses the already-prepared VM with its enabled guest service and waits for the local API to become ready. The VM/cache is not part of the source bundle; a fresh machine needs the Linux setup. Also run `npm run dev`, then open [the local execution workspace](http://127.0.0.1:5173/app?environment=local).

1. Show **Local test · no real funds** and the six initial BTC/ETH/SOL positions: three cross margin and three isolated. Show twelve native TP/SL directions. Explain that the service signs locally; no browser wallet prompt is expected.
2. In **Phoenix Trade**, select the cross-margin SOL position and choose **Review local close**. Show the exact account, native position quantity, simulation, program ID, and message hash. Choose **Approve local transaction**.
3. Show **Local transaction verified**, the signed transaction's signature, compute units, program logs, and before/after state. The closed position disappears. Review retained TP/SL records separately; their presence does not establish that Phoenix allows them to execute against a future position.
4. Switch to **Solflare Perps**. Its filter shows only the same isolated Phoenix accounts. Under **Orders**, review one isolated ETH stop-loss cancellation, then approve it. Show that the exact selected trigger is removed and the position remains; removing a linked stop removes its protection.
5. Show **Exit receipts** and download the local receipt. Its proof is the local signature, message hash, logs, and account changes, with no public explorer link. Finish with **Reset local test**, restoring six positions and twelve triggers for another take.

The runtime acceptance passed ten signed transactions and fifteen checks, including all six cross/isolated SOL/BTC/ETH closes and four exact TP/SL cancellations. The actual unmocked browser path passed a SOL close, an isolated ETH stop cancellation, and reset. See [runtime evidence](verification/phoenix-local-runtime.json) and [browser evidence](verification/phoenix-local-browser.json).

Receipt history belongs to the current VM run. Reset clears that history and restores the fixture; restarting the service seeds a new exchange. Download receipts before resetting. Public Mainnet Phoenix/Solflare actions still use official-venue handoffs. Do not describe this clip as a public Phoenix devnet trade, a funded mainnet transaction, or execution through Solflare's app.

## Real GMTrade devnet footage

The public, isolated recording wallet is:

`9cHVzbDqAAVk7XHbp4KisNYrqY3CVUrAKh1sbHPF87HK`

Open [the universal three-position devnet view](http://127.0.0.1:5173/app?network=devnet&owner=9cHVzbDqAAVk7XHbp4KisNYrqY3CVUrAKh1sbHPF87HK) in the browser you will record. The link selects Live/devnet and loads the address for watch-only inspection. Inspection requires no private key or wallet extension. The local app and API must be running.

Select a GMTrade position to open its inline **Review exit**, or review its loose orders for cleanup. An unfinished saved workflow retains its original wallet and network for recovery; invalid or duplicate wallet/network parameters are ignored.

### What is on-chain

- A $5 notional SOL/USD long, a $5 BTC/USD long, and a $5 ETH/USD short: $15 total open exposure. Each was backed by 0.05 wrapped test SOL before protocol fees.
- Six full-size protection orders: one take-profit and one stop-loss linked to each exact position.
- Two separate unmatched SOL/USD TP/SL orders against an initialized, zero-exposure short account, created deliberately to demonstrate the cleanup review. There are eight active orders in total.

**All three positions and all eight orders are GMTrade devnet accounts.** They do not demonstrate live positions on three different exchanges. Prices and PnL change with the devnet keeper feed. Test tokens have no mainnet value.

The recording fixture was created after the completed acceptance tests and reuses the earlier SOL long position address. Earlier zero-exposure evidence is a timestamped historical result, not the current recording state.

### Suggested footage

1. Show **Live**, **Devnet · test funds**, the public wallet, and GMTrade's available data. Show Phoenix's unsupported-devnet state accurately.
2. Show the GMTrade summary: three open positions, $15 exposure, stop coverage of **3 / 3**, and two leftover orders.
3. Select SOL/USD, BTC/USD, then ETH/USD. Show each direction, entry, mark price, PnL, and two linked protection orders.
4. Show all eight real orders and their association. The two unmatched orders were created deliberately; they are not proof that ordinary closes routinely leave orders.
5. In the same workspace, open **Review exit** for a GMTrade position or open the loose-order cleanup review. Explain the exact scope, then close the dialog without executing so the fixture stays available for retakes.
6. If demonstrating completed execution, show the saved acceptance receipts and transaction evidence separately: the keeper removed TP/SL in the close scenario; ExitGuard signed two cancellations in the distinct retained-order scenario.

This address link is watch-only. An actual close or cancellation needs the position owner's wallet to sign; inspecting an address does not grant signing access. Do not claim a watch-only review or a venue handoff as a signed execution. The GMTrade devnet private key and user wallet keys are excluded from the source bundle. The separate local VM intentionally uses the official harness’s deterministic no-value fixture signers.

The fixture has been left active for recording. Wide trigger distances reduce accidental execution during a short recording but do not guarantee the accounts remain unchanged. Refresh before recording; a devnet reset, keeper activity, or another signed action can change the view.

## Optional real Phoenix mainnet footage

For a public read-only example, inspect [this public Phoenix owner](http://127.0.0.1:5173/app?network=mainnet-beta&owner=BJsbrDPdpxvzP35TYJ7gmrcumqxVSqwDeEb4Gg3aV4Ax). It was discovered from public venue activity and is **not the dedicated test wallet**. The verified combined API check returned 110 Phoenix positions; counts and prices change as the owner trades. Use it only to show live account reading, shared-account filtering, and health inspection. Do not imply that you own the positions or that ExitGuard has signed a Phoenix action. Switch back to the dedicated devnet wallet for the GMTrade recording flow.
