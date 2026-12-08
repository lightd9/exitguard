# Verification — 7 December 2026

## Native Phoenix local execution — latest checks

- **137 / 137 unit tests passed; production build and TypeScript passed.** New native action tests decode official SDK instructions and check exact base lots, opposite direction, reduce-only/full-fill behavior, exact trigger scope, stale positions, and owner/subaccount/program/network mismatches. Independent post-state tests reject unrelated account/order changes while permitting mark-price revaluation and cash settlement.
- **46 / 46 default Playwright browser tests passed.** These include the existing GMTrade, wallet/network, navigation, recovery, and responsive checks plus the local UI/API contract checks. Mocked contract cases are separate from the actual VM runs below. After the receipt-history and local connection refinements, all five affected local browser cases passed again, including reload recovery and busy-dialog guards.
- **Native runtime acceptance passed ten signed transactions and fifteen checks** against the actual Phoenix Eternal and Ember SBF programs in LiteSVM 1.4.1, using Rise SDK 0.13.0 and its official fixture. The initial private exchange held six BTC/ETH/SOL positions in cross margin and isolated subaccounts, with twelve native TP/SL directions.
- Four signed actions canceled exact cross-BTC and isolated-ETH stop-loss/take-profit directions. Six signed actions closed BTC, ETH, and SOL positions in both cross and isolated accounts. Each action passed simulation before signature-verified execution and fresh decoded account verification. The checks also rejected a Solflare cross-margin action, altered messages, and stale revisions; verified idempotent close retries and unchanged unrelated native terms; and reset to six positions/twelve triggers. Retrying an older action after later mutations retained its original receipt while returning current account state; receipt history contained every original execution once and cleared after reset.
- **The separate actual browser test passed 1 / 1** through browser UI → Express proxy → local VM, without endpoint mocks. It closed cross-margin SOL, canceled one isolated ETH stop through the Solflare filter, displayed signed receipts, reloaded their current-run history, and reset the fixture to six positions/twelve triggers. This is actual local program execution, separate from the default browser suite's controlled API fixtures.
- The prepared Windows launcher was checked from a fresh VM boot: the enabled guest service became ready with six positions and twelve orders. It reuses a prepared QEMU/Linux cache; that machine-specific cache is excluded from the source bundle. A fresh installation uses [the Linux setup](local-phoenix/README.md).

See [native runtime evidence](verification/phoenix-local-runtime.json), [actual browser evidence](verification/phoenix-local-browser.json), and [program artifact provenance](programs/provenance.json). Receipts contain the local signature, exact message hash, program ID, execution logs, compute units, and decoded before/after state. Program artifacts were obtained with read-only mainnet account requests; the provenance records their hashes and source slots.

Local test is available at `/app?environment=local`. It uses a dedicated no-value fixture signer and fake collateral in an isolated VM, with no browser wallet signature or public-network submission. Local signatures have no public explorer entry. Solflare filtering selects the same isolated Phoenix protocol accounts; this does not test execution through Solflare's application. Public-network Phoenix/Solflare integration remains Mainnet account reading and venue handoff. **No mainnet transaction has been signed or broadcast.** Earlier GMTrade signed devnet acceptance remains separate evidence below.

Receipt history is scoped to the current VM run. Reset clears it and restores the fixture; a service restart seeds a new private exchange. Local post-state checks do not establish public-network keeper behavior, production liquidity, or the frequency of loose orders. Retained native conditional records are not proof that those triggers can affect a future Phoenix position.

## Wallet, venue-state, and dialog fixes — earlier checks

