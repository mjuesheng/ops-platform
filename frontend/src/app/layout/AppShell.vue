/**
 * 应用外壳：侧栏/顶栏/路由出口与全局弹窗；加载产品目录、当前用户和系统信息（/api/system-info，用于调试环境标题）。
 */
<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch, type Component } from 'vue';
import { useRoute } from 'vue-router';
import {
  NConfigProvider,
  NMessageProvider,
  NDialogProvider,
  darkTheme,
  NInput,
} from 'naive-ui';
import {
  Users,
  ListChecks,
  Library,
  Activity,
  ChartNoAxesCombined,
  Layers3,
  Terminal,
  GitBranch,
  CalendarRange,
  Bot,
  BookOpen,
  Settings,
  ChevronsLeft,
  ChevronsRight,
  ChevronDown,
  Search,
  Sun,
  Moon,
  Menu,
  Package,
  Upload,
  CircleAlert,
} from 'lucide-vue-next';
import { MotionConfig } from 'motion-v';
import { useConsole } from '../../stores/console';
import OnboardingDialog from '../../modules/monitoring/OnboardingDialog.vue';
import LegacyWidgets from '../../components/LegacyWidgets.vue';
import IssueDraftHost from '../../modules/issues/IssueDraftHost.vue';
import BatchOpsHost from '../../modules/ops/BatchOpsHost.vue';
import OpsModalsHost from '../../modules/ops/OpsModalsHost.vue';
import { getSystemInfo } from '../../api/system';

const ops = useConsole(),
  route = useRoute();
const narrowScreen = window.matchMedia('(max-width: 1050px)');
const narrow = ref(narrowScreen.matches);
const desktopCompact = ref(false);
const compact = computed(() => desktopCompact.value && !narrow.value);
function updateViewport() {
  narrow.value = narrowScreen.matches;
  if (!narrow.value) mobile.value = false;
}
const mobile = ref(false),
  debug = ref(false);
