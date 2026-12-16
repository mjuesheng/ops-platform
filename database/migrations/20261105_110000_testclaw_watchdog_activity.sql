-- 巡检看门狗改为平台侧「动没动」判断：
-- 不再依赖技能自报的 ts 当静默锚点，而是比对会话消息指纹。
-- 指纹变了 = 有新活动；指纹没变 = 静默。完全由平台观测，不依赖 AI 自述。

ALTER TABLE `testclaw_results_new`
    ADD COLUMN `ops_last_msg_sig` varchar(64) DEFAULT NULL
        COMMENT '上一轮观测到的会话消息指纹（条数+末条哈希），用于判断是否有新活动' AFTER `ops_nudge_count`,
    ADD COLUMN `ops_last_seen_at` datetime DEFAULT NULL
        COMMENT '平台最近一次观测到会话有新活动的时间（指纹变化的时刻）' AFTER `ops_last_msg_sig`;
