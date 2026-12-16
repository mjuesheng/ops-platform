/**
 * 人员管理页的数据聚合。
 *
 * 从 `Web_UI/pages/detail.js` 的 `calculateDetailOwnerData` 抽出来：
 * 原来直接读写模块级变量 `detailAllData`，没法单测；抽成纯函数后
 * 输入输出都明确，行为可锁。
 *
 * 原始逻辑（必须逐条对齐）：
 *   - 遍历 suites，跳过没有 tester 的
 *   - tester 按逗号拆分、trim、去空 → 一个人可能挂在多个 suite 上
 *   - 每个 tester 累加：suiteCount++、status==='执行中' 则 runningCount++、
 *     completedRounds += suite.progress || 0
 *   - envCount / pendingIssues 在原始实现里**从未赋值**（始终 0）
 */

export interface Suite {
    tester?: string | null;
    status?: string;
    progress?: number;
    [k: string]: unknown;
}

export interface OwnerStats {
    name: string;
    envCount: number;
    suiteCount: number;
    runningCount: number;
    pendingIssues: number;
    completedRounds: number;
}

/**
 * 把测试套列表聚合成人员统计。
 *
 * 注意：`envCount` 与 `pendingIssues` 在原始实现里没有数据来源，
 * 恒为 0。这里保持一致——不改语义，只搬代码。
 */
export function calcOwnerStats(suites: Suite[]): OwnerStats[] {
    const map = new Map<string, OwnerStats>();

    for (const suite of suites || []) {
        if (!suite || !suite.tester) continue;
        const testers = String(suite.tester)
            .split(',')
            .map((t) => t.trim())
            .filter((t) => t);

        for (const name of testers) {
            if (!map.has(name)) {
                map.set(name, {
                    name,
                    envCount: 0,
                    suiteCount: 0,
                    runningCount: 0,
                    pendingIssues: 0,
                    completedRounds: 0,
                });
            }
            const owner = map.get(name)!;
            owner.suiteCount++;
            if (suite.status === '执行中') owner.runningCount++;
            owner.completedRounds += suite.progress || 0;
        }
    }

    return Array.from(map.values());
}

/** 汇总卡片用的四个数（与 renderDetailOwnerSummary 同口径） */
export interface OwnerSummary {
    peopleCount: number;
    totalSuites: number;
    runningCount: number;
    totalRounds: number;
}

export function calcOwnerSummary(owners: OwnerStats[]): OwnerSummary {
    return {
        peopleCount: owners.length,
        totalSuites: owners.reduce((s, o) => s + o.suiteCount, 0),
        runningCount: owners.reduce((s, o) => s + o.runningCount, 0),
        totalRounds: owners.reduce((s, o) => s + o.completedRounds, 0),
    };
}

/** 页面列定义（与 detail.js 的 OWNER_COLUMNS 完全一致） */
export const OWNER_COLUMNS = [
    { key: 'name', label: '人员', width: '100px', sortable: true, filterable: true, filterType: 'text' as const },
    { key: 'envCount', label: '维护环境', width: '80px', sortable: true, filterable: false, filterType: 'text' as const },
    { key: 'suiteCount', label: '负责测试套', width: '100px', sortable: true, filterable: false, filterType: 'text' as const },
    { key: 'runningCount', label: '执行中', width: '80px', sortable: true, filterable: false, filterType: 'text' as const },
    { key: 'pendingIssues', label: '待处理问题', width: '100px', sortable: true, filterable: false, filterType: 'text' as const },
    { key: 'completedRounds', label: '已完成轮次', width: '100px', sortable: true, filterable: false, filterType: 'text' as const },
    { key: 'actions', label: '操作', width: '120px', sortable: false, filterable: false, filterType: 'text' as const },
];

export const OWNER_COLUMNS_DEFAULT = [
    'name', 'envCount', 'suiteCount', 'runningCount', 'pendingIssues', 'completedRounds', 'actions',
];
