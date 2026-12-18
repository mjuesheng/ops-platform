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
 *   - envCount / pendingIssues 在原始实现里**从未赋值**（始终 0）；
 *     现需求把「维护环境」列与运维数据关联：由调用方传入
 *     `/api/ops/overview-stats` 的 maintainerCoverage（使用人 → 应巡环境数）赋值，
 *     pendingIssues 仍无数据来源保持 0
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

/** 运维总览 maintainerCoverage 项（GET /api/ops/overview-stats） */
export interface MaintainerCoverageEntry {
    maintainer?: string | null;
    expected?: number | string | null;
}

/**
 * 从运维总览统计中提取「使用人 → 维护环境数」。
 *
 * 口径与运维总览「环境覆盖度（按使用人）」一致：maintainerCoverage 按 maintainer
 * 分组后的 expected（应巡环境数）。名称为空或数量非正的项忽略。
 */
export function calcMaintainerEnvCounts(overview: unknown): Map<string, number> {
    const coverage = (overview as { maintainerCoverage?: unknown } | null | undefined)?.maintainerCoverage;
    const counts = new Map<string, number>();
    if (!Array.isArray(coverage)) return counts;
    for (const item of coverage) {
        if (!item || typeof item !== 'object') continue;
        const entry = item as MaintainerCoverageEntry;
        const name = typeof entry.maintainer === 'string' ? entry.maintainer.trim() : '';
        const expected = Number(entry.expected);
        if (!name || !Number.isFinite(expected) || expected <= 0) continue;
        counts.set(name, (counts.get(name) || 0) + expected);
    }
    return counts;
}

/**
 * 把测试套列表聚合成人员统计。
 *
 * `envCount` 来自 `envCounts`（使用人 → 维护环境数，见 calcMaintainerEnvCounts），
 * 未传或没有对应环境时为 0；`pendingIssues` 仍没有数据来源，恒为 0。
 */
export function calcOwnerStats(suites: Suite[], envCounts?: Map<string, number>): OwnerStats[] {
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
                    envCount: envCounts?.get(name) ?? 0,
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

/** 页面列定义：key、顺序、标签与原 detail.js 一致；列宽按百分比分配并居中；人员列不提供筛选 */
export const OWNER_COLUMNS = [
    { key: 'name', label: '人员', width: '18%', sortable: true, filterable: false, filterType: 'text' as const },
    { key: 'envCount', label: '维护环境', width: '12%', sortable: true, filterable: false, filterType: 'text' as const },
    { key: 'suiteCount', label: '负责测试套', width: '14%', sortable: true, filterable: false, filterType: 'text' as const },
    { key: 'runningCount', label: '执行中', width: '12%', sortable: true, filterable: false, filterType: 'text' as const },
    { key: 'pendingIssues', label: '待处理问题', width: '15%', sortable: true, filterable: false, filterType: 'text' as const },
    { key: 'completedRounds', label: '已完成轮次', width: '14%', sortable: true, filterable: false, filterType: 'text' as const },
    { key: 'actions', label: '操作', width: '15%', sortable: false, filterable: false, filterType: 'text' as const },
];

export const OWNER_COLUMNS_DEFAULT = [
    'name', 'envCount', 'suiteCount', 'runningCount', 'pendingIssues', 'completedRounds', 'actions',
];
