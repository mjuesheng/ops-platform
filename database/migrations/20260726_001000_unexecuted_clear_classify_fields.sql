-- 修正规则:测试结果='未执行'时,失败分类(failure_type)和处理结果(handle_result)字段不应有值。
-- 所有含 resource_lock.exceptions.ResourceNotExistError 的记录统一为:
--   test_result = 'unexecuted'
--   result_desc = '环境资源池异常或不存在'
--   failure_type = '' (清空)
--   handle_result = '' (清空)
-- 同时把上一轮已设为 unexecuted 但保留了 failure_type/handle_result 的记录(AssertError 未找到 az_id 类)
-- 也按本规则清空 failure_type/handle_result,并统一 result_desc 文案。
-- 已执行一次,本文件归档备查。

UPDATE case_failure
SET test_result='unexecuted',
    result_desc='环境资源池异常或不存在',
    failure_type='',
    handle_result='',
    update_time=NOW()
WHERE failure_reason LIKE '%resource_lock.exceptions.ResourceNotExistError%';

-- 清空其他 unexecuted 记录的 failure_type/handle_result(规则一致)
UPDATE case_failure
SET failure_type='',
    handle_result='',
    update_time=NOW()
WHERE test_result='unexecuted' AND (failure_type != '' OR handle_result != '');

-- 统一所有 unexecuted 记录的 result_desc 文案
UPDATE case_failure
SET result_desc='环境资源池异常或不存在',
    update_time=NOW()
WHERE test_result='unexecuted' AND result_desc != '环境资源池异常或不存在';
