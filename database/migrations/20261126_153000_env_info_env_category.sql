-- ACG 环境接入原先只填一个「用途」自由文本（env_usage），实际填的是分类
-- （稳定性 / 性能 / 稳定版本升级…）。现在把它拆成两个概念：
--   env_category  类型：固定枚举 性能 / 稳定性 / 可靠性 / 其他
--   env_usage     用途：自由描述（保留原列，历史值不动）
-- 历史数据按枚举归并：精确命中三个枚举值就照搬，其余非空值归「其他」。
ALTER TABLE `env_info`
  ADD COLUMN `env_category` varchar(32) DEFAULT NULL
  COMMENT '环境类型：性能/稳定性/可靠性/其他'
  AFTER `env_usage`;

UPDATE `env_info`
   SET `env_category` = CASE
         WHEN `env_usage` = '性能' THEN '性能'
         WHEN `env_usage` = '稳定性' THEN '稳定性'
         WHEN `env_usage` = '可靠性' THEN '可靠性'
         WHEN `env_usage` LIKE '%稳定性%' THEN '稳定性'
         WHEN `env_usage` LIKE '%可靠性%' THEN '可靠性'
         WHEN `env_usage` LIKE '%性能%' THEN '性能'
         WHEN `env_usage` IS NOT NULL AND `env_usage` <> '' THEN '其他'
         ELSE NULL
       END
 WHERE `platform_product_code` = 'acg'
   AND `env_category` IS NULL
   AND `env_usage` IS NOT NULL
   AND `env_usage` <> '';
