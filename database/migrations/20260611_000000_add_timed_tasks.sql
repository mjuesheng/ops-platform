ALTER TABLE pipeline_config ADD COLUMN timed_tasks JSON DEFAULT NULL COMMENT '定时任务配置(JSON)';
