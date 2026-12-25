/**
 * 自定义环境 SSH 密码的内存暂存：不写入 sessionStorage，
 * 由监控进程页读取一次后清空，取消/启用成功/离开页面时清理。
 */
let pendingSshPassword = '';

export function setPendingSshPassword(password: string): void {
  pendingSshPassword = password;
}

export function takePendingSshPassword(): string {
  const value = pendingSshPassword;
  pendingSshPassword = '';
  return value;
}

export function clearPendingSshPassword(): void {
  pendingSshPassword = '';
}
