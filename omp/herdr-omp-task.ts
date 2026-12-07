// Shows the omp session name in herdr's Agent sidebar as the $task token, without
// omp's "π <status>" terminal-title prefix or the name's leading emoji.
// Pairs with [ui.sidebar.agents.rows_by_agent] omp in ~/.config/herdr/config.toml.
// Also lets `/rename ZANY: deep dive` keep the code you typed (see typedCodeTitle).
// herdr's own integration (herdr-omp-agent-state.ts, managed by herdr) still owns
// working/blocked state and session restore.
// @ts-nocheck

import net from "node:net";

const socketPath = process.env.HERDR_SOCKET_PATH;
const paneId = process.env.HERDR_PANE_ID;
const source = "user:omp-task";
const pollMs = 3000;
// Leading emoji (variation selectors, ZWJ sequences, skin tones, flags) and the space after it.
const leadingEmoji = /^[\p{Extended_Pictographic}\p{Regional_Indicator}\p{Emoji_Modifier}\u200D\uFE0F\u20E3]+\s*/u;
// omp heads a /rename title with an "<icon> CODE: " card unless the title already has one,
// and it only counts a card that starts with an icon. So `/rename ZANY: deep dive` comes back
// as `🦓 ZANY: ZANY: deep dive` (or `🤿 DIVE: ZANY: deep dive` if omp picked another code).
const doubledCode = /^([^\x00-\x7F\s]+) [A-Z0-9]{1,6}: ([A-Z0-9]{1,6}: \S.*)$/u;

let seq = Date.now() * 1000;
let queue = Promise.resolve();

export function taskLabel(name: string | undefined): string {
  return (name ?? "").replace(leadingEmoji, "").trim() || "new session";
}

// The session name with omp's code dropped in favour of the one you typed, keeping omp's icon:
// `🦓 ZANY: deep dive`. Undefined when the name has no second code.
export function typedCodeTitle(name: string | undefined): string | undefined {
  const match = name ? doubledCode.exec(name) : null;
  return match ? `${match[1]} ${match[2]}` : undefined;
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

function send(task: string | null): Promise<void> {
  seq += 1;
  const request = {
    id: `${source}:${seq}`,
    method: "pane.report_metadata",
    params: { pane_id: paneId, source, seq, tokens: { task } },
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
  let timer: NodeJS.Timeout | undefined;
  let sessionManager;

  function check() {
    let name = pi.getSessionName();
    // Only names you set with /rename: fixing an automatic title would save it as yours and
    // stop omp refreshing it.
    const fixed = sessionManager?.titleSource === "user" ? typedCodeTitle(name) : undefined;
    if (fixed) {
      name = fixed;
      void pi.setSessionName(fixed);
    }
    const task = taskLabel(name);
    if (task === reported) return;
    reported = task;
    void send(task);
  }

  // Only the interactive root session reports; subagent sessions have no UI.
  function activate(ctx) {
    if (ctx?.hasUI !== true) return;
    sessionManager = ctx.sessionManager;
    if (!active) {
      active = true;
      // omp has no rename event: polling catches the first-message auto-title and /rename.
      timer = setInterval(check, pollMs);
      timer.unref?.();
    }
    check();
  }

  pi.on("session_start", (_event, ctx) => activate(ctx));
  pi.on("session_switch", (_event, ctx) => activate(ctx));
  pi.on("agent_start", (_event, ctx) => activate(ctx));
  pi.on("agent_end", () => {
    if (active) check();
  });
  pi.on("session_shutdown", () => {
    if (!active) return;
    clearInterval(timer);
    return send(null);
  });
}
