# Changelog

All notable public changes to **GMGN OpenAPI** contracts, rate-limiting policies, and **gmgn-cli / Skills** are documented in this file.

Machine-readable OpenAPI 3.1 specifications are available at:
- `https://openapi.gmgn.ai/openapi.json`
- `https://openapi.gmgn.ai/openapi.yaml`

---

## [Unreleased]

> Server-side OpenAPI entries below are staged ahead of production rollout and will be dated once live in production. All changes are additive / non-breaking (`L0`).

### OpenAPI — Specification & Discovery

- **Public OpenAPI 3.1.0 specification endpoints:** Exposed unauthenticated, read-only `GET /openapi.json` and `GET /openapi.yaml` (`Cache-Control: public, max-age=300`) covering active HTTP routes, request/response schemas, authentication modes (`x-auth-mode`), and rate-limit weights (`x-rate-limit-weight`).

### OpenAPI — Rate Limiting & Quota Visibility

- **Lowered Paid (`plus` / `pro`) trade and tracking weights** (Free-tier plan gates preserved):
  - `GET /v1/trade/quote`: Paid weight reduced to `3` (Free remains `403 PLAN_UPGRADE_REQUIRED`).
  - `GET /v1/trade/follow_wallet`: Paid weight reduced to `3` (Free remains `403 PLAN_UPGRADE_REQUIRED`).
  - `GET /v1/trade/query_order`: Paid weight reduced to `2` (Free remains `5`).
- **Smooth `429` for Paid tiers (no account ban or rolling extension):** `plus` and `pro` callers that exceed leaky-bucket capacity now receive smooth `429 RATE_LIMIT_EXCEEDED` responses with exact refill `Retry-After` / `X-RateLimit-Reset` (`reset_at`), with no account-level cooldown ban or 5-second rolling ban extension. Free and Demo tiers retain existing cooldown ban protections (`RATE_LIMIT_BANNED` / `RATE_LIMIT_BANNED_MAX`).
- **Dedicated ban-exempt order cancellation lane:** `POST /v1/trade/strategy/cancel` now runs on a dedicated per-user leaky bucket (weight `1`; `rate/capacity`: Free `5/10`, Plus `20/40`, Pro `50/100`) that bypasses the main bucket and account bans so resting strategy orders can always be cancelled.
- **New read-only quota inspection endpoint (`GET /v1/user/quota`):** Added API-key authenticated `GET /v1/user/quota` (weight `1`, read-only) returning the caller's resolved `tier`, `degraded` state, bucket `scope`, main-bucket `rate`/`capacity`/`remaining`, `ban` state, `dedicated_lanes` limits (`strategy_cancel`, `gas_price`, `kline_1s`, `multi_swap_bundle`), and effective per-route weights/availability (`endpoints`).
- **Expanded rate-limit response headers (CORS-exposed):** Added `X-RateLimit-Cost` (actual weight charged for the caller's tier) and `X-RateLimit-Tier` alongside `X-RateLimit-Limit` and `X-RateLimit-Remaining`, consistently emitted across both standard routes and dedicated lanes (`1s` K-line, `GET /v1/trade/gas_price`, `POST /v1/trade/strategy/cancel`, and `POST /v1/trade/multi_swap` bundle checks).

### OpenAPI — Data Contracts

- **`GET /v1/user/info` additive balance fields:** Preserved raw smallest-unit integer string `wallets[].balances[].balance` for full backward compatibility, and added:
  - `wallets[].balance_status`: `ok` | `unavailable` | `unsupported_chain` (distinguishes genuine zero-balance wallets from temporarily degraded upstream balance lookups).
  - `wallets[].balances[].decimals`: integer token decimal places.
  - `wallets[].balances[].ui_balance`: human-readable decimal balance string shifted by `decimals`.
  - `wallets[].balances[].usd_value`: estimated USD valuation (`1:1` for USD stablecoins, `"0"` for zero balances, `ui_balance × live native price` for native gas tokens; empty string `""` when price is temporarily unavailable).
- **`GET /v1/token/info` optional native token price:** Added best-effort `data.native_token_usd_price` (decimal string, omitted when temporarily unavailable) to support quoting and position sizing without a separate gas-price call.
- **`rug_ratio: 0` interpretation note:** Clarified that `rug_ratio: 0` on market and token endpoints may indicate either genuinely low rug risk or an uncomputed/unavailable score for a token or chain, and should always be evaluated alongside other security signals.

### Skills & Documentation

- Updated `docs/cli-usage.md` and `skills/*/SKILL.md` to document updated Paid trade/tracking weights, Paid smooth `429` vs Free/Demo cooldown ban behavior, the dedicated `strategy/cancel` lane, `X-RateLimit-Cost`/`X-RateLimit-Tier` headers, `portfolio info` (`GET /v1/user/info`) response fields, `token info` `native_token_usd_price`, and `rug_ratio: 0` guidance.
