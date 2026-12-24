import { describe, expect, it } from "vitest";
import { MockAccountAggregatorAdapter, MockGstMonthlyAdapter, MockMcaAdapter, parseStatementCsv, syntheticStatementCsv, VendorError } from "../src/sources";

describe("data source mocks", () => {
  it("the uploaded statement, the Account Aggregator and GST agree for the same borrower", async () => {
    const seed = "27AAACC1001A1Z5";
    const gst = await new MockGstMonthlyAdapter().monthly(seed);
    const aa = await new MockAccountAggregatorAdapter().statements({ salesSeed: seed });
    const parsed = parseStatementCsv(syntheticStatementCsv(seed));
    expect(parsed.problems).toEqual([]);
    expect(parsed.months.map((m) => m.creditsPaise)).toEqual(aa.months.map((m) => m.creditsPaise));
    const gstTotal = gst.months.reduce((a, m) => a + BigInt(m.paise), 0n);
    const bankTotal = aa.months.reduce((a, m) => a + BigInt(m.creditsPaise), 0n);
    expect(Number(bankTotal) / Number(gstTotal)).toBeCloseTo(1.12, 2);
  });
  it("an outage raises a vendor error", async () => {
    await expect(new MockGstMonthlyAdapter().monthly("99AAACC1001A1Z5")).rejects.toBeInstanceOf(VendorError);
    await expect(new MockMcaAdapter().company({ legalName: "Outage Industries", salesSeed: "x" })).rejects.toBeInstanceOf(VendorError);
  });
  it("the statement parser reads DD/MM/YYYY dates, amounts with commas and reports bad rows", () => {
    const r = parseStatementCsv('Date,Narration,Debit,Credit,Balance\n05/04/2026,Receipt,,"1,00,000.50",5\n06/04/2026,Payment,250,,4\nnot-a-date,x,1,,1\n07/05/2026,Receipt,,abc,1');
    expect(r.months).toEqual([{ month: "2026-04", creditsPaise: "10000050", debitsPaise: "25000", closingPaise: "400", bounces: 0 }]);
    expect(r.problems).toHaveLength(2);
  });
});
