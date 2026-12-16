// 兼容性：Node.js >= 18，ES modules；跨平台 Windows/Linux/macOS。
// 只使用 node:fs / node:path / node:url / node:os；不用 v20+ API（toSorted/toReversed/findLast 等）。
// 路径统一 path.resolve / path.join / fileURLToPath；写文件固定 LF + UTF-8；用 process.exitCode 而非 process.exit。

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_PAGE_SIZE = 8;
const MAX_PAGE_SIZE = 8;
const DISPLAY_STATUSES = new Set([
  "ended",
  "submitting",
  "read_only",
  "reprepare_required",
  "reconfirmation_required",
  "sync_pending",
  "confirmation_waiting",
  "ready",
  "not_prepared",
]);
const PHASE_ORDER = new Map([
  ["review", 0],
  ["rework", 1],
  ["initial", 2],
  ["unknown", 3],
]);

const PHASE_LABELS = {
  review: "成果审查",
  rework: "返工",
  initial: "首次执行",
  unknown: "待确认",
};

const ACTION_VERBS = {
  get: "查看",
  handle: "处理",
  submit: "提交",
  review: "审核",
  delete: "删除",
};

const FLAG_HINTS = {
  offline: "离线",
  dirty: "有本地修改",
  cloud_state_unverified: "云端状态未验证",
  write_authority_lost: "写权限失效",
  won_by_other_operation: "被其他操作占用",
  cleanup_pending: "待清理",
  operation_recovery_required: "需恢复",
};

export class ExtractTaskListError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "ExtractTaskListError";
    this.code = code;
  }
}

function fail(code, message) {
  throw new ExtractTaskListError(code, message);
}

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function hasOwn(value, property) {
  return Object.prototype.hasOwnProperty.call(value, property);
}

function optionalText(value, property) {
  if (!hasOwn(value, property)) {
    return "";
  }
  if (typeof value[property] !== "string") {
    fail("invalid_task_list_item", `${property} must be a string`);
  }
  return value[property].trim();
}

function optionalInt(value, property) {
  if (!hasOwn(value, property)) {
    return null;
  }
  const number = value[property];
  if (!Number.isInteger(number) || number < 0) {
    fail("invalid_task_list_item", `${property} must be a non-negative integer`);
  }
  return number;
}

function objectField(value, property) {
  if (!hasOwn(value, property)) {
    return null;
  }
  const field = value[property];
  if (!field || typeof field !== "object" || Array.isArray(field)) {
    fail("invalid_task_list_item", `${property} must be an object`);
  }
  return field;
}

function taskKeyString(value) {
  if (typeof value === "string") {
    return value;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return "";
  }
  const cloud = text(value.cloud_instance_id);
  const workspace = text(value.workspace_id);
  const node = text(value.node_run_id);
  const role = text(value.role);
  if (!cloud || !workspace || !node || !role) {
    return "";
  }
  return `${cloud}/${workspace}/${node}/${role}`;
}

function validTaskKey(value) {
  const parts = value.split("/");
  return parts.length === 4 && parts.slice(0, 3).every(Boolean) && ["worker", "critic"].includes(parts[3]);
}

function projectionOf(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    fail("invalid_task_list_item", "task projection must be an object");
  }
  if (!Array.isArray(value.available_actions) || !value.available_actions.every((action) => typeof action === "string" && action !== "")) {
    fail("invalid_task_list_item", "available_actions must be a string array");
  }
  if (!DISPLAY_STATUSES.has(value.display_status)) {
    fail("invalid_task_list_item", "display_status is unknown");
  }
  if (!value.flags || typeof value.flags !== "object" || Array.isArray(value.flags)) {
    fail("invalid_task_list_item", "flags must be an object");
  }
  if (!Object.values(value.flags).every((enabled) => typeof enabled === "boolean")) {
    fail("invalid_task_list_item", "flag values must be boolean");
  }
  const rawFlags = value.flags;
  const flags = Object.fromEntries(Object.entries(rawFlags).filter(([, enabled]) => enabled === true));
  return {
    display_status: value.display_status,
    available_actions: [...value.available_actions],
    flags,
  };
}

