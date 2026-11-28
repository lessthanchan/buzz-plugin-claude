// The models Claude offers on this computer, for the New agent dialog, the
// Settings tab and the model pick on a mention. Claude has no model-list
// command; ACP lists config options per session, so each read comes from a
// short-lived `claude acp`'s throwaway session (./setup.ts), which also matches
// the login the owner's `claude login` set up, with no model catalog in this
// plugin.

/** A list is kept this long, so opening several dialogs and settings runs
 * Claude once. A model added since shows after this, or at once with the
 * dialog's "Check again". */
export const MODELS_TTL_MS = 5 * 60_000;

/** The catalog read failed or gave no model: Claude is missing, or `claude login`
 * was never done. */
export class ModelListError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "ModelListError";
  }
}

/** A model choice advertised by `claude-agent-acp`'s session config options. */
export type ClaudeModelOption = Readonly<{
  id: string;
  label: string;
  description?: string;
}>;

/** A saved model as the model and level choices it holds. Claude keeps the
 * level as its own `thinking` config option, never in the model id, so a saved
 * model is always whole. Kept for the views, which share the OpenCode
 * plugin's shape. */
export function splitVariant(
  model: string,
  _ids: readonly string[] = [],
): Readonly<{ model: string; effort: string }> {
  return { model, effort: "" };
}

/** Reads and caches Claude's model list. */
export class ModelList {
  private cached:
    | { at: number; entries: Promise<ClaudeModelOption[]> }
    | undefined;
  private latest: readonly ClaudeModelOption[] = [];
  constructor(
    private readonly readModels: () => Promise<readonly ClaudeModelOption[]>,
  ) {}

  /** Drops the kept list: a setup check must see a login done just now. */
  forget() {
    this.cached = undefined;
  }

  /** The model entries, read again after `MODELS_TTL_MS` or a failure. */
  entries(): Promise<ClaudeModelOption[]> {
    const now = Date.now();
    if (this.cached && now - this.cached.at < MODELS_TTL_MS)
      return this.cached.entries;
    const entries = (async () => {
      const list = await this.readModels();
      if (!list.length)
        throw new ModelListError(
          "Claude lists no models. Log in with `claude login` in a terminal.",
        );
      const copy = [...list];
      this.latest = copy;
      return copy;
    })();
    const entry = { at: now, entries };
    this.cached = entry;
    // A failed read is not kept: the next call tries again.
    entries.catch(() => {
      if (this.cached === entry) this.cached = undefined;
    });
    return entries;
  }

  /** The model ids, read again after `MODELS_TTL_MS` or a failure. */
  async ids(): Promise<string[]> {
    return (await this.entries()).map((entry) => entry.id);
  }

  /** Display label for a model id from the latest read, if known. */
  label(id: string): string | undefined {
    return this.latest.find((entry) => entry.id === id)?.label;
  }
}
