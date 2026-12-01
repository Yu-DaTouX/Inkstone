var COUNTED_NOUNS = {
  turns: "turn",
  steps: "step",
  files: "file",
  sessions: "session",
  messages: "message",
  items: "item",
  tools: "tool",
  projects: "project",
  changes: "change",
  branches: "branch",
  commits: "commit",
  lines: "line",
  results: "result",
  matches: "match",
  servers: "server",
  services: "service",
  skills: "skill",
  devices: "device",
  images: "image",
  attachments: "attachment",
  comments: "comment",
  days: "day",
  hours: "hour",
  minutes: "minute",
  seconds: "second",
  tokens: "token",
  requests: "request",
  calls: "call",
  errors: "error",
  artifacts: "artifact",
  subagents: "subagent",
  plugins: "plugin",
  extensions: "extension",
  models: "model",
  keys: "key",
  accounts: "account",
  tabs: "tab",
  rows: "row",
  folders: "folder",
  hits: "hit",
  sources: "source",
  entries: "entry",
  checks: "check",
  characters: "character",
  pages: "page",
  windows: "window",
  repos: "repo",
  sites: "site",
  scripts: "script",
  workspaces: "workspace",
  reviews: "review",
  replies: "reply",
  mentions: "mention",
  tasks: "task",
  jobs: "job",
  events: "event",
  words: "word"
};
var COUNTED_RE = new RegExp(`(?<![\\d.,])\\b1 (${Object.keys(COUNTED_NOUNS).join("|")})\\b`, "g");

var SUBAGENT_NOTICE_TAG = "subagent-notification";
var NOTICE_RE = new RegExp(`^<${SUBAGENT_NOTICE_TAG} id="([^"]+)" status="([^"]+)">\\n([\\s\\S]*?)\\n</${SUBAGENT_NOTICE_TAG}>$`);
function parseSubagentNotice(text) {
  const match = NOTICE_RE.exec(text.trim());
  if (!match) return null;
  const body = match[3];
  return { id: match[1], status: match[2], headline: body.split("\n")[0] ?? "", body };
}
function isSubagentNotice(text) {
  return parseSubagentNotice(text) !== null || /^<subagent-notification id="[^"]+" status="(?:done|error|cancelled)">\n[\s\S]*这是宿主自动发出的通知，不是用户的新消息：请据此继续原任务或汇总结果，不要复述本通知。\s*$/.test(text.trim());
}

var QUOTA_RESUME_PROMPT = "\u989D\u5EA6\u5DF2\u6062\u590D\uFF0C\u8BF7\u4ECE\u4E0A\u4E00\u8F6E\u4E2D\u65AD\u7684\u5730\u65B9\u7EE7\u7EED\u5B8C\u6210\u4EFB\u52A1\u3002";
var TERMINAL_NOTICE_HEAD = "[\u781A\u5BBF\u4E3B\u901A\u77E5\uFF1A\u540E\u53F0\u7EC8\u7AEF\u547D\u4EE4]";
var TERMINAL_COMMAND = /^命令：(".*")$/m;
var TERMINAL_STATE = /^状态：(completed|matched|exited|timeout|stopped)/m;
var MOVE_HEAD = /^\[砚宿主通知：(?:用户批准的会话移动已完成|会话已移动)\]/;
var WRAP_UP = /^【宿主提示】[\s\S]*不要再调用任何工具，立刻用已有的资料交出结论/;
var GENERIC_HEAD = /^\[砚宿主通知：([^\]\n]{1,40})\]/;
var MOVE_CWD = /(?:当前工作目录（路径数据）|新的工作目录)：("(?:[^"\\]|\\.)*")/;
function parseHostTextNotice(text) {
  const body = (text ?? "").trim();
  if (!body) return null;
  if (MOVE_HEAD.test(body)) {
    let cwd = "";
    const raw = MOVE_CWD.exec(body)?.[1];
    if (raw) try {
      cwd = String(JSON.parse(raw));
    } catch {
      cwd = "";
    }
    return { kind: "session-moved", cwd };
  }
  if (body.startsWith(TERMINAL_NOTICE_HEAD)) {
    let command = "";
    const raw = TERMINAL_COMMAND.exec(body)?.[1];
    if (raw) try {
      command = String(JSON.parse(raw));
    } catch {
      command = "";
    }
    const state = TERMINAL_STATE.exec(body)?.[1] ?? "completed";
    return { kind: "terminal", command, state };
  }
  if (body.startsWith("[\u5FAA\u73AF\u6062\u590D \xB7 \u81EA\u52A8\u7EE7\u7EED")) return { kind: "auto-continue", reason: "loop" };
  if (body.startsWith("[\u6A21\u578B\u9519\u8BEF\u6062\u590D \xB7 \u81EA\u52A8\u7EE7\u7EED")) return { kind: "auto-continue", reason: body.includes("\u56E0 API Key \u4E0D\u53EF\u7528\u4E2D\u65AD") ? "key-failover" : "model-error" };
  if (body === QUOTA_RESUME_PROMPT) return { kind: "quota-resume" };
  if (body.startsWith("[\u989D\u5EA6\u6362\u53F7 \xB7 \u81EA\u52A8\u7EE7\u7EED")) return { kind: "account-switch" };
  if (body.startsWith("[Auto-continue 1/1]")) {
    if (body.includes("has been restored")) return { kind: "quota-resume" };
    if (body.includes("switched to another account")) return { kind: "account-switch" };
    return { kind: "auto-continue", reason: body.includes("started repeating") ? "loop" : body.includes("The API key stopped working") ? "key-failover" : "model-error" };
  }
  if (WRAP_UP.test(body)) return { kind: "wrap-up" };
  const title = GENERIC_HEAD.exec(body)?.[1].trim();
  if (title) return { kind: "generic", title };
  return null;
}

