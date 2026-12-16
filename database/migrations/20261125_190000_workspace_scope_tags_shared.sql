-- 场景标签选择升级为「页面 / 手动更新 / 自动更新」共用的一份配置，
-- 不再只服务自动更新，因此把列名从 auto_update_scope_json 改为 scope_tags_json。
-- 保留原数据；NULL = 还没配置（按全部处理），[] = 显式选了全部。
ALTER TABLE `ops_workspace_agent_runtime`
  CHANGE COLUMN `auto_update_scope_json` `scope_tags_json` TEXT NULL
      COMMENT '能力使用场景标签 JSON 数组；NULL=未配置（全部），[]=显式全部';
