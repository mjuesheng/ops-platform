<script setup lang="ts">
/**
 * 系统设置 · CRH Token 标签（原 settings.js 的 renderCrhConfigUI）。
 * 保留 #crh-auth-input / #crh-ipd-token-input / #sync-failure-to-crh-toggle / #crh-validate-result 锚点。
 */
import { computed } from 'vue';
import { NButton } from 'naive-ui';
import { Eye, EyeOff } from 'lucide-vue-next';
import { useCrhSettings } from './useCrhSettings';

const crh = useCrhSettings();

const hasIpdToken = computed(() => !!crh.ipdToken.value);
const hasAuth = computed(() => !!crh.auth.value);
const bothSet = computed(() => hasIpdToken.value && hasAuth.value);
const warningText = computed(() => {
  const missingAuth = !hasAuth.value;
  const missingIpd = !hasIpdToken.value;
  if (!missingAuth && !missingIpd) return '';
  const parts: string[] = [];
  if (missingAuth) parts.push('CRH 令牌');
  if (missingIpd) parts.push('IPD 令牌');
  return `${parts.join('和')}未配置，定时任务修改将无法同步到 CRH 平台。`;
});

function onIpdInput(event: Event): void {
  crh.ipdToken.value = (event.target as HTMLInputElement).value;
}

function onAuthInput(event: Event): void {
  crh.auth.value = (event.target as HTMLInputElement).value;
}

defineExpose({ reload: () => crh.load() });
</script>

<template>
  <div class="crh-tab">
    <div class="stat-card crh-card">
      <h3 class="crh-title">CRH 设置</h3>
      <p class="crh-intro">
        配置 CRH 平台的两个访问令牌，用于流水线编辑、定时任务修改等操作。
        <strong>两个令牌都必须配置，否则定时任务修改无法同步到 CRH 平台。</strong>
      </p>

      <div v-if="!bothSet" class="crh-warning">⚠️ {{ warningText }}</div>

      <div class="crh-field">
        <label class="crh-label" for="crh-auth-input">CRH 令牌（Authorization）</label>
        <div class="crh-secret-row">
          <input
            id="crh-auth-input"
            class="crh-control"
            :type="crh.showAuth.value ? 'text' : 'password'"
            :value="crh.auth.value"
            placeholder="请输入 CRH 令牌"
            autocomplete="off"
            @input="onAuthInput"
          >
          <n-button size="small" title="显示/隐藏" aria-label="显示/隐藏" @click="crh.showAuth.value = !crh.showAuth.value">
            <template #icon>
              <Eye v-if="!crh.showAuth.value" :size="14" />
              <EyeOff v-else :size="14" />
            </template>
          </n-button>
        </div>
        <p class="crh-hint">
          获取方式：登录 <a href="https://crh.sangfor.com" target="_blank" rel="noopener noreferrer" class="crh-link">CRH 平台</a> → 点击右上角头像 → 选择「CRH 令牌」 → 复制
        </p>
      </div>

      <div class="crh-field">
        <label class="crh-label" for="crh-ipd-token-input">IPD 令牌（ipd_token）</label>
        <div class="crh-secret-row">
          <input
            id="crh-ipd-token-input"
            class="crh-control"
            :type="crh.showIpd.value ? 'text' : 'password'"
            :value="crh.ipdToken.value"
            placeholder="请输入 IPD 令牌"
            autocomplete="off"
            @input="onIpdInput"
          >
          <n-button size="small" title="显示/隐藏" aria-label="显示/隐藏" @click="crh.showIpd.value = !crh.showIpd.value">
            <template #icon>
              <Eye v-if="!crh.showIpd.value" :size="14" />
              <EyeOff v-else :size="14" />
            </template>
          </n-button>
        </div>
        <p class="crh-hint">
          获取方式：访问
          <a href="https://ipd.atrust.sangfor.com/ipd/portal/profile" target="_blank" rel="noopener noreferrer" class="crh-link">
            https://ipd.atrust.sangfor.com/ipd/portal/profile
          </a>
          → 复制 Token 字段值粘贴到本平台
        </p>
      </div>

      <div class="crh-actions">
        <n-button type="primary" @click="crh.save()">保存</n-button>
        <n-button :loading="crh.validating.value" @click="crh.validate()">验证连接</n-button>
        <n-button v-if="bothSet" @click="crh.clear()">清除</n-button>
      </div>

      <div
        v-if="crh.result.value.visible"
        id="crh-validate-result"
        class="crh-validate-result"
        :class="`is-${crh.result.value.kind}`"
      >{{ crh.result.value.text }}</div>

      <div class="crh-sync-block">
        <h4 class="crh-sync-title">失败原因分类同步</h4>
        <div class="crh-sync-row">
          <div class="crh-sync-text">
            <div class="crh-sync-name">将失败原因分类同步到流水线</div>
            <div class="crh-sync-desc">
              开启后，新标注的失败原因分类将同步到 CRH 流水线（增量同步，不补历史记录）。<br>
              关闭时仅本地数据库修改。当前共有 10000+ 条失败原因记录，全量同步会下发超 10000 条请求，故默认关闭。
            </div>
          </div>
          <label class="crh-switch" title="切换失败原因分类同步">
            <input
              id="sync-failure-to-crh-toggle"
              type="checkbox"
              class="crh-switch-input"
              :checked="crh.syncFailureToCrh.value"
              :disabled="crh.savingToggle.value"
              @change="crh.toggleSyncFailure()"
            >
            <span class="crh-switch-track" :class="{ 'is-on': crh.syncFailureToCrh.value }">
              <span class="crh-switch-thumb" />
            </span>
          </label>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.crh-tab {
  min-width: 0;
}

