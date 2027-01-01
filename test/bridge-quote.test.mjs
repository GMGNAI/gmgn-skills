// Build first, then run node --test test/bridge-quote.test.mjs. No network or wallet required.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Command } from "commander";
import { registerPortfolioCommands } from "../dist/commands/portfolio.js";

const sol = { chainId: "solana:mainnet", address: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", decimals: 6 };
const base = { chainId: "evm:8453", address: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", decimals: 6 };

const eth = { chainId: "evm:1", address: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48", decimals: 6 };
const assets = { sol, base, eth };

async function preview(t, { from = "sol", to = "base", amount = "25.123456", target, change, provider = "bitpont" } = {}) {
  const cmd = new Command().exitOverride().configureOutput({ writeErr() {} });
  registerPortfolioCommands(cmd);
  const output = t.mock.method(console, "log", () => {});
  const source = assets[from];
  const destination = assets[to];
  const request = t.mock.method(globalThis, "fetch", async (url, opts) => {
    assert.equal(url, "https://www.bitpont.com/api/v1/agent/bridge/quote");
    assert.equal(opts.redirect, "error");
    assert.equal(opts.method, "POST");
    assert.equal(opts.cache, "no-store");
    assert.equal(opts.credentials, "omit");
    assert.deepEqual(opts.headers, { "Content-Type": "application/json" });
    assert.deepEqual(JSON.parse(opts.body), {
      sourceChain: source.chainId, from: source.address, destinationChain: destination.chainId, to: destination.address,
      amount: "25123456", slippageBps: 50,
    });
    const data = {
      provider: "debridge", executable: false, submitted: false, amount: "25123456", source, destination,
      expiresAt: Date.now() + 30000, outAmount: "24000000", minOut: "23900000", reviewUrl: "https://untrusted.invalid",
      fee: { state: "quoted", sourceAsset: source.address, chainId: source.chainId,
        expectedBaseUnits: "100493", bps: 40, basis: "source-input" },
      additionalSourceFee: from !== "sol" ? { symbol: "ETH", decimals: 18, amount: "1000000000000000" } : null,
    };
    const result = { resource: "agent.bridgeQuote", state: "available", servedAt: Date.now(), data };
    change?.(data, result);
    return Response.json(result);
  });
  const args = ["portfolio", "bridge-quote", "--from", from, "--to", to, "--usdc", amount, "--raw"];
  if (provider) args.push("--provider", provider);
  if (target !== undefined) args.push("--target-usdc", target);
  try {
    await cmd.parseAsync(args, { from: "user" });
  } finally {
    assert.equal(request.mock.callCount(), change || output.mock.callCount() ? 1 : 0);
  }
  return JSON.parse(output.mock.calls[0].arguments[0]);
}

test("Solana to Base returns a local link, exact amount and included fee", async t => {
  const q = await preview(t);
  assert.equal(q.input_usdc, "25.123456");
  assert.equal(q.minimum_usdc, "23.9");
  assert.equal(q.included_fee_usdc, "0.100493");
  assert.equal(q.additional_source_fee, null);
  assert.equal("shortfall_usdc" in q, false);
  assert.equal(q.review_url, "https://www.bitpont.com/bridge/solana/usdc/base/usdc/");
});

for (const [from, to, path] of [
  ["eth", "base", "ethereum/usdc/base"], ["base", "eth", "base/usdc/ethereum"],
  ["sol", "eth", "solana/usdc/ethereum"], ["eth", "sol", "ethereum/usdc/solana"],
]) {
  test(`quotes native USDC from ${from} to ${to} with the matching hosted market`, async t => {
    const q = await preview(t, { from, to });
    assert.equal(q.additional_source_fee, from === "sol" ? null : "0.001 ETH");
    assert.equal(q.review_url, `https://www.bitpont.com/bridge/${path}/usdc/`);
  });
}

for (const [target, shortfall] of [["23.900001", "0.000001"], ["23.9", "0"], ["20", "0"],
  ["99999999999999.999999", "99999999999976.099999"]]) {
  test(`compares the minimum against ${target} locally without sending the target`, async t => {
    const q = await preview(t, { target });
    assert.equal(q.target_usdc, target);
    assert.equal(q.shortfall_usdc, shortfall);
  });
}

test("rejects fractional micro-USDC targets before fetching", t =>
  assert.rejects(preview(t, { target: "23.9000001" }), /--target-usdc must be/));

test("Base to Solana keeps the native source fee separate", async t => {
  const q = await preview(t, { from: "base", to: "sol" });
  assert.equal(q.additional_source_fee, "0.001 ETH");
  assert.equal(q.review_url, "https://www.bitpont.com/bridge/base/usdc/solana/usdc/");
});

test("a fast local clock does not reject a fresh quote or change its UTC deadline", async t => {
  const servedAt = Date.now() - 120_000;
  const q = await preview(t, { change(data, result) {
    result.servedAt = servedAt;
    data.expiresAt = servedAt + 30_000;
  } });
  assert.equal(q.expires_at, new Date(servedAt + 30_000).toISOString());
});

test("a slow local clock cannot revive a quote that expired before it was served", t =>
  assert.rejects(preview(t, { change(data, result) {
    result.servedAt = Date.now() + 120_000;
    data.expiresAt = result.servedAt - 1;
  } }), /expired/));

test("rejects a quote when the request consumed its remaining lifetime", t => {
  let elapsed = 0;
  t.mock.method(performance, "now", () => elapsed);
  return assert.rejects(preview(t, { change(data, result) {
    data.expiresAt = result.servedAt + 1500;
    elapsed = 1500;
  } }), /expired/);
});

for (const opts of [{ to: "sol" }, { to: "bsc" }, { provider: "" }, { provider: "other" },
  { amount: "0.000000" }, { amount: "1e2" }, { amount: "0.0000001" }]) {
  test("reject before fetching " + JSON.stringify(opts), t => assert.rejects(preview(t, opts), /--usdc|different|--to|--provider/));
}

for (const [label, change] of Object.entries({
  expired: q => q.expiresAt = Date.now() - 1,
  missingServerTime: (_, result) => delete result.servedAt,
  invalidServerTime: (_, result) => result.servedAt = "unknown",
  zeroServerTime: (_, result) => result.servedAt = 0,
  stale: (_, result) => result.freshness = "stale",
  implausibleLifetime: (q, result) => q.expiresAt = result.servedAt + 300_001,
  asset: q => q.destination = { ...base, address: sol.address },
  input: q => q.amount = "1000",
  executable: q => q.executable = true,
  minimum: q => q.minOut = "25000000",
  fee: q => q.fee.expectedBaseUnits = "999",
  warning: q => q.warning = "unverified",
})) {
  test("reject inconsistent quote " + label, t => assert.rejects(preview(t, { change }), /mismatched|Inconsistent/));
}
