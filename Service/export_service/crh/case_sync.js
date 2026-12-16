/**
 * CRH 用例标记同步模块
 * 封装 CRH 平台用例测试结论的读写，支持平台↔CRH 双向同步
 */

const { crhRequest, getCrhHeaders } = require('../../utils/crh');
const logger = require('../../utils/logger');
const log = logger.createLogger('crh_case_sync');

const CRH_HOST = 'https://crh.sangfor.com';

// ==================== CRH 枚举常量 ====================

const TEST_RESULT_OPTIONS = [
    { value: 'auto_successed', label: '自动化成功' },
    { value: 'auto_failed', label: '自动化失败' },
    { value: 'unexecuted', label: '未执行' },
    { value: 'running', label: '执行中' },
    { value: 'block', label: '阻塞' },
    { value: 'debug_successed', label: '调试成功' }
];

const HANDLE_RESULT_OPTIONS = [
    { value: 'handling', label: '处理中' },
    { value: 'waiting_bug_to_fixed', label: '等待bug解决' },
    { value: 'waiting_resource', label: '等待资源' },
    { value: 'waiting_others_to_fixed', label: '等待他人解决' },
    { value: 'rerun_for_local', label: '本地重跑中' },
    { value: 'rerun_for_ci', label: 'CI重跑中' },
    { value: 'unmodified_and_local_rerun_passed', label: '未修改&本地重跑通过' },
    { value: 'unmodified_and_ci_rerun_passed', label: '未修改&CI重跑通过' },
    { value: 'modified_and_local_rerun_passed', label: '修改&本地重跑通过' },
    { value: 'modified_and_ci_rerun_passed', label: '修改&CI重跑通过' },
    { value: 'manual_passed', label: '人工执行通过' },
    { value: 'delete_case', label: '删除用例' },
    { value: 'waiting_modify', label: '等待测试设计修改' }
];

const FAIL_REASON_OPTIONS = [
    { value: 'product_bug', label: '产品bug', subType: 'tagInput', subKey: 'product_bug' },
    { value: 'product_changes', label: '产品变更', subType: 'checkbox', subKey: 'product_changes',
      subOptions: [
          { value: 'demand_change', label: '需求变更' },
          { value: 'ui_change', label: 'UI变更' },
          { value: 'api_change', label: 'API变更' },
          { value: 'dev_change', label: '开发实现变更' }
      ]
    },
    { value: 'lack_env', label: '缺少环境', subType: 'checkbox', subKey: 'lack_env',
      subGroups: [
          { label: '存储', options: [
              { value: 'thread_scripts', label: '三副本' },
              { value: 'more_roll', label: '多卷' },
              { value: 'extension_cluster', label: '延伸集群' },
              { value: 'FC_storage', label: 'FC存储' },
              { value: 'iscsi_storage', label: 'iscsi存储' },
              { value: 'other_storage', label: '其他存储相关' }
          ]},
          { label: '网络', options: [
              { value: '10_gigabit_ethernet_port', label: '万兆网口' },
              { value: 'four_network_in_one', label: '四网合一' },
              { value: 'network_aggregation', label: '网络聚合' },
              { value: 'LLDP_switch', label: 'LLDP交换机' },
              { value: 'specific_network_card', label: '特定网卡' },
              { value: 'other_network', label: '其他网络相关' }
          ]},
          { label: '节点', options: [
              { value: 'once_node', label: '单节点' },
              { value: 'gt_three_node', label: '>=3节点' },
              { value: 'unicom_domain', label: '连通域' },
              { value: 'more_cluster', label: '多集群' }
          ]},
          { label: '产品', options: [
              { value: 'HCI', label: 'HCI' },
              { value: 'SKE', label: 'SKE' },
              { value: 'aSec', label: 'aSec' },
              { value: 'aNI', label: 'aNI' },
              { value: 'AICP', label: 'AICP' },
              { value: 'SCP', label: 'SCP' },
              { value: 'SCC', label: 'SCC' }
          ]},
          { label: '配件', options: [
              { value: 'GPU', label: 'GPU' },
              { value: 'ECC/UECC', label: 'ECC/UECC' },
              { value: 'encrypt_card', label: '加密卡' },
              { value: 'HBA_card', label: 'HBA卡' }
          ]},
          { label: '其他', options: [
              { value: 'other_version', label: '其他版本' },
              { value: 'other_node', label: '其他节点相关' },
              { value: 'other_product', label: '其他产品相关' },
              { value: 'other_parts', label: '其他配件' },
              { value: 'other', label: '其他' }
          ]}
      ]
    },
    { value: 'infrastructure', label: '基础设施', subType: 'checkbox', subKey: 'infrastructure',
      subOptions: [
          { value: 'auto_frame', label: '自动化框架' },
          { value: 'pipeline_frame', label: '流水线框架' },
          { value: 'auto_factory', label: '自动化工厂' },
          { value: 'machine_room_malfunction', label: '机房/机柜故障' },
          { value: 'gitlab', label: 'gitlab' },
          { value: 'other', label: '其他' }
      ]
    },
    { value: 'test_design', label: '测试设计', subType: 'none' },
    { value: 'env_malfunction', label: '环境故障', subType: 'groupedCheckbox',
      subGroups: [
          { label: '用例因素', key: 'case_errors', options: [
              { value: 'fault_injection_not_recovered', label: '故障注入未恢复' },
              { value: 'environmental_residues', label: '环境残留' }
          ]},
          { label: '硬件因素', key: 'hardware_errors', options: [
              { value: 'SSD', label: 'SSD' },
              { value: 'HDD', label: 'HDD' },
              { value: 'network_card', label: '网卡' },
              { value: 'network_line', label: '网线' },
              { value: 'power', label: '电源' },
              { value: 'complete_machine', label: '整机' }
          ]},
          { label: '其他', key: 'other', options: [
              { value: 'other', label: '其他' }
          ]}
      ]
    },
    { value: 'automation_issues', label: '自动化问题', subType: 'checkbox', subKey: 'automation_issues',
      subOptions: [
          { value: 'ui_wait', label: 'UI等待问题' },
          { value: 'lack_exception', label: '异常处理缺失' },
          { value: 'execution_node_does_not_match', label: '执行节点不符合条件' },
          { value: 'business_timeout', label: '业务超时' },
          { value: 'control_env_for_not_env', label: '环境的约束导致申请环境不满足' },
          { value: 'code_for_debug', label: '代码未调通' },
          { value: 'not_adapted_to_arm_and_c86', label: '未适配ARM,C86等架构' },
          { value: 'not_adapted_to_low_latency', label: '未适配低时延' },
          { value: 'not_adapted_to_english_and_international', label: '未适配英文、国际版' },
          { value: 'other', label: '其他' }
      ]
    }
];

