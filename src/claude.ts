// Claude Code on buzz-app's shared ACP client: one `claude acp` process for every
// Claude agent. Plain ACP covers almost all of it; these hooks add only the
// model and thinking-level picks, which Claude takes as session config options,
// and `ClaudeWire` makes Claude's background compaction look like the synchronous
// answer the shared client reads, and knows which turns run so they can be
// cancelled before the process stops. Each session's Buzz tools reach Claude
// over loopback HTTP MCP, never a Buzz key (the client removes the Buzz
// identity from the environment).
//
// The build puts this module in place of buzz-app's
// src/bundled/goose/goose.ts (vite.config.ts, SWAPS), so the Goose runtime,
// bundled unchanged, runs Claude. It therefore exports every name the Goose
// modules import from that file, under the same names.
//
// Claude answers `/compact` at once and compacts in the background, reporting
// the outcome as a later message chunk ("Compaction completed. …"). The
// shared client reads a compaction as the answering turn's whole text and
// takes only "Compaction complete" as success, so the wire holds the
// `/compact` prompt's response until Claude reports the outcome, then releases
// it behind a chunk that says exactly that.
import {
  AcpProcess,
  REQUEST_TIMEOUT_MS,
} from "@buzz/features/agent-harness/acp/process";
import type {
  AcpSession,
  ConfigOptions,
} from "@buzz/features/agent-harness/acp/session";
import { errorMessage } from "@buzz/features/agent-harness/acp/steps";
import type {
  AcpHooks,
  ServeMcp,
  Spawn,
} from "@buzz/features/agent-harness/acp/types";
import type { HostProcessOptions } from "@buzz/features/host/service";
import { object, promptText, str, type Wire } from "./recorder";

export {
  REQUEST_TIMEOUT_MS,
  TOOL_SERVER,
} from "@buzz/features/agent-harness/acp/process";
export { stepLabel } from "@buzz/features/agent-harness/acp/steps";
export type {
  ActivityReceipt,
  Choice,
  ServeMcp,
  Settled,
  Spawn,
  ToolServer,
} from "@buzz/features/agent-harness/acp/types";

/** Goose's names for the process and session types, which the Goose modules
 * import from the file this one replaces. */
export type GooseProcess = AcpProcess;
export type GooseSession = AcpSession;

/** The manifest process that runs `claude acp`. */
export const PROCESS_ID = "claude";
/** Claude's session config options, as `session/new` lists them. */
const MODEL_OPTION = "model";
const EFFORT_OPTION = "effort";
/** What a turn's cleared thinking pick asks for: not a value Claude takes, but
 * the select hook's cue to put the level back to the session-open one. */
export const DEFAULT_EFFORT = "default";

/** How long Claude gets to end its turns before its process is killed. */
const CANCEL_WAIT_MS = 3_000;
/** A version the setup dialog shows. The answer is process output, so anything
 * else in that field is not shown. */
const VERSION_SHAPE = /^[0-9A-Za-z][0-9A-Za-z.+_-]{0,63}$/;

/** Claude refused a config option, or did not answer in time. */
export class ClaudeConfigError extends Error {
  constructor(
    readonly sessionId: string,
    readonly configId: string,
    readonly value: string,
    cause: unknown,
  ) {
    super(
      `Claude could not switch its ${configId} to ${value}: ${errorMessage(cause)}`,
      { cause },
    );
    this.name = "ClaudeConfigError";
  }
}

/** The desktop host's `spawn` and `resolveDirectory`, which Claude starts with. */
export type ClaudeHost = Readonly<{
  spawn: Spawn;
  resolveDirectory(path: string): Promise<string>;
  readFile?: (
    path: string,
    options?: Readonly<{ cwd?: string }>,
  ) => Promise<Uint8Array>;
}>;
/** Goose's name for it. */
export type GooseHost = ClaudeHost;