function parseHostNotice(text) {
  const notice = parseHostTextNotice(text);
  if (notice) return notice;
  const body = (text ?? "").trim();
  return body && isSubagentNotice(body) ? { kind: "subagent" } : null;
}

var PREFIX_BYTES = 512;
var MAX_SIGNATURE_CHARS = 4 * 1024 * 1024;
var BASE64_SHAPE = /^[A-Za-z0-9+/]+={0,2}$/;
var ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
var LOOKUP = (() => {
  const table = new Int16Array(128).fill(-1);
  for (let i = 0; i < ALPHABET.length; i++) table[ALPHABET.charCodeAt(i)] = i;
  return table;
})();
var KIND_PATH = [2, 1, 8];
var NARRATION = "narration";
var THINKING = "thinking";
var MORE = -2;
function decodedLength(signature) {
  if (signature.length % 4 === 1) return -1;
  const pad = signature.endsWith("==") ? 2 : signature.endsWith("=") ? 1 : 0;
  const body = signature.length - pad;
  if (pad && signature.length % 4 !== 0) return -1;
  return Math.floor(body * 6 / 8);
}
function decodeBase64(signature, maxBytes) {
  const total = Math.min(maxBytes, decodedLength(signature));
  const out = new Uint8Array(total);
  let buffer = 0;
  let bits = 0;
  let written = 0;
  for (let i = 0; i < signature.length && written < total; i++) {
    const value = LOOKUP[signature.charCodeAt(i)];
    if (value < 0) break;
    buffer = (buffer << 6 | value) & 16777215;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[written++] = buffer >> bits & 255;
    }
  }
  return out;
}
function readVarint(bytes, at, end) {
  let value = 0;
  let scale = 1;
  for (let i = 0; i < 10; i++) {
    const pos = at + i;
    if (pos >= end) return -1;
    if (pos >= bytes.length) return MORE;
    const byte = bytes[pos];
    value += (byte & 127) * scale;
    if (value > Number.MAX_SAFE_INTEGER) return -1;
    if (byte < 128) return { value, next: pos + 1 };
    scale *= 128;
  }
  return -1;
}
function findField(bytes, span, field, wantLast) {
  let at = span.start;
  let found = null;
  while (at < span.end) {
    const key = readVarint(bytes, at, span.end);
    if (typeof key === "number") return key;
    const number = Math.floor(key.value / 8);
    const wire = key.value % 8;
    if (number === 0) return -1;
    at = key.next;
    if (wire === 0) {
      const skipped = readVarint(bytes, at, span.end);
      if (typeof skipped === "number") return skipped;
      at = skipped.next;
    } else if (wire === 1 || wire === 5) {
      at += wire === 1 ? 8 : 4;
      if (at > span.end) return -1;
    } else if (wire === 2) {
      const length = readVarint(bytes, at, span.end);
      if (typeof length === "number") return length;
      const start = length.next;
      const end = start + length.value;
      if (end > span.end) return -1;
      if (number === field) {
        found = { start, end };
        if (!wantLast) return found;
      }
      at = end;
    } else {
      return -1;
    }
  }
  return found;
}
function asciiEquals(bytes, span, text) {
  if (span.end - span.start !== text.length) return false;
  for (let i = 0; i < text.length; i++) if (bytes[span.start + i] !== text.charCodeAt(i)) return false;
  return true;
}
function kindFromBytes(bytes, total) {
  let span = { start: 0, end: total };
  for (let depth = 0; depth < KIND_PATH.length; depth++) {
    const found = findField(bytes, span, KIND_PATH[depth], depth === KIND_PATH.length - 1);
    if (found === null) return "unknown";
    if (typeof found === "number") return found;
    span = found;
  }
  if (span.end > bytes.length) return MORE;
  if (asciiEquals(bytes, span, NARRATION)) return "narration";
  if (asciiEquals(bytes, span, THINKING)) return "thinking";
  return "unknown";
}
function signatureKind(signature) {
  if (typeof signature !== "string" || signature.length < 4 || signature.length > MAX_SIGNATURE_CHARS) return "unknown";
  if (!BASE64_SHAPE.test(signature)) return "unknown";
  const total = decodedLength(signature);
  if (total <= 0) return "unknown";
  let result = kindFromBytes(decodeBase64(signature, PREFIX_BYTES), total);
  if (result === MORE && total > PREFIX_BYTES) result = kindFromBytes(decodeBase64(signature, total), total);
  return typeof result === "number" ? "unknown" : result;
}
function thinkingBlockKind(block) {
  if (!block || typeof block !== "object") return "unknown";
  const record = block;
  if (record.type !== "thinking" || record.redacted === true) return "unknown";
  return signatureKind(record.thinkingSignature);
}
function isNarrationBlock(block) {
  return thinkingBlockKind(block) === "narration";
}

