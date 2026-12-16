-- 添加环境告警缓存字段
-- alerts: JSON，存储 {offlineNodes: [], storageAlerts: [], updatedAt: 'ISO时间'}

ALTER TABLE env_info
  ADD COLUMN alerts JSON DEFAULT NULL
  COMMENT '告警缓存：{offlineNodes:[ip列表], storageAlerts:[告警列表]}';