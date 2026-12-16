-- P-D2 / M06：加唯一键/索引（在还原库演练；真实库 M05 切换窗口后执行）
--
-- 前置（后置条件，不成立则不记成功）：
--   1) 所有行 source_item_key 非空；
--   2) 无 (result_id, source_item_key) 重复。
-- 唯一键防并发重复创建（方案 §：缺的是"完整的运行、修订、唯一键与首次插入竞争控制"）。
--
-- 证据保护（方案 §）：anomalies→results 既有外键是 ON DELETE CASCADE，会因删 run
--   连带删掉已建闭环证据。这里**不重建**该外键（避免动无关结构），但新增的
--   闭环证据表（草案/事件/动作/回执）外键一律 RESTRICT/软删除（见 pc03 定义）。
--   本文件仅加 anomalies 的规范唯一键。

ALTER TABLE `testclaw_anomalies` ADD UNIQUE KEY `uk_result_item` (`result_id`, `source_item_key`);
