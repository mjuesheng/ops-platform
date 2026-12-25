/**
 * legacy 页面接入 Vue 表格的过渡辅助。
 *
 * 目标：页面从
 *     plTable = new SmartTable({ containerId: 'pl-table', columns: [...], ... });
 * 改成
 *     plTable = await mountSmartTable('pl-table', { ...同上的配置... });
 * 之后 `plTable.render()` / `plTable._triggerServerLoad()` 全部照旧可用 ——
 * 因为它们拿到的就是真实的 SmartTable 实例。
 *
 * 为什么要异步：创建自定义元素后要等下一帧 Vue 才会挂载组件、
 * 组件里才 new 出真实实例。同步返回拿到的是 null。
 *
 * 为什么这样设计（而不是让页面直接写 <dfx-smart-table>）：
 * legacy 页面是「先写容器 div，再 new SmartTable」的流程，
 * 直接把 div 换成自定义元素会让 21 个页面的改法各不相同。
 * 这个函数把差异收在一处，页面只改一行。
 */

interface LegacyTableInstance {
  render(): void;
  [k: string]: unknown;
}

export interface MountOptions {
  containerId: string;
  columns: unknown[];
  [k: string]: unknown;
}

/**
 * 把指定 id 的容器替换成 Vue 表格宿主，并等它挂出真实实例。
 *
 * @param containerId 页面里原本给 SmartTable 的容器 id
 * @param options     原本传给 SmartTable 的完整配置
 * @param timeoutMs   等实例就绪的上限，超时抛错（不静默返回 null）
 */
export async function mountSmartTable(
  containerId: string,
  options: MountOptions,
  timeoutMs = 3000,
): Promise<LegacyTableInstance> {
  const existing = document.getElementById(containerId);
  if (!existing) {
    throw new Error(`[mountSmartTable] 找不到容器 #${containerId}，请确认页面里有这个元素`);
  }

  // 用一个自定义元素顶替原容器。宿主本身不再持有容器 id：
  // legacy SmartTable 会直接对 options.containerId 指向的元素写 innerHTML，
  // 若宿主就是那个元素，Vue 渲染的错误提示会被一起清掉。
  // 因此宿主只作 Teleport 目标，里面留一个独立子容器承载 legacy 渲染；
  // 原容器 id 落到子容器上，页面 CSS 与外部查询拿到的还是同一 id。
  const el = document.createElement('dfx-smart-table');
  const container = document.createElement('div');
  container.id = containerId;
  el.appendChild(container);
  (el as unknown as { options: MountOptions }).options = options;
  existing.replaceWith(el);

  // 等 Vue 挂载完、组件把真实实例挂回 el.table
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const inst = (el as unknown as { table?: LegacyTableInstance }).table;
    if (inst) return inst;
    await new Promise((r) => requestAnimationFrame(() => r(null)));
  }

  throw new Error(
    `[mountSmartTable] #${containerId} 的表格实例在 ${timeoutMs}ms 内未就绪`
    + '（可能 dfx-smart-table 未注册，或组件报错）',
  );
}

/**
 * 判断当前是否具备接入条件。
 * 产物没重建、元素没注册时，页面应该回落到旧的 new SmartTable 路径，
 * 而不是整页崩掉。
 */
export function canUseVueSmartTable(): boolean {
  return typeof window !== 'undefined'
    && typeof customElements !== 'undefined'
    && !!customElements.get('dfx-smart-table');
}
