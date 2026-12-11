// Starts each new interactive omp session in vibe mode, as typing /vibe would.
// omp has a startup setting for plan mode (plan.defaultOnStartup) but none for vibe.
// Same rule as plan's: only a brand-new session (no messages, no mode chosen yet), at
// launch. A resumed session keeps the mode it was saved in; /vibe still switches it off.
// Print mode (omp -p, the brain routine), RPC and subagents have no ctx.sessionModes.
// @ts-nocheck

const retryMs = 100;
const giveUpMs = 10_000;

// omp answers "busy" until it has restored the session's saved modes, which happens after
// session_start: retry until then, and stop once the session has a conversation or a mode.
async function enterVibe(ctx): Promise<void> {
  const deadline = Date.now() + giveUpMs;
  while (
    !ctx.sessionManager.getEntries().some(entry => entry.type === "message" || entry.type === "mode_change")
  ) {
    const result = await ctx.sessionModes.set({ mode: "vibe", action: "enter" });
    if (result.ok || result.code !== "busy" || Date.now() > deadline) return;
    await Bun.sleep(retryMs);
  }
}

export default function (pi) {
  pi.on("session_start", (_event, ctx) => {
    // Not awaited: omp restores saved modes only after the session_start handlers return.
    if (ctx.sessionModes) void enterVibe(ctx);
  });
}
