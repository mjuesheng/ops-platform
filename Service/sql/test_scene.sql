-- 测试场景表
CREATE TABLE IF NOT EXISTS test_scene (
    id INT AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(100) NOT NULL COMMENT '场景名称',
    icon VARCHAR(10) DEFAULT '🎯' COMMENT '图标',
    description TEXT COMMENT '描述',
    sort INT DEFAULT 0 COMMENT '排序',
    create_time DATETIME DEFAULT CURRENT_TIMESTAMP,
    update_time DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY uk_name (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='测试场景表';

-- 场景流水线关联表
CREATE TABLE IF NOT EXISTS test_scene_pipeline (
    id INT AUTO_INCREMENT PRIMARY KEY,
    scene_id INT NOT NULL COMMENT '场景ID',
    pipeline_id VARCHAR(100) NOT NULL COMMENT '流水线ID',
    add_time DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uk_scene_pipeline (scene_id, pipeline_id),
    KEY idx_scene_id (scene_id),
    KEY idx_pipeline_id (pipeline_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='场景流水线关联表';