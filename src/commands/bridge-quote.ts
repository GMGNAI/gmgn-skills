import { Command, Option } from "commander";
import { printResult } from "../output.js";

const networks = {
  sol: { chainId: "solana:mainnet", address: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", slug: "solana" },
  base: { chainId: "evm:8453", address: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", slug: "base" },
  eth: { chainId: "evm:1", address: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48", slug: "ethereum" },
};
type Network = keyof typeof networks;
type Route = { from: Network; to: Network; usdc: string; targetUsdc?: string; raw?: boolean };
const origin = "https://www.bitpont.com";

function units(value: string, option: string): string {
  if (!/^(0|[1-9]\d{0,13})(\.\d{1,6})?$/.test(value) || !/[1-9]/.test(value)) {
    throw new Error(`${option} must be a positive decimal with at most six fractional digits.`);
  }
  const [whole, fraction = ""] = value.split(".");
  return BigInt(whole + fraction.padEnd(6, "0")).toString();
}

function decimal(value: unknown, precision = 6): string {
  if (typeof value !== "string" || !/^\d{1,78}$/.test(value)) throw new Error("Invalid bridge amount.");
  const digits = value.padStart(precision + 1, "0");
  const fraction = digits.slice(-precision).replace(/0+$/, "");
  return digits.slice(0, -precision) + (fraction ? "." + fraction : "");
}

function matches(asset: { chainId?: string; address?: string; decimals?: number } | null, network: Network) {
  return asset?.chainId === networks[network].chainId && asset.address === networks[network].address && asset.decimals === 6;
}

async function quote({ from, to, usdc, targetUsdc }: Route) {
  if (from === to) throw new Error("Select different source and destination networks.");
  const amount = units(usdc, "--usdc");
  const target = targetUsdc === undefined ? undefined : units(targetUsdc, "--target-usdc");
  const source = networks[from], destination = networks[to];
  const body = {
    sourceChain: source.chainId, from: source.address,
    destinationChain: destination.chainId, to: destination.address,
    amount, slippageBps: 50,
  };
  // Keep the third-party request independent of GMGN credentials and the signed trading client.
  const started = performance.now();
  const response = await fetch(origin + "/api/v1/agent/bridge/quote", {
    method: "POST", cache: "no-store", redirect: "error", credentials: "omit", signal: AbortSignal.timeout(10_000),
    headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  if (response.status !== 200) throw new Error(`Bitpont quote unavailable (HTTP ${response.status}).`);
  const result = await response.json().catch(() => { throw new Error("Invalid Bitpont quote response."); });
  const q = result?.data;
  // Both timestamps use the server clock. Deduct the full round trip conservatively.
  const elapsed = performance.now() - started;
  if (result?.resource !== "agent.bridgeQuote" || result.state !== "available" || result.freshness === "stale" ||
      q?.executable !== false || q.submitted !== false || q.provider !== "debridge" || q.warning ||
      !matches(q.source, from) || !matches(q.destination, to) || q.amount !== amount ||
      !Number.isSafeInteger(result.servedAt) || result.servedAt <= 0 ||
      !Number.isSafeInteger(q.expiresAt) || q.expiresAt - result.servedAt <= elapsed ||
      q.expiresAt - result.servedAt > 300_000) {
    throw new Error("Missing, expired or mismatched Bitpont quote.");
  }
  const estimate = decimal(q.outAmount), minimum = decimal(q.minOut);
  const fee = q.fee, extra = q.additionalSourceFee;
  if (BigInt(q.minOut) <= 0n || BigInt(q.minOut) > BigInt(q.outAmount) ||
      fee?.state !== "quoted" || fee.chainId !== source.chainId || fee.sourceAsset !== source.address ||
      fee.basis !== "source-input" || !Number.isInteger(fee.bps) || fee.bps < 0 || fee.bps > 10000 ||
      (extra != null && (from === "sol" || extra.symbol !== "ETH" || extra.decimals !== 18))) {
    throw new Error("Inconsistent bridge output or fees.");
  }
  const includedFee = decimal(fee.expectedBaseUnits);
  if (BigInt(fee.expectedBaseUnits) !== BigInt(amount) * BigInt(fee.bps) / 10_000n) {
    throw new Error("Inconsistent source fee.");
  }
  // Compare only the quoted minimum. The target stays local and never changes the input.
  const gap = target === undefined ? 0n : BigInt(target) - BigInt(q.minOut);
  return {
    provider: "bitpont", route: "debridge", quote_only: true, from, to, input_usdc: decimal(amount),
    estimated_usdc: estimate, minimum_usdc: minimum, slippage_bps: body.slippageBps,
    ...(target === undefined ? {} : {
      target_usdc: decimal(target), shortfall_usdc: gap > 0n ? decimal(gap.toString()) : "0",
    }),
    included_fee_usdc: includedFee, fee_bps: fee.bps,
    additional_source_fee: extra == null ? null : decimal(extra.amount, 18) + " ETH",
    expires_at: new Date(q.expiresAt).toISOString(),
    notice: "Gas is excluded. A null source fee is unknown. Review a new quote and recipient in your own wallet.",
    review_url: `${origin}/bridge/${source.slug}/usdc/${destination.slug}/usdc/`,
  };
}

export function registerBridgeQuote(portfolio: Command): void {
  portfolio.command("bridge-quote").allowExcessArguments(false)
    .description("Preview native USDC funding via Bitpont. Sends networks and amount only. No signing.")
    .addOption(new Option("--provider <name>", "External quote service").choices(["bitpont"]).makeOptionMandatory())
    .addOption(new Option("--from <chain>", "Source network").choices(Object.keys(networks)).makeOptionMandatory())
    .addOption(new Option("--to <chain>", "Destination network").choices(Object.keys(networks)).makeOptionMandatory())
    .requiredOption("--usdc <amount>", "USDC in display units")
    .option("--target-usdc <amount>", "Compare the minimum with a destination amount locally")
    .option("--raw", "Output raw JSON")
    .action(async (opts: Route) => { printResult(await quote(opts), opts.raw); });
}
