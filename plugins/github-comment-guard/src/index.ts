/**
 * github-comment-guard: blocks the AI agent from creating pull request reviews
 * and from replying to human-authored GitHub comments. Replies are allowed only
 * for bot-authored comments.
 *
 * Gate is on by default. `/github-comment-gate` toggles it; `status` inspects it.
 * State persistence is configurable through the plugin's `persistGateState` setting.
 */

import type {
  ExtensionAPI,
  ExtensionCommandContext,
  ToolCallEvent,
} from "@oh-my-pi/pi-coding-agent";
import { getAgentDir } from "@oh-my-pi/pi-coding-agent";
import { getPluginSettings } from "@oh-my-pi/pi-coding-agent/extensibility/plugins";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

interface StatusTheme {
  fg: (color: string, text: string) => string;
  bold: (text: string) => string;
  bg: (color: string, text: string) => string;
  symbols: {
    icon(name: string): string;
    symbol(key: string): string;
  };
}

function visibleWidth(text: string): number {
  return Bun.stringWidth(text, { countAnsiEscapeCodes: false, ambiguousIsNarrow: true });
}

/** Render the gate status card with border, customMessageBg fill, and one-space padding. */
export function statusCardLines(enabled: boolean, persistGateState: boolean, theme: StatusTheme): string[] {
  const mode = persistGateState ? "persistent" : "session-only";
  const shield = theme.symbols.icon("shield");
  const header = theme.fg(enabled ? "success" : "warning",
    theme.bold(`${shield ? `${shield} ` : ""}GitHub gate ${enabled ? "ON" : "OFF"}`));
  const restricted = theme.fg(enabled ? "muted" : "success",
    `${enabled ? (theme.symbols.symbol("status.disabled") || "✗") : (theme.symbols.symbol("status.success") || "✓")} ${enabled ? "Blocked" : "Allowed"}`);
  const allowed = theme.fg("success", `${theme.symbols.symbol("status.success") || "✓"} Allowed`);
  const content = [
    `${header}  ${theme.fg("customMessageText", mode)}`,
    `${restricted}  ${theme.fg("customMessageText", "Reviews, human replies")}`,
    `${allowed}  ${theme.fg("customMessageText", "Bot replies, top-level comments")}`,
  ];
  const innerWidth = Math.max(...content.map(visibleWidth)) + 2;
  const border = (char: string) => theme.fg("borderMuted", char);
  const lines = [`${border("╭")}${border("─".repeat(innerWidth))}${border("╮")}`];
  for (const line of content) {
    const padded = `${line}${" ".repeat(innerWidth - 1 - visibleWidth(line))}`;
    lines.push(`${border("│")} ${theme.bg("customMessageBg", padded)}${border("│")}`);
  }
  lines.push(`${border("╰")}${border("─".repeat(innerWidth))}${border("╯")}`);
  return lines;
}

// ─── State persistence ────────────────────────────────────────────────────────

interface GateState {
  gateEnabled: boolean;
}

function loadState(): GateState {
  const path = join(getAgentDir(), "github-comment-guard.json");
  if (!existsSync(path)) return { gateEnabled: true };
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
    if (
      parsed !== null &&
      typeof parsed === "object" &&
      !Array.isArray(parsed) &&
      typeof (parsed as Record<string, unknown>)["gateEnabled"] === "boolean"
    ) {
      return { gateEnabled: (parsed as Record<string, unknown>)["gateEnabled"] as boolean };
    }
  } catch {
    // ignore; fall through to default
  }
  return { gateEnabled: true };
}

function saveState(state: GateState): void {
  writeFileSync(
    join(getAgentDir(), "github-comment-guard.json"),
    JSON.stringify(state, null, 2) + "\n",
    "utf8",
  );
}

// ─── GitHub API helpers ───────────────────────────────────────────────────────

/** Repository must be owner/repo with no shell metacharacters. */
export function isValidRepo(repo: string): boolean {
  return /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo);
}

