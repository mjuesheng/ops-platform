-- 删除通用临时会话表。
-- 审核已回到 AI 会话内完成（技能侧 prepare/commit --approved），
-- 平台这张表从建成起就没有真实调用方，属于死代码。
DROP TABLE IF EXISTS `ops_interaction_session`;
