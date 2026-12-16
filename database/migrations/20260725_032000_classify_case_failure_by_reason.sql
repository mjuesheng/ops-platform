-- 按系统自带 7 类 failure_type 枚举(缺少环境/基础设施/环境故障/自动化问题/产品bug/测试设计/产品变更),
-- 对 case_failure 表中 failure_type='待确认' 或为空的记录,基于 failure_reason 文本模式做批量归类。
-- 不动 handle_result/process_status/test_result/test_result_detail,避免破坏 CRH 同步状态和人工标注。
-- 已执行一次,本文件归档备查。

UPDATE case_failure SET failure_type='缺少环境', update_time=NOW()
WHERE (failure_type IS NULL OR failure_type='' OR failure_type='待确认') AND (
  failure_reason LIKE 'resource_lock.exceptions.ResourceNotExistError%'
  OR failure_reason LIKE 'testclaw.utils.resource_lock.exceptions.ResourceNotExistError%'
  OR failure_reason LIKE '%salmon.runner.exceptions.NoneRemoteServerAllocated%'
  OR failure_reason LIKE 'AssertionError: 未找到集群IP为%的az_id%'
);

UPDATE case_failure SET failure_type='基础设施', update_time=NOW()
WHERE (failure_type IS NULL OR failure_type='' OR failure_type='待确认') AND (
  failure_reason LIKE '%socket.timeout%' OR failure_reason LIKE '%ConnectionTimeout%'
  OR failure_reason LIKE '%connect timeout%' OR failure_reason LIKE '%ConnectTimeout%'
  OR failure_reason LIKE '%ETIMEDOUT%' OR failure_reason LIKE '%Connection refused%'
  OR failure_reason LIKE '%ECONNRESET%' OR failure_reason LIKE 'RuntimeError: SSH 连接失败%'
  OR failure_reason LIKE '%Connection: Remote end disconnected%'
);

UPDATE case_failure SET failure_type='环境故障', update_time=NOW()
WHERE (failure_type IS NULL OR failure_type='' OR failure_type='待确认') AND (
  failure_reason LIKE 'hci.pp.common.exceptions.NotExistResourceException%'
  OR failure_reason LIKE 'hci.pp.common.exceptions.ApiFailException%'
  OR failure_reason LIKE 'hci.pp.common.exceptions.TaskFailException%'
  OR failure_reason LIKE 'hci.pp.common.exceptions.LogFailException%'
  OR failure_reason LIKE 'hci.pp.common.exceptions.CommandFailedError%'
  OR failure_reason LIKE 'hci.pp.common.exceptions.WaitUntilException%'
  OR failure_reason LIKE 'AssertionError: SCP虚拟机SSH不可达%'
  OR failure_reason LIKE 'AssertionError: 主备模式下备节点%'
  OR failure_reason LIKE 'AssertionError: admin scope登录失败%'
  OR failure_reason LIKE 'AssertionError: 获取资源池列表失败: 401%'
  OR failure_reason LIKE 'OSError: 执行命令失败%'
);

UPDATE case_failure SET failure_type='自动化问题', update_time=NOW()
WHERE (failure_type IS NULL OR failure_type='' OR failure_type='待确认') AND (
  failure_reason LIKE 'AttributeError%' OR failure_reason LIKE 'ValueError%'
  OR failure_reason LIKE 'KeyError%' OR failure_reason LIKE 'TypeError%'
  OR failure_reason LIKE 'IndexError%'
  OR failure_reason LIKE '%ImportError%' OR failure_reason LIKE '%ModuleNotFoundError%'
  OR failure_reason LIKE 'Exception: the first sub selector%'
  OR failure_reason LIKE 'tdata.base.DependentNotFoundError%'
  OR failure_reason LIKE 'ctypes.ArgumentError%'
  OR failure_reason LIKE 'hci.pp.common.exceptions.RequestError%'
);

UPDATE case_failure SET failure_type='测试设计', update_time=NOW()
WHERE (failure_type IS NULL OR failure_type='' OR failure_type='待确认') AND (
  failure_reason LIKE 'RuntimeError: 资源申请条件为空%'
  OR failure_reason LIKE 'RuntimeError: 当前模板%不存在%'
  OR failure_reason LIKE 'Exception: 虚拟机%快照失败%'
);

UPDATE case_failure SET failure_type='产品bug', update_time=NOW()
WHERE (failure_type IS NULL OR failure_type='' OR failure_type='待确认') AND failure_reason LIKE 'AssertionError: %';

UPDATE case_failure SET failure_type='产品变更', update_time=NOW()
WHERE (failure_type IS NULL OR failure_type='' OR failure_type='待确认') AND (
  failure_reason LIKE '%API变更%' OR failure_reason LIKE '%需求变更%'
);