function normalizeItem(value, sourceIndex) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    fail("invalid_task_list_item", "task list item must be an object");
  }
  const key = taskKeyString(value.task_key);
  if (!validTaskKey(key)) {
    fail("invalid_task_list_item", "task_key must be a four-part task identity");
  }
  const compact = typeof value.task_key === "string";
  const remote = objectField(value, "remote");
  const local = objectField(value, "local");
  const keyRole = key.split("/")[3];
  const suppliedRole = optionalText(value, "role") || (remote ? optionalText(remote, "role") : "");
  if ((compact && suppliedRole === "") || (suppliedRole !== "" && (!new Set(["worker", "critic"]).has(suppliedRole) || suppliedRole !== keyRole))) {
    fail("invalid_task_list_item", "role must match task_key");
  }
  const role = suppliedRole || keyRole;
  if (compact && typeof value.remote_available !== "boolean") {
    fail("invalid_task_list_item", "remote_available must be boolean");
  }
  const remoteAvailable = compact ? value.remote_available : remote !== null;
  const issueIdentifier = optionalText(value, "issue_identifier") || (remote ? optionalText(remote, "issue_identifier") : "") || (local ? optionalText(local, "issue_identifier") : "");
  const issueTitle = optionalText(value, "issue_title") || (remote ? optionalText(remote, "issue_title") : "") || (local ? optionalText(local, "issue_title") : "");
  const taskTitle = optionalText(value, "task_title") || (remote ? optionalText(remote, "title") : "") || (remote ? optionalText(remote, "node_name") : "") || optionalText(value, "display_name") || "未命名任务";
  if (compact && optionalText(value, "task_title") === "") {
    fail("invalid_task_list_item", "task_title must be a non-empty string");
  }
  const taskKind = optionalText(value, "task_kind") || (remote ? optionalText(remote, "task_kind") : "") || (local ? optionalText(local, "task_kind") : "");
  if (compact && (!hasOwn(value, "attempt") || !Number.isInteger(value.attempt))) {
    fail("invalid_task_list_item", "attempt must be an integer");
  }
  const rawAttempt = value.attempt ?? remote?.attempt ?? local?.attempt ?? 0;
  if (!Number.isInteger(rawAttempt) || rawAttempt < 0) {
    fail("invalid_task_list_item", "attempt must be a non-negative integer");
  }
  const issueNumber =
    optionalInt(value, "issue_number") ??
    (remote ? optionalInt(remote, "issue_number") : null) ??
    (local ? optionalInt(local, "issue_number") : null) ??
    0;
  const issueDescription =
    optionalText(value, "issue_description") ||
    (remote ? optionalText(remote, "issue_description") : "") ||
    (local ? optionalText(local, "issue_description") : "");
  const workspaceSlug =
    optionalText(value, "workspace_slug") ||
    (remote ? optionalText(remote, "workspace_slug") : "") ||
    (local ? optionalText(local, "workspace_slug") : "");
  const nodeName = optionalText(value, "node_name") || (remote ? optionalText(remote, "node_name") : "");
  const taskVersion =
    optionalInt(value, "task_version") ?? (remote ? optionalInt(remote, "task_version") : null) ?? 0;
  const contextVersion =
    optionalInt(value, "context_version") ?? (remote ? optionalInt(remote, "context_version") : null) ?? 0;
  return {
    task_key: key,
    issue_identifier: issueIdentifier,
    issue_title: issueTitle,
    issue_number: issueNumber,
    issue_description: issueDescription,
    task_title: taskTitle,
    task_kind: taskKind,
    workspace_slug: workspaceSlug,
    node_name: nodeName,
    role,
    attempt: rawAttempt,
    task_version: taskVersion,
    context_version: contextVersion,
    remote_available: remoteAvailable,
    projection: projectionOf(value.projection),
    source_index: sourceIndex,
  };
}