const BLOCKED_REASON_OPTIONS = [
    { value: 'product_bug', label: '产品bug', subType: 'tagInput', subKey: 'product_bug' },
    { value: 'lack_env', label: '缺少环境', subType: 'checkbox', subKey: 'lack_env',
      subGroups: FAIL_REASON_OPTIONS.find(r => r.value === 'lack_env').subGroups
    },
    { value: 'infrastructure', label: '基础设施', subType: 'checkbox', subKey: 'infrastructure',
      subOptions: FAIL_REASON_OPTIONS.find(r => r.value === 'infrastructure').subOptions
    },
    { value: 'lack_tool', label: '缺少工具', subType: 'textInput', subKey: 'lack_tool' },
    { value: 'undelivered', label: '未交付', subType: 'none' },
    { value: 'test_design', label: '测试设计', subType: 'none' },
    { value: 'auto_incomplete', label: '自动化未完成', subType: 'none' },
    { value: 'other', label: '其他', subType: 'textInput' }
];

// failed_reason 到 failed_reason_detail 各 key 的默认空结构
const FAILED_REASON_DETAIL_TEMPLATE = {
    product_bug: [],
    lack_env: [],
    infrastructure: [],
    product_changes: [],
    automation_issues: [],
    case_errors: [],
    hardware_errors: [],
    other: []
};

// ==================== CRH API 读写 ====================

/**
 * 调用 CRH PUT 接口更新用例测试结论
 * PUT /kong/build_man/v1/task/{caseDuplicateId}/test_result
 */
async function updateCrhCaseResult(caseDuplicateId, data) {
    if (!caseDuplicateId) {
        throw new Error('caseDuplicateId 不能为空');
    }

    const body = {
        attach_descs: [],
        img_descs: [],
        result_desc: data.result_desc || '',
        test_result: data.test_result,
        test_result_detail: data.test_result_detail || {},
        case_id: data.case_id || caseDuplicateId,
        resource_id: data.resource_id || '',
        updater: data.updater || 'dfx-ops-console',
        handle_result: data.handle_result || 'unhandle'
    };

    const result = await crhRequest(CRH_HOST, {
        path: `/kong/build_man/v1/task/${caseDuplicateId}/test_result`,
        method: 'PUT',
        body
    });

    if (result.data?.code !== 200 || !result.data?.success) {
        const msg = result.data?.message || `HTTP ${result.status}`;
        throw new Error(`CRH 用例标记更新失败: ${msg}`);
    }

    log.info(`[CRH同步] 用例 ${caseDuplicateId} 标记更新成功: test_result=${data.test_result}`);
    return result.data;
}

