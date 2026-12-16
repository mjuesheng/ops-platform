/**
 * 巡检日志模板生成模块
 * 包含HCI和SCP的操作日志、告警日志模板生成函数
 */

/**
 * HCI操作日志模板
 * @param {object} params - 模板参数
 * @param {string} params.isBlocking - 是否阻塞
 * @param {string} params.hciVersionInfo - HCI版本信息
 * @param {string} params.scpVersionInfo - SCP版本信息
 * @param {string} params.envIpInfo - 环境IP信息
 * @param {number} params.problemCount - 问题出现次数
 * @param {string} params.problemTimes - 问题时间列表
 * @param {string} params.ulogType - 操作类型
 * @param {string} params.targetSet - 操作对象集合
 * @param {string} params.opLogText - 操作日志文本
 * @param {string} params.problemPhenomenon - 问题现象
 * @param {string} params.expectedPhenomenon - 期望现象
 * @returns {string} 生成的模板内容
 */
function generateHciUlogTemplate(params) {
  const {
    isBlocking = '否',
    hciVersionInfo = 'N/A',
    scpVersionInfo = '不涉及',
    envIpInfo = 'N/A',
    problemCount = 0,
    problemTimes = 'N/A',
    ulogType = 'N/A',
    targetSet = 'N/A',
    opLogText = '无失败操作日志',
    problemPhenomenon = 'N/A',
    expectedPhenomenon = 'N/A'
  } = params;

  return `## 1、是否阻塞，如果阻塞请填写阻塞了什么测试活动与影响面（必填）：
${isBlocking}

## 2、环境信息与日志链接（必填）：
### 2.1、HCI版本信息
${hciVersionInfo}

### 2.2、SCP版本信息
${scpVersionInfo}

### 2.3、环境IP信息或排障日志链接 （日志收集指引：VT-HCI6.12.0-排障平台收集日志指引 - VT - WiKi文档协同平台）
${envIpInfo}

## 3、问题时间（必填）：
共出现${problemCount}次
>>>
${problemTimes}
>>>

## 4、执行操作和参数（必填）：
### 4.1【给出参数，虚拟机id、名称等创建、编辑参数】
操作类型：${ulogType}
操作对象：
>>>
${targetSet}
>>>

### 4.2 【操作日志】（复制页面操作日志的文字） 备注：能贴文字就不要贴图片
操作日志：优先展示前5条,且1天内如果有多次失败则仅展示1次,详细失败时间看序号3问题时间
${opLogText}

## 5、问题现象（必填）：
${problemPhenomenon}

## 6、期望现象（必填）：
${expectedPhenomenon}`;
}

/**
 * HCI告警日志模板
 * @param {object} params - 模板参数
 * @param {string} params.isBlocking - 是否阻塞
 * @param {string} params.hciVersionInfo - HCI版本信息
 * @param {string} params.arch - 架构信息
 * @param {string} params.scpVersionInfo - SCP版本信息
 * @param {string} params.envIpInfo - 环境IP信息
 * @param {number} params.problemCount - 问题出现次数
 * @param {string} params.problemTimes - 问题时间列表
 * @param {string} params.alertType - 告警类型
 * @param {string} params.targetSet - 告警对象集合
 * @param {string} params.alertLogText - 告警日志文本
 * @param {string} params.problemPhenomenon - 问题现象
 * @param {string} params.expectedPhenomenon - 期望现象
 * @returns {string} 生成的模板内容
 */
