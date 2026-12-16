-- 诊断结论的论证结构：从「证据罗列」升级为「可审查的推理」
--
-- 背景
-- ----
-- disposition_evidence 只是若干条事实字符串，页面上平铺成列表。人能看出
-- "查到了什么"，看不出"为什么这些事实能推出这个结论、还缺什么、什么情况下
-- 结论会失效"。结果是每条证据都要人自己重新组织推理，反而更费解。
--
-- 这次新增 disposition_argument，存技能给出的结构化论证：
--   claim        一句话结论
--   reasoning_mode  推理方式（deduction / abduction / induction）
--   derivation   推导简述（可选，页面默认只展示这几行）
--   evidence     结构化事实依据（E1/E2…，含类型、可靠性、支撑/反驳指向）
--   warrants     理论依据（W1/W2…，结论成立所依赖的规则/理论及适用范围）
--   hypotheses   假设与排除（H1/H2…，采纳/排除/未验证 + 判别证据 + 证伪条件）
--   coverage     覆盖情况（assumptions 未验证前提、gaps 证据缺口）
--   rebuttals    反证条件（出现即结论失效）
--   qualifier    可信度与理由
--
-- 兼容：旧数据为 NULL，页面按原 disposition_evidence 列表渲染，不做回填。

ALTER TABLE `testclaw_anomalies`
    ADD COLUMN `disposition_argument` JSON NULL
        COMMENT '论证结构（claim/warrants/hypotheses/coverage/rebuttals/qualifier）；NULL=旧数据，按 disposition_evidence 渲染'
        AFTER `disposition_evidence`;