export function normalizeTaskListEnvelope(envelope) {
  if (!envelope || typeof envelope !== "object" || Array.isArray(envelope)) {
    fail("invalid_task_list_envelope", "task list envelope must be an object");
  }
  if (typeof envelope.schema_version !== "string" || envelope.schema_version.split(".")[0] !== "1" || envelope.ok !== true || !hasOwn(envelope, "error") || envelope.error !== null) {
    fail("invalid_task_list_envelope", "task list envelope version or outcome is invalid");
  }
  const data = envelope.data;
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    fail("invalid_task_list_envelope", "task list envelope data is invalid");
  }
  const command = data.command;
  const result = data.result;
  const observedAt = typeof data.observed_at === "string" ? Date.parse(data.observed_at) : Number.NaN;
  if (
    !Array.isArray(command) || command.length < 3 || !command.every((part) => typeof part === "string") ||
    command[0] !== "cs-cloud" || command[1] !== "task" || command[2] !== "list" ||
    data.performed !== false || data.outcome !== "observed" || !Number.isFinite(observedAt) ||
    !Array.isArray(data.next_commands) || !Array.isArray(result)
  ) {
    fail("invalid_task_list_envelope", "task list envelope command or result is invalid");
  }
  return result.map((item, index) => normalizeItem(item, index));
}

function phaseOf(item) {
  if (item.projection.available_actions.includes("review") || item.role === "critic" || item.task_kind === "review") {
    return "review";
  }
  if (item.task_kind === "rework" || item.attempt > 1) {
    return "rework";
  }
  if (item.role === "worker" || item.task_kind !== "") {
    return "initial";
  }
  return "unknown";
}

function distinctTitle(issueTitle, taskTitle) {
  if (!issueTitle) {
    return taskTitle;
  }
  if (!taskTitle || taskTitle === "未命名任务") {
    return issueTitle;
  }
  const left = issueTitle.toLowerCase();
  const right = taskTitle.toLowerCase();
  if (left === right || left.includes(right)) {
    return issueTitle;
  }
  if (right.includes(left)) {
    return taskTitle;
  }
  return `${issueTitle} - ${taskTitle}`;
}

const MAX_TITLE_RUNES = 40;

function truncateRunes(value, max) {
  const runes = [...value];
  if (runes.length <= max) {
    return value;
  }
  return `${runes.slice(0, max).join("")}…`;
}

// title_line 主体。withTail=false 用于同列表重复计数；true 时追加 node_run_id 后 8 位。
// 顺序：distinctTitle（完整标题）→ 截断 → 追加 identifier 前缀/限定符/尾缀（后三者永不截断）。
function titleLineOf(item, withTail) {
  const title = truncateRunes(
    distinctTitle(item.issue_title || "", item.task_title || "未命名任务"),
    MAX_TITLE_RUNES,
  );
  const tail = withTail ? (item.task_key.split("/")[2] ?? "").slice(-8) : "";
  if (item.issue_identifier) {
    return tail ? `${item.issue_identifier} ${title}·${tail}` : `${item.issue_identifier} ${title}`;
  }
  const inner = item.issue_number > 0 ? `#${item.issue_number}` : "无 Issue";
  return `${title}（${tail ? `${inner}·${tail}` : inner}）`;
}

const MAX_DESCRIPTION_SNIPPET = 20;

function snippetOf(value) {
  const collapsed = text(value).replace(/\s+/g, " ");
  const runes = [...collapsed];
  if (runes.length <= MAX_DESCRIPTION_SNIPPET) {
    return collapsed;
  }
  return `${runes.slice(0, MAX_DESCRIPTION_SNIPPET).join("")}…`;
}

function isMarkdownImageOnly(value) {
  // 兼容 Go 侧按长度截断导致 markdown 图片链接缺失闭合括号的情况：
  // 去掉全部空白后，整段仍是单个 ![alt](url) 标记（可截断、可不带右括号）即视为纯图片。
  const compact = text(value).replace(/\s+/g, "");
  return /^!\[[^\]]*\]\([^)]*\)?$/.test(compact);
}

function roleLabelOf(item) {
  return item.role === "critic" ? "审核者" : "执行者";
}

// 工作区字段：slug 为空、或等于 task_key 的 workspace_id 段（裸 ID 无语义）时整个省略。
function workspaceFieldOf(item) {
  const workspaceId = item.task_key.split("/")[1] ?? "";
  return item.workspace_slug && item.workspace_slug !== workspaceId
    ? `工作区:${item.workspace_slug}`
    : "";
}

