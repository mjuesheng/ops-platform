-- 给 env_info 增加 custom_prompt 字段，用于环境级覆盖公共提示词模板
-- 公共模板存 config/inspect.yaml.prompt_template（无需新表）
-- 行为：custom_prompt 非空 → 整体覆盖公共模板；含 {{> common_template}} 占位符 → 先内联公共模板再追加自定义内容；为空 → 用公共模板

ALTER TABLE `env_info`
  ADD COLUMN `custom_prompt` TEXT NULL DEFAULT NULL COMMENT '环境级自定义提示词，留空用公共模板；含 {{> common_template}} 则先内联公共模板';
