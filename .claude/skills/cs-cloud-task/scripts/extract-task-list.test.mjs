import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  ExtractTaskListError,
  extractTaskListFile,
  normalizeTaskListEnvelope,
  prepareTaskListArtifacts,
} from "./extract-task-list.mjs";

function key(index, role = "worker") {
  return {
    cloud_instance_id: "cloud",
    workspace_id: "workspace",
    node_run_id: `node-${index}`,
    role,
  };
}

function taskEnvelope(result, command = ["cs-cloud", "task", "list"]) {
  return {
    schema_version: "1.0",
    ok: true,
    data: {
      request_id: "request-1",
      command,
      task_key: null,
      performed: false,
      outcome: "observed",
      state_before: null,
      state_after: null,
      observed_at: "2026-08-18T08:00:00Z",
      result,
      next_commands: [],
    },
    error: null,
  };
}

function fullTask(index, overrides = {}) {
  const role = overrides.role ?? "worker";
  return {
    task_key: key(index, role),
    display_name: `显示名 ${index}`,
    remote: {
      issue_identifier: `COS-${100 + index}`,
      issue_title: `Issue 标题 ${index}`,
      title: `任务标题 ${index}`,
      task_kind: overrides.taskKind ?? "implementation",
      role,
      attempt: overrides.attempt ?? 1,
    },
    projection: {
      display_status: overrides.status ?? "not_prepared",
      available_actions: overrides.actions ?? ["get", "handle"],
      flags: overrides.flags ?? {},
    },
  };
}

test("normalizes a full envelope and creates bounded ordered artifacts", () => {
  const visible = Array.from({ length: 10 }, (_, index) => fullTask(index + 1));
  visible[8] = fullTask(9, { role: "critic", taskKind: "review", actions: ["get", "review"] });
  visible[9] = fullTask(10, { attempt: 2, taskKind: "rework" });
  const localOnly = {
    task_key: key(50),
    display_name: "本地历史",
    local: { issue_identifier: "COS-50", issue_title: "历史", task_kind: "implementation", attempt: 1 },
    projection: { display_status: "read_only", available_actions: ["get"], flags: {} },
  };
  const ended = fullTask(51, { status: "ended", actions: ["get"] });
  const envelope = taskEnvelope([...visible, visible[0], localOnly, ended]);

  const normalized = normalizeTaskListEnvelope(envelope);
  const artifacts = prepareTaskListArtifacts(normalized, { pageSize: 8 });

  assert.equal(artifacts.manifest.count, 10);
  assert.equal(artifacts.manifest.history_hidden, 2);
  assert.deepEqual(artifacts.manifest.phase_counts, { review: 1, rework: 1, initial: 8, unknown: 0 });
  assert.deepEqual(artifacts.pages.map((page) => page.length), [8, 2]);
  assert.equal(artifacts.pages[0][0].phase, "review");
  assert.equal(artifacts.pages[0][1].phase, "rework");
  assert.equal(artifacts.pages[0][0].title_line, "COS-109 Issue 标题 9 - 任务标题 9");
  assert.equal(artifacts.pages[0][0].phase_label, "成果审查");
  assert.equal(artifacts.pages[0][0].status_label, "可审查");
  assert.equal(artifacts.pages[0][0].recommended_action, "审核");
  assert.deepEqual(artifacts.pages[0][0].secondary_actions, ["查看"]);
  assert.equal(artifacts.pages[0][0].detail_line, "阶段:成果审查｜下一步:审核｜角色:审核者");
  assert.equal(artifacts.pages[0][1].phase_label, "返工");
  assert.equal(artifacts.pages[0][1].status_label, "待处理");
  assert.equal(artifacts.pages[0][1].recommended_action, "处理");
  assert.deepEqual(artifacts.pages[0][1].secondary_actions, ["查看"]);
  assert.equal(artifacts.pages[0][1].title_line, "COS-110 Issue 标题 10 - 任务标题 10");
  assert.equal(artifacts.pages[0][1].detail_line, "阶段:返工｜下一步:处理｜角色:执行者");
  assert.equal(artifacts.bindings.items[0].task_key, "cloud/workspace/node-9/critic");
  assert.equal(artifacts.bindings.items.at(-1).index, 10);
});