const userMenu = () => window.toggleUserMenu();
type NavLink = {
  page: string;
  label: string;
  icon: Component;
  /** 仅在该产品下显示（缺省表示所有产品都显示） */
  productOnly?: string;
};
const productCode = String(window.PlatformProduct?.current() || 'hci').toLowerCase();
function visibleLinks(links: NavLink[]): NavLink[] {
  return links.filter((link) => !link.productOnly || link.productOnly === productCode);
}
const groups = [
  {
    id: 'observe',
    name: '观测与分析',
    links: [
      { page: 'dashboard', label: '运维看板', icon: Activity },
      { page: 'monitor', label: '监控中心', icon: ChartNoAxesCombined },
    ],
  },
  {
    id: 'resources',
    name: '环境与资源',
    links: [
      { page: 'environments', label: '环境管理', icon: Layers3 },
    ],
  },
  {
    id: 'delivery',
    name: '运维与交付',
    links: visibleLinks([
      { page: 'ops', label: '环境运维', icon: Terminal },
      { page: 'test-suite', label: '流水线', icon: GitBranch },
      { page: 'upgrades', label: '环境升级', icon: Upload },
      { page: 'issues', label: '问题管理', icon: CircleAlert, productOnly: 'hci' },
    ]),
  },
  {
    id: 'knowledge',
    name: '知识与工具',
    links: [
      { page: 'model-library', label: '模型库', icon: BookOpen },
      { page: 'experience-library', label: '知识库', icon: Library },
      { page: 'special-check', label: '专项检查', icon: ListChecks },
    ],
  },
  {
    id: 'team',
    name: '团队与协作',
    links: [
      { page: 'test-plan', label: 'DFX计划', icon: CalendarRange },
      { page: 'personnel', label: '人员管理', icon: Users },
    ],
  },
  {
    id: 'system',
    name: '系统管理',
    links: [
      { page: 'ai-assistant', label: 'AI助手', icon: Bot },
      { page: 'settings', label: '设置', icon: Settings },
    ],
  },
];
const parentPages: Record<string, string> = {
  'inspection-detail': 'ops',
  'testclaw-detail': 'ops',
  'log-detail': 'ops',
  'pipeline-inspection': 'ops',
  'pipeline-detail': 'test-suite',
  'monitor-detail': 'monitor',
  'monitor-processes': 'monitor',
};
const activePage = computed(
  () => parentPages[String(route.name)] || String(route.name),
);
const activeGroup = computed(
  () =>
    groups.find((group) =>
      group.links.some((link) => link.page === activePage.value),
    )?.id,
);
const groupStorageKey = 'dfx.navigation.collapsedGroups';
function readCollapsedGroups(): string[] {
  try {
    const saved = JSON.parse(localStorage.getItem(groupStorageKey) || '[]');
    return groups
      .filter((group) => Array.isArray(saved) && saved.includes(group.id))
      .map((group) => group.id);
  } catch {
    return [];
  }
}
const collapsed = ref(readCollapsedGroups());
function toggleGroup(id: string) {
  collapsed.value = collapsed.value.includes(id)
    ? collapsed.value.filter((item) => item !== id)
    : [...collapsed.value, id];
}
watch(collapsed, (ids) => {
  try {
    localStorage.setItem(groupStorageKey, JSON.stringify(ids));
  } catch {}
});
watch(
  () => route.fullPath,
  () => {
    const id = activeGroup.value;
    if (id && collapsed.value.includes(id)) toggleGroup(id);
  },
  { immediate: true },
);
const themeOverrides = computed(() => {
  const styles = getComputedStyle(document.documentElement);
  const color = (name: string) => styles.getPropertyValue(name).trim();
  const popup = ops.theme === 'dark' ? '--surface-2' : '--surface-solid';
  return {
    common: {
      primaryColor: color('--primary'),
      primaryColorHover: color('--primary-hover'),
      primaryColorPressed: color('--primary-pressed'),
      borderColor: color('--bd'),
      bodyColor: color('--bg'),
      cardColor: color('--surface-solid'),
      modalColor: color('--surface-solid'),
      inputColor: color('--surface'),
      hoverColor: color('--hover-bg'),
      textColor1: color('--t1'),
      textColor2: color('--t2'),
      textColor3: color('--t3'),
      popoverColor: color(popup),
      borderRadius: '6px',
      fontFamily: 'var(--console-font)',
      fontSize: '13px',
    },
    Button: {
      textColorPrimary: color('--on-primary'),
      textColorHoverPrimary: color('--on-primary'),
      textColorPressedPrimary: color('--on-primary'),
      textColorFocusPrimary: color('--on-primary'),
      textColorDisabledPrimary: color('--on-primary'),
    },
  };
});

/** 产品库：顶部全局产品选择，影响所有页面的数据范围。 */
const menuButton = ref<HTMLButtonElement>();
const pickerOpen = ref(false);
const pickerQuery = ref('');
const picker = ref<HTMLElement | null>(null);
const visibleProducts = computed(() => {
  const keyword = pickerQuery.value.trim().toLowerCase();
  if (!keyword) return ops.products;
  return ops.products.filter((product) =>
    product.name.toLowerCase().includes(keyword),
  );
});

function togglePicker() {
  pickerOpen.value = !pickerOpen.value;
  if (pickerOpen.value) pickerQuery.value = '';
}

function selectProduct(id: string) {
  if (id !== ops.code) window.PlatformProduct.select(id);
  pickerOpen.value = false;
}

function onDocumentClick(event: MouseEvent) {
  if (picker.value && !picker.value.contains(event.target as Node))
    pickerOpen.value = false;
}

// 产品库固定在顶栏：点面板外或按 Esc 关闭。
function onDocumentKey(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    pickerOpen.value = false;
    if (mobile.value) {
      mobile.value = false;
      menuButton.value?.focus();
    }
  }
}

