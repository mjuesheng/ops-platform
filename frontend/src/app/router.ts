import { createRouter, createWebHashHistory } from 'vue-router';
import LegacyPage from './LegacyPage.vue';
import UpgradePage from '../modules/upgrades/UpgradePage.vue';
import IssuePage from '../modules/issues/IssuePage.vue';

export const titles: Record<string, string> = {
  dashboard: '运维看板',
  monitor: '监控中心',
  environments: '环境管理',
  ops: '环境运维',
  'test-suite': '流水线',
  'ai-assistant': 'AI助手',
  'model-library': '模型库',
  settings: '设置',
  'test-plan': 'DFX计划',
  personnel: '人员',
  'monitor-detail': '监控详情',
  'monitor-processes': '监控进程',
  'log-detail': '日志详情',
  'inspection-detail': '巡检详情',
  'pipeline-inspection': '流水线巡检',
  'testclaw-detail': 'AI 巡检详情',
  'experience-library': '知识库',
  'special-check': '专项检查',
  'pipeline-detail': '流水线详情',
  issues: '问题管理',
};

export const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', redirect: '/dashboard' },
    {
      path: '/upgrades',
      name: 'upgrades',
      component: UpgradePage,
      meta: { title: '环境升级' },
    },
    {
      path: '/issues',
      name: 'issues',
      component: IssuePage,
      meta: { title: '问题管理' },
    },
    ...window.legacyConsole.names.map((name) => ({
      name,
      path: '/' + name,
      component: LegacyPage,
      meta: { title: titles[name] },
    })),
    {
      path: '/ai-chat',
      redirect: (to) => ({
        name: 'ai-assistant',
        query: { ...to.query, tab: 'runtime' },
      }),
    },
    { path: '/:pathMatch(.*)*', redirect: '/dashboard' },
  ],
});

// Old links and in-page actions use #page as well as #/page. Vue Router handles both on popstate.
let localTab = '';
export function isLocalTab(fullPath: string) {
  const matched = localTab === fullPath;
  localTab = '';
  return matched;
}
window.ConsoleRouter = {
  go(page, params) {
    const destination = page === 'ai-chat' ? 'ai-assistant' : page;
    if (!destination || !router.hasRoute(destination)) {
      void router.push({ name: 'dashboard' });
      return;
    }
    void router.push({
      name: destination,
      query: page === 'ai-chat' ? { ...params, tab: 'runtime' } : params || {},
    });
  },
  replaceTab(hash) {
    const path = '/' + hash.replace(/^#\/?/, '');
    if (router.currentRoute.value.fullPath === path) return;
    localTab = router.resolve(path).fullPath;
    void router.replace(path);
  },
};
