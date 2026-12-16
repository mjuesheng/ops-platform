-- 预置模板 dfx_env_ops 增加 ops-review-process。
--
-- 这个技能消费平台下发的整批审核清单：逐条按处置路径（提 issue / 沉淀经验 /
-- 按意见重查）处理，每条完成立刻回执，最后 finalize。没有它，批次发到会话里
-- 没人消费，永远停在 processing。
--
-- 与 20261027_180000 同源问题：seedBuiltin 见到模板已存在就 return，
-- 所以已部署环境只能靠迁移拿到新技能。
--
-- 追加而非覆盖：skills_json 可能被维护人手工调整过，只补缺失的那一个。
-- MariaDB 的 JSON_ARRAY_APPEND 一次只能追加一个值，所以单独一条 UPDATE。

UPDATE `ops_workspace_agent`
   SET `skills_json` = JSON_ARRAY_APPEND(`skills_json`, '$', 'ops-review-process')
 WHERE `is_builtin` = 1
   AND JSON_VALID(`skills_json`)
   AND JSON_CONTAINS(`skills_json`, '"ops-review-process"') = 0;
