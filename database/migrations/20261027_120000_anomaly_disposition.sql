-- 异常处置闭环第一步：让"定性趋向"和"审核会话"有地方落
--
-- 背景
-- ----
-- 框架目的是**发现有效的产品问题**。现在的链路里，AI 排查（ops-unmatched-diagnose）
-- 的结论没有地方表达，报告也不带它，平台只能看到一个笼统的 verdict。
-- 于是"这条到底是不是产品问题、凭什么这么看、有多可信"全都丢了。
--
-- 这次加的是**趋向（disposition）**，不是判定（verdict）。三者严格分开：
--   verdict            = 机器判定（报告算出来的）
--   disposition        = AI 排查后的趋向（本列）——产品问题 / 非产品问题 / 待定
--   developer_outcome  = 开发人工结论（已有列）
-- 三者**不可互相覆盖**。
--
-- 另外把这次检查对应的 cs-cloud 会话 id 存在结果上：审核时弹出**这次检查的会话**
-- （带完整原始上下文），而不是为每条异常各开一个。注意：技能可能以非平台下发的
-- 方式被调用，这时**没有原会话**，codex_thread_id 允许为空——那是合法状态，
-- 平台会另开一个新会话，并在页面上标注"无原始上下文"。
--
-- 为什么 pending 时四字段必填：非平台下发时审核会话没有原上下文，AI 只能依据
-- 报告数据说话。所以趋向、可信度、证据、诊断摘要必须在报告里写全，
-- 不能指望"审核时 AI 还记得现场"。

ALTER TABLE `testclaw_anomalies`
    ADD COLUMN `disposition` VARCHAR(32) NULL
        COMMENT 'AI 排查后的定性趋向：product_issue/non_product_issue/undetermined。注意不是 verdict（机器判定），也不是 developer_outcome（开发结论）',
    ADD COLUMN `disposition_confidence` VARCHAR(16) NULL
        COMMENT '趋向的可信度：high/medium/low',
    ADD COLUMN `disposition_evidence` JSON NULL
        COMMENT '证据链：AI 据此给出趋向的依据列表',
    ADD COLUMN `diagnosis_note` TEXT NULL
        COMMENT 'AI 做了哪些探查、结果是什么。undetermined 时必填，否则等于没说';

ALTER TABLE `testclaw_results_new`
    ADD COLUMN `codex_thread_id` VARCHAR(128) NULL
        COMMENT '这次检查对应的 cs-cloud 会话 id，审核时弹出它。NULL=非平台下发（合法状态），平台另开新会话';

CREATE INDEX `idx_anomalies_disposition` ON `testclaw_anomalies` (`result_id`, `disposition`);
