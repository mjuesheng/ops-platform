-- P-C / S02-S03：testclaw_anomalies 稳定关联与人工结论字段
--
-- 只加可空字段与 (result_id, source_item_key) 唯一键的**前置**（唯一键在 M06 阶段建，
-- 本迁移先加字段）。
--
-- 幂等：按 information_schema 逐列判断后再 ALTER。历史版本是 12 条裸 ALTER，
-- 一旦中途失败（例如 ALTER 期间发生死锁）会留下"部分列已加、部分列缺失"的
-- 残缺状态；而 migrate.js 遇到 Duplicate column 会把整个文件标记为已执行，
-- 缺失的列再也不会补上，后续迁移就会报 Unknown column 并让服务反复重启。
-- 逐列判断后本文件可以从任意中间状态重跑。
--   不使用 DELIMITER/存储过程（migrate.js 以 conn.query(整文件) 执行）。

SET @db := DATABASE();

SET @sql := IF((SELECT COUNT(*) FROM information_schema.columns
    WHERE table_schema = @db AND table_name = 'testclaw_anomalies' AND column_name = 'source_uuid') = 0,
  'ALTER TABLE `testclaw_anomalies` ADD COLUMN `source_uuid` VARCHAR(64) NULL COMMENT ''提取原始 UUID''',
  'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.columns
    WHERE table_schema = @db AND table_name = 'testclaw_anomalies' AND column_name = 'source_item_key') = 0,
  'ALTER TABLE `testclaw_anomalies` ADD COLUMN `source_item_key` VARCHAR(80) NULL COMMENT ''规范行 uuid:<uuid>；历史别名/无 UUID 行 legacy:<既有 id>''',
  'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.columns
    WHERE table_schema = @db AND table_name = 'testclaw_anomalies' AND column_name = 'canonical_anomaly_id') = 0,
  'ALTER TABLE `testclaw_anomalies` ADD COLUMN `canonical_anomaly_id` BIGINT NULL COMMENT ''正常行指自己；重复历史行指规范行（可空过渡）''',
  'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.columns
    WHERE table_schema = @db AND table_name = 'testclaw_anomalies' AND column_name = 'machine_revision') = 0,
  'ALTER TABLE `testclaw_anomalies` ADD COLUMN `machine_revision` BIGINT NOT NULL DEFAULT 0 COMMENT ''当前机器结果版本''',
  'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.columns
    WHERE table_schema = @db AND table_name = 'testclaw_anomalies' AND column_name = 'source_hash') = 0,
  'ALTER TABLE `testclaw_anomalies` ADD COLUMN `source_hash` CHAR(64) NULL COMMENT ''影响草拟的证据/判定内容哈希''',
  'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.columns
    WHERE table_schema = @db AND table_name = 'testclaw_anomalies' AND column_name = 'is_current') = 0,
  'ALTER TABLE `testclaw_anomalies` ADD COLUMN `is_current` TINYINT NOT NULL DEFAULT 1 COMMENT ''当前报告是否仍含此条目''',
  'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.columns
    WHERE table_schema = @db AND table_name = 'testclaw_anomalies' AND column_name = 'feedback_version') = 0,
  'ALTER TABLE `testclaw_anomalies` ADD COLUMN `feedback_version` BIGINT NOT NULL DEFAULT 0 COMMENT ''人工反馈并发控制''',
  'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.columns
    WHERE table_schema = @db AND table_name = 'testclaw_anomalies' AND column_name = 'feedback_state') = 0,
  'ALTER TABLE `testclaw_anomalies` ADD COLUMN `feedback_state` VARCHAR(32) NOT NULL DEFAULT ''unhandled'' COMMENT ''unhandled/deferred/linked/reviewed''',
  'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.columns
    WHERE table_schema = @db AND table_name = 'testclaw_anomalies' AND column_name = 'developer_outcome') = 0,
  'ALTER TABLE `testclaw_anomalies` ADD COLUMN `developer_outcome` VARCHAR(32) NOT NULL DEFAULT ''unconfirmed'' COMMENT ''开发人工结论，与机器 verdict 分开''',
  'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.columns
    WHERE table_schema = @db AND table_name = 'testclaw_anomalies' AND column_name = 'root_cause_status') = 0,
  'ALTER TABLE `testclaw_anomalies` ADD COLUMN `root_cause_status` VARCHAR(32) NOT NULL DEFAULT ''unknown'' COMMENT ''unknown/ai_hypothesis/pending_verification/human_accepted''',
  'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.columns
    WHERE table_schema = @db AND table_name = 'testclaw_anomalies' AND column_name = 'issue_url') = 0,
  'ALTER TABLE `testclaw_anomalies` ADD COLUMN `issue_url` VARCHAR(512) NULL COMMENT ''人工登记外部 Issue''',
  'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.columns
    WHERE table_schema = @db AND table_name = 'testclaw_anomalies' AND column_name = 'td_url') = 0,
  'ALTER TABLE `testclaw_anomalies` ADD COLUMN `td_url` VARCHAR(512) NULL COMMENT ''人工登记 TD 链接''',
  'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;