test("accepts the compact agent-list result and preserves placeholders", () => {
  const envelope = taskEnvelope([{
        task_key: "cloud/workspace/node/worker",
        task_title: "修复任务",
        role: "worker",
        attempt: 1,
        remote_available: true,
        projection: { display_status: "not_prepared", available_actions: ["handle"], flags: {} },
      }], ["cs-cloud", "task", "list", "--view", "agent-list"]);

  const artifacts = prepareTaskListArtifacts(normalizeTaskListEnvelope(envelope));
  assert.equal(artifacts.pages[0][0].title_line, "修复任务（无 Issue）");
  assert.equal(artifacts.pages[0][0].phase_label, "首次执行");
  assert.equal(artifacts.pages[0][0].status_label, "待处理");
  assert.equal(artifacts.pages[0][0].recommended_action, "处理");
  assert.equal(artifacts.pages[0][0].detail_line, "阶段:首次执行｜下一步:处理｜角色:执行者");
  assert.equal(artifacts.bindings.items[0].task_key, "cloud/workspace/node/worker");
});

test("keeps flag hints as data out of the rendered lines", () => {
  const envelope = taskEnvelope([
    fullTask(1, { flags: { offline: true } }),
    fullTask(2, { actions: ["get"] }),
  ]);
  const artifacts = prepareTaskListArtifacts(normalizeTaskListEnvelope(envelope));
  assert.deepEqual(artifacts.pages[0][0].flag_hints, ["离线"]);
  assert.equal(artifacts.pages[0][0].title_line, "COS-101 Issue 标题 1 - 任务标题 1");
  assert.equal(artifacts.pages[0][0].detail_line, "阶段:首次执行｜下一步:处理｜角色:执行者");
  assert.equal(artifacts.pages[0][1].status_label, "可查看");
  assert.equal(artifacts.pages[0][1].recommended_action, "查看");
  assert.deepEqual(artifacts.pages[0][1].secondary_actions, []);
  assert.equal(artifacts.pages[0][1].title_line, "COS-102 Issue 标题 2 - 任务标题 2");
  assert.equal(artifacts.pages[0][1].detail_line, "阶段:首次执行｜下一步:查看｜角色:执行者");
});

test("appends the node_run_id tail only for duplicated title lines", () => {
  const makeTask = (node) => ({
    task_key: { cloud_instance_id: "cloud", workspace_id: "workspace", node_run_id: node, role: "worker" },
    display_name: `显示名 ${node}`,
    remote: {
      issue_identifier: "COS-1",
      issue_title: "同一 Issue",
      title: "同一标题",
      task_kind: "implementation",
      role: "worker",
      attempt: 1,
    },
    projection: { display_status: "not_prepared", available_actions: ["get", "handle"], flags: {} },
  });
  const artifacts = prepareTaskListArtifacts(
    normalizeTaskListEnvelope(taskEnvelope([makeTask("abcdef0123456789abcd0001"), makeTask("abcdef0123456789abcd0002")])),
  );
  assert.equal(artifacts.pages[0][0].title_line, "COS-1 同一 Issue - 同一标题·abcd0001");
  assert.equal(artifacts.pages[0][0].detail_line, "阶段:首次执行｜下一步:处理｜角色:执行者");
  assert.equal(artifacts.pages[0][1].title_line, "COS-1 同一 Issue - 同一标题·abcd0002");
});