function onUser(event: Event) {
  ops.displayName = (event as CustomEvent<string>).detail;
}
watch(
  () => route.fullPath,
  () => {
    mobile.value = false;
  },
);
onMounted(() => {
  try {
    desktopCompact.value = localStorage.getItem('sidebar-collapsed') === '1';
  } catch {}
  narrowScreen.addEventListener('change', updateViewport);
  document.addEventListener('click', onDocumentClick);
  document.addEventListener('keydown', onDocumentKey);
  window.addEventListener('dfx-user', onUser);
  void ops.load();
  void window.legacyConsole.checkUser();
  void getSystemInfo()
    .then((info) => {
      debug.value = info.isProduction === false;
      if (debug.value) document.title = 'DFX运维平台（调试环境）';
    })
    .catch(() => {
      /* 系统信息仅用于调试环境标记，失败保持默认标题 */
    });
});
watch(desktopCompact, (value) => {
  try {
    localStorage.setItem('sidebar-collapsed', value ? '1' : '0');
  } catch {}
});
onBeforeUnmount(() => {
  narrowScreen.removeEventListener('change', updateViewport);
  document.removeEventListener('click', onDocumentClick);
  document.removeEventListener('keydown', onDocumentKey);
  window.removeEventListener('dfx-user', onUser);
});
</script>

