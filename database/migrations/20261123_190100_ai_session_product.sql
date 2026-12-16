CREATE TABLE IF NOT EXISTS ops_ai_session_product (
    employee_id VARCHAR(128) NOT NULL,
    backend_key VARCHAR(160) NOT NULL,
    session_id VARCHAR(180) NOT NULL,
    product_code VARCHAR(64) NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (employee_id, backend_key, session_id),
    INDEX by_product (product_code, employee_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