.crh-card {
  padding: 24px;
}

.crh-title {
  margin: 0 0 20px;
  font-size: var(--fs-18, 18px);
  color: var(--c);
}

.crh-intro {
  margin: 0 0 24px;
  color: var(--t2);
  font-size: var(--fs-13, 13px);
  line-height: 1.7;
}

.crh-warning {
  margin-bottom: 20px;
  padding: 12px 16px;
  background: var(--surface-2);
  border: 1px solid var(--y);
  border-radius: var(--console-action-radius, 10px);
  color: var(--y);
  font-size: var(--fs-13, 13px);
}

.crh-field {
  margin-bottom: 20px;
}

.crh-label {
  display: block;
  margin-bottom: 6px;
  color: var(--t2);
  font-size: var(--fs-12, 12px);
  font-weight: var(--fw-semibold, 600);
}

.crh-secret-row {
  display: flex;
  gap: 8px;
  align-items: center;
}

.crh-control {
  flex: 1;
  min-width: 0;
  padding: 10px 12px;
  background: var(--bg);
  border: 1px solid var(--bd);
  border-radius: var(--console-action-radius, 6px);
  color: var(--t);
  font-size: var(--fs-14, 14px);
  box-sizing: border-box;
}

.crh-hint {
  margin: 6px 0 0;
  color: var(--t3);
  font-size: var(--fs-11, 11px);
  line-height: 1.6;
}

.crh-link {
  color: var(--c);
}

.crh-actions {
  display: flex;
  gap: 10px;
  margin-bottom: 20px;
}

.crh-validate-result {
  padding: 12px 16px;
  border-radius: var(--console-action-radius, 10px);
  font-size: var(--fs-13, 13px);
  margin-bottom: 16px;
  border: 1px solid var(--bd);
  color: var(--t2);
}

.crh-validate-result.is-info {
  color: var(--c);
  border-color: var(--c);
}

.crh-validate-result.is-ok {
  color: var(--g);
  border-color: var(--g);
}

.crh-validate-result.is-error {
  color: var(--r);
  border-color: var(--r);
}

.crh-sync-block {
  margin-top: 24px;
  padding-top: 20px;
  border-top: 1px solid var(--bd);
}

.crh-sync-title {
  margin: 0 0 10px;
  font-size: var(--fs-14, 14px);
  color: var(--t);
}

.crh-sync-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 16px;
  background: var(--bg);
  border: 1px solid var(--bd);
  border-radius: var(--console-action-radius, 10px);
}

.crh-sync-text {
  flex: 1;
  min-width: 0;
  padding-right: 14px;
}

.crh-sync-name {
  margin-bottom: 4px;
  color: var(--t);
  font-size: var(--fs-13, 13px);
  font-weight: var(--fw-semibold, 600);
}

.crh-sync-desc {
  color: var(--t2);
  font-size: var(--fs-12, 12px);
  line-height: 1.55;
}

.crh-switch {
  position: relative;
  display: inline-flex;
  flex-shrink: 0;
  cursor: pointer;
}

.crh-switch-input {
  position: absolute;
  opacity: 0;
  width: 0;
  height: 0;
}

.crh-switch-track {
  display: inline-block;
  width: 42px;
  height: 24px;
  border-radius: var(--radius-24, 24px);
  background: var(--bd);
  position: relative;
  transition: background 0.2s;
}

.crh-switch-track.is-on {
  background: var(--g);
}

.crh-switch-thumb {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 20px;
  height: 20px;
  border-radius: var(--radius-round, 50%);
  background: var(--surface-solid);
  transition: transform 0.2s;
  box-shadow: 0 1px 3px var(--bd);
}

.crh-switch-track.is-on .crh-switch-thumb {
  transform: translateX(18px);
}
</style>
