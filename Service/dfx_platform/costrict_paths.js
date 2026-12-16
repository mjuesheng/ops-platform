/**
 * costrict_paths.js —— 执行机上 CoStrict（cs-cloud / codex / hub / config）的定位
 *
 * 为什么需要这个模块：CoStrict 的安装根可以是 $HOME/.costrict，也可能是 /config/.costrict
 * （机器整体把 HOME 设成 /config 的那套）。平台用 root@ 非交互登录时 $HOME=/root，
 * 按 ~ 推出来的路径在第二种机器上根本不存在，于是历史上出现三种误判：
 *   ① 体检说「没装 cs-bridge」，其实正在跑
 *   ② 基线说「默认 agent 不是 codex 且无法纠正：没找到 cs-cloud」
 *   ③ 能力安装失败：/root/.costrict/bin/cs-cloud: No such file
 *
 * 所以统一按「PATH 优先 → 候选目录兜底」解析一次 cs-cloud，再从落点反推：
 *   <ROOT>/bin/cs-cloud  →  ROOT   = .../.costrict
 *                           HOME   = dirname(ROOT)   （cs-cloud 读 $HOME/.costrict/cs-bridge/config.json）
 *                           codex  = ROOT/bin/codex
 *                           hub    = ROOT/cs-bridge/hub
 *
 * 全部导出为**远端 shell 片段**，由远端展开——不是本进程的路径。
 * 装在 $HOME/.costrict 的常规机器（生产既有场景）解析结果与原写法完全一致。
 */

/** 候选目录，按优先级：执行机自带 $HOME → COSTRICT_HOME → /config */
const CANDIDATE_DIRS = [
    '"$HOME/.costrict/bin"',
    '"${COSTRICT_HOME:-/nonexistent}/.costrict/bin"',
    '"/config/.costrict/bin"',
];

/**
 * cs-cloud 绝对路径（命令替换表达式，可直接拼进远端命令）。
 * 允许执行机用 CS_CLOUD_BIN 环境变量覆盖，保持历史行为。
 */
const CS_CLOUD_DEFAULT = '$(command -v cs-cloud 2>/dev/null || for d in '
    + CANDIDATE_DIRS.join(' ')
    + '; do if [ -x "$d/cs-cloud" ]; then printf %s "$d/cs-cloud"; break; fi; done)';

/**
 * `.../bin/cs-cloud` → `.costrict` 根。
 * 解析不到时必须输出**空串**（不能用 dirname 链，那会得到 "." 把调用方带偏）。
 */
const CS_ROOT = '$(d=' + CS_CLOUD_DEFAULT + '; if [ -n "$d" ]; then dirname "$(dirname "$d")"; fi)';

/** 安装根所属的 HOME：<HOME>/.costrict → <HOME>；解析不到时同样为空 */
const CS_HOME = '$(d=' + CS_CLOUD_DEFAULT + '; if [ -n "$d" ]; then dirname "$(dirname "$(dirname "$d")")"; fi)';

/** 可直接 `${VAR:-片段}` 使用的三个路径 */
const CS_CLOUD_BIN = '"${CS_CLOUD_BIN:-' + CS_CLOUD_DEFAULT + '}"';
const CODEX_BIN = '"${CODEX_BIN:-' + CS_ROOT + '/bin/codex}"';
const HUB_DIR = '"${CS_CLOUD_HUB_DIR:-' + CS_ROOT + '/cs-bridge/hub}"';

/**
 * HOME 对齐前缀：让 cs-cloud 读到**它自己那套** HOME 下的 config.json。
 * cs-cloud 的配置路径只看 HOME（不认 PATH，也不认 COSTRICT_HOME，实测无效）。
 * 找不到 cs-cloud 时整段不生效，不影响调用方后续报错。
 */
const HOME_ALIGN = 'D=' + CS_CLOUD_DEFAULT + '; '
    + 'if [ -n "$D" ]; then '
    + 'H=$(dirname "$(dirname "$(dirname "$D")")"); '
    + 'if [ -d "$H" ]; then export HOME="$H"; fi; '
    + 'fi; ';

/**
 * 安装目标根：已装则就地升级（不装第二份），没装才落到 $HOME/.costrict。
 * install.sh 自己按 $HOME 决定装哪，所以先对齐 HOME 再跑它。
 */
const INSTALL_HOME_ALIGN = HOME_ALIGN;
const DEFAULT_INSTALL_ROOT = '"${CS_ROOT:-$HOME/.costrict}"';

module.exports = {
    CANDIDATE_DIRS,
    CS_CLOUD_DEFAULT,
    CS_ROOT,
    CS_HOME,
    CS_CLOUD_BIN,
    CODEX_BIN,
    HUB_DIR,
    HOME_ALIGN,
    INSTALL_HOME_ALIGN,
    DEFAULT_INSTALL_ROOT,
};