/** What every `claude acp` runs with: an agent turn must never stop to update
 * Claude itself, so its self-update is off; the owner updates Claude as usual. */
export const ENV: Readonly<Record<string, string | null>> = {
  CLAUDE_CLI_NO_AUTO_UPDATE: "1",
};

export const CLAUDE: AcpHooks = {
  label: "Claude",
  program: PROCESS_ID,
  missing:
    "claude-agent-acp was not found. Install it with `npm i -g @agentclientprotocol/claude-agent-acp` and make sure it is on the PATH Buzz starts programs with.",
  // Claude is installed by the owner, often in a folder only a login shell adds
  // to PATH: a missing program then shows as `missing`.
  diagnoseStartup: true,
  env: ENV,
  // Model and effort are session config options; an empty pick keeps the
  // owner's Claude settings.
  select: async (claude, session, want) => {
    const configure = async (configId: string, value: string) => {
      try {
        session.offer(
          (await claude.request(
            "session/set_config_option",
            { sessionId: session.id, configId, value },
            REQUEST_TIMEOUT_MS,
          )) as ConfigOptions,
        );
      } catch (error) {
        throw new ClaudeConfigError(session.id, configId, value, error);
      }
    };
    /** The session, with no level noted: a noted one makes the shared client
     * reopen the session for a turn that wants the default. */
    const unleveled = () => {
      const { effort: _effort, ...chosen } = session.chosen;
      return chosen;
    };
    if (want.model && want.model !== session.chosen.model) {
      await configure(MODEL_OPTION, want.model);
      // Claude keeps a level only on the same model, so it is set again.
      session.chosen = { ...unleveled(), model: want.model };
    }
    // Claude takes "default" as an effort value, so a cleared pick maps to it.
    if (want.effort && want.effort !== session.chosen.effort) {
      await configure(EFFORT_OPTION, want.effort);
      session.chosen = { ...session.chosen, effort: want.effort };
    }
  },
};

/** Splits a stream into lines; a partial line waits for its end. As the
 * recorder's own, which this file cannot import (it is not exported). */
class Lines {
  private buffer = "";
  push(data: string): string[] {
    this.buffer += data;
    const lines = this.buffer.split("\n");
    this.buffer = lines.pop() ?? "";
    return lines;
  }
}

const parseLine = (line: string): Wire | undefined => {
  try {
    return object(JSON.parse(line));
  } catch {
    return undefined;
  }
};

/** What a wire uses to release held or made-up frames to the client after the
 * line they answered was read: the compaction report ends Claude's side of a
 * `/compact` seconds after its response was read. */
type Inject = (messages: readonly Wire[]) => void;

/** `spawn`, with the process's JSON-RPC lines shown to `wire`, which may
 * replace what the client reads and, unlike the recorder's tap, may hand the
 * client frames later with `inject`. Lines that are not JSON pass on
 * untouched, as the client skips them itself. */
function tapSpawnDefer(spawn: Spawn, wire: ClaudeWire): Spawn {
  return async (id, options: HostProcessOptions = {}) => {
    const downstream = options.onStdout;
    const inject: Inject = (messages) => {
      if (messages.length)
        downstream?.(messages.map((item) => `${JSON.stringify(item)}\n`).join(""));
    };
    wire.attach(inject);
    const stdout = new Lines();
    const stdin = new Lines();
    const process = await spawn(id, {
      ...options,
      onStdout: (data) => {
        let out = "";
        for (const line of stdout.push(data)) {
          const message = parseLine(line);
          const replaced = message && wire.read(message);
          out += replaced
            ? replaced.map((item) => `${JSON.stringify(item)}\n`).join("")
            : `${line}\n`;
        }
        if (out) downstream?.(out);
      },
    });
    void process.exited.then(
      () => wire.exited(),
      () => wire.exited(),
    );
    return {
      write: (data: string) => {
        for (const line of stdin.push(data)) {
          const message = parseLine(line);
          if (message) wire.written(message);
        }
        return process.write(data);
      },
      end: () => process.end(),
      kill: () => process.kill(),
      exited: process.exited,
    };
  };
}

