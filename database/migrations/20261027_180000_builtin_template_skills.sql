-- 预置模板 dfx_env_ops 增加两个技能：日志采集、提产品 issue。
--
-- 为什么必须用迁移而不是只改 config/shenma.yaml：
--   seedBuiltin 只在表里**没有**预置模板时插入，已有模板直接 return。
--   也就是配置只对全新安装生效，已部署的环境永远拿不到新技能。
--
-- 为什么是"追加"而不是整体覆盖 skills_json：
--   这一列维护人可能在页面上手改过（增删技能、调顺序）。整体覆盖会把别人的
--   改动一起冲掉。这里只把缺的那个补进去，已存在就不动——幂等，可重复执行。
--
-- 注意 MariaDB 的 JSON_ARRAY_APPEND 一次只能追加一个值（多值会报
-- "Incorrect parameter count"），所以分两条写，不合并。

UPDATE `ops_workspace_agent`
   SET `skills_json` = JSON_ARRAY_APPEND(`skills_json`, '$', 'dfx-collect-log')
 WHERE `is_builtin` = 1
   AND JSON_VALID(`skills_json`)
   AND JSON_CONTAINS(`skills_json`, '"dfx-collect-log"') = 0;

UPDATE `ops_workspace_agent`
   SET `skills_json` = JSON_ARRAY_APPEND(`skills_json`, '$', 'dfx-submit-product-issue')
 WHERE `is_builtin` = 1
   AND JSON_VALID(`skills_json`)
   AND JSON_CONTAINS(`skills_json`, '"dfx-submit-product-issue"') = 0;
