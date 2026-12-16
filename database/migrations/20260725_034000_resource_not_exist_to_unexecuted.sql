-- 把 'resource_lock.exceptions.ResourceNotExistError: 根本不存在满足_cluster要求的...' 这类失败统一改为"未执行":
--   test_result = 'unexecuted' (系统自带枚举值,标签"未执行")
--   result_desc = '环境资源池错误或环境不存在'  (备注)
--   handle_result = 'handling' (处理中)
--   failure_type 保留为'缺少环境'(已由前一迁移归类,代表问题性质)
-- 已执行一次,本文件归档备查。

UPDATE case_failure
SET test_result='unexecuted',
    result_desc='环境资源池错误或环境不存在',
    handle_result='handling',
    update_time=NOW()
WHERE failure_reason LIKE 'resource_lock.exceptions.ResourceNotExistError: 根本不存在满足_cluster要求的%';
