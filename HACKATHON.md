# ExitGuard — submission draft

## One sentence

ExitGuard brings Solana perp accounts into one workspace to find loose SL/TP orders, review protection gaps, and manage the next action, starting with GMTrade and Phoenix-backed accounts, including Solflare Perps.

## User and problem

The target user manages perp positions and protection across more than one trading interface. They need to see what is open, which stops cover it, and whether active protection orders have no matching exposure. Loose TP/SL cleanup remains the core use case; missing or partial stops, mismatched protection sizes, frozen orders, and incomplete account data are additional reasons to review a portfolio.

Order behavior differs by protocol. GMTrade's documentation describes trigger orders remaining after manual closes, but our ordinary devnet close had automatic keeper cleanup. The separate retained-order test proved ExitGuard's cancellation capability. It did not establish that every close leaves orders, or that every other protocol has that behavior. Phoenix uses reduce-only conditional orders and defines its own parent-order lifecycle. Findings retain those distinctions.

## What we built during the hackathon

A standalone web workspace over existing Solana protocols:

- A shared positions, orders, and health view with protocol filters, source labels, account identity, and integration availability.
- GMTrade account reads on devnet/mainnet and Phoenix mainnet account, position, open-order, and conditional-order reads through its public REST service.
- Phoenix and Solflare Perps grouped under their shared protocol, so the same account and exposure are counted once. We do not claim to identify which frontend originally opened a Phoenix position.
- Loose-order review and protection checks, with unavailable data shown as incomplete rather than as a verified clean account.
- An inline GMTrade close/verify/cleanup workflow inside the shared workspace, with exact position association, resumable signed submissions, setup handling, and downloadable receipts. The portfolio and actions share one wallet and network scope.
- Public-network Phoenix/Solflare venue handoffs, plus native Phoenix close and exact TP/SL cancellation in a separate private LiteSVM environment. The local review includes simulation, explicit approval, signed execution, fresh account verification, and downloadable receipts.
- A resettable six-position BTC/ETH/SOL local exchange, shared isolated-account Solflare filtering, sample cross-venue Demo, and responsive UI.

### Capability boundary

| Integration | Reads | Native ExitGuard actions |
| --- | --- | --- |
| GMTrade | On-chain devnet and mainnet positions/orders | Close, reviewed leftover TP/SL cleanup, recovery, verification, receipt |
| Phoenix Trade | Public Mainnet REST/indexer data; decoded private VM accounts in Local test | Public venue handoff; native reduce-only close and exact TP/SL cancellation in the local VM |
| Solflare Perps | The same isolated Phoenix-backed accounts | Public Solflare handoff; native actions on those shared isolated accounts in the local VM |

ExitGuard has no verified public Phoenix/Solflare devnet integration. Local test executes the deployed Phoenix program in a private exchange, with fake collateral and a dedicated fixture signer. It is not public devnet or a transaction through Solflare's application. An indexer read is not a signed execution result. "Universal" describes the common workspace and adapter model, not coverage of all exchanges or identical capabilities on every venue.

GMTrade's program and SDK, Phoenix's protocol/API and official MIT-licensed Rise test harness, and Solflare's interface are existing components. ExitGuard does not claim their exchanges, liquidity, or order engines as original work. The hackathon work is the account workspace, normalization, review logic, integration boundaries, native GMTrade management workflow, and native Phoenix local action/review/verification integration.

## Why Solana

The relevant positions, orders, and confirmations belong to Solana accounts and transactions. GMTrade integration reads those accounts and prepares instructions with its official SDK. Phoenix integration reads its public account service while retaining the account and protocol identity. User wallets control signed actions; a public-address inspection cannot sign. A common Solana wallet address makes a shared account view possible while each protocol keeps its own rules.

## Two-minute demonstration

1. Open `/app?mode=demo`. State that the cross-venue accounts are sample data. Show the overview, positions, active protection, and loose-order findings.
2. Filter **GMTrade**, **Phoenix**, and **Solflare Perps**. Explain that the two Phoenix-backed filters show shared accounts and do not add the same position twice to totals.
3. With the local runtime running, open `/app?environment=local`. State that this executes the real Phoenix program in a private test VM. Select SOL, choose **Review local close**, show the simulation, and **Approve local transaction**. Show its verified receipt and changed exposure.
4. Filter **Solflare Perps**, select an isolated ETH stop under **Orders**, and review its exact cancellation. Approve it, show the local signature and account changes, then use **Reset local test** to restore six positions and twelve triggers. These are shared Phoenix protocol accounts, not trades sent through Solflare's app.
5. Switch to the [real devnet recording wallet](http://127.0.0.1:5173/app?network=devnet&owner=9cHVzbDqAAVk7XHbp4KisNYrqY3CVUrAKh1sbHPF87HK). Show the actual three GMTrade devnet positions, six linked TP/SL orders, and two deliberately unmatched orders. Open **Review exit** without executing to preserve the fixture, or show the separate signed devnet acceptance receipts. Keep the private local execution and public devnet evidence clearly labeled.

See [RECORDING.md](RECORDING.md) for footage that preserves the active real fixture for retakes.

## Existing signed acceptance evidence

Funded devnet acceptance passed for the actual GMTrade close request, keeper execution, read-only receipt recovery, and a separate two-order cancellation workflow. GMTrade's keeper removed the close scenario's original TP/SL orders automatically; ExitGuard signed zero cancellations in that scenario. The separate zero-exposure fixture used two ExitGuard-signed cancellations. Fresh account reads corroborated each result.

The browser used a Wallet Standard test adapter with a Node signer against the actual app/API, with no API stubs. This does not establish browser-extension wallet compatibility. The retained zero-exposure cleanup fixture was deliberately constructed and does not demonstrate that ordinary closes routinely leave orders.

Native Phoenix local acceptance also passed: **ten signed VM transactions and fifteen checks**, covering four SL/TP cancellations across cross/isolated accounts and six BTC/ETH/SOL closes. A separate unmocked browser run passed a SOL close, an isolated ETH stop cancellation, and reset. Its receipts include signatures, message hashes, program logs, and decoded before/after state. Local proof has no public explorer link. No public-network Phoenix/Solflare execution or mainnet transaction is claimed.

The current default browser suite passed **46 / 46**, unit tests **137 / 137**, and production build/TypeScript passed. See [VERIFICATION.md](VERIFICATION.md) for evidence and limits; earlier GMTrade signed devnet evidence remains separate.

## Submission checklist

- Add the team's GitHub URL, live deployment URL, and/or recorded demo URL before submitting.
- State which work was built during the hackathon and credit the existing programs, SDKs, and APIs.
- Include actual validation results from the current build and each integration's capability limits.
- Disclose sample data, unsigned simulations, signed transactions, indexer reads, and keeper actions separately.
- Confirm devnet eligibility with the organizer if needed. The supplied brief has no stated mainnet requirement; it is not an explicit testnet approval.
- Verify the event deadline and submit through the event site. Registration, public deployment, and final submission have not been performed by this local build.

## Product next steps

Validate loose-order and protection findings with traders and extension wallets, reproduce protocol-specific lifecycle cases, and extend the verified local Phoenix actions to a separately authorized public-network integration. Position creation, protection editing, and venue-level risk controls need their own account, simulation, and recovery checks. Deploy with suitable data infrastructure, record the final demonstration, publish the source, and submit through the event site.
