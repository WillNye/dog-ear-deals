// @vitest-environment node
import { expect, it } from "vitest";
import * as core from "./index";

const FUNCTIONS = ["transliterate","normalizeTitle","normalizeAuthors","canonicalMatchTitle","creditedAuthors",
  "levenshteinRatio","isMatchingAuthors","searchText","searchTerms","matchesSearch","matchKey","formatKey",
  "observationKey","exactKey","encodeBookKey","decodeBookKey","BookMatchIndex","parseCsv","detectExportKind",
  "parseExport","diffExports","defaultExportName","toMinor","fromMinor","formatMoney","formatDisplayPrice",
  "convert","ratesAt","toDisplayPrice","fxFromResponse","defaultCriteria","rebaseCriteria","validateCriteria",
  "discountPct","isQualifying","toOffer","postProcess","applyAudiblePlus","normalizeListPrices","applyWhispersync",
  "applyKindleUnlimited","applyKoboPlus","planObservationWrites","priceSummary","buildTbr","enrichmentNeeds"] as const;

it("exports every contract §2.4 function", () => {
  for (const n of FUNCTIONS) expect(typeof (core as Record<string, unknown>)[n], n).toBe("function");
});
it("does not export test helpers or CSV internals", () => {
  for (const n of ["loadGolden", "readCsv", "sniffDelimiter"]) expect(n in core, n).toBe(false);
});
