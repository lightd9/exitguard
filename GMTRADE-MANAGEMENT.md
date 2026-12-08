# GMTrade perpetual management

ExitGuard uses the published `@gmsol-labs/gmsol-sdk` 0.11.0 instruction builders with the GMTrade Solana program. GM position size and decrease-order quantity are exact USD20 integers. The UI's USD amount is a display conversion; signing uses the serialized native integer carried with the reviewed position.

## Supported native actions

- Partial market decrease requests with exact USD20 sizing; 25%, 50%, 75%, and custom sizes can be constructed from the current native position. The instruction is `MarketDecrease` with the position's original long/short identity and `NoSwap`, so it decreases the same position instead of creating an opposite-side increase. Native margin is not withdrawn as a proportional amount.
- Fixed-quantity stop-loss and take-profit decreases using `StopLossDecrease` and `LimitDecrease`. An order's size is fixed USD20, not a dynamic “close all remaining” instruction. Each TP/SL is an independent keeper request; ExitGuard does not assume OCO.
- Individual protection changes. `update_orders` emits the SDK's atomic `update_order_v2` instruction. Add and cancel use native create/close order builders. Owner, exact position, market, collateral, side, order kind and reviewed order revision are checked.

The market's pinned `min_position_size_usd` is read from the v0.11.0 zero-copy Market account layout. A partial request that would leave a residual below the known size minimum or zero token units is rejected. GMTrade's decrease pipeline may also close fully when keeper-time remaining collateral is below the configured collateral minimum, which is not inferable from size alone. Reviews disclose that a requested partial reduction can therefore execute as a full close, and ask for explicit acknowledgment. Protection quantities that knowingly leave a sub-minimum residual are rejected. Exact residual-size comparisons do not make any keeper fill guaranteed.

## Review, signing, and verification

`prepareManagement()` returns the exact simulated transaction and an approval preview. Its input and preview are stored for 45 seconds. `executeManagement()` requires that exact input and preview, then prepares again against fresh account state; any changed size, trigger or execution bound needs a new review. The server repeats the position/order revision checks before relaying. The browser confirms wallet owner and network before and after signing, pins the wallet-signed message to the simulated message, and persists the exact signed bytes before relay.

A confirmed transaction is only an accepted request. `/api/management-state` rereads the native order account and position portfolio. Receipts record the request amount, observed position-size delta, exact remaining amount, signature, request address, preserved orders and orders needing explicit protection reconciliation. A snapshot delta may include concurrent activity in the same position; receipts state this measurement limit. A remaining fixed TP/SL that exceeds the new exposure is preserved and offered for separate review. No full-close cleanup runs while exposure remains.

Pending requests survive reload in a separate local journal. Resume polls and, if needed, relays only the original signed bytes. The request is not prepared again unless chain state proves the previous request failed or expired. Unknown outcomes stay tracked.

## Environments and limits

The public-network routes target the configured GMTrade mainnet-beta or devnet program deployment and still require the connected owner wallet to sign. Devnet is a separate deployment, not a mainnet mirror. No mainnet transactions are used by automated validation. Tests build instructions from SDK 0.11.0 and verify layouts and workflow recovery; they do not claim an on-chain keeper fill. Funding/borrowing, trading fees and price impact are not known well enough here to calculate realized proceeds or cost-adjusted break-even. Entry-price trigger PnL is gross and estimated; a trigger does not guarantee its bound will fill.

## Pinned upstream source

- [GMX-Solana v0.11.0 repository](https://github.com/gmsol-labs/gmx-solana/tree/v0.11.0)
- [SDK 0.11.0 create/update builders](https://github.com/gmsol-labs/gmx-solana/tree/v0.11.0/crates/sdk)
- [Store order and Market state source](https://github.com/gmsol-labs/gmx-solana/tree/v0.11.0/programs/store/src/states)
- [Decrease-position model](https://github.com/gmsol-labs/gmx-solana/tree/v0.11.0/crates/model/src/action/decrease_position)