test("strips a UTF-8 BOM before parsing the persisted list", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cs-cloud-task-list-"));
  try {
    const input = path.join(root, "list.json");
    const output = path.join(root, "output");
    fs.writeFileSync(input, `﻿${JSON.stringify(taskEnvelope([fullTask(1)]))}`, "utf8");
    const summary = extractTaskListFile(input, output, 8);
    assert.equal(summary.count, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("writes a small manifest, page files, and a separate binding file", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cs-cloud-task-list-"));
  try {
    const input = path.join(root, "list.json");
    const output = path.join(root, "output");
    fs.writeFileSync(input, JSON.stringify(taskEnvelope([fullTask(1)])), "utf8");

    const summary = extractTaskListFile(input, output, 8);
    assert.equal(summary.count, 1);
    assert.equal(summary.pages, 1);
    assert.equal(summary.manifest, path.join(output, "manifest.json"));
    assert.equal(JSON.parse(fs.readFileSync(summary.manifest, "utf8")).bindings_file, "bindings.json");
    assert.equal(JSON.parse(fs.readFileSync(path.join(output, "page-001.json"), "utf8")).length, 1);
    assert.equal(JSON.parse(fs.readFileSync(path.join(output, "bindings.json"), "utf8")).items.length, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("rejects invalid envelopes without guessing another JSON path", () => {
  assert.throws(
    () => normalizeTaskListEnvelope({ schema_version: "1.0", ok: true, data: { result: {} }, error: null }),
    (error) => error instanceof ExtractTaskListError && error.code === "invalid_task_list_envelope",
  );
});

test("filters hidden duplicates before deduplicating visible tasks", () => {
  const local = {
    task_key: key(70),
    display_name: "本地历史",
    projection: { display_status: "read_only", available_actions: ["get"], flags: {} },
  };
  const remote = fullTask(70);

  const artifacts = prepareTaskListArtifacts(normalizeTaskListEnvelope(taskEnvelope([local, remote])));
  assert.equal(artifacts.manifest.count, 1);
  assert.equal(artifacts.manifest.history_hidden, 1);
  assert.equal(artifacts.bindings.items[0].task_key, "cloud/workspace/node-70/worker");
});

test("rejects page sizes above the bounded output limit", () => {
  assert.throws(
    () => prepareTaskListArtifacts(normalizeTaskListEnvelope(taskEnvelope([fullTask(1)])), { pageSize: 9 }),
    (error) => error instanceof ExtractTaskListError && error.code === "invalid_page_size",
  );
});

test("requires the complete successful task-list envelope", () => {
  const missingOutcome = taskEnvelope([]);
  delete missingOutcome.data.outcome;
  const wrongCommand = taskEnvelope([], [null, "task", "list"]);

  for (const envelope of [missingOutcome, wrongCommand]) {
    assert.throws(
      () => normalizeTaskListEnvelope(envelope),
      (error) => error instanceof ExtractTaskListError && error.code === "invalid_task_list_envelope",
    );
  }
});

test("rejects invalid compact field types instead of silently hiding tasks", () => {
  const valid = {
    task_key: "cloud/workspace/node/worker",
    task_title: "任务",
    role: "worker",
    attempt: 1,
    remote_available: true,
    projection: { display_status: "not_prepared", available_actions: ["handle"], flags: {} },
  };
  const invalidItems = [
    { ...valid, remote_available: "yes" },
    { ...valid, role: "critic" },
    { ...valid, projection: { ...valid.projection, display_status: "mystery" } },
    { ...valid, projection: { ...valid.projection, flags: [] } },
    { ...valid, issue_number: "260" },
    { ...valid, task_version: -1 },
    { ...valid, workspace_slug: 5 },
  ];

  for (const item of invalidItems) {
    assert.throws(
      () => normalizeTaskListEnvelope(taskEnvelope([item])),
      (error) => error instanceof ExtractTaskListError && error.code === "invalid_task_list_item",
    );
  }
});

test("collapses duplicated issue and task titles into a single title", () => {
  const same = {
    ...fullTask(1),
    remote: { ...fullTask(1).remote, issue_title: "列表任务区分度太低", title: "列表任务区分度太低" },
  };
  const substring = {
    ...fullTask(2),
    remote: { ...fullTask(2).remote, issue_title: "修复 cs-cloud 列表区分度", title: "列表区分度" },
  };
  const artifacts = prepareTaskListArtifacts(normalizeTaskListEnvelope(taskEnvelope([same, substring])));
  assert.equal(artifacts.pages[0][0].title_line, "COS-101 列表任务区分度太低");
  assert.equal(artifacts.pages[0][1].title_line, "COS-102 修复 cs-cloud 列表区分度");
});

test("renders workspace and remark fields in the detail line", () => {
  const envelope = taskEnvelope([{
    task_key: "cloud/ws/node-a/worker",
    issue_identifier: "COS-260",
    issue_title: "列表任务区分度太低",
    task_title: "列表任务区分度太低",
    issue_number: 260,
    issue_description: "每行只有标题，缺少节点与角色上下文",
    workspace_slug: "costrict-team",
    node_name: "agent-a",
    task_kind: "implementation",
    role: "worker",
    attempt: 1,
    remote_available: true,
    projection: { display_status: "not_prepared", available_actions: ["get", "handle"], flags: {} },
  }], ["cs-cloud", "task", "list", "--view", "agent-list"]);
  const artifacts = prepareTaskListArtifacts(normalizeTaskListEnvelope(envelope));
  const item = artifacts.pages[0][0];
  assert.equal(item.workspace_slug, "costrict-team");
  assert.equal(item.node_name, "agent-a");
  assert.equal(item.issue_number, 260);
  assert.equal(item.role, "worker");
  assert.equal(item.title_line, "COS-260 列表任务区分度太低");
  assert.equal(item.detail_line, "阶段:首次执行｜下一步:处理｜角色:执行者｜工作区:costrict-team｜备注:「每行只有标题，缺少节点与角色上下文」");
});

test("skips a description snippet that is only a markdown image, even when truncated", () => {
  const envelope = taskEnvelope([{
    task_key: "cloud/ws/node/worker",
    issue_identifier: "COS-260",
    issue_title: "列表任务区分度太低",
    task_title: "列表任务区分度太低",
    issue_description: "![image.png](https://example.internal/workflow-backend/uploads/workspaces/99002d8a-truncated",
    role: "worker",
    attempt: 1,
    remote_available: true,
    projection: { display_status: "not_prepared", available_actions: ["handle"], flags: {} },
  }], ["cs-cloud", "task", "list", "--view", "agent-list"]);
  const artifacts = prepareTaskListArtifacts(normalizeTaskListEnvelope(envelope));
  assert.equal(artifacts.pages[0][0].title_line, "COS-260 列表任务区分度太低");
  assert.equal(artifacts.pages[0][0].detail_line, "阶段:首次执行｜下一步:处理｜角色:执行者");
});

test("keeps attempt and versions as data fields without rendering them", () => {
  const envelope = taskEnvelope([{
    task_key: "cloud/ws/node/worker",
    issue_identifier: "COS-300",
    issue_title: "离线维护",
    task_title: "离线维护",
    role: "worker",
    attempt: 2,
    task_version: 3,
    context_version: 2,
    remote_available: true,
    projection: { display_status: "ready", available_actions: ["get", "handle"], flags: { offline: true } },
  }], ["cs-cloud", "task", "list", "--view", "agent-list"]);
  const artifacts = prepareTaskListArtifacts(normalizeTaskListEnvelope(envelope));
  const item = artifacts.pages[0][0];
  assert.equal(item.title_line, "COS-300 离线维护");
  assert.equal(item.detail_line, "阶段:返工｜下一步:处理｜角色:执行者");
  assert.equal(item.attempt, 2);
  assert.equal(item.task_version, 3);
  assert.equal(item.context_version, 2);
  assert.deepEqual(item.flag_hints, ["离线"]);
});

test("falls back to the issue number when the identifier is missing", () => {
  const envelope = taskEnvelope([{
    task_key: "cloud/ws/node/worker",
    issue_title: "修复任务",
    task_title: "修复任务",
    issue_number: 260,
    role: "worker",
    attempt: 1,
    remote_available: true,
    projection: { display_status: "not_prepared", available_actions: ["handle"], flags: {} },
  }], ["cs-cloud", "task", "list", "--view", "agent-list"]);
  const artifacts = prepareTaskListArtifacts(normalizeTaskListEnvelope(envelope));
  assert.equal(artifacts.pages[0][0].title_line, "修复任务（#260）");
  assert.equal(artifacts.pages[0][0].detail_line, "阶段:首次执行｜下一步:处理｜角色:执行者");
});

test("extracts the new context fields from the full remote shape", () => {
  const envelope = taskEnvelope([{
    task_key: key(7),
    display_name: "显示名 7",
    remote: {
      issue_identifier: "COS-107",
      issue_title: "Issue 标题 7",
      title: "任务标题 7",
      issue_number: 107,
      issue_description: "远端描述正文",
      workspace_slug: "costrict-team",
      node_name: "agent-7",
      task_kind: "implementation",
      role: "worker",
      attempt: 1,
      task_version: 5,
      context_version: 4,
    },
    projection: { display_status: "not_prepared", available_actions: ["get", "handle"], flags: {} },
  }]);
  const normalized = normalizeTaskListEnvelope(envelope)[0];
  assert.equal(normalized.issue_number, 107);
  assert.equal(normalized.issue_description, "远端描述正文");
  assert.equal(normalized.workspace_slug, "costrict-team");
  assert.equal(normalized.node_name, "agent-7");
  assert.equal(normalized.task_version, 5);
  assert.equal(normalized.context_version, 4);
});

test("disambiguates duplicated no-issue titles with the node_run_id tail", () => {
  const makeTask = (node) => ({
    task_key: `cloud/workspace/${node}/worker`,
    task_title: "编码交付",
    role: "worker",
    attempt: 1,
    remote_available: true,
    projection: { display_status: "not_prepared", available_actions: ["handle"], flags: {} },
  });
  const lone = { ...makeTask("node-lone-0000"), task_title: "孤任务" };
  const envelope = taskEnvelope(
    [makeTask("abcdef01234567891e8a7da4"), makeTask("abcdef01234567891e8a7da5"), lone],
    ["cs-cloud", "task", "list", "--view", "agent-list"],
  );
  const artifacts = prepareTaskListArtifacts(normalizeTaskListEnvelope(envelope));
  assert.equal(artifacts.pages[0][0].title_line, "编码交付（无 Issue·1e8a7da4）");
  assert.equal(artifacts.pages[0][1].title_line, "编码交付（无 Issue·1e8a7da5）");
  assert.equal(artifacts.pages[0][2].title_line, "孤任务（无 Issue）");
});

test("combines the issue number qualifier with the tail for duplicated titles", () => {
  const makeTask = (node) => ({
    task_key: `cloud/ws/${node}/worker`,
    task_title: "修复任务",
    issue_number: 260,
    role: "worker",
    attempt: 1,
    remote_available: true,
    projection: { display_status: "not_prepared", available_actions: ["handle"], flags: {} },
  });
  const envelope = taskEnvelope(
    [makeTask("abcdef0123456789abcd0001"), makeTask("abcdef0123456789abcd0002")],
    ["cs-cloud", "task", "list", "--view", "agent-list"],
  );
  const artifacts = prepareTaskListArtifacts(normalizeTaskListEnvelope(envelope));
  assert.equal(artifacts.pages[0][0].title_line, "修复任务（#260·abcd0001）");
  assert.equal(artifacts.pages[0][1].title_line, "修复任务（#260·abcd0002）");
});

test("truncates the distinct title to 40 runes without counting the identifier", () => {
  const longTitle = "标".repeat(45);
  const envelope = taskEnvelope([{
    task_key: "cloud/ws/node/worker",
    issue_identifier: "COS-400",
    issue_title: longTitle,
    task_title: longTitle,
    role: "worker",
    attempt: 1,
    remote_available: true,
    projection: { display_status: "not_prepared", available_actions: ["handle"], flags: {} },
  }], ["cs-cloud", "task", "list", "--view", "agent-list"]);
  const artifacts = prepareTaskListArtifacts(normalizeTaskListEnvelope(envelope));
  assert.equal(artifacts.pages[0][0].title_line, `COS-400 ${"标".repeat(40)}…`);
});

test("counts duplicates on the truncated title so clipped titles still get the tail", () => {
  const makeTask = (node, lastRune) => ({
    task_key: `cloud/ws/${node}/worker`,
    issue_identifier: "COS-5",
    issue_title: `${"标".repeat(40)}${lastRune}`,
    task_title: `${"标".repeat(40)}${lastRune}`,
    role: "worker",
    attempt: 1,
    remote_available: true,
    projection: { display_status: "not_prepared", available_actions: ["handle"], flags: {} },
  });
  const envelope = taskEnvelope(
    [makeTask("abcdef0123456789abcd0001", "甲"), makeTask("abcdef0123456789abcd0002", "乙")],
    ["cs-cloud", "task", "list", "--view", "agent-list"],
  );
  const artifacts = prepareTaskListArtifacts(normalizeTaskListEnvelope(envelope));
  assert.equal(artifacts.pages[0][0].title_line, `COS-5 ${"标".repeat(40)}…·abcd0001`);
  assert.equal(artifacts.pages[0][1].title_line, `COS-5 ${"标".repeat(40)}…·abcd0002`);
});

test("omits the workspace field when the slug is missing or equals the workspace id", () => {
  const makeTask = (node, name, slug) => ({
    task_key: `cloud/costrict-team/${node}/worker`,
    task_title: name,
    ...(slug ? { workspace_slug: slug } : {}),
    role: "worker",
    attempt: 1,
    remote_available: true,
    projection: { display_status: "not_prepared", available_actions: ["handle"], flags: {} },
  });
  const envelope = taskEnvelope(
    [makeTask("node-a", "任务甲", ""), makeTask("node-b", "任务乙", "costrict-team"), makeTask("node-c", "任务丙", "demo111")],
    ["cs-cloud", "task", "list", "--view", "agent-list"],
  );
  const artifacts = prepareTaskListArtifacts(normalizeTaskListEnvelope(envelope));
  assert.equal(artifacts.pages[0][0].detail_line, "阶段:首次执行｜下一步:处理｜角色:执行者");
  assert.equal(artifacts.pages[0][1].detail_line, "阶段:首次执行｜下一步:处理｜角色:执行者");
  assert.equal(artifacts.pages[0][2].detail_line, "阶段:首次执行｜下一步:处理｜角色:执行者｜工作区:demo111");
});

test("omits or truncates the remark by the existing snippet rules", () => {
  const makeTask = (node, identifier, description) => ({
    task_key: `cloud/ws/${node}/worker`,
    issue_identifier: identifier,
    issue_title: "备注验证",
    task_title: "备注验证",
    issue_description: description,
    role: "worker",
    attempt: 1,
    remote_available: true,
    projection: { display_status: "not_prepared", available_actions: ["handle"], flags: {} },
  });
  const envelope = taskEnvelope(
    [
      makeTask("node-a", "COS-901", "备注验证"),
      makeTask("node-b", "COS-902", "一二三四五六七八九十一二三四五六七八九十一二三4567890"),
    ],
    ["cs-cloud", "task", "list", "--view", "agent-list"],
  );
  const artifacts = prepareTaskListArtifacts(normalizeTaskListEnvelope(envelope));
  assert.equal(artifacts.pages[0][0].detail_line, "阶段:首次执行｜下一步:处理｜角色:执行者");
  assert.equal(
    artifacts.pages[0][1].detail_line,
    "阶段:首次执行｜下一步:处理｜角色:执行者｜备注:「一二三四五六七八九十一二三四五六七八九十…」",
  );
});
