-- 把 case_failure 表的两个 varchar 列缩小到实际数据所需长度
-- case_name 实际 max=117 字符，从 varchar(512) 缩到 varchar(150)
-- real_case_name 实际 max=256 字符，从 varchar(512) 缩到 varchar(300)
-- 缩小列宽后 MySQL filesort 临时表内存占用大幅降低，GROUP BY 性能更好
-- 同时让 (pipeline_id, failure_reason(150), real_case_name) 复合索引可塞进 3072 字节限制
ALTER TABLE `case_failure`
  MODIFY `case_name` VARCHAR(150) NULL,
  MODIFY `real_case_name` VARCHAR(300) NULL;
