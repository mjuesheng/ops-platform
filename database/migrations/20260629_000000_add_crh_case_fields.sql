-- 失败分析 CRH 双向同步：新增 test_result / test_result_detail / handle_result / result_desc / case_duplicate_id 字段
ALTER TABLE `case_failure`
  ADD COLUMN `test_result` varchar(32) DEFAULT 'auto_failed' COMMENT '测试结果枚举：auto_successed/auto_failed/unexecuted/running/block/debug_successed',
  ADD COLUMN `test_result_detail` text DEFAULT NULL COMMENT '失败原因详情JSON（与CRH test_result_detail结构一致）',
  ADD COLUMN `handle_result` varchar(64) DEFAULT 'unhandle' COMMENT '处理结果枚举：handling/waiting_bug_to_fixed/waiting_resource/waiting_others_to_fixed/rerun_for_local/rerun_for_ci/unmodified_and_local_rerun_passed/unmodified_and_ci_rerun_passed/modified_and_local_rerun_passed/modified_and_ci_rerun_passed/manual_passed/delete_case/waiting_modify/unhandle',
  ADD COLUMN `result_desc` varchar(2048) DEFAULT NULL COMMENT '结果备注',
  ADD COLUMN `case_duplicate_id` varchar(128) DEFAULT NULL COMMENT 'CRH用例副本ID（PUT接口路径参数）';