/** Tracks one `claude-agent-acp`'s prompts so running turns can be cancelled
 * before the process stops. Claude answers `/compact` synchronously and
 * reports failures as JSON-RPC errors; only a successful `/compact` gets the
 * report text the shared client reads as success. */
export class ClaudeWire {
  /** The version `initialize` reported, "" when it named none we can show. */
  version = "";
  /** Prompts not answered yet, by id, with their session. */
  private readonly running = new Map<unknown, string>();
  private readonly compacting = new Set<unknown>();
  private readonly idlers = new Set<() => void>();

  attach(_inject: Inject) {}

  /** The sessions with a prompt running. */
  busy(): readonly string[] {
    return [...new Set(this.running.values())];
  }

  /** Resolves once every prompt is answered or the process has exited, or
   * after `timeoutMs`, whichever comes first. */
  idle(timeoutMs: number): Promise<void> {
    if (!this.running.size) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.idlers.delete(done);
        resolve();
      };
      const timer = setTimeout(done, timeoutMs);
      this.idlers.add(done);
    });
  }

  exited() {
    this.running.clear();
    this.settle();
  }

  written(message: Wire) {
    if (message.id === undefined || message.method !== "session/prompt") return;
    this.running.set(message.id, str(object(message.params)?.sessionId));
    if (promptText(message) === "/compact") this.compacting.add(message.id);
  }

  private settle() {
    if (this.running.size) return;
    for (const done of [...this.idlers]) done();
  }

  read(message: Wire): readonly Wire[] | undefined {
    if (message.method !== undefined) return undefined;
    const version = str(object(object(message.result)?.agentInfo)?.version);
    if (VERSION_SHAPE.test(version)) this.version = version;
    const sessionId = this.running.get(message.id);
    if (this.running.delete(message.id)) this.settle();
    // Claude compacts without a word; the shared client takes only this text
    // as success (agent-sessions.ts `reset`).
    if (this.compacting.delete(message.id) && message.error === undefined && sessionId)
      return [textChunk(sessionId, "Compaction complete"), message];
    return undefined;
  }
}

/** A `session/update` that gives the client `text` as the turn's reply. */
const textChunk = (sessionId: string, text: string): Wire => ({
  jsonrpc: "2.0",
  method: "session/update",
  params: {
    sessionId,
    update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
  },
});

/** Starts `claude acp` and checks it can reach the Buzz tools. */
export const ClaudeProcess = {
  start: async (
    spawn: Spawn,
    launch: Readonly<{
      cwd: string;
      env?: Readonly<Record<string, string | null>>;
      serve?: ServeMcp;
    }>,
    _host?: Partial<ClaudeHost>,
  ) => {
    const wire = new ClaudeWire();
    const started = await AcpProcess.start(
      tapSpawnDefer(spawn, wire),
      CLAUDE,
      launch,
    );
    wires.set(started, wire);
    return started;
  },
};
/** Goose's name for it, as the Goose modules import it. */
export const GooseProcess = ClaudeProcess;

/** Each process's wire. A map, as the shared client makes the process. */
const wires = new WeakMap<AcpProcess, ClaudeWire>();

/** The version `claude` reported when it started, "" when it named none. */
export const reportedVersion = (claude: AcpProcess) =>
  wires.get(claude)?.version ?? "";

/** Asks Claude to end every running turn, and waits a bounded time for it, so a
 * turn does not run again by itself the next time its server starts. */
export async function cancelRunning(claude: AcpProcess, timeoutMs = CANCEL_WAIT_MS) {
  const wire = wires.get(claude);
  if (!wire) return;
  for (const sessionId of wire.busy())
    claude.notify("session/cancel", { sessionId });
  await wire.idle(timeoutMs);
}
