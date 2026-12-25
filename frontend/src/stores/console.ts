import { defineStore } from 'pinia';
import { ref, computed } from 'vue';

export const useConsole = defineStore('console', () => {
  const code = window.PlatformProduct.current() || '';
  const products = ref<Array<{ id: string; name: string }>>([]);
  const currentProduct = computed(
    () => products.value.find((p) => p.id === code)?.name || code,
  );
  const error = ref('');
  const theme = ref(
    document.documentElement.dataset.theme === 'light' ? 'light' : 'dark',
  );
  const displayName = ref('加载中…');
  function toggleTheme() {
    theme.value = theme.value === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = theme.value;
    try {
      localStorage.setItem('ep_theme', theme.value);
    } catch {
      /* Theme remains active for this tab. */
    }
  }
  async function load() {
    error.value = '';
    try {
      const response = await window.PlatformProduct.catalog();
      if (!response.ok) throw Error('产品目录暂时不可用');
      const data = (await response.json()) as {
        items: Array<{ code: string; name: string }>;
      };
      products.value = data.items.map((p) => ({
        id: p.code,
        name: p.name,
      }));
    } catch {
      error.value = '产品目录暂时不可用';
    }
  }
  return {
    code,
    products,
    currentProduct,
    error,
    theme,
    displayName,
    toggleTheme,
    load,
  };
});
