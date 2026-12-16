-- 测试任务 (Plan) 与 流水线 关联表
-- 千流的 Plan（测试任务）和 dfx-ops-console 的流水线多对多关联
-- 用于"测试用例"页测试任务 tab 中给 Plan 绑流水线，以及在流水线详情页反向查看关联的 Plan

CREATE TABLE IF NOT EXISTS `tp_plan_pipeline_link` (
  `id`            INT NOT NULL AUTO_INCREMENT,
  `plan_id`       INT NOT NULL COMMENT '千流 Plan ID',
  `plan_name`     VARCHAR(255) NOT NULL DEFAULT '' COMMENT '冗余 Plan 名称（千流返回的 name 字段，避免每次反查千流）',
  `pipeline_id`   INT NOT NULL COMMENT 'dfx-ops-console 流水线 ID（pipeline_config 表的 id）',
  `pipeline_name` VARCHAR(255) NOT NULL DEFAULT '' COMMENT '冗余流水线名称',
  `created_at`    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `created_by`    VARCHAR(64) DEFAULT NULL COMMENT '创建人（dfx-ops-console 用户名）',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_plan_pipeline` (`plan_id`, `pipeline_id`),
  KEY `idx_pipeline` (`pipeline_id`),
  KEY `idx_plan` (`plan_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='千流 Plan ↔ 流水线关联表';