function generateHciAlertTemplate(params) {
  const {
    isBlocking = '否',
    hciVersionInfo = 'N/A',
    arch = '未知',
    scpVersionInfo = '不涉及',
    envIpInfo = 'N/A',
    problemCount = 0,
    problemTimes = 'N/A',
    alertType = 'N/A',
    targetSet = 'N/A',
    alertLogText = '无告警日志',
    problemPhenomenon = 'N/A',
    expectedPhenomenon = 'N/A'
  } = params;

  return `## 1、是否阻塞，如果阻塞请填写阻塞了什么测试活动与影响面（必填）：
${isBlocking}

## 2、环境信息与日志链接（必填）：
### 2.1、HCI版本信息
${hciVersionInfo}
架构：${arch}
### 2.2、SCP版本信息
${scpVersionInfo}

### 2.3、环境IP信息或排障日志链接 （日志收集指引：VT-HCI6.12.0-排障平台收集日志指引 - VT - WiKi文档协同平台）
${envIpInfo}


## 3、问题时间（必填）：
共出现${problemCount}次
>>>
${problemTimes}
>>>

## 4、执行操作和参数（必填）：
### 4.1【给出参数，告警对象等信息】
告警类型：${alertType}
告警对象：
>>>
${targetSet}
>>>

### 4.2 【告警日志】（复制页面告警日志的文字） 备注：能贴文字就不要贴图片
仅展示前5条告警日志
${alertLogText}

## 5、问题现象（必填）：
${problemPhenomenon}

## 6、期望现象（必填）：
${expectedPhenomenon}`;
}

/**
 * SCP操作日志模板（对齐 testclaw-agents/.../template/scene_oplog.md 6 节标准格式）
 * @param {object} params - 模板参数
 * @param {string} params.isBlocking - 是否阻塞
 * @param {string} params.scpVersionInfo - SCP版本信息
 * @param {string} params.hciVersionInfo - HCI版本信息（SCP 巡检默认"不涉及"）
 * @param {string} params.envIpInfo - 环境IP信息（含 SSH_INFO 块）
 * @param {string} params.problemPhenomenon - 问题现象
 * @param {number} params.problemCount - 问题出现次数
 * @param {string} params.problemTimes - 问题时间列表
 * @param {string} params.action - 操作类型
 * @param {string} params.objectNameInfo - 操作对象
 * @param {string} params.logUuid - 操作日志ID
 * @param {string} params.expectedPhenomenon - 期望现象
 * @param {string} params.opLogText - 操作日志文本
 * @returns {string} 生成的模板内容
 */
function generateScpUlogTemplate(params) {
  const {
    isBlocking = '否',
    scpVersionInfo = 'N/A',
    hciVersionInfo = '不涉及',
    envIpInfo = 'N/A',
    problemPhenomenon = 'N/A',
    problemCount = 0,
    problemTimes = 'N/A',
    action = 'N/A',
    objectNameInfo = 'N/A',
    logUuid = 'N/A',
    expectedPhenomenon = 'N/A',
    opLogText = ''
  } = params;

  return `## 1、是否阻塞，如果阻塞请填写阻塞了什么测试活动与影响面（必填）：
${isBlocking}

## 2、环境信息与日志链接（必填）：
### 2.1、HCI版本信息
${hciVersionInfo}

### 2.2、SCP版本信息
${scpVersionInfo}

### 2.3、环境IP信息或排障日志链接 （日志收集指引：VT-HCI6.12.0-排障平台收集日志指引 - VT - WiKi文档协同平台）
${envIpInfo}

## 3、问题时间（必填）：
共出现${problemCount}次
>>>
${problemTimes}
>>>

## 4、执行操作和参数（必填）：
### 4.1【给出参数，虚拟机id、名称等创建、编辑参数】
操作类型：${action}
操作对象：
>>>
${objectNameInfo}
>>>

### 4.2 【操作日志】（复制页面操作日志的文字） 备注：能贴文字就不要贴图片
操作日志ID：${logUuid}
操作日志：优先展示前5条,且1天内如果有多次失败则仅展示1次,详细失败时间看序号3问题时间
${opLogText}

## 5、问题现象（必填）：
${problemPhenomenon}

## 6、期望现象（必填）：
${expectedPhenomenon}
`;
}

/**
 * SCP告警日志模板（对齐 testclaw-agents/.../template/scene_alert.md 6 节标准格式）
 * @param {object} params - 模板参数
 * @param {string} params.isBlocking - 是否阻塞
 * @param {string} params.scpVersionInfo - SCP版本信息
 * @param {string} params.hciVersionInfo - HCI版本信息（SCP 巡检默认"不涉及"）
 * @param {string} params.envIpInfo - 环境IP信息（含 SSH_INFO 块）
 * @param {string} params.problemPhenomenon - 问题现象
 * @param {number} params.problemCount - 问题出现次数
 * @param {string} params.problemTimes - 问题时间列表
 * @param {string} params.objectType - 告警对象类型
 * @param {string} params.objectName - 告警对象名称
 * @param {string} params.expectedPhenomenon - 期望现象
 * @param {string} params.alertLogText - 告警详情文本（多条告警汇总）
 * @returns {string} 生成的模板内容
 */