// 备注字段：描述为空 / 纯 markdown 图片（含 Go 侧截断未闭合形态）/ 摘要已含于标题时整个省略。
function remarkFieldOf(item) {
  if (!item.issue_description) {
    return "";
  }
  const collapsed = text(item.issue_description).replace(/\s+/g, " ");
  if (isMarkdownImageOnly(collapsed)) {
    return "";
  }
  const snippet = snippetOf(item.issue_description);
  const titleText = `${item.issue_title || ""} ${item.task_title || ""}`.toLowerCase();
  if (titleText.includes(snippet.toLowerCase())) {
    return "";
  }
  return `备注:「${snippet}」`;
}

// detail_line：骨架字段恒显示；工作区/备注无值时整段省略。
function detailLineOf(item, phase, presentation) {
  const parts = [
    `阶段:${PHASE_LABELS[phase]}`,
    `下一步:${presentation.recommended_action}`,
    `角色:${roleLabelOf(item)}`,
  ];
  const workspace = workspaceFieldOf(item);
  if (workspace) {
    parts.push(workspace);
  }
  const remark = remarkFieldOf(item);
  if (remark) {
    parts.push(remark);
  }
  return parts.join("｜");
}

function actionPresentation(actions) {
  let recommendedAction;
  let statusLabel;
  if (actions.includes("review")) {
    recommendedAction = "review";
    statusLabel = "可审查";
  } else if (actions.includes("submit")) {
    recommendedAction = "submit";
    statusLabel = "可提交";
  } else if (actions.includes("handle")) {
    recommendedAction = "handle";
    statusLabel = "待处理";
  } else if (actions.includes("get")) {
    recommendedAction = "get";
    statusLabel = "可查看";
  } else {
    recommendedAction = null;
    statusLabel = "可操作";
  }
  const recommended = recommendedAction ? ACTION_VERBS[recommendedAction] : "可操作";
  const secondary = actions.filter((action) => action !== recommendedAction).map((action) => ACTION_VERBS[action] ?? action);
  return { status_label: statusLabel, recommended_action: recommended, secondary_actions: secondary };
}

function flagHintsOf(flags) {
  return Object.entries(flags)
    .filter(([, enabled]) => enabled === true)
    .map(([name]) => FLAG_HINTS[name] ?? name);
}

function buildPageItems(visible) {
  const baseLines = visible.map((item) => titleLineOf(item, false));
  const titleCounts = new Map();
  for (const line of baseLines) {
    titleCounts.set(line, (titleCounts.get(line) ?? 0) + 1);
  }
  return visible.map((item, offset) => {
    const index = offset + 1;
    const phase = phaseOf(item);
    const presentation = actionPresentation(item.projection.available_actions);
    const hints = flagHintsOf(item.projection.flags);
    const duplicated = titleCounts.get(baseLines[offset]) > 1;
    return {
      index,
      title_line: duplicated ? titleLineOf(item, true) : baseLines[offset],
      detail_line: detailLineOf(item, phase, presentation),
      phase,
      phase_label: PHASE_LABELS[phase],
      status_label: presentation.status_label,
      recommended_action: presentation.recommended_action,
      secondary_actions: presentation.secondary_actions,
      display_status: item.projection.display_status,
      available_actions: item.projection.available_actions,
      attempt: item.attempt,
      role: item.role,
      workspace_slug: item.workspace_slug ?? "",
      node_name: item.node_name ?? "",
      issue_number: item.issue_number ?? 0,
      issue_description: item.issue_description ?? "",
      task_version: item.task_version ?? 0,
      context_version: item.context_version ?? 0,
      flags: item.projection.flags,
      flag_hints: hints,
    };
  });
}

