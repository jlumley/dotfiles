// Shows the omp session name in herdr's Agent sidebar as the $task token, without
// omp's "π <status>" terminal-title prefix or the name's leading emoji, and $needs:
// "needs you" while the last reply ends its turn with a "Waiting on you" list.
// Pairs with [ui.sidebar.agents.rows_by_agent] omp in ~/.config/herdr/config.toml.
// Display-only: herdr's own integration (herdr-omp-agent-state.ts, managed by herdr)
// still owns working/blocked state and session restore.
// @ts-nocheck

import net from "node:net";

const socketPath = process.env.HERDR_SOCKET_PATH;
const paneId = process.env.HERDR_PANE_ID;
const source = "user:omp-task";
const pollMs = 3000;
// Leading emoji (variation selectors, ZWJ sequences, skin tones, flags) and the space after it.
const leadingEmoji = /^[\p{Extended_Pictographic}\p{Regional_Indicator}\p{Emoji_Modifier}\u200D\uFE0F\u20E3]+\s*/u;

let seq = Date.now() * 1000;
let queue = Promise.resolve();

export function taskLabel(name: string | undefined): string {
  return (name ?? "").replace(leadingEmoji, "").trim() || "new session";
}

// One request per connection, as herdr's integration does; resolves on reply, error, or 1s.
function deliver(request: object): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  const socket = net.createConnection(socketPath);
  const done = () => {
    clearTimeout(timer);
    socket.destroy();
    resolve();
  };
  const timer = setTimeout(done, 1000);
  socket.on("connect", () => socket.write(`${JSON.stringify(request)}\n`));
  socket.on("data", done);
  socket.on("error", done);
  socket.on("end", done);
  return promise;
}

// The last reply asks Jeremy for something, and he hasn't answered it yet.
export function needsYou(messages): boolean {
  const last = messages?.findLast(message => message.role === "assistant" || message.role === "user");
  if (last?.role !== "assistant") return false;
  const content = last.content;
  const text = typeof content === "string" ? content : (content ?? []).map(block => (block.type === "text" ? block.text : "")).join("\n");
  return /waiting on you/i.test(text);
}

function send(task: string | null, needs: string | null): Promise<void> {
  seq += 1;
  const request = {
    id: `${source}:${seq}`,
    method: "pane.report_metadata",
    params: { pane_id: paneId, source, seq, tokens: { task, needs } },
  };
  queue = queue.then(() => deliver(request));
  return queue;
}

export default function (pi) {
  // Same guard as herdr's integration: only the pane's own omp, not a nested omp
  // started from one of its shells (those inherit OMPCODE=1).
  if (process.env.HERDR_ENV !== "1" || !socketPath || !paneId || process.env.OMPCODE === "1") {
    return;
  }

  let active = false;
  let reported: string | undefined;
  let needs: string | null = null;
  let timer: NodeJS.Timeout | undefined;

  function check() {
    const task = taskLabel(pi.getSessionName());
    const state = `${task}\n${needs}`;
    if (state === reported) return;
    reported = state;
    void send(task, needs);
  }

  // Only the interactive root session reports; subagent sessions have no UI.
  function activate(ctx) {
    if (ctx?.hasUI !== true) return;
    if (!active) {
      active = true;
      // omp has no rename event: polling catches the first-message auto-title and /rename.
      timer = setInterval(check, pollMs);
      timer.unref?.();
    }
    check();
  }

  // A resumed or switched-to session shows the marker its last reply left, before any new run.
  function open(ctx) {
    const messages = ctx?.sessionManager?.getBranch().flatMap(entry => (entry.type === "message" ? [entry.message] : []));
    needs = needsYou(messages) ? "needs you" : null;
    activate(ctx);
  }
  pi.on("session_start", (_event, ctx) => open(ctx));
  pi.on("session_switch", (_event, ctx) => open(ctx));
  pi.on("agent_start", (_event, ctx) => {
    needs = null;
    activate(ctx);
  });
  pi.on("agent_end", event => {
    if (!active) return;
    needs = needsYou(event.messages) ? "needs you" : null;
    check();
  });
  pi.on("session_shutdown", () => {
    if (!active) return;
    clearInterval(timer);
    return send(null, null);
  });
}