- **117 unit tests passed**, including five wallet tests covering network rebinding, unsupported signing chains, account changes, and retained injected-wallet authorization.
- **The final production build and TypeScript passed.** Existing CSS custom at-rule and bundle-size warnings remain nonfatal.
- The complete 41-case browser run passed 40 cases. One assertion matched the same unavailable-data heading in both Health and Positions; it was corrected to scope the Positions panel. **All seven affected scenarios passed after the final copy refinement**, including the corrected assertion and a controlled loading state during network changes. Six passed in the final focused run; the remaining case timed out on the lazy loading screen during machine contention and passed unchanged when rerun after the build finished.
- The actual in-app browser retained the same public address through Devnet → Mainnet → Devnet, showed $15 exposure across three real GMTrade positions under the Solflare filter, and closed the wallet dialog after an outside click. No wallet extension was installed in that browser; retained wallet authorization is tested with injected-provider and Wallet Standard fixtures.
- Summary cards now show portfolio totals across all available apps; filters narrow the details below. Unavailable or unsupported sources never become fabricated balances or prompts to connect another wallet.
- Phoenix/Solflare reading remains Mainnet-only in this integration, with an action to inspect the same wallet on Mainnet. Pending workflows retain their original network. No blockchain transaction was signed or broadcast for these changes.

See [wallet and interface verification](verification/wallet-network-checks.json). Earlier sections below retain their historical checks.

## Single workspace consolidation — earlier checks

- **112 unit tests passed**, including shared demo state, scope migration, recovery precedence, stale-snapshot rejection, and exact selected-order cleanup.
- **Production build and TypeScript passed** after the final navigation fix. Existing CSS custom at-rule and JavaScript chunk-size warnings remain nonfatal.
- **30 / 30 browser tests passed** across demo exits, receipt download/reset, interruption and reload recovery, cleanup, wallet/network signing-contract fixtures, shared venue filters, legacy links, and mobile layouts.
- After the final Back/Forward URL-scope fix, **3 / 3 affected navigation checks passed**, including the new regression. A fresh full 31-case run is not claimed.
- The in-app browser completed a simulated SOL exit and displayed its receipt inside `/app`, then was reset to five combined sample positions. No separate GMTrade application or old-manager links remain.
- A fresh read-only devnet check returned **three positions, $15 exposure, and eight orders**, with Phoenix explicitly unsupported and zero old-manager URLs. The fixture remains intact.
- GMTrade actions, wallet scope, recovery, and receipts now live inside the shared `/app` workspace. `/app/gmtrade` remains only as a compatibility redirect. Phoenix/Solflare actions still open on their native venues.
- This consolidation signed and broadcast **no blockchain transactions**. Transaction integration tests use local signing fixtures and mocked APIs.

See [consolidation evidence](verification/consolidation-checks.json). Older verification sections below describe their respective historical implementations.


## Universal workspace v0.2 — earlier integration checks

- Latest unit run: **103 passed, 0 failed**. This includes Phoenix account/order normalization, shared Phoenix/Solflare identities, incomplete-source handling, exact owner/network scope, conditional-parent associations, and unknown native order states and sizing.
- Production build and TypeScript: **passed**. The CSS minifier reported warnings about existing custom at-rules; compilation succeeded and the workspace was visually inspected.
- The complete browser suite passed **27 / 27** before the final native-order-state accuracy refinement. After that refinement, the five existing universal workspace cases passed, and the added unknown-state/unknown-size case passed on focused rerun after correcting an expected text label. A new full 28-case run is not claimed. Existing GMTrade close, cleanup, signing-contract, recovery, receipt, and network checks remain covered by the completed full run.
- Browser checks include 375px, 768px, and 1440px layouts plus 812×375 landscape; the new main workspace was also inspected in the live in-app browser.
- The real combined API returned the recording wallet's **three GMTrade devnet positions and eight orders**, while explicitly marking Phoenix/Solflare unsupported on devnet. The same wallet returned verified empty mainnet data. This does not substitute test data for mainnet balances.
- A separate public, read-only mainnet owner was accepted by both adapters. The combined endpoint returned **110 Phoenix positions** at Phoenix snapshot slot **478659820**, with GMTrade read at slot **478659821**. A preceding direct-reader check returned 109 positions across 61 subaccounts; these are separate timestamped snapshots of an active public account.
- Phoenix scans **trader portfolio index 0**, including every returned cross and isolated subaccount. Solflare's filter includes isolated accounts supported by that interface. Positions are counted once. The originating app is not inferred from an owner address.
- Phoenix/Solflare close, cancellation, and protection editing use clearly labeled native-venue handoffs. ExitGuard does not prepare or sign those transactions in this release. GMTrade used its earlier separate manager at that check; it is now integrated into `/app` as described above.
- All new live integration checks were read-only. Earlier signed devnet acceptance below remains historical evidence; no mainnet transaction was signed or broadcast.

