import { describe, expect, it } from "vitest";
import { SUPPORTED_ASSETS } from "@/config/assets";
import { SWAP_VENUES } from "@/config/execution";
import { HISTORY_MAX, HISTORY_PAGE_SIZE } from "@/config/monitoring";
import { venueTokens } from "@/lib/execution";
import { checkSentTransaction, isOpenStatus, parseHistoryQuery, pendingExpired, receiptFeeWei, tokenAssetAt } from "@/lib/monitoring";

const venue = SWAP_VENUES.testnet!;
const tokens = venueTokens(venue, SUPPORTED_ASSETS.testnet);
const OPERATOR = "0x00000000000000000000000000000000000000a1";

describe("monitoring helpers", () => {
  it("expires pending after 30 minutes", () => {
    const since = new Date("2026-12-13T10:00:00Z");
    expect(pendingExpired(since, new Date("2026-12-13T10:29:59Z"))).toBe(false);
    expect(pendingExpired(since, new Date("2026-12-13T10:30:00Z"))).toBe(true);
  });

  it("knows open statuses and the fee paid", () => {
    expect(isOpenStatus("pending")).toBe(true);
    expect(isOpenStatus("not-found")).toBe(true);
    expect(isOpenStatus("confirmed")).toBe(false);
    expect(receiptFeeWei({ gasUsed: BigInt(21_000), effectiveGasPrice: BigInt(2) })).toBe(BigInt(42_000));
    expect(receiptFeeWei({})).toBe(BigInt(0));
  });

  it("finds ERC-20 assets by contract, never WETH", () => {
    expect(tokenAssetAt(tokens.USDG.toUpperCase().replace("0X", "0x"), tokens, venue)).toBe("USDG");
    expect(tokenAssetAt(venue.weth, tokens, venue)).toBeNull();
  });

  it("checks a sent transaction's sender and target", () => {
    expect(checkSentTransaction({ from: OPERATOR, to: venue.router }, OPERATOR, "swap", venue, tokens)).toEqual({ ok: true });
    expect(checkSentTransaction({ from: OPERATOR, to: OPERATOR }, OPERATOR, "swap", venue, tokens)).toEqual({ ok: true });
    expect(checkSentTransaction({ from: OPERATOR, to: tokens.USDG }, OPERATOR, "approval", venue, tokens)).toEqual({ ok: true });
    expect(checkSentTransaction({ from: OPERATOR, to: tokens.USDG }, OPERATOR, "swap", venue, tokens)).toMatchObject({ ok: false });
    expect(checkSentTransaction({ from: OPERATOR, to: venue.router }, OPERATOR, "approval", venue, tokens)).toMatchObject({ ok: false });
    expect(checkSentTransaction({ from: venue.router, to: venue.router }, OPERATOR, "swap", venue, tokens)).toMatchObject({ ok: false });
  });

  it("parses history filters with safe fallbacks", () => {
    expect(parseHistoryQuery(new URLSearchParams(""))).toEqual({ configurationId: null, status: null, limit: HISTORY_PAGE_SIZE });
    expect(parseHistoryQuery(new URLSearchParams("configurationId=cfg-1&status=pending&limit=40"))).toEqual({
      configurationId: "cfg-1",
      status: "pending",
      limit: 40,
    });
    expect(parseHistoryQuery(new URLSearchParams("status=weird&limit=9999"))).toEqual({ configurationId: null, status: null, limit: HISTORY_MAX });
    expect(parseHistoryQuery(new URLSearchParams("limit=-3")).limit).toBe(HISTORY_PAGE_SIZE);
  });
});
