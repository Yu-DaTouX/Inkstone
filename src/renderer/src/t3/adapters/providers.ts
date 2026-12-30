import { CODEX, codexNumber, nativeProvider } from "../../../../shared/codex-provider";
import type { AuthProviderInfo, ModelInfo } from "../../../../shared/ipc";
import type { ProviderInstanceEntry } from "./contracts";

const EMPTY_ENTRIES: ReadonlyArray<ProviderInstanceEntry> = [];

function entryFrom(
  provider: string,
  info: AuthProviderInfo | undefined,
  hasAvailableModels: boolean,
  setupMessage: (kind: "signIn" | "apiKey") => string,
  local: boolean,
): ProviderInstanceEntry {
  const ready = hasAvailableModels || info?.status === "ready";
  const unknown = info?.status === "unknown" || info === undefined;
  return {
    instanceId: provider,
    driverKind: provider,
    displayName: info?.name?.trim() || provider,
    ...(local ? { local: true } : {}),
    enabled: ready || unknown,
    installed: ready,
    isAvailable: ready,
    status: ready ? "ready" : unknown ? "warning" : "disabled",
    needsSetup: !ready,
    snapshot: {
      message: ready ? undefined : setupMessage(info?.inAppLogin ? "signIn" : "apiKey"),
    },
  };
}

export function providerInstanceEntries(input: {
  models: ReadonlyArray<ModelInfo>;
  providers: ReadonlyArray<AuthProviderInfo>;
  order: ReadonlyArray<string>;
  setupMessage: (kind: "signIn" | "apiKey") => string;
}): ReadonlyArray<ProviderInstanceEntry> {
  // 「OpenRouter（API key）」等凭据项的 id 不是 pi 供应商 id，按 authKey 归并，否则会多出一个没有模型的空供应商
  const byId = new Map<string, AuthProviderInfo>();
  for (const info of input.providers) {
    const provider = info.authKey || info.id;
    const current = byId.get(provider);
    if (!current) {
      byId.set(provider, info);
      continue;
    }
    const ready = current.status === "ready" || info.status === "ready";
    const named = info.id === provider ? info : current;
    byId.set(provider, ready && named.status !== "ready" ? { ...named, status: "ready" } : named);
  }
  const slots = [...new Set(input.models.map((model) => model.provider).filter((id) => codexNumber(id)))];
  const subscription = byId.get(CODEX);
  if (slots.length) byId.delete(CODEX);
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const provider of input.order.flatMap(id => id === CODEX && slots.length ? slots : [id])) {
    if (byId.has(provider) || input.models.some((m) => m.provider === provider)) {
      if (!seen.has(provider)) {
        seen.add(provider);
        ids.push(provider);
      }
    }
  }
  for (const model of input.models) {
    if (!seen.has(model.provider)) {
      seen.add(model.provider);
      ids.push(model.provider);
    }
  }
  for (const provider of byId.keys()) {
    if (!seen.has(provider)) {
      seen.add(provider);
      ids.push(provider);
    }
  }
  if (ids.length === 0) return EMPTY_ENTRIES;
  const availableProviders = new Set(input.models.map((model) => model.provider));
  const localProviders = new Set(input.models.filter((model) => model.local).map((model) => model.provider));
  return ids.map((provider) => {
    const slot = codexNumber(provider);
    const entry = entryFrom(provider, slot ? subscription : byId.get(provider), availableProviders.has(provider), input.setupMessage, localProviders.has(provider));
    if (slot) {
      entry.displayName = subscription?.name || "ChatGPT";
      if (slots.length === 1) entry.driverKind = nativeProvider(provider);
    }
    return entry;
  });
}

export function isProviderInstancePickerReady(entry: ProviderInstanceEntry): boolean {
  return entry.installed && entry.isAvailable;
}

export function isProviderInstancePickerVisible(entry: ProviderInstanceEntry): boolean {
  return entry.enabled;
}

export function shouldShowInstanceBadge(provider?: string): boolean {
  return !!codexNumber(provider);
}
