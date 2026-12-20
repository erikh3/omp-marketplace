import { getPluginSettings } from "@oh-my-pi/pi-coding-agent/extensibility/plugins";

export interface CompanionConfig {
	enabled: boolean;
	proxyHost: string;
	proxyPort: number;
	dailyBudgetEur: number;
	monthlyBudgetEur: number;
	warningPercentages: readonly number[];
	contextGrowthWarningTokens: number;
	/** EUR per USD. Unset means display estimates in USD and skip EUR budget comparisons. */
	usdToEurRate?: number;
}

export const DEFAULT_CONFIG: CompanionConfig = {
	enabled: true,
	proxyHost: "localhost",
	proxyPort: 6655,
	dailyBudgetEur: 50,
	monthlyBudgetEur: 500,
	warningPercentages: [50, 80],
	contextGrowthWarningTokens: 100_000,
};

function positiveNumber(value: unknown, fallback: number): number {
	return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
}

/** Parse warning percentages from the string setting form or a legacy array override. */
export function parseWarningPercentages(value: unknown): readonly number[] {
	let raw: unknown = value;
	if (typeof value === "string") {
		try {
			raw = JSON.parse(value) as unknown;
		} catch {
			return DEFAULT_CONFIG.warningPercentages;
		}
	}
	if (!Array.isArray(raw)) return DEFAULT_CONFIG.warningPercentages;
	const valid = raw.filter((entry): entry is number => typeof entry === "number" && entry > 0 && entry < 100);
	return valid.length > 0 ? [...new Set(valid)].sort((left, right) => left - right) : DEFAULT_CONFIG.warningPercentages;
}

export async function loadConfig(cwd: string = process.cwd()): Promise<CompanionConfig> {
	const settings = await getPluginSettings("hai-proxy-companion", cwd);
	const usdToEurRate = settings["usdToEurRate"];
	return {
		enabled: settings["enabled"] !== false,
		proxyHost: typeof settings["proxyHost"] === "string" && settings["proxyHost"].length > 0 ? settings["proxyHost"] : DEFAULT_CONFIG.proxyHost,
		proxyPort: positiveNumber(settings["proxyPort"], DEFAULT_CONFIG.proxyPort),
		dailyBudgetEur: positiveNumber(settings["dailyBudgetEur"], DEFAULT_CONFIG.dailyBudgetEur),
		monthlyBudgetEur: positiveNumber(settings["monthlyBudgetEur"], DEFAULT_CONFIG.monthlyBudgetEur),
		warningPercentages: parseWarningPercentages(settings["warningPercentages"]),
		contextGrowthWarningTokens: positiveNumber(settings["contextGrowthWarningTokens"], DEFAULT_CONFIG.contextGrowthWarningTokens),
		...(typeof usdToEurRate === "number" && Number.isFinite(usdToEurRate) && usdToEurRate > 0 ? { usdToEurRate } : {}),
	};
}
