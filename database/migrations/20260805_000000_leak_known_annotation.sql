-- 给 resource_leak_excluded_processes 加「已知标注」语义
-- 之前该表只表达「排除（不参与泄露检测显示）」
-- 现新增 is_known=1 表示「已知泄露，保留显示并打标签用于人工对比，不剔除」
-- 现有数据 is_known 默认 0，保持原「排除」语义不变

ALTER TABLE resource_leak_excluded_processes
  ADD COLUMN is_known TINYINT(1) NOT NULL DEFAULT 0
    COMMENT '0=排除（不在泄露列表显示）, 1=已知标注（保留显示，仅打标签）',
  ADD COLUMN td_id VARCHAR(32) NOT NULL DEFAULT ''
    COMMENT 'TD号（关联缺陷/工单）',
  ADD COLUMN updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    COMMENT '最近更新时间';

-- 加索引方便按 is_known 分类查询
ALTER TABLE resource_leak_excluded_processes
  ADD INDEX idx_is_known (is_known);
