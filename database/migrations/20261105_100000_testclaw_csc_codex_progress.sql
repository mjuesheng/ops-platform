-- CSC-Codex 巡检通道：记录运行时会话 cid 与看门狗进度。
-- 平台据此拉会话消息解析 [[OPS_PROGRESS]]，判断假死并向会话发「继续」。

-- 会话 cid 已由 POST /api/ai/sessions 写入 codex_thread_id，不再重复加列。
ALTER TABLE `testclaw_results_new`
    ADD COLUMN `ops_progress_stage` varchar(32) DEFAULT NULL
        COMMENT '技能回写的最新进度阶段（env-ops 进度标记）' AFTER `last_progress_at`,
    ADD COLUMN `ops_progress_done` tinyint unsigned DEFAULT NULL
        COMMENT '已完成步数' AFTER `ops_progress_stage`,
    ADD COLUMN `ops_progress_total` tinyint unsigned DEFAULT NULL
        COMMENT '总步数（固定 5）' AFTER `ops_progress_done`,
    ADD COLUMN `ops_nudge_count` tinyint unsigned NOT NULL DEFAULT 0
        COMMENT '看门狗已向该会话发过「继续」的次数' AFTER `ops_progress_total`;