See [automated checks](verification/universal-checks.json), [combined wallet reads](verification/universal-live-checks.json), [public nonempty Phoenix reader check](verification/phoenix-live-checks.json), and [combined nonempty mainnet check](verification/universal-mainnet-check.json).


## Automated checks

- Earlier GMTrade-only `npm test` run: **71 passed**, covering the workflow, definitive failure/expiry recovery, uncertain submissions, setup confirmation/repreparation, durable setup storage, wallet-message validation, cross-tab restore guards, account decoding, exact associations, relay signature validation, official SDK instruction/pruning behavior, network mismatches, devnet price validation, bounded read-only HTTP 429 retries, receipt attribution separating confirmed ExitGuard cancellations from keeper-removed orders, and watch-only wallet query links with recovery-state precedence.
- The earlier full Playwright browser suite passed **18 tests**. Checks covered close/cleanup, downloaded simulated receipts, interruption/reload recovery with one close signature, orphan cleanup preserving other positions, navigation, landing/mobile layout, dialog focus, keyboard network selection, slippage controls, devnet defaults, network mismatch rejection, network-specific signing and receipt links, read-only receipt recovery, and conservative legacy receipt migration. An additional targeted **375px mobile network-selector check passed**, and its screenshot was visually inspected.
- After adding four wallet-link browser cases, the expanded **22-test** run passed **21** and failed one obsolete text-label assertion. That assertion was updated to check the current interface semantics; a focused rerun of the corrected case and all four new wallet-link cases passed **5 / 5**. A new full 22-test run has not been claimed. Wallet-link checks cover fresh-browser loading, invalid parameters, watch-only access, and preserving an unfinished workflow.
- Browser wallet integration tests sign transaction-message fixtures and complete close/cleanup through a simulated API. No fixture is relayed to a blockchain. These are UI and signing-contract checks, separate from the real network simulations below.
- Earlier GMTrade-only `npm run build`: **passed**, including the TypeScript check. Vite emitted a JavaScript bundle-size warning; compilation succeeded.
- TypeScript checking is included in the successful build, including the final receipt recovery and attribution changes.

## Devnet checks without signing

Using Solana's public devnet RPC, GMTrade's published devnet keeper feed, and the official SDK:

- The deployed program is executable and the GMTrade store exists on devnet. The RPC genesis hash is verified before server network operations.
- Public wallet `5c2VXkw5CuJKTZ5YEXSSRLEvdH4M6SWwMfupFEsdbGBu` returned a real active BTC short of approximately $19.99 with devnet USDC collateral. Account state and prices can change after this check.
- An unsigned full-size close plan simulated successfully through the running API: **75,712 compute units**, no simulation error, `CreateOrderV2` succeeded. Portfolio context slot: **530471091**. The action required no separate account setup for this public wallet. An earlier direct SDK preparation also passed at 66,712 compute units.
- An initial filtered account scan found 19 active orders but no TP/SL orders; separate kind filters also returned zero protection accounts. Dedicated funded fixtures were subsequently created for signed acceptance testing.
- Devnet prices are matched to exact mint addresses and on-chain decimals. Stale, future-dated, snapshot, malformed, or mismatched quotes are rejected; no mainnet price fallback is used.
- New Live workspaces default to devnet. Saved legacy mainnet workflows remain on mainnet. Transactions, setup recovery, signature polling, and receipt/explorer links retain their original network; unfinished workflows prevent switching networks.
- Chromium inspected the public devnet wallet through the running app/API with no mocked requests: one BTC/USD position, devnet labeling, disabled watch-only approval, and no page errors. Screenshot: `screenshots/devnet-live.png`.

The compact [devnet check evidence](verification/devnet-checks.json) records these earlier reads and unsigned simulations. The public RPC `requestAirdrop` returned `410` (faucet closed); the user subsequently funded a separate acceptance wallet with 5 test SOL. Signed tests are described below.

