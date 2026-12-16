-- 为平台内置 AI 助手创建只读数据库账号
-- 仅允许 SELECT，禁止任何写操作/DDL，强制底层权限边界

CREATE USER IF NOT EXISTS 'ops_assistant_ro'@'localhost' IDENTIFIED BY 'AssistantRO@2026';

-- 授予 dfx_ops_console 库所有表的 SELECT 权限
GRANT SELECT ON dfx_ops_console.* TO 'ops_assistant_ro'@'localhost';

-- 显式拒绝写操作（即使未来误授也兜底）
REVOKE INSERT, UPDATE, DELETE, CREATE, DROP, ALTER, INDEX, REFERENCES, LOCK TABLES, EXECUTE ON dfx_ops_console.* FROM 'ops_assistant_ro'@'localhost';

FLUSH PRIVILEGES;