var NATIVE_TREE_PREVIEW_MAX = 160;
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function nativeOneLine(value, max = NATIVE_TREE_PREVIEW_MAX) {
  if (typeof value !== "string") return "";
  const text = value.replace(/\s+/g, " ").trim();
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(0, max - 1))}\u2026`;
}
function fullText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.filter((block) => isRecord(block) && block.type === "text" && typeof block.text === "string").map((block) => block.text).join("\n");
}
function contentText(content, assistant = false) {
  if (typeof content === "string") return nativeOneLine(content);
  if (!Array.isArray(content)) return "";
  const texts = [];
  let hasImage = false;
  for (const block of content) {
    if (!isRecord(block)) continue;
    if (block.type === "text" && typeof block.text === "string") texts.push(block.text);
    else if (assistant && isNarrationBlock(block) && typeof block.thinking === "string") texts.push(block.thinking);
    else if (block.type === "image" || block.type === "image_url") hasImage = true;
  }
  const joined = nativeOneLine(texts.join(" "));
  if (joined) return joined;
  return hasImage ? "[image]" : "";
}
function nodeIdOf(node) {
  if (!isRecord(node) || !isRecord(node.entry)) return null;
  const id = node.entry.id;
  return typeof id === "string" && id ? id : null;
}
var SLIM_ENTRY_TEXT_KEYS = ["summary", "label", "provider", "modelId", "thinkingLevel", "name", "customType", "kind", "targetId"];
function slimNativeEntry(raw) {
  const out = {
    type: typeof raw.type === "string" ? raw.type : "unknown",
    id: typeof raw.id === "string" ? raw.id : "",
    parentId: typeof raw.parentId === "string" ? raw.parentId : null
  };
  if (typeof raw.timestamp === "string") out.timestamp = raw.timestamp;
  for (const key of SLIM_ENTRY_TEXT_KEYS) {
    if (typeof raw[key] === "string") out[key] = nativeOneLine(raw[key]);
  }
  if ("content" in raw) out.content = contentText(raw.content);
  if (isRecord(raw.message)) {
    const message = raw.message;
    const slim = {};
    for (const key of ["role", "toolName", "command", "summary"]) {
      if (typeof message[key] === "string") slim[key] = nativeOneLine(message[key]);
    }
    if ("content" in message) slim.content = contentText(message.content);
    if (message.role === "user") {
      const notice = parseHostNotice(fullText(message.content));
      if (notice) slim.hostNotice = notice.kind;
    }
    out.message = slim;
  }
  return out;
}
function flattenNativeTree(tree) {
  const out = [];
  const seen = /* @__PURE__ */ new Set();
  const stack = [];
  for (let i = tree.length - 1; i >= 0; i -= 1) {
    const raw = tree[i];
    if (isRecord(raw)) stack.push({ node: raw, parentId: null });
  }
  while (stack.length) {
    const { node, parentId } = stack.pop();
    const id = nodeIdOf(node);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({
      entry: slimNativeEntry(node.entry),
      parentId,
      ...typeof node.label === "string" ? { label: node.label } : {},
      ...typeof node.labelTimestamp === "string" ? { labelTimestamp: node.labelTimestamp } : {}
    });
    const kids = Array.isArray(node.children) ? node.children : [];
    for (let i = kids.length - 1; i >= 0; i -= 1) {
      const kid = kids[i];
      if (isRecord(kid)) stack.push({ node: kid, parentId: id });
    }
  }
  return out;
}
export {
  flattenNativeTree
};