export function prepareTaskListArtifacts(items, options = {}) {
  const pageSize = options.pageSize ?? DEFAULT_PAGE_SIZE;
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > MAX_PAGE_SIZE) {
    fail("invalid_page_size", `page size must be between 1 and ${MAX_PAGE_SIZE}`);
  }
  const seen = new Set();
  const visible = [];
  let historyHidden = 0;
  for (const item of items) {
    if (!item.remote_available || item.projection.display_status === "ended" || item.projection.available_actions.length === 0) {
      historyHidden += 1;
      continue;
    }
    if (seen.has(item.task_key)) {
      continue;
    }
    seen.add(item.task_key);
    visible.push(item);
  }
  if (visible.length > DEFAULT_PAGE_SIZE) {
    visible.sort((left, right) => {
      const phaseDifference = PHASE_ORDER.get(phaseOf(left)) - PHASE_ORDER.get(phaseOf(right));
      return phaseDifference || left.source_index - right.source_index;
    });
  }

  const phaseCounts = { review: 0, rework: 0, initial: 0, unknown: 0 };
  visible.forEach((item) => {
    phaseCounts[phaseOf(item)] += 1;
  });
  const indexed = buildPageItems(visible);
  const pages = [];
  for (let offset = 0; offset < indexed.length; offset += pageSize) {
    pages.push(indexed.slice(offset, offset + pageSize));
  }
  const bindings = {
    schema_version: "1.0",
    items: visible.map((item, offset) => ({ index: offset + 1, task_key: item.task_key })),
  };
  const manifest = {
    schema_version: "1.0",
    view: "agent-list-pages",
    count: visible.length,
    history_hidden: historyHidden,
    page_size: pageSize,
    phase_counts: phaseCounts,
    page_files: pages.map((_, index) => `page-${String(index + 1).padStart(3, "0")}.json`),
    bindings_file: "bindings.json",
  };
  return { manifest, pages, bindings };
}

function writeJSON(file, value) {
  fs.writeFileSync(file, `${JSON.stringify(value)}\n`, { encoding: "utf8", flag: "wx" });
}

export function extractTaskListFile(inputFile, outputDirectory, pageSize = DEFAULT_PAGE_SIZE) {
  const input = path.resolve(inputFile);
  const output = path.resolve(outputDirectory);
  let payload;
  try {
    payload = fs.readFileSync(input, "utf8");
  } catch {
    fail("task_list_file_unavailable", "task list JSON file cannot be read");
  }
  if (payload.charCodeAt(0) === 0xfeff) {
    payload = payload.slice(1);
  }
  let envelope;
  try {
    envelope = JSON.parse(payload);
  } catch {
    fail("invalid_task_list_json", "task list file is not valid JSON");
  }
  const artifacts = prepareTaskListArtifacts(normalizeTaskListEnvelope(envelope), { pageSize });
  try {
    fs.mkdirSync(output);
    artifacts.pages.forEach((page, index) => writeJSON(path.join(output, artifacts.manifest.page_files[index]), page));
    writeJSON(path.join(output, artifacts.manifest.bindings_file), artifacts.bindings);
    writeJSON(path.join(output, "manifest.json"), artifacts.manifest);
  } catch (error) {
    if (error instanceof ExtractTaskListError) {
      throw error;
    }
    fail("task_list_output_unavailable", "task list output directory must be new and writable");
  }
  return {
    manifest: path.join(output, "manifest.json"),
    count: artifacts.manifest.count,
    pages: artifacts.manifest.page_files.length,
  };
}

function parseArguments(argv) {
  if (argv.length < 1) {
    fail("invalid_arguments", "input JSON file is required");
  }
  const input = argv[0];
  let output = `${input}.agent-list`;
  let pageSize = DEFAULT_PAGE_SIZE;
  for (let index = 1; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--output-dir" && index + 1 < argv.length) {
      output = argv[++index];
    } else if (argument.startsWith("--output-dir=")) {
      output = argument.slice("--output-dir=".length);
    } else if (argument === "--page-size" && index + 1 < argv.length) {
      pageSize = Number(argv[++index]);
    } else if (argument.startsWith("--page-size=")) {
      pageSize = Number(argument.slice("--page-size=".length));
    } else {
      fail("invalid_arguments", "unsupported or incomplete extractor argument");
    }
  }
  return { input, output, pageSize };
}

function samePath(left, right) {
  const leftResolved = path.resolve(left);
  const rightResolved = path.resolve(right);
  if (process.platform === "win32") {
    return leftResolved.toLowerCase() === rightResolved.toLowerCase();
  }
  return leftResolved === rightResolved;
}

const isMain = process.argv[1] && samePath(process.argv[1], fileURLToPath(import.meta.url));
if (isMain) {
  try {
    const { input, output, pageSize } = parseArguments(process.argv.slice(2));
    process.stdout.write(`${JSON.stringify(extractTaskListFile(input, output, pageSize))}\n`);
  } catch (error) {
    const code = error instanceof ExtractTaskListError ? error.code : "extract_task_list_failed";
    process.stderr.write(`${JSON.stringify({ ok: false, error: code })}\n`);
    process.exitCode = 1;
  }
}
