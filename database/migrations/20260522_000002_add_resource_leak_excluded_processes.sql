-- 资源泄露检测排除的进程配置
CREATE TABLE IF NOT EXISTS resource_leak_excluded_processes (
    id INT AUTO_INCREMENT PRIMARY KEY,
    process_pattern VARCHAR(128) NOT NULL COMMENT '进程名匹配模式（精确匹配）',
    reason VARCHAR(256) DEFAULT '' COMMENT '排除原因',
    excluded_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uk_pattern (process_pattern)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;