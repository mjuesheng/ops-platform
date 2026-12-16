-- TestClaw 新数据库结构
-- 主表：存储报告汇总信息和完整 JSON
CREATE TABLE IF NOT EXISTS testclaw_results_new (
    id                      INT AUTO_INCREMENT PRIMARY KEY,
    result_id               VARCHAR(64)  NOT NULL UNIQUE,
    cluster_ip              VARCHAR(64),
    env_name                VARCHAR(128),
    test_type               VARCHAR(32),
    report_time             DATETIME,
    init_time               DATETIME,
    env_status              VARCHAR(32)  DEFAULT 'unknown',
    test_executed           TINYINT(1)   DEFAULT 0,
    frontend_authenticated  TINYINT(1)   DEFAULT 0,
    suspected_bug           INT          DEFAULT 0,
    known_bug               INT          DEFAULT 0,
    known_non_bug           INT          DEFAULT 0,
    pending                 INT          DEFAULT 0,
    total                   INT          DEFAULT 0,
    actionable_count        INT          DEFAULT 0,
    env_context             JSON,
    stats                   JSON,
    init_prompt             TEXT,
    raw_report              JSON,
    product_version         VARCHAR(32),
    confirm_status          VARCHAR(32)  DEFAULT 'unconfirmed',
    create_time             DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_cluster_ip  (cluster_ip),
    INDEX idx_test_type   (test_type),
    INDEX idx_confirm     (confirm_status),
    INDEX idx_create_time (create_time DESC)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 异常项表：每条检查项一行记录
CREATE TABLE IF NOT EXISTS testclaw_anomalies (
    id                 INT AUTO_INCREMENT PRIMARY KEY,
    result_id          VARCHAR(64)  NOT NULL,
    source             VARCHAR(64),
    type               VARCHAR(128),
    description        TEXT,
    verdict            VARCHAR(32),
    verdict_label      VARCHAR(64),
    is_actionable      TINYINT(1)   DEFAULT 0,
    match_percent      INT,
    experience_id      VARCHAR(64),
    experience_desc    VARCHAR(256),
    experience_basis   TEXT,
    raw_data           JSON,
    INDEX idx_result_id  (result_id),
    INDEX idx_verdict    (verdict),
    INDEX idx_actionable (is_actionable),
    FOREIGN KEY (result_id) REFERENCES testclaw_results_new(result_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;