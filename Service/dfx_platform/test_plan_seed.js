/**
 * 测试计划种子数据
 * 来源：Web_UI/pages/test-plan.js 中原硬编码的 7 行 HCI7.0.0 × 可靠性 数据
 *
 * 数据结构：
 *   [{
 *     version: 'HCI7.0.0',
 *     type: '可靠性',
 *     feature: 'Epic1 HCI外置存储双活功能',
 *     strategy: '...',
 *     sort: 100,
 *     cells: {
 *       6: {                          // 月份
 *         0: {                        // 周序号（0=月计划, 1~5=周）
 *           placeholder: null,
 *           cards: [
 *             { status: 'neutral', status_text: '·', name: '方案/用例编写', owner: null, workload: null, wrap: false }
 *           ]
 *         },
 *         5: { placeholder: null, cards: [{ status: 'neutral', status_text: 'T(0703)转测', name: '环境准备3d', owner: null, workload: 3.0, wrap: true }] }
 *       },
 *       7: { ... }
 *     }
 *   }]
 *
 * placeholder: '/' 表示该单元格显示 "/" 而非卡片
 */

module.exports = [
  {
    year: 2026,
    version: 'HCI7.0.0',
    type: '可靠性',
    feature: 'Epic1 HCI外置存储双活功能',
    strategy: '可靠性基线测试(自动化)+混沌故障测试(自动化)+可靠性指标测试(手工)',
    sort: 100,
    cells: {
      6: {
        0: { placeholder: null, cards: [] },
        1: { placeholder: null, cards: [] },
        2: { placeholder: null, cards: [] },
        3: { placeholder: null, cards: [] },
        4: { placeholder: null, cards: [{ status: 'neutral', status_text: '·', name: '方案/用例编写', owner: null, workload: null, wrap: false }] },
        5: { placeholder: null, cards: [{ status: 'neutral', status_text: 'T(0703)转测', name: '环境准备3d', owner: null, workload: 3.0, wrap: true }] }
      },
      7: {
        0: { placeholder: null, cards: [{ status: 'done', status_text: '✓', name: 'E07外置存储双活测试方案与用例设计', owner: '@卢正勇22582', workload: 2.0, wrap: false }] },
        1: { placeholder: null, cards: [{ status: 'neutral', status_text: 'R1 测试左移', name: '外置存储共享盘基础功能+RDM多路径基线+ALUA拓扑验证\n自动化实现6d --50%\n多路径切换时间指标测试', owner: null, workload: 6.0, wrap: true }] },
        2: { placeholder: null, cards: [{ status: 'neutral', status_text: 'R2 测试左移', name: '多路径故障切换混沌+故障域CRUD+感知主控切换+心跳存储冗余', owner: null, workload: null, wrap: true }] },
        3: { placeholder: null, cards: [{ status: 'neutral', status_text: 'R3 集成阶段', name: 'MSHA故障切换混沌+跨站点网络分区脑裂防护+vstone混沌基线', owner: null, workload: null, wrap: true }] },
        4: { placeholder: null, cards: [{ status: 'neutral', status_text: 'R4 集成阶段', name: '全量外置存储+MSHA+WSFC测试套+组合故障+切换中二次故障', owner: null, workload: null, wrap: true }] }
      },
      8: {
        0: { placeholder: null, cards: [{ status: 'todo', status_text: '◐', name: '14×24倒计时与发布收敛', owner: '@卢正勇22582', workload: 3.0, wrap: false }] },
        1: { placeholder: null, cards: [{ status: 'neutral', status_text: '14×24', name: 'BUG回归', owner: null, workload: null, wrap: true }] },
        2: { placeholder: null, cards: [{ status: 'neutral', status_text: '14×24', name: 'BUG回归', owner: null, workload: null, wrap: true }] },
        3: { placeholder: null, cards: [{ status: 'neutral', status_text: '发布收敛', name: '测试报告输出1d', owner: null, workload: 1.0, wrap: true }] },
        4: { placeholder: null, cards: [] }
      }
    }
  },
  {
    year: 2026,
    version: 'HCI7.0.0',
    type: '可靠性',
    feature: 'Epic2 支持WSFC故障转移群集',
    strategy: '可靠性基线测试(自动化)+混沌故障测试(自动化)+可靠性指标测试(手工)',
    sort: 90,
    cells: {
      6: {
        0: {
          placeholder: null,
          cards: [
            { status: 'done', status_text: '✓', name: '可靠性测试方案', owner: '@梁锦荣49275', workload: 1.0, wrap: false },
            { status: 'done', status_text: '✓', name: '可靠性测试策略', owner: '@梁锦荣49275', workload: 1.0, wrap: false },
            { status: 'done', status_text: '✓', name: '可靠性测试设计', owner: '@梁锦荣49275', workload: 2.0, wrap: false },
            { status: 'done', status_text: '✓', name: 'WSFC可靠性自动化编码 60%', owner: '@梁锦荣49275', workload: 3.0, wrap: false }
          ]
        },
        1: { placeholder: null, cards: [] },
        2: { placeholder: null, cards: [] },
        3: { placeholder: null, cards: [] },
        4: { placeholder: null, cards: [{ status: 'neutral', status_text: '·', name: '1）测试策略\n2）测试方案', owner: null, workload: null, wrap: true }] },
        5: { placeholder: null, cards: [{ status: 'neutral', status_text: 'T(0703)转测', name: '1）用例设计\n2）自动化生成', owner: null, workload: null, wrap: true }] }
      },
      7: {
        0: {
          placeholder: null,
          cards: [
            { status: 'done', status_text: '✓', name: '方案/用例设计与评审（E05共享盘故障转移）', owner: '@梁锦荣49275', workload: 1.0, wrap: false },
            { status: 'prog', status_text: '◐ 0%', name: '自动化编码', owner: '@梁锦荣49275', workload: 3.0, wrap: false },
            { status: 'prog', status_text: '◐ 0%', name: '可靠性测试执行 3轮', owner: '@梁锦荣49275', workload: 7.0, wrap: false },
            { status: 'prog', status_text: '◐ 0%', name: '问题回归', owner: '@梁锦荣49275', workload: 3.0, wrap: false }
          ]
        },
        1: { placeholder: null, cards: [{ status: 'neutral', status_text: 'R1 测试左移', name: 'WSFC基线+sffs PR故障注入基线\n自动化实现5d --100%\n完成第1轮可靠性测试', owner: null, workload: 5.0, wrap: true }] },
        2: { placeholder: null, cards: [{ status: 'neutral', status_text: 'R2 测试左移', name: 'WSFC故障转移混沌\n完成第2轮可靠性测试', owner: null, workload: null, wrap: true }] },
        3: { placeholder: null, cards: [{ status: 'neutral', status_text: 'R3 集成阶段', name: '全量WSFC测试套+vstone混沌基线\n完成第3轮可靠性测试', owner: null, workload: null, wrap: true }] },
        4: { placeholder: null, cards: [{ status: 'neutral', status_text: 'R4 集成阶段', name: '全量重复执行\n环境运维2d\n完成第4&5轮可靠性测试', owner: null, workload: 2.0, wrap: true }] }
      },
      8: {
        0: { placeholder: null, cards: [{ status: 'todo', status_text: '◐', name: '14×24倒计时与发布收敛', owner: '@梁锦荣49275', workload: 2.0, wrap: false }] },
        1: { placeholder: null, cards: [{ status: 'neutral', status_text: '14×24', name: 'BUG回归', owner: null, workload: null, wrap: true }] },
        2: { placeholder: null, cards: [{ status: 'neutral', status_text: '14×24', name: 'BUG回归', owner: null, workload: null, wrap: true }] },
        3: { placeholder: null, cards: [{ status: 'neutral', status_text: '发布收敛', name: '测试报告输出1d', owner: null, workload: 1.0, wrap: true }] },
        4: { placeholder: null, cards: [] }
      }
    }
  },
  {
    year: 2026,
    version: 'HCI7.0.0',
    type: '可靠性',
    feature: 'Epic3 二层组播能力支持',
    strategy: '管控面需求-特性组全量覆盖+混沌联动',
    sort: 80,
    cells: {
      6: {
        0: { placeholder: null, cards: [] },
        1: { placeholder: null, cards: [] },
        2: { placeholder: null, cards: [] },
        3: { placeholder: null, cards: [] },
        4: { placeholder: null, cards: [] },
        5: { placeholder: null, cards: [{ status: 'neutral', status_text: '·', name: 'T(0703)转测', owner: null, workload: null, wrap: false }] }
      },
      7: {
        0: { placeholder: null, cards: [{ status: 'neutral', status_text: '·', name: 'E08组播可靠性联动验证', owner: '@郝伟59032', workload: null, wrap: false }] },
        1: { placeholder: null, cards: [] },
        2: { placeholder: null, cards: [] },
        3: { placeholder: null, cards: [{ status: 'neutral', status_text: 'R3 集成阶段', name: 'vstone混沌基线联动\n开启组播能力', owner: null, workload: null, wrap: true }] },
        4: { placeholder: null, cards: [] }
      }
    }
  },
  {
    year: 2026,
    version: 'HCI7.0.0',
    type: '可靠性',
    feature: 'Epic4 网络聚合链路健康检测',
    strategy: '管控面需求-特性组全量覆盖+混沌联动',
    sort: 70,
    cells: {
      6: {
        0: { placeholder: null, cards: [] },
        1: { placeholder: null, cards: [] },
        2: { placeholder: null, cards: [] },
        3: { placeholder: null, cards: [] },
        4: { placeholder: null, cards: [] },
        5: { placeholder: null, cards: [{ status: 'neutral', status_text: '·', name: 'T(0703)转测', owner: null, workload: null, wrap: false }] }
      },
      7: {
        0: { placeholder: null, cards: [{ status: 'neutral', status_text: '·', name: 'E04网络聚合链路健康检测可靠性联动', owner: '@郝伟59032', workload: null, wrap: false }] },
        1: { placeholder: null, cards: [] },
        2: { placeholder: null, cards: [] },
        3: { placeholder: null, cards: [{ status: 'neutral', status_text: 'R3 集成阶段', name: 'vstone混沌基线联动\n开启链路健康检测能力', owner: null, workload: null, wrap: true }] },
        4: { placeholder: null, cards: [] }
      }
    }
  },
  {
    year: 2026,
    version: 'HCI7.0.0',
    type: '可靠性',
    feature: 'Epic5 硬件屏蔽层',
    strategy: '可靠性基线测试(自动化)+混沌故障测试(自动化)+可靠性指标测试(手工)',
    sort: 60,
    cells: {
      6: {
        0: { placeholder: null, cards: [] },
        1: { placeholder: null, cards: [] },
        2: { placeholder: null, cards: [] },
        3: { placeholder: null, cards: [] },
        4: { placeholder: null, cards: [{ status: 'neutral', status_text: '·', name: '方案/用例编写', owner: null, workload: null, wrap: false }] },
        5: { placeholder: null, cards: [{ status: 'neutral', status_text: 'T(0703)转测', name: '环境准备2d', owner: null, workload: 2.0, wrap: true }] }
      },
      7: {
        0: { placeholder: null, cards: [{ status: 'done', status_text: '✓', name: 'E09硬件屏蔽层测试方案与用例设计', owner: '@梁锦荣49275', workload: null, wrap: false }] },
        1: { placeholder: null, cards: [{ status: 'neutral', status_text: 'R1 测试左移', name: 'hostd/healthd进程崩溃+恢复基线+超时熔断机制验证\nhostd恢复时间指标测试\n完成第一轮可靠性测试', owner: null, workload: null, wrap: true }] },
        2: { placeholder: null, cards: [{ status: 'neutral', status_text: 'R2 测试左移', name: '多服务同时崩溃韧性+journald事件通道可靠性+"无记录≠正常"验证\n完成第2轮可靠性测试', owner: null, workload: null, wrap: true }] },
        3: { placeholder: null, cards: [{ status: 'neutral', status_text: 'R3 集成阶段', name: 'vstone混沌基线+hostd/healthd故障注入+告警正确性验证\n完成第3轮可靠性测试', owner: null, workload: null, wrap: true }] },
        4: { placeholder: null, cards: [{ status: 'neutral', status_text: '·', name: '完成第4轮可靠性测试', owner: null, workload: null, wrap: false }] }
      },
      8: {
        0: { placeholder: null, cards: [{ status: 'todo', status_text: '◐', name: '14×24倒计时与发布收敛', owner: '@梁锦荣49275', workload: 2.0, wrap: false }] },
        1: { placeholder: null, cards: [{ status: 'neutral', status_text: '14×24', name: 'BUG回归', owner: null, workload: null, wrap: true }] },
        2: { placeholder: null, cards: [{ status: 'neutral', status_text: '14×24', name: 'BUG回归', owner: null, workload: null, wrap: true }] },
        3: { placeholder: null, cards: [{ status: 'neutral', status_text: '发布收敛', name: '测试报告输出1d', owner: null, workload: 1.0, wrap: true }] },
        4: { placeholder: null, cards: [] }
      }
    }
  },
  {
    year: 2026,
    version: 'HCI7.0.0',
    type: '可靠性',
    feature: 'Epic7 SDDC产品西班牙语和日语本地化支持',
    strategy: '可靠性不关注-特性组覆盖',
    sort: 50,
    cells: {
      6: {
        0: { placeholder: '/', cards: [] },
        1: { placeholder: '/', cards: [] },
        2: { placeholder: '/', cards: [] },
        3: { placeholder: '/', cards: [] },
        4: { placeholder: '/', cards: [] },
        5: { placeholder: '/', cards: [] }
      },
      7: {
        0: { placeholder: '/', cards: [] },
        1: { placeholder: '/', cards: [] },
        2: { placeholder: '/', cards: [] },
        3: { placeholder: '/', cards: [] },
        4: { placeholder: '/', cards: [] }
      },
      8: {
        0: { placeholder: '/', cards: [] },
        1: { placeholder: '/', cards: [] },
        2: { placeholder: '/', cards: [] },
        3: { placeholder: '/', cards: [] },
        4: { placeholder: '/', cards: [] },
        5: { placeholder: '/', cards: [] }
      },
      9: {
        0: { placeholder: '/', cards: [] },
        1: { placeholder: '/', cards: [] },
        2: { placeholder: '/', cards: [] },
        3: { placeholder: '/', cards: [] },
        4: { placeholder: '/', cards: [] }
      },
      10: {
        0: { placeholder: '/', cards: [] },
        1: { placeholder: '/', cards: [] },
        2: { placeholder: '/', cards: [] },
        3: { placeholder: '/', cards: [] },
        4: { placeholder: '/', cards: [] }
      },
      11: {
        0: { placeholder: '/', cards: [] },
        1: { placeholder: '/', cards: [] },
        2: { placeholder: '/', cards: [] },
        3: { placeholder: '/', cards: [] },
        4: { placeholder: '/', cards: [] },
        5: { placeholder: '/', cards: [] }
      },
      12: {
        0: { placeholder: '/', cards: [] },
        1: { placeholder: '/', cards: [] },
        2: { placeholder: '/', cards: [] },
        3: { placeholder: '/', cards: [] },
        4: { placeholder: '/', cards: [] }
      }
    }
  },
  {
    year: 2026,
    version: 'HCI7.0.0',
    type: '可靠性',
    feature: '公共事项',
    strategy: '可靠性基线测试(自动化)+混沌故障测试(自动化)+环境运维+流程规范+E10定制合入',
    sort: 40,
    cells: {
      6: {
        0: { placeholder: null, cards: [] },
        1: { placeholder: null, cards: [] },
        2: { placeholder: null, cards: [] },
        3: { placeholder: null, cards: [] },
        4: { placeholder: null, cards: [{ status: 'neutral', status_text: '·', name: '测试方案编写/评审2d', owner: null, workload: 2.0, wrap: false }] },
        5: { placeholder: null, cards: [{ status: 'neutral', status_text: 'T(0703)转测', name: 'DFX/FMEA评审1d', owner: null, workload: 1.0, wrap: true }] }
      },
      7: {
        0: {
          placeholder: null,
          cards: [
            { status: 'todo', status_text: '◐', name: '可靠性基线测试执行', owner: '@各特性责任人', workload: 2.0, wrap: false },
            { status: 'todo', status_text: '◐', name: '混沌故障测试自动化开发与执行', owner: '@各特性责任人', workload: 1.0, wrap: false },
            { status: 'todo', status_text: '◐', name: '可靠性指标测试（手工：E05/E07/E09）', owner: '@各特性责任人', workload: 0.0, wrap: false },
            { status: 'todo', status_text: '◐', name: 'E10定制合入测试', owner: '@各特性责任人', workload: 1.0, wrap: false },
            { status: 'prog', status_text: '◐ 50%', name: '环境运维-环境检查/升级/排障（6→8套）', owner: '@各特性责任人', workload: 3.0, wrap: false }
          ]
        },
        1: { placeholder: null, cards: [{ status: 'neutral', status_text: '基线/混沌 R1', name: '基线用例执行\nE07指标测试', owner: null, workload: null, wrap: true }] },
        2: { placeholder: null, cards: [{ status: 'neutral', status_text: '基线/混沌 R2', name: 'E05指标测试\nE10定制合入启动\n环境运维', owner: null, workload: null, wrap: true }] },
        3: { placeholder: null, cards: [{ status: 'neutral', status_text: '基线/混沌 R3', name: 'E09指标测试\nE10复用历史测试套\nBUG跟踪5d', owner: null, workload: 5.0, wrap: true }] },
        4: { placeholder: null, cards: [{ status: 'neutral', status_text: '基线/混沌 R4', name: '集成/发布全量执行\nBUG跟踪5d', owner: null, workload: 5.0, wrap: true }] }
      },
      8: {
        0: {
          placeholder: null,
          cards: [
            { status: 'todo', status_text: '◐', name: '14×24倒计时与发布收敛', owner: '@各特性责任人', workload: 6.0, wrap: false },
            { status: 'prog', status_text: '◐ 0%', name: '测试报告输出', owner: '@各特性责任人', workload: 1.0, wrap: false }
          ]
        },
        1: { placeholder: null, cards: [{ status: 'neutral', status_text: '14×24', name: 'BUG回归6d\n环境运维', owner: null, workload: 6.0, wrap: true }] },
        2: { placeholder: null, cards: [{ status: 'neutral', status_text: '14×24', name: 'BUG回归6d\n环境运维', owner: null, workload: 6.0, wrap: true }] },
        3: { placeholder: null, cards: [{ status: 'neutral', status_text: '发布收敛', name: '测试报告1d', owner: null, workload: 1.0, wrap: true }] },
        4: { placeholder: null, cards: [] }
      }
    }
  }
];
