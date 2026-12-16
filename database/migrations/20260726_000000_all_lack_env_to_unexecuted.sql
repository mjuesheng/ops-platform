-- 把所有 ResourceNotExistError 变体(_cluster/_acmp/_scp/_cluster__2/_nbu 等)
-- 以及未找到 az_id 等所有"缺少环境"类的失败记录统一改为"未执行"。
--
-- test_result = 'unexecuted' (系统自带枚举值,标签"未执行")
-- result_desc = '环境资源池错误或环境不存在'
-- handle_result = 'handling' (处理中)
-- failure_type 保持 '缺少环境' 不变
-- 已执行一次,本文件归档备查。

-- 覆盖所有 ResourceNotExistError 变体(含 testclaw.utils 前缀)
UPDATE case_failure
SET test_result='unexecuted',
    result_desc='环境资源池错误或环境不存在',
    handle_result='handling',
    update_time=NOW()
WHERE (failure_reason LIKE 'resource_lock.exceptions.ResourceNotExistError%'
   OR failure_reason LIKE 'testclaw.utils.resource_lock.exceptions.ResourceNotExistError%')
  AND test_result != 'unexecuted';

-- 兜底:所有 failure_type='缺少环境' 且尚未改 unexecuted 的剩余记录(含 az_id 未找到等)
UPDATE case_failure
SET test_result='unexecuted',
    result_desc='环境资源池错误或环境不存在',
    handle_result='handling',
    update_time=NOW()
WHERE failure_type='缺少环境' AND test_result != 'unexecuted';
