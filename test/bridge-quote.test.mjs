// Build first, then run node --test test/bridge-quote.test.mjs. No network or wallet required.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Command } from "commander";
import { registerPortfolioCommands } from "../dist/commands/portfolio.js";

const sol = { chainId: "solana:mainnet", address: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", decimals: 6 };
const base = { chainId: "evm:8453", address: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", decimals: 6 };

async function preview(t, { from = "sol", to = "base", amount = "25.123456", change, provider = "bitpont" } = {}) {
  const cmd = new Command().exitOverride().configureOutput({ writeErr() {} });
  registerPortfolioCommands(cmd);
  const output = t.mock.method(console, "log", () => {});
  const source = from === "sol" ? sol : base;
  const destination = from === "sol" ? base : sol;
  const request = t.mock.method(globalThis, "fetch", async (url, opts) => {
    assert.equal(url, "https://www.bitpont.com/api/v1/agent/bridge/quote");
    assert.equal(opts.redirect, "error");
    assert.equal(opts.method, "POST");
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
      additionalSourceFee: from === "base" ? { symbol: "ETH", decimals: 18, amount: "1000000000000000" } : null,
    };
    change?.(data);
    return Response.json({ resource: "agent.bridgeQuote", state: "available", data });
  });
  const args = ["portfolio", "bridge-quote", "--from", from, "--to", to, "--usdc", amount, "--raw"];
  if (provider) args.push("--provider", provider);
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
  assert.equal(q.review_url, "https://www.bitpont.com/bridge/solana/usdc/base/usdc/");
});

test("Base to Solana keeps the native source fee separate", async t => {
  const q = await preview(t, { from: "base", to: "sol" });
  assert.equal(q.additional_source_fee, "0.001 ETH");
  assert.equal(q.review_url, "https://www.bitpont.com/bridge/base/usdc/solana/usdc/");
});

for (const opts of [{ to: "sol" }, { to: "bsc" }, { provider: "" }, { provider: "other" },
  { amount: "0.000000" }, { amount: "1e2" }, { amount: "0.0000001" }]) {
  test("reject before fetching " + JSON.stringify(opts), t => assert.rejects(preview(t, opts), /--usdc|different|--to|--provider/));
}

for (const [label, change] of Object.entries({
  expired: q => q.expiresAt = Date.now() - 1,
  asset: q => q.destination = { ...base, address: sol.address },
  input: q => q.amount = "1000",
  executable: q => q.executable = true,
  minimum: q => q.minOut = "25000000",
  fee: q => q.fee.expectedBaseUnits = "999",
  warning: q => q.warning = "unverified",
})) {
  test("reject inconsistent quote " + label, t => assert.rejects(preview(t, { change }), /mismatched|Inconsistent/));
}
