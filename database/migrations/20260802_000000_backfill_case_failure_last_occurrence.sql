-- 回填 case_failure.last_occurrence（之前同步未写该字段，全部为 NULL）
-- 用 case_result.start_time（真实构建开始时间）按 pipeline_id + case_id 关联回填
-- 一个 case_failure 可能对应多个 case_result（不同 build_id），取最早的 start_time 作为首次失败时间
-- 之后同步会用 GREATEST(IFNULL(last_occurrence, ?), ?) 维护，不会再被覆盖为更早的值

UPDATE case_failure cf
JOIN (
    SELECT
        cr.pipeline_id AS pipeline_id,
        cr.case_id     AS case_id,
        MIN(cr.start_time) AS min_start
    FROM case_result cr
    WHERE cr.start_time IS NOT NULL
      AND cr.status IN ('failed', 'auto_failed')
    GROUP BY cr.pipeline_id, cr.case_id
) m
  ON m.pipeline_id = cf.pipeline_id
 AND m.case_id     = cf.case_id
SET cf.last_occurrence = m.min_start
WHERE cf.last_occurrence IS NULL;
