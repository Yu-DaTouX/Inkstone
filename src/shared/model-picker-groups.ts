import { modelBrand } from "./model-brand";

export type ModelVendor = { key: string; label: string };

const VENDOR_ALIASES: ReadonlyArray<readonly [RegExp, string]> = [
  [/^(anthropic|claude)$/, "anthropic"],
  [/^(openai|chatgpt|codex)$/, "openai"],
  [/^deepseek(-ai)?$/, "deepseek"],
  [/^(qwen|alibaba|alibaba-cloud|dashscope)$/, "qwen"],
  [/^(google|gemini)$/, "google"],
  [/^(moonshot|moonshotai|kimi)$/, "moonshotai"],
  [/^(z-ai|zai|zai-org|thudm|zhipu|zhipuai|glm)$/, "zai"],
  [/^(x-ai|xai|grok)$/, "xai"],
  [/^(minimax|minimaxai)$/, "minimax"],
  [/^(meta|meta-llama)$/, "meta"],
];

const BRAND_VENDORS: Readonly<Record<string, string>> = {
  claude: "anthropic",
  codex: "openai",
  deepseek: "deepseek",
  qwen: "qwen",
  gemini: "google",
  kimi: "moonshotai",
  glm: "zai",
  grok: "xai",
};

const VENDOR_LABELS: Readonly<Record<string, string>> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  deepseek: "DeepSeek",
  qwen: "Qwen",
  google: "Google",
  moonshotai: "Moonshot AI",
  zai: "Z.ai",
  xai: "xAI",
  minimax: "MiniMax",
  meta: "Meta",
  nvidia: "NVIDIA",
  xiaomi: "Xiaomi",
  stepfun: "StepFun",
  tencent: "Tencent",
  meituan: "Meituan",
  inclusionai: "inclusionAI",
  thinkingmachines: "Thinking Machines",
};

function vendorLabel(key: string): string {
  return VENDOR_LABELS[key] ?? key.charAt(0).toUpperCase() + key.slice(1);
}

export function modelVendor(slug: string): ModelVendor | null {
  const segments = slug.toLowerCase().split("/").filter(Boolean);
  if (segments.length > 1) {
    // OpenRouter 的「始终最新版」别名形如 ~anthropic/claude-opus-latest
    const raw = segments[0]!.replace(/^~/u, "");
    const key = VENDOR_ALIASES.find(([pattern]) => pattern.test(raw))?.[1] ?? raw;
    return { key, label: vendorLabel(key) };
  }
  const key = BRAND_VENDORS[modelBrand({ id: slug })];
  return key ? { key, label: vendorLabel(key) } : null;
}

const VERSION_PATTERN = /\d+(?:[.-]\d+)*/u;

function modelFamily(slug: string): { family: string; major: number } | null {
  const name = (slug.toLowerCase().split("/").pop() ?? "").replace(/:[a-z]+$/u, "");
  const version = name.match(VERSION_PATTERN)?.[0];
  if (!version) return null;
  const major = Number(version.split(/[.-]/u)[0]);
  if (!Number.isFinite(major)) return null;
  const family = name
    .replace(/\d+(?:[.-]\d+)*/gu, " ")
    .replace(/[^a-z]+/gu, " ")
    .trim();
  return family ? { family, major } : null;
}

export function legacyModelSlugs(
  slugs: ReadonlyArray<string>,
  keep: (slug: string) => boolean,
): ReadonlySet<string> {
  const newest = new Map<string, number>();
  const parsed = new Map<string, { family: string; major: number }>();
  for (const slug of slugs) {
    const info = modelFamily(slug);
    if (!info) continue;
    const family = `${modelVendor(slug)?.key ?? ""}:${info.family}`;
    parsed.set(slug, { family, major: info.major });
    newest.set(family, Math.max(newest.get(family) ?? -Infinity, info.major));
  }
  const legacy = new Set<string>();
  for (const [slug, info] of parsed) {
    if (keep(slug)) continue;
    if (info.major < (newest.get(info.family) ?? info.major)) legacy.add(slug);
  }
  return legacy;
}

const OTHERS_GROUP_KEY = "__others__";

export type ModelPickerListEntry<T> =
  | { kind: "header"; key: string; label: string; vendorKey: string | null; favorites?: boolean; local?: boolean }
  | { kind: "model"; model: T }
  | { kind: "legacy"; count: number };

export function buildGroupedEntries<T extends { slug: string; instanceDisplayName: string; local?: boolean | undefined }>(input: {
  models: ReadonlyArray<T>;
  isFavorite: (model: T) => boolean;
  isActive: (model: T) => boolean;
  legacyExpanded: boolean;
  favoritesLabel: string;
  othersLabel: string;
}): ModelPickerListEntry<T>[] {
  const favorites = input.models.filter(input.isFavorite);
  const rest = input.models.filter((model) => !input.isFavorite(model));
  const legacy = legacyModelSlugs(
    rest.map((model) => model.slug),
    (slug) => rest.some((model) => model.slug === slug && input.isActive(model)),
  );
  const current = rest.filter((model) => !legacy.has(model.slug));
  const allLocal = current.length > 0 && current.every((model) => model.local);
  const groups = new Map<string, { label: string; vendorKey: string | null; local?: boolean; models: T[] }>();
  if (allLocal && current.length <= 6) {
    groups.set("", {
      label: current[0]!.instanceDisplayName,
      vendorKey: null,
      local: true,
      models: [...current],
    });
  } else {
    for (const model of current) {
      const vendor = modelVendor(model.slug);
      const key = vendor?.key ?? "";
      const group = groups.get(key);
      if (group) group.models.push(model);
      else
        groups.set(key, {
          label: vendor?.label ?? model.instanceDisplayName,
          vendorKey: vendor?.key ?? null,
          ...(model.local ? { local: true } : {}),
          models: [model],
        });
    }
    const singles = [...groups].filter(([, group]) => group.models.length === 1);
    if (singles.length > 1 && singles.length < groups.size) {
      for (const [key] of singles) groups.delete(key);
      groups.set(OTHERS_GROUP_KEY, {
        label: input.othersLabel,
        vendorKey: null,
        models: singles.flatMap(([, group]) => group.models),
      });
    }
  }
  const withHeaders = groups.size > 1;
  const entries: ModelPickerListEntry<T>[] = [];
  if (favorites.length > 0) {
    if (withHeaders)
      entries.push({ kind: "header", key: "favorites", label: input.favoritesLabel, vendorKey: null, favorites: true });
    for (const model of favorites) entries.push({ kind: "model", model });
  }
  for (const [key, group] of groups) {
    if (withHeaders) entries.push({ kind: "header", key, label: group.label, vendorKey: group.vendorKey, ...(group.local ? { local: true } : {}) });
    for (const model of group.models) entries.push({ kind: "model", model });
  }
  const legacyModels = rest.filter((model) => legacy.has(model.slug));
  if (legacyModels.length > 0) {
    entries.push({ kind: "legacy", count: legacyModels.length });
    if (input.legacyExpanded) for (const model of legacyModels) entries.push({ kind: "model", model });
  }
  return entries;
}
