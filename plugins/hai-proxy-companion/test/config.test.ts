import { describe, expect, test } from "bun:test";
import { parseWarningPercentages } from "../src/config.ts";

describe("parseWarningPercentages", () => {
	test("parses the string setting form", () => {
		expect(parseWarningPercentages("[50, 80]")).toEqual([50, 80]);
	});
	test("accepts legacy array overrides", () => {
		expect(parseWarningPercentages([80, 50, 50, 0, 100])).toEqual([50, 80]);
	});
	test("falls back on invalid JSON or non-array values", () => {
		expect(parseWarningPercentages("not json")).toEqual([50, 80]);
		expect(parseWarningPercentages(undefined)).toEqual([50, 80]);
	});
});