function generateScpAlertTemplate(params) {
  const {
    isBlocking = '否',
    scpVersionInfo = 'N/A',
    hciVersionInfo = '不涉及',
    envIpInfo = 'N/A',
    problemPhenomenon = 'N/A',
    problemCount = 0,
    problemTimes = 'N/A',
    objectType = 'N/A',
    objectName = 'N/A',
    expectedPhenomenon = 'N/A',
    alertLogText = ''
  } = params;

  return `## 1、是否阻塞，如果阻塞请填写阻塞了什么测试活动与影响面（必填）：
${isBlocking}

## 2、环境信息与日志链接（必填）：
### 2.1、HCI版本信息
${hciVersionInfo}

### 2.2、SCP版本信息
${scpVersionInfo}

### 2.3、环境IP信息或排障日志链接 （日志收集指引：VT-HCI6.12.0-排障平台收集日志指引 - VT - WiKi文档协同平台）
${envIpInfo}

## 3、问题时间（必填）：
共出现${problemCount}次
>>>
${problemTimes}
>>>

## 4、告警类型与对象（必填）：
告警类型：${objectType}
告警对象：
>>>
${objectName}
>>>

## 5、告警详情（必填）：
仅展示前5条告警日志
${alertLogText}

## 6、问题现象（必填）：
${problemPhenomenon}

## 7、期望现象（必填）：
${expectedPhenomenon}
`;
}

module.exports = {
  generateHciUlogTemplate,
  generateHciAlertTemplate,
  generateScpUlogTemplate,
  generateScpAlertTemplate,
  generatePipelineFailureTemplate
};

/**
 * 流水线失败用例模板
 * @param {object} params - 模板参数
 * @param {string} params.pipelineName - 流水线名称
 * @param {string} params.caseName - 用例名称
 * @param {string} params.failureReason - 失败原因
 * @param {number} params.problemCount - 失败次数
 * @param {string} params.problemTimes - 问题时间列表（构建时间和链接）
 * @param {string} params.envInfo - 环境信息
 * @param {string} params.collectLogLinks - 采集日志链接
 * @returns {string} 生成的模板内容
 */
function generatePipelineFailureTemplate(params) {
  const {
    pipelineName = 'N/A',
    caseName = 'N/A',
    failureReason = 'N/A',
    problemCount = 0,
    problemTimes = 'N/A',
    envInfo = 'N/A',
    collectLogLinks = ''
  } = params;

  let collectLogSection = '';
  if (collectLogLinks) {
    collectLogSection = `

**采集日志链接：**
${collectLogLinks}`;
  }

  return `## 1、是否阻塞，如果阻塞请填写阻塞了什么测试活动与影响面（必填）：
否

## 2、环境信息与日志链接（必填）：
### 2.1、HCI版本信息
SSH获取版本信息

### 2.2、SCP版本信息
不涉及

### 2.3、环境IP信息或排障日志链接 （日志收集指引：VT-HCI6.12.0-排障平台收集日志指引 - VT - WiKi文档协同平台）
${envInfo}${collectLogSection}

## 3、问题时间（必填）：
共出现${problemCount}次
>>>
${problemTimes}
>>>

## 4、执行操作和参数（必填）：
### 4.1【给出参数，虚拟机id、名称等创建、编辑参数】
流水线名称：${pipelineName}
失败用例：${caseName}

### 4.2 【流水线报错】（复制页面日志的文字） 备注：能贴文字就不要贴图片
\`\`\`
${failureReason}
\`\`\`

## 5、问题现象（必填）：
${caseName} 执行失败：${failureReason.substring(0, 200)}${failureReason.length > 200 ? '...' : ''}

## 6、期望现象（必填）：
用例应该执行成功`;
}
