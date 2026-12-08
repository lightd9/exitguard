# Hosted ExitGuard

Source: https://github.com/lightd9/exitguard

Live site: https://exitguard.vercel.app

The Vercel project is `exitguard` in `fens-projects-23f5f1d2`.

## Verified hosted behavior

The live deployment passed a real GMTrade devnet cancellation through its own prepare, hosted signing, relay and confirmation endpoints. The orphaned SOL take-profit was removed, while both active BTC/ETH positions were preserved. [Public transaction](https://explorer.solana.com/tx/WX1mMGkxtyS8N9GPJ92s2KV8AiAyrwNux2G5ysavMTrGuZqkQNoZdkM4BTNk5JwoMct749n6ZQZwqRWt6DwMmcn?cluster=devnet) · [Acceptance evidence](verification/hosted-devnet-acceptance.json).

The browser check loaded two live positions and five orders without an extension wallet, restored the explicit demo signer after refresh, and recorded no page errors. A separate browser regression with mocked API responses verified an interrupted close, exact-signature recovery and both linked-order cancellations. The full unit suite passed 199 tests; 23 relevant tests passed again after the runtime dependency compatibility pin.

The `rpc-websockets` UUID dependency is pinned to a CommonJS-compatible release because Vercel's function module loader could not load its newer ESM-only dependency through `require`.

## Judge demo

Open the app, select **Devnet**, then **Use devnet demo wallet** in the wallet dialog. The disposable demo wallet signs supported GMTrade actions after review and simulation. Visitors do not need a browser wallet. The private key stays in a server environment variable; never fund this public demo wallet with real assets.

The wallet selection survives refresh. Disconnect it before switching to a personal wallet or mainnet. A shared public wallet means another visitor can change the same positions; refresh before reviewing an action. Closing a position consumes that test fixture, and pending requests still require the venue keeper to execute them.

GMTrade provides public devnet execution. Phoenix and the Solflare view provide public mainnet reads and venue handoff; their native test execution requires the separate local LiteSVM service documented in `local-phoenix/README.md`. Vercel does not run that local service. Sample mode is simulated and is labeled separately.

## Server configuration

Set these in Vercel Project Settings → Environment Variables before deploying:

- `PLAN_SIGNING_SECRET`: at least 32 random bytes of text, stable across function instances. Authenticates the exact simulated transaction and review. Generate it with the command in `.env.example`.
- `DEMO_DEVNET_KEYPAIR`: optional disposable devnet keypair as a JSON byte array or base58. Enables the hosted judge signer. Keep it server only, never prefix it with `VITE_`.
- `SOLANA_DEVNET_RPC_URL`: optional dedicated devnet RPC, default public Solana devnet.
- `SOLANA_RPC_URL`: optional dedicated mainnet RPC for portfolio reads.

The server verifies the RPC genesis identity. Demo signing rejects mainnet actions and other owners. Authenticated plan tokens carry the simulated bytes across Vercel instances; the client records the signed transaction and signature before relay, so retries check that signature rather than generate another action. An expired review cannot authorize a new submission.

The Vercel function explicitly includes the official GMTrade SDK WASM files and has a 60 second duration limit. Static pages use Vite's `dist` output, with the API routed to `api/index.ts`.

## Development and deployment

```sh
npm ci
npm test
npm run build
npm run dev
```

Copy `.env.example` to `.env` for local configuration. The local Phoenix service is optional and has its own install and startup instructions.

```sh
vercel link --project exitguard --scope fens-projects-23f5f1d2
vercel --prod
```

Environment files, deployment secrets, local work products and dependencies are ignored by Git. `.vercelignore` also keeps local runtime fixtures and test evidence out of the server deployment. Their source and verification evidence remain in the repository for reviewers.
