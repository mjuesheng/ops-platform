-- 自动更新的同步范围（初版列名，随后由 190000 重命名为共享的 scope_tags_json）。
-- 存 JSON 字符串数组；NULL / 空数组 = 模板全部条目。
ALTER TABLE `ops_workspace_agent_runtime`
  ADD COLUMN `auto_update_scope_json` TEXT NULL
      COMMENT '自动更新同步的场景标签 JSON 数组；空 = 全部'
      AFTER `auto_update_interval_hours`;
