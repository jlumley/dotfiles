// Asks before bash runs a destructive command: recursive rm, force push, hard reset,
// git clean, branch -D. A plain git push goes through. Without a UI (omp -p) it blocks.
import type { HookAPI } from "@oh-my-pi/pi-coding-agent/extensibility/hooks";

const risky = [
  /\brm\s+(-\w*r\w*|--recursive)\b/,
  /\bgit\s+push\b.*(\s-f\b|--force)/,
  /\bgit\s+reset\s+--hard\b/,
  /\bgit\s+clean\s+-\w*f/,
  /\bgit\s+branch\s+-D\b/,
];

export default function (pi: HookAPI): void {
  pi.on("tool_call", async (event, ctx) => {
    if (event.toolName !== "bash") return;
    const cmd = String(event.input.command ?? "");
    if (!risky.some(re => re.test(cmd))) return;
    if (!ctx.hasUI) return { block: true, reason: "destructive command blocked (no UI)" };
    const ok = await ctx.ui.confirm("Destructive command", `Allow: ${cmd}`);
    if (!ok) return { block: true, reason: "user denied destructive command" };
  });
}