<template>
  <NConfigProvider
    :theme="ops.theme === 'dark' ? darkTheme : null"
    :theme-overrides="themeOverrides"
  >
    <NMessageProvider>
      <NDialogProvider>
        <MotionConfig reduced-motion="user">
          <LegacyWidgets />
          <IssueDraftHost />
          <BatchOpsHost />
          <OpsModalsHost />
          <div :class="['app-shell', { compact, 'mobile-open': mobile }]">
            <button
              v-if="mobile"
              class="nav-overlay"
              aria-label="关闭导航"
              @click="mobile = false"
            ></button>
            <aside
              id="console-navigation"
              class="console-sidebar sidebar"
              :inert="narrow && !mobile"
            >
              <div class="brand">
                <svg
                  viewBox="0 0 28 28"
                  width="28"
                  height="28"
                  fill="none"
                  aria-hidden="true"
                >
                  <path
                    d="M3 8 14 2l11 6v12l-11 6-11-6Z"
                    stroke="currentColor"
                    stroke-width="1.8"
                  />
                  <path
                    d="m3 8 11 6 11-6M14 14v12M8 11v7l6 3 6-3v-7"
                    stroke="currentColor"
                    stroke-width="1.8"
                  />
                </svg>
                <strong v-if="!compact"
                  >DFX<span>运维平台</span
                  ><small v-if="debug">调试环境</small></strong
                >
              </div>
              <nav class="nav" aria-label="主导航">
                <div
                  v-for="group in groups"
                  :key="group.id"
                  role="group"
                  :aria-label="group.name"
                  class="nav-group"
                  :class="{ 'current-group': group.id === activeGroup }"
                >
                  <button
                    v-if="!compact"
                    type="button"
                    class="group-toggle"
                    :aria-expanded="!collapsed.includes(group.id)"
                    :aria-controls="'nav-' + group.id"
                    @click="toggleGroup(group.id)"
                  >
                    <span>{{ group.name }}</span>
                    <ChevronDown
                      :size="14"
                      aria-hidden="true"
                      :class="{ rotated: collapsed.includes(group.id) }"
                    />
                  </button>
                  <div
                    :id="'nav-' + group.id"
                    v-show="compact || !collapsed.includes(group.id)"
                  >
                    <RouterLink
                      v-for="link in group.links"
                      :key="link.page"
                      :to="{ name: link.page }"
                      :title="link.label"
                      class="nav-link nav-item"
                      :class="{ 'current-section': activePage === link.page }"
                      :data-tip="link.label"
                      :aria-label="link.label"
                      @click="mobile = false"
                    >
                      <component
                        :is="link.icon"
                        :size="17"
                        aria-hidden="true"
                      />
                      <span v-if="!compact">{{ link.label }}</span>
                    </RouterLink>
                  </div>
                </div>
              </nav>
              <div v-if="!narrow" class="sidebar-bottom">
                <button
                  class="collapse-button"
                  :aria-label="compact ? '展开侧边栏' : '折叠侧边栏'"
                  @click="desktopCompact = !desktopCompact"
                >
                  <ChevronsRight v-if="compact" :size="18" />
                  <ChevronsLeft v-else :size="18" />
                  <span v-if="!compact">收起侧边栏</span>
                </button>
              </div>
            </aside>
            <div class="main-shell">
              <header class="topbar">
                <div class="breadcrumb">
                  <button
                    ref="menuButton"
                    class="mobile-menu"
                    aria-controls="console-navigation"
                    :aria-expanded="mobile"
                    aria-label="打开导航"
                    @click="mobile = !mobile"
                  >
                    <Menu :size="20" />
                  </button>
                  <span>{{ ops.currentProduct || 'HCI' }}</span>
                  <span class="muted">/</span>
                  <span>{{ route.meta.title }}</span>
                </div>
                <div class="top-tools">
                  <div ref="picker" class="product-picker">
                    <button
                      class="product-button"
                      :aria-expanded="pickerOpen"
                      aria-haspopup="listbox"
                      aria-label="产品库"
                      :disabled="!ops.products.length"
                      @click.stop="togglePicker"
                    >
                      <Package :size="15" />
                      <span>{{ ops.currentProduct }}</span>
                      <ChevronDown
                        :size="14"
                        :class="{ rotated: pickerOpen }"
                      />
                    </button>
                    <div v-if="pickerOpen" class="product-panel">
                      <NInput
                        v-model:value="pickerQuery"
                        size="small"
                        clearable
                        placeholder="搜索产品"
                      >
                        <template #prefix><Search :size="14" /></template>
                      </NInput>
                      <ul role="listbox" aria-label="产品列表">
                        <li
                          v-for="product in visibleProducts"
                          :key="product.id"
                        >
                          <button
                            role="option"
                            :aria-selected="product.id === ops.code"
                            :class="{ active: product.id === ops.code }"
                            @click="selectProduct(product.id)"
                          >
                            {{ product.name }}
                          </button>
                        </li>
                        <li
                          v-if="!visibleProducts.length"
                          class="product-empty"
                        >
                          没有匹配的产品
                        </li>
                      </ul>
                    </div>
                  </div>
                  <button
                    class="icon-button"
                    :aria-label="
                      ops.theme === 'dark' ? '切换浅色主题' : '切换深色主题'
                    "
                    @click="ops.toggleTheme"
                  >
                    <Sun v-if="ops.theme === 'dark'" :size="18" />
                    <Moon v-else :size="18" />
                  </button>
                  <button
                    class="account-button"
                    id="sidebar-user-bar"
                    :aria-label="'账户 ' + ops.displayName"
                    @click="userMenu"
                  >
                    <span class="avatar">{{ ops.displayName.slice(0, 1) }}</span
                    ><span class="user-label">{{ ops.displayName }}</span>
                  </button>
                </div>
              </header>
              <p v-if="ops.error" role="status" class="scope-error">
                {{ ops.error }}
                <button
                  type="button"
                  style="margin-left: 8px; color: inherit; background: none; border: 0; padding: 0; font: inherit; text-decoration: underline; cursor: pointer"
                  @click="ops.load()"
                >
                  重试
                </button>
              </p>
              <main class="route-outlet"><RouterView /></main>
              <OnboardingDialog />
            </div>
          </div>
        </MotionConfig>
      </NDialogProvider>
    </NMessageProvider>
  </NConfigProvider>
</template>