The enabled `SOL/USD[WSOL-WSOL]` devnet pool accepts wrapped test SOL as collateral, so a test does not require obtaining devnet USDC. Its market token is `xiLDzynfr7JEoYinAEunZtdz9ubjVAqa5Ap7gJ9y43L` and market account is `G96vsSW5KXvostjyBT7rZwSVZpbL8r3mdVjAP5zwCRbn`. The inspected configuration had $1 minimum position and collateral values. Fresh keeper prices do not establish that a submitted order will execute promptly.

## Signed devnet acceptance — passed in two separate scenarios

The dedicated test wallet is `9cHVzbDqAAVk7XHbp4KisNYrqY3CVUrAKh1sbHPF87HK`. Each setup transaction passed simulation before signing. The actual ExitGuard browser test uses a Wallet Standard test adapter with a Node signer, the running local app/API, and real devnet RPC responses. It has no API stubs, and no private key is exposed to the page. This test does not establish Phantom or Solflare extension coverage.

- A $5 SOL long was opened with 0.05 test SOL collateral in the pure WSOL pool. Its opening request confirmed at slot **530474837**, and keeper execution was verified at slot **530474889**. Position: `3AxpeULHHReAeFctFHMKU2NkeLwB6zaMtehgBNjDHENv`. Two linked TP/SL orders were created and verified active.
- ExitGuard prepared, simulated, signed, and submitted [the real close request](https://explorer.solana.com/tx/2KFPVFtBqyoGH4rFvQyKHw99GMS2mcU7h2rw2iSmiGv4Zws3ZiMCtT7XvMej8UKaqPRAxnVbZFp8omDqaZEG2tUB?cluster=devnet), which finalized successfully at slot **530475683**. [Keeper execution](https://explorer.solana.com/tx/52GQ3oCwwbg2wHiH7txnzJFSEo7B15fcwVhoNzpmtf1tD2woYFbhoTVXBk88nHZaLieKySQvDs8H1y7cnD1KgXK1?cluster=devnet) succeeded at slot **530475734**. Subsequent raw account reads and portfolio scans verified that position exposure was gone.
- GMTrade's keeper removed both original TP/SL orders at slot **530475747** after the position account closed. ExitGuard did not sign those cancellations. This observed behavior is part of the existing protocol; ExitGuard's contribution is state verification, recovery, and cancellation of reviewed orders that remain.
- Public RPC account scans hit HTTP **429**, `Retry-After: 10`. A confirmed context slot was valid; the failure was a per-method request limit. The read transport now permits one bounded retry for a `Retry-After` of up to 15 seconds, within a 35-second deadline. It never retries simulations or transaction submissions.
- The browser run exposed a completion/receipt persistence gap: the session could be saved as complete before an additional receipt read finished. Completion now reuses the workflow's authoritative final snapshot and saves its receipt together. Read-only startup recovery of the original saved session passed without another signature or submission. Direct RPC account reads and the portfolio API at slot **530494541** found the reviewed position and both original orders absent.
- A separate cleanup fixture had no open exposure: initialized short position `Dttpg824qRxBWwy1QyxeNs1B436GPMTWB2nATZZAiZoK`, with retained SL `3NsqoMshZhesNaob2Ccbs1BmvwGBp7ekoRcfZVBnigYY` and TP `Bsz2QoHoZWqWqiwwrvrkYrezXxNoJUyspygK3ukbVdYS`. Both creation transactions simulated and confirmed. The SDK's `force_create_positions` setup created an initialized zero-exposure account for this explicit fixture. No market-increase request or new trade was opened for it. This demonstrates cancellation capability, not the prevalence of leftover orders after ordinary closes.
- ExitGuard's real cleanup workflow signed exactly two action transactions, with no close action: [SL cancellation](https://explorer.solana.com/tx/31Fh2rQoVAVsoHeuuVJsHv6izucBMPFAkFp9UsZBJzHTQYPDrUFUxS3Yee2drhqeUDYFAyQUVD5fgNSTsUZqu9vB?cluster=devnet), finalized at slot **530494750**, and [TP cancellation](https://explorer.solana.com/tx/3YNJxgZZyCyQYY7Cp1JSaaGd3W867qAnWGNiLHcEFgmQPU5dC8XjYpe5JTT9WEVgAroHyE7nfRnVeiBpWMfVSKjK?cluster=devnet), finalized at slot **530494798**. Their action simulations used **58,890** and **54,389** compute units. Direct RPC reads at slot **530494823** found zero exposure in the retained position and both order accounts absent; the fresh portfolio API agreed. The browser saved a receipt containing both signatures, with no page errors.
- The cleanup run encountered duplicate relay attempts of the same signed transactions (`AlreadyProcessed`), then resolved their original signatures to finalized success. It did not request additional signatures or create replacement cancellation transactions. The read transport does not retry transaction submission; the workflow separately recovers uncertain signed outcomes.

The [signed evidence package](verification/devnet-signed-checks.json), [close receipt](verification/devnet-close-receipt.json), and [cleanup receipt](verification/devnet-cleanup-receipt.json) keep these scenarios separate. Orders verified absent are distinguished from cancellations confirmed to have been signed through ExitGuard. Do not present these results as a single browser run that both closed the first position and canceled its orders.

## Mainnet checks without signing

Using Solana's public mainnet RPC and the published GMTrade SDK:

- An empty public wallet scan returned a real confirmed context and zero positions/orders.
- A second public wallet returned three active positions with on-chain pool/mint metadata and indicative prices: USDCAD, AUD, and USDCHF. Portfolio context slot: **478572694**.
- An unsigned full-size close plan simulated successfully: **63,740 compute units**, no simulation error, `CreateOrderV2` succeeded.
- An unsigned orphan take-profit cancellation simulated successfully: **52,416 compute units**, no simulation error, `SettleBuilderFee` and `CloseOrderV2` succeeded.
- Preparing cancellation of a protection order linked to an open position was rejected with `POSITION_STILL_OPEN`.
- Chromium inspected both empty and nonempty live wallets through the running web app/API. The nonempty browser scan showed all three positions at slot **478573617**, reported no page errors, and kept **Approve exit** disabled for watch-only access.

The compact [live check evidence](verification/live-checks.json) contains simulation results and logs. No mainnet transaction was signed or broadcast. These checks prove reading, preparation, and simulation; they do not prove keeper execution or a funded end-to-end mainnet exit.

## Remaining acceptance checks

Confirm the flow with an intended browser-extension wallet and the deployment RPC. Production use requires its own funded mainnet acceptance test. Validate the real user problem with GMTrade traders; this technical test does not establish demand or the frequency of retained orders.

The local prototype has passed actual devnet close submission, keeper execution, read-only receipt recovery, and a separate two-order signed cancellation workflow. No funded mainnet execution has been tested. Public deployment, source publication, a final narrated demo, registration, and event submission remain outside this local acceptance result.

## Fresh recording fixture after acceptance

After the tests completed, a fresh $5 SOL long, $5 BTC long, and $5 ETH short were created for the user's video. Each position has one full-size take-profit and one full-size stop-loss order. Two deliberately unmatched SOL orders remain on the retained zero-exposure short account, for eight active orders in total. The earlier SOL long-position PDA is reused, so its current nonzero exposure does not contradict the timestamped zero-state acceptance checks.

The running browser's real Live/devnet view was verified through [the direct wallet link](http://127.0.0.1:5173/app?network=devnet&owner=9cHVzbDqAAVk7XHbp4KisNYrqY3CVUrAKh1sbHPF87HK) to show all three positions, $15 open exposure, **3 / 3** stop coverage, and two unmatched orders. This link fixes reliance on a wallet address saved in one browser: a fresh browser can inspect the same public owner directly. It does not connect a wallet, expose a private key, or grant signing access. Saved unfinished workflows retain their recovery state instead of being replaced by query parameters; invalid or duplicate wallet/network parameters are ignored.

These accounts have been left active for recording. See [the recording guide](RECORDING.md) and [public fixture evidence](verification/devnet-recording-fixture.json). An actual close or cancellation still requires the position owner's wallet to sign.