/**
 * 从 CRH 获取用例当前测试结论
 * GET /kong/build_man/v1/task/{caseDuplicateId}/test_result
 */
async function fetchCrhCaseResult(caseDuplicateId) {
    if (!caseDuplicateId) {
        throw new Error('caseDuplicateId 不能为空');
    }

    const result = await crhRequest(CRH_HOST, {
        path: `/kong/build_man/v1/task/${caseDuplicateId}/test_result`
    });

    if (result.status !== 200) {
        throw new Error(`CRH 用例标记获取失败: HTTP ${result.status}`);
    }

    const d = result.data?.data;
    if (!d) {
        throw new Error('CRH 用例标记获取失败: 响应无 data');
    }

    return {
        test_result: d.test_result || null,
        test_result_detail: d.test_result_detail || null,
        handle_result: d.handle_result || null,
        result_desc: d.result_desc || null
    };
}

/**
 * 构建 failed_reason_detail 空模板
 */
function buildEmptyFailedReasonDetail() {
    return JSON.parse(JSON.stringify(FAILED_REASON_DETAIL_TEMPLATE));
}

/**
 * 构建 test_result_detail 空模板
 */
function buildEmptyTestResultDetail() {
    return {
        failed_reason: '',
        failed_reason_detail: buildEmptyFailedReasonDetail(),
        blocked_reason: '',
        blocked_reason_detail: ''
    };
}

/**
 * 平台 failure_type → CRH failed_reason 映射
 */
const FAILURE_TYPE_TO_FAILED_REASON = {
    '待确认': '',
    '产品bug': 'product_bug',
    '产品变更': 'product_changes',
    '缺少环境': 'lack_env',
    '基础设施': 'infrastructure',
    '测试设计': 'test_design',
    '环境故障': 'env_malfunction',
    '自动化问题': 'automation_issues'
};

/**
 * CRH failed_reason → 平台 failure_type 映射
 */
const FAILED_REASON_TO_FAILURE_TYPE = {};
for (const [k, v] of Object.entries(FAILURE_TYPE_TO_FAILED_REASON)) {
    if (v) FAILED_REASON_TO_FAILURE_TYPE[v] = k;
}

/**
 * 平台 process_status → CRH handle_result 映射
 */
const PROCESS_STATUS_TO_HANDLE_RESULT = {
    '待确认': 'unhandle',
    '待处理': 'unhandle',
    '处理中': 'handling',
    '等待bug解决': 'waiting_bug_to_fixed',
    '等待资源': 'waiting_resource',
    '等待他人解决': 'waiting_others_to_fixed',
    '本地重跑中': 'rerun_for_local',
    'CI重跑中': 'rerun_for_ci',
    '未修改&本地重跑通过': 'unmodified_and_local_rerun_passed',
    '未修改&CI重跑通过': 'unmodified_and_ci_rerun_passed',
    '修改&本地重跑通过': 'modified_and_local_rerun_passed',
    '修改&CI重跑通过': 'modified_and_ci_rerun_passed',
    '人工执行通过': 'manual_passed',
    '删除用例': 'delete_case',
    '等待测试设计修改': 'waiting_modify',
    '已解决': 'handling'
};

/**
 * CRH handle_result → 平台 process_status 映射
 */
const HANDLE_RESULT_TO_PROCESS_STATUS = {};
for (const [k, v] of Object.entries(PROCESS_STATUS_TO_HANDLE_RESULT)) {
    if (!HANDLE_RESULT_TO_PROCESS_STATUS[v] || k !== '待确认' && k !== '待处理' && k !== '已解决') {
        HANDLE_RESULT_TO_PROCESS_STATUS[v] = k;
    }
}
// unhandle 的中文
HANDLE_RESULT_TO_PROCESS_STATUS['unhandle'] = '待确认';

module.exports = {
    // 枚举常量
    TEST_RESULT_OPTIONS,
    HANDLE_RESULT_OPTIONS,
    FAIL_REASON_OPTIONS,
    BLOCKED_REASON_OPTIONS,
    FAILED_REASON_DETAIL_TEMPLATE,

    // CRH API
    updateCrhCaseResult,
    fetchCrhCaseResult,

    // 工具函数
    buildEmptyFailedReasonDetail,
    buildEmptyTestResultDetail,

    // 映射
    FAILURE_TYPE_TO_FAILED_REASON,
    FAILED_REASON_TO_FAILURE_TYPE,
    PROCESS_STATUS_TO_HANDLE_RESULT,
    HANDLE_RESULT_TO_PROCESS_STATUS
};