/** Comment ID must be numeric. */
export function isValidCommentId(commentId: number | string): boolean {
  return typeof commentId === "number"
    ? Number.isInteger(commentId) && commentId >= 0
    : /^\d+$/.test(commentId);
}

/** Resolves the author login of a GitHub pull request review comment by its ID. */
async function getCommentAuthor(
  pi: ExtensionAPI,
  repo: string,
  commentId: number | string,
  host: string,
): Promise<string | null> {
  if (!isValidRepo(repo) || !isValidCommentId(commentId)) return null;
  try {
    const apiPath = `/repos/${repo}/pulls/comments/${commentId}`;
    const result = await pi.exec("env", [`GH_HOST=${host}`, "gh", "api", apiPath]);
    if (result.code !== 0) return null;

    const data = JSON.parse(result.stdout) as unknown;
    if (data !== null && typeof data === "object" && !Array.isArray(data)) {
      const user = (data as Record<string, unknown>)["user"];
      if (user !== null && typeof user === "object" && !Array.isArray(user)) {
        const login = (user as Record<string, unknown>)["login"];
        if (typeof login === "string") return login;
      }
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Returns true when the login belongs to a bot account.
 * Uses the GitHub user API; falls back to the [bot] suffix convention.
 * Never blocks on lookup failure. Returns false on any error.
 */
async function isBotLogin(
  pi: ExtensionAPI,
  login: string,
  host: string,
): Promise<boolean> {
  if (login.endsWith("[bot]")) return true;
  try {
    const result = await pi.exec("env", [`GH_HOST=${host}`, "gh", "api", `/users/${encodeURIComponent(login)}`]);
    if (result.code !== 0) return false;

    const data = JSON.parse(result.stdout) as unknown;
    return (
      data !== null &&
      typeof data === "object" &&
      !Array.isArray(data) &&
      (data as Record<string, unknown>)["type"] === "Bot"
    );
  } catch {
    return false;
  }
}

// ─── Tool identification ──────────────────────────────────────────────────────

/** Extracts reply context from the GitHub MCP reply tool's current schema. */
function extractMcpReply(
  input: Record<string, unknown>,
): { repo: string; commentId: number | string; host: string } | null {
  const owner = typeof input["owner"] === "string" ? input["owner"] : null;
  const repo = typeof input["repo"] === "string" ? input["repo"] : null;
  if (!owner || !repo) return null;

  const commentId = input["commentId"] ?? input["comment_id"];
  if (commentId === undefined || commentId === null) return null;

  return {
    repo: `${owner}/${repo}`,
    commentId: commentId as number | string,
    host: "github.tools.sap",
  };
}

/**
 * Parses a Bash command that posts a pull request review comment reply through
 * the GitHub API. Read-only API calls are ignored.
 */
function parseBashCommentReply(command: string): {
  repo: string | null;
  commentId: number | string | null;
  host: string;
} | null {
  if (!/\bgh\s+api\b/.test(command)) return null;

  const apiMatch = command.match(
    /\/repos\/([^/\s"']+\/[^/\s"']+)\/pulls\/\d+\/comments\/(\d+)\/replies\b/,
  );
  if (!apiMatch) return null;

  const explicitlyPosts = /(?:--method|-X)\s+["']?POST\b/i.test(command);
  const implicitlyPosts = /(?:^|\s)(?:-f|-F|--field|--raw-field)(?:\s|=)/.test(command);
  if (!explicitlyPosts && !implicitlyPosts) return null;

  const hostMatch = command.match(/GH_HOST=["']?([^\s"']+)["']?/);
  return {
    repo: apiMatch[1]!,
    commentId: parseInt(apiMatch[2]!, 10),
    host: hostMatch ? hostMatch[1]! : "github.com",
  };
}

/** Detect Bash review creation or submission: `gh pr review` or a POST to /pulls/<n>/reviews. */
export function isBashReviewCreation(command: string): boolean {
  if (/\bgh\s+pr\s+review\b/.test(command)) return true;
  if (!/\/pulls\/\d+\/reviews\b/.test(command)) return false;
  const explicitlyPosts = /(?:--method|-X)\s+["']?POST\b/i.test(command);
  const implicitlyPosts = /(?:^|\s)(?:-f|-F|--field|--raw-field)(?:\s|=)/.test(command);
  return explicitlyPosts || implicitlyPosts;
}

function blockNewReview(): { block: true; reason: string } {
  return {
    block: true,
    reason: "github-comment-guard: creating or submitting pull request reviews is blocked while the bot-comment-only gate is active. Use /github-comment-gate off to disable.",
  };
}
// ─── Core gate logic ──────────────────────────────────────────────────────────

async function checkAndBlock(
  pi: ExtensionAPI,
  repo: string | null,
  commentId: number | string | null,
  host: string,
): Promise<{ block: true; reason: string } | undefined> {
  if (repo === null) {
    pi.logger.info("github-comment-guard: blocked, could not determine repository");
    return {
      block: true,
      reason:
        "github-comment-guard: could not determine the repository to verify the comment author. Use /github-comment-gate off to disable the gate.",
    };
  }
  if (commentId === null) {
    pi.logger.info("github-comment-guard: blocked, could not parse comment ID");
    return {
      block: true,
      reason:
        "github-comment-guard: could not determine the original comment ID to verify the author. Use /github-comment-gate off to disable the gate.",
    };
  }
  if (!isValidRepo(repo) || !isValidCommentId(commentId)) {
    pi.logger.warn(`github-comment-guard: blocked, invalid repo or comment ID: ${repo}#${commentId}`);
    return {
      block: true,
      reason:
        "github-comment-guard: invalid repository or comment ID. Use /github-comment-gate off to disable the gate.",
    };
  }

  const authorLogin = await getCommentAuthor(pi, repo, commentId, host);
  if (authorLogin === null) {
    pi.logger.warn(
      `github-comment-guard: could not resolve comment author for ${repo}#${commentId}; blocking`,
    );
    return {
      block: true,
      reason:
        "github-comment-guard: comment author lookup failed. The bot-comment-only gate is active. Use /github-comment-gate off to disable.",
    };
  }

  const isBot = await isBotLogin(pi, authorLogin, host);
  if (isBot) {
    pi.logger.debug(`github-comment-guard: allowed, @${authorLogin} is a bot`);
    return undefined;
  }

  pi.logger.info(
    `github-comment-guard: blocked reply to human @${authorLogin} on ${repo}#${commentId}`,
  );
  return {
    block: true,
    reason: `github-comment-guard: @${authorLogin} is a human author. The bot-comment-only gate is active. Use /github-comment-gate off to disable.`,
  };
}

// ─── Plugin entry point ───────────────────────────────────────────────────────

export default async function commentGuard(
  pi: ExtensionAPI,
  options?: {
    state?: GateState;
    persistGateState?: boolean;
    saveGateState?: (state: GateState) => void;
  },
): Promise<void> {
  const persistGateState = options?.persistGateState
    ?? (await getPluginSettings("github-comment-guard", process.cwd()))["persistGateState"] !== false;
  const state = options?.state ?? (persistGateState ? loadState() : { gateEnabled: true });
  const persist = options?.saveGateState ?? saveState;
  pi.logger.info(`github-comment-guard: loaded, gate=${state.gateEnabled ? "on" : "off"}`);

  pi.registerMessageRenderer<{ gateEnabled: boolean }>("github-comment-gate-state", (message, _options, theme) => ({
    render: () => {
      const shield = theme.symbols.icon("shield");
      return [theme.fg(message.details?.gateEnabled ? "success" : "warning",
        `${shield ? `${shield} ` : ""}GitHub gate ${message.details?.gateEnabled ? "on" : "off"}.`)];
    },
  }));
  pi.registerMessageRenderer<{ gateEnabled: boolean; persistGateState: boolean }>("github-comment-gate-status", (message, _options, theme) => ({
    render: () => statusCardLines(message.details?.gateEnabled ?? false, message.details?.persistGateState ?? false, theme as unknown as StatusTheme),
  }));

  pi.registerCommand("github-comment-gate", {
    description: "Toggle the GitHub comment gate, showing status when enabled, or use on | off | status",
    getArgumentCompletions(prefix) {
      if (!prefix || /\s/.test(prefix)) return null;
      const matches = ["on", "off", "status"]
        .filter(value => value.startsWith(prefix.toLowerCase()))
        .map(value => ({ value, label: value }));
      return matches.length ? matches : null;
    },
    handler: async (args: string, ctx: ExtensionCommandContext): Promise<void> => {
      const arg = args.trim().toLowerCase();
      const command = arg === "" ? (state.gateEnabled ? "off" : "on") : arg;
      if (command !== "on" && command !== "off" && command !== "status") {
        ctx.ui.notify("Usage: /github-comment-gate [on | off | status]", "warning");
        return;
      }

      if (command !== "status") {
        state.gateEnabled = command === "on";
        if (persistGateState) persist(state);
        pi.logger.info(`github-comment-guard: gate set to ${state.gateEnabled}`);
        pi.sendMessage({
          customType: "github-comment-gate-state",
          content: state.gateEnabled
            ? "GitHub comment gate on. Pull request reviews and replies to human comments are blocked. Replies to bot comments remain allowed."
            : "GitHub comment gate off. Pull request reviews and replies to human comments are allowed.",
          details: { gateEnabled: state.gateEnabled },
          display: true,
          attribution: "agent",
        }, { triggerTurn: false });
      }

      if (command === "status" || (arg === "" && command === "on")) {
        pi.sendMessage({
          customType: "github-comment-gate-status",
          content: `GitHub comment gate: ${state.gateEnabled ? "on" : "off"}\nPull request reviews: ${state.gateEnabled ? "blocked" : "allowed"}\nHuman comment replies: ${state.gateEnabled ? "blocked" : "allowed"}\nBot comment replies: allowed\nTop-level comments: allowed\n\nRemember state: ${persistGateState ? "on" : "off"}`,
          details: { gateEnabled: state.gateEnabled, persistGateState },
          display: true,
          attribution: "agent",
        }, { triggerTurn: false });
      }
    },
  });

  // ── tool_call interceptor ─────────────────────────────────────────────────

  pi.on("tool_call", async (event: ToolCallEvent) => {
    if (!state.gateEnabled) return;

    const toolName = event.toolName.replaceAll("-", "_");

    if (
      toolName.endsWith("add_comment_to_pending_review")
      || toolName.endsWith("pull_request_review_write")
    ) {
      const method = (event.input as Record<string, unknown>)["method"];
      if (
        toolName.endsWith("add_comment_to_pending_review")
        || method === "create"
        || method === "submit_pending"
      ) {
        pi.logger.info("github-comment-guard: blocked new pull request review");
        return blockNewReview();
      }
    }

    if (toolName.endsWith("add_reply_to_pull_request_comment")) {
      const replyInfo = extractMcpReply(event.input as Record<string, unknown>);
      if (!replyInfo) return;
      return checkAndBlock(pi, replyInfo.repo, replyInfo.commentId, replyInfo.host);
    }

    if (event.toolName === "bash") {
      const command = (event.input as Record<string, unknown>)["command"];
      if (typeof command !== "string") return;
      if (isBashReviewCreation(command)) {
        pi.logger.info("github-comment-guard: blocked Bash review creation");
        return blockNewReview();
      }
      const replyInfo = parseBashCommentReply(command);
      if (!replyInfo) return;
      return checkAndBlock(pi, replyInfo.repo, replyInfo.commentId, replyInfo.host);
    }
  });
}
