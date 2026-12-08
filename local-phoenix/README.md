# Phoenix local execution runtime

This isolated Node 22 service runs the deployed Phoenix Eternal and Ember SBF programs in LiteSVM 1.4.1. It creates a private exchange with the official Rise 0.13.0 test fixture, fake collateral, and the fixture's deterministic no-value signers. It never submits transactions to a public blockchain.

The six initial positions cover BTC, ETH, and SOL in cross margin and separate isolated subaccounts. TP/SL directions are real native conditional orders. Solflare is a filter for the same isolated Phoenix accounts.

## Run on Linux

```sh
cd local-phoenix
npm install
# When using only this package's dependency installation, let the shared server adapter resolve it:
ln -s local-phoenix/node_modules ../node_modules # only if ../node_modules does not exist
RISE_SDK_LOCALNET_ETERNAL_SO=../programs/phoenix_eternal.so \
RISE_SDK_LOCALNET_EMBER_SO=../programs/phoenix_ember_program.so \
npm start
```

Bind address defaults to `127.0.0.1`, port 4320. A VM can set `PHOENIX_LOCAL_HOST=0.0.0.0` and forward that port to localhost. `PHOENIX_LOCAL_LEDGER` selects the receipt directory. The normal application API proxies `/api/phoenix-local/*` to this service.

If artifacts are missing, run `npx tsx fetch-programs.ts` from this directory and point the two artifact variables to `programs/*.so`. This uses only read-only mainnet account requests and writes a provenance file with hashes and slots. No mainnet private key is required.

## HTTP contract

Shared TypeScript types are in `../server/phoenix-local-types.ts`.

- `GET /status` returns initialization state, fixture authority, and program identity.
- `GET /workspace` decodes current VM positions, accounts, and conditional orders.
- `GET /receipts` returns the current VM run's original execution receipts, newest first. Reloading the UI restores this history; an idempotent submission retry preserves its original receipt and returns a fresh workspace snapshot.
- `POST /prepare` accepts a full `close`, partial `reduce` (`percentageBps` or exact positive native `baseLots`), exact order `cancel`, or a position-scoped `protection` edit. Reductions and protection edits bind the review to the signed native `expectedBaseLots`; percentage reductions floor in integer lots and reject dust. Each TP/SL trigger becomes an independent native position conditional: full sizing uses `sizePercent: 100`, while staged sizing uses exact `sizeBaseLots`. Existing directions being replaced are canceled and new triggers placed in the same simulated transaction. A full-position trigger cannot be combined with a staged ladder of the same kind. Trigger and execution prices must align to the market tick. The review includes estimated trading PnL at the current mark, with fees/funding and collateral withdrawal explicitly unknown.
- `POST /submit` takes the prepared ID and hash. The service re-reads exact live position/order state, simulates again, signs the same reviewed message, executes it with signature verification enabled, re-reads VM accounts, and records actual native position/order state. Partial reductions report requested and actual base lots, remaining exposure, and fill state. Repeating a completed prepared ID returns its original receipt without resubmission.
- `POST /reset` rebuilds the private exchange for a new recording take. Prepared reviews are invalidated.

All prepared actions expire after two minutes and become invalid if another action changes the VM revision or native position/protection state. Cancellation targets are independent conditional directions. Full and partial reductions use exact native lots, opposite side, full-fill minimum, and `ReduceOnly`. Full-position conditionals size against remaining exposure at trigger; fixed conditionals retain their native lot cap and their currently executable coverage is clipped to remaining exposure. No automatic OCO behavior is claimed for separately submitted triggers.

The public Rise SDK includes direct instruction builders for Phoenix position conditionals and order operations. ExitGuard's public-network Phoenix adapter currently remains read-only because ExitGuard has not implemented and verified public account/subaccount resolution, wallet-signed simulation/submission, resulting-state confirmation, and interruption recovery for those writes. The above add/edit/reduce behavior is localnet LiteSVM only; it does not trade on public devnet or mainnet and is not an execution through Solflare's app. The SDK's isolated entry-with-conditionals helper only accepts the 100%-of-position paired-trigger flow; native fixed-lot stages use the direct position-conditional instruction path instead.

Reset and service restart seed a fresh private exchange and clear the in-memory receipt history. The JSONL ledger remains archival evidence and is not replayed into the new exchange. Download any receipts you want to keep before resetting.

## Verify native execution

With the runtime running, execute from `local-phoenix`:

```sh
PHOENIX_LOCAL_PROOF=../verification/phoenix-local-runtime.json npx tsx verify-runtime.ts
```

This performs ten signed native actions and fifteen checks, including SOL/BTC/ETH closes in both margin modes, exact TP/SL cancellations, stale/hash rejection, idempotent retries after later actions, receipt history, and fixture reset. It replaces the private fixture, so run it before recording. From the application root, `npx playwright test --config playwright.native.config.ts` verifies the actual browser-to-VM flow, receipt reload, and reset without endpoint mocks.

For partial exit and TP/SL management proof, run `npx tsx verify-management.ts` from this directory. It performs eight local signed native transactions and restores the six-position/twelve-direction fixture. Set `PHOENIX_MANAGEMENT_PROOF` to a new path to retain a separate JSON evidence file.

## Attribution

`vendor/` adapts the official [Ellipsis Labs Rise test harness](https://github.com/Ellipsis-Labs/rise-public/tree/master/ts/tests/test-harness), default fixture, and two internal account decoders. They are MIT licensed; the original license is retained as `vendor/LICENSE`. Public SDK imports replace repository-relative imports. LiteSVM is initialized at slot zero for the official fixture.
