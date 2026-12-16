-- 把已归类(failure_type 非'待确认'且非空)的 case_failure 记录的 handle_result 统一设为 'handling'(处理中)。
-- 仅本地修改,不动 process_status/test_result/test_result_detail/result_desc。
-- sync_failure_to_crh=false 时不会同步到 CRH,安全。
-- 已执行一次,本文件归档备查。

UPDATE case_failure SET handle_result='handling', update_time=NOW()
WHERE failure_type IS NOT NULL AND failure_type != '' AND failure_type != '待确认';
