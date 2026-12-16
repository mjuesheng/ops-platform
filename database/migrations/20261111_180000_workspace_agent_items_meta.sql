-- 工作区模板的「技能/插件」元数据
--
-- skills_json 保持原样（slug 字符串数组），所有既有读取路径不受影响。
-- items_json 只存附加信息：类型（skill/plugin）与标签（说明用在什么地方）：
--   {"env-ops":{"type":"skill","tags":["巡检","运维"]},
--    "cosknow":{"type":"plugin","tags":["知识库"]}}
--
-- 为什么单独一列而不是把 skills_json 改成对象数组：
--   skills_json 被下发门禁、版本比对、技能组编辑等多处直接当字符串数组用，
--   改数据结构会把风险扩散到所有调用方；附加信息是纯增量需求，单独存更稳。
--
-- 标签是自由文本，由公共模板维护；部署时按标签筛选要安装哪些技能/插件。

ALTER TABLE `ops_workspace_agent`
    ADD COLUMN `items_json` LONGTEXT DEFAULT NULL
    COMMENT '技能/插件元数据 {slug:{type,tags[]}}，skills_json 仍是 slug 列表'
    AFTER `skills_json`;
