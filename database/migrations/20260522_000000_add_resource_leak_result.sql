-- 资源泄露检测结果存储表
CREATE TABLE IF NOT EXISTS resource_leak_result (
    id INT AUTO_INCREMENT PRIMARY KEY,
    cluster_ip VARCHAR(64) NOT NULL COMMENT '集群IP',
    run_at DATETIME NOT NULL COMMENT '检测执行时间',
    run_type TINYINT NOT NULL DEFAULT 0 COMMENT '0=自动,1=手动',
    days INT NOT NULL DEFAULT 7 COMMENT '检测天数',
    result_json LONGTEXT COMMENT '完整结果JSON',
    summary_normal INT DEFAULT 0,
    summary_leak INT DEFAULT 0,
    summary_no_data INT DEFAULT 0,
    summary_error INT DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_cluster_run (cluster_ip, run_at DESC)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;