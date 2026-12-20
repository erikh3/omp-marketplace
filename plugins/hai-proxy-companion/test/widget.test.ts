import { describe, expect, test } from "bun:test";
import { CompanionWidget } from "../src/widget.ts";

const theme = { fg: (_color: string, text: string) => text };

describe("CompanionWidget currency", () => {
	test("shows dollar figures without a euro sign when the rate is unset", () => {
		const widget = new CompanionWidget(theme as never, {
			sessionEstimateEur: 1.5,
			dailyEstimateEur: 2,
			monthlyEstimateEur: 3,
			dailyBudgetEur: 50,
			monthlyBudgetEur: 500,
			currency: "USD",
		});
		const line = widget.render(80)[0]!;
		expect(line).toContain("~$1.50");
		expect(line).not.toContain("€");
		expect(line).not.toContain("/50");
	});

	test("shows euro figures with budgets when the rate is set", () => {
		const widget = new CompanionWidget(theme as never, {
			sessionEstimateEur: 1.5,
			dailyEstimateEur: 2,
			monthlyEstimateEur: 3,
			dailyBudgetEur: 50,
			monthlyBudgetEur: 500,
			currency: "EUR",
		});
		const line = widget.render(80)[0]!;
		expect(line).toContain("~€1.50");
		expect(line).toContain("/50");
	});
});
