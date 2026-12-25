-- 失败分析页「需要分析的测试套」白名单：可增可删
-- 说明：本系统里「测试套」与「流水线」是同一实体（pipeline_info 一行），
-- 故本表仅存 pipeline_id，名称等信息实时 JOIN pipeline_info 取，避免名称漂移。
CREATE TABLE IF NOT EXISTS `analysis_suite` (
  `id` int NOT NULL AUTO_INCREMENT,
  `pipeline_id` varchar(64) COLLATE utf8mb4_unicode_ci NOT NULL,
  `sort_order` int NOT NULL DEFAULT 0,
  `enabled` tinyint(1) NOT NULL DEFAULT 1,
  `create_time` datetime DEFAULT CURRENT_TIMESTAMP,
  `update_time` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_pipeline_id` (`pipeline_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 预置用户指定的三个测试套
INSERT INTO `analysis_suite` (`pipeline_id`, `sort_order`) VALUES
  ('6aa90b34b8c25f53a326a475', 1),
  ('6b04f96a22f6962b93dad53d', 2),
  ('6b233fea22f6962b93db51eb', 3)
ON DUPLICATE KEY UPDATE `sort_order` = VALUES(`sort_order`);
