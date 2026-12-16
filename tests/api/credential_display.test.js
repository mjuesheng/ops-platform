'use strict';

/**
 * 凭据行的状态显示（`verifyDisplay`，纯函数，从 settings.js 里抽出来测）。
 *
 * 需要这组测试的原因：同一个后端结论在"打开页面自动验"和"点 🔄 重验"
 * 两条路径里各写了一套文案，页面上出现了三种互不一致的格式——
 * 「凭据可用 ()」、「👤 凭据被 gitea 接受（…）」、以及把 http 提示
 * 当成结论显示（且那次根本没验证）。这里把"一种结论只对应一种文案"钉住。
 */
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '../../Web_UI/pages/settings.js');
const src = fs.readFileSync(SRC, 'utf8');

function loadVerifyDisplay() {
    const m = src.match(/function verifyDisplay\(result\)[\s\S]*?\n}\n/);
    if (!m) throw new Error('settings.js 里找不到 verifyDisplay');
    // eslint-disable-next-line no-new-func
    return new Function(`${m[0]}\nreturn verifyDisplay;`)();
}
const verifyDisplay = loadVerifyDisplay();

describe('verifyDisplay 文案', () => {
    test('通过 → ok，简短一句，不带任何占位括号', () => {
        const d = verifyDisplay({ ok: true, code: null, message: '可用' });
        expect(d.kind).toBe('ok');
        expect(d.label).toBe('凭据可用');
        // 历史 bug：渲染成「凭据可用 ()」
        expect(JSON.stringify(d)).not.toContain('(undefined');
        expect(d.note).toBeUndefined();
    });

    test('IDENTITY_ONLY → note，说明未验证 clone 权限', () => {
        const d = verifyDisplay({ ok: true, code: 'IDENTITY_ONLY', message: '凭据被 gitlab 接受（身份 59032）。……' });
        expect(d.kind).toBe('note');
        expect(d.label).toBe('凭据有效');
        expect(d.note).toContain('clone 权限');
    });

    test('PUBLIC → note，说明匿名可读不能当权限证明', () => {
        const d = verifyDisplay({ ok: true, code: 'PUBLIC', message: '凭据被 gitea 接受（身份 u-zuUCORCP）。……' });
        expect(d.kind).toBe('note');
        expect(d.label).toContain('仓库公开');
        expect(d.note).toContain('匿名');
    });

    test('IDENTITY_ONLY 且写权限判不了 → 说明要填仓库地址才能实测', () => {
        // 只填主机根时：读能判（靠身份），写判不了（没仓库可 push --dry-run）。
        // 若只写"未验证 clone 权限"，人看不出写权限为什么空着。
        const d = verifyDisplay({
            ok: true, code: 'IDENTITY_ONLY', can_write: null, message: '',
        });
        expect(d.note).toContain('写权限');
        expect(d.note).toContain('repo:');
    });

    test('IDENTITY_ONLY 但写权限已测出 → 不重复提示填仓库地址', () => {
        const d = verifyDisplay({
            ok: true, code: 'IDENTITY_ONLY', can_write: true, message: '',
        });
        expect(d.note).not.toContain('repo:');
    });

    test('失败 → error，原样带出后端原因（含分类）', () => {
        const d = verifyDisplay({ ok: false, code: 'NETWORK', message: '网络不通（连接超时或无法解析）：timed out' });
        expect(d.kind).toBe('error');
        expect(d.error).toContain('网络不通');
        expect(d.error).toContain('timed out');
    });

    test('失败但没给 message 也要有兜底文案，不能显示空白', () => {
        expect(verifyDisplay({ ok: false }).error).toBe('验证失败');
    });

    test('三种结论的 (kind,label) 互不相同——不会再出现同一行两种写法', () => {
        const seen = [
            verifyDisplay({ ok: true }),
            verifyDisplay({ ok: true, code: 'IDENTITY_ONLY' }),
            verifyDisplay({ ok: true, code: 'PUBLIC' }),
        ].map(d => `${d.kind}:${d.label}`);
        expect(new Set(seen).size).toBe(3);
    });
});

describe('身份信息（这份凭据是谁的）', () => {
    const grab = (re) => {
        const m = src.match(re);
        if (!m) throw new Error(`not found: ${re}`);
        return m[0];
    };
    const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
    const fns = new Function('escapeHtml', [
        grab(/function verifyDisplay\(result\)[\s\S]*?\n}\n/),
        grab(/function identityText\(who\)[\s\S]*?\n}\n/),
        grab(/function verifyHtml\(info\)[\s\S]*?\n}\n/),
    ].join('\n') + '\nreturn { verifyDisplay, verifyHtml, identityText };')(esc);

    const strip = (h) => h.replace(/<[^>]+>/g, '');

    test('后端给了 identity 就显示姓名（账号）', () => {
        const d = fns.verifyDisplay({
            ok: true, code: 'PUBLIC', message: '',
            identity: { provider: 'gitlab', username: '59032', name: '郝伟' },
        });
        const text = strip(fns.verifyHtml(d));
        expect(text).toContain('郝伟');
        expect(text).toContain('59032');
        expect(text).toContain('仓库公开');
    });

    test('只有账号没有姓名时显示账号，不显示空括号', () => {
        const d = fns.verifyDisplay({
            ok: true, code: 'IDENTITY_ONLY', message: '',
            identity: { provider: 'gitea', username: 'u-zuUCORCP', name: null },
        });
        const text = strip(fns.verifyHtml(d));
        expect(text).toContain('u-zuUCORCP');
        expect(text).not.toContain('（）');
        expect(text).not.toContain('()');
    });

    test('后端没给 identity 时不留占位，也不显示 undefined', () => {
        const d = fns.verifyDisplay({ ok: true, code: null, message: '可用' });
        const text = strip(fns.verifyHtml(d));
        expect(text).toContain('凭据可用');
        expect(text).not.toContain('undefined');
        expect(text).not.toContain('null');
    });

    test('identityText 三种组合', () => {
        expect(fns.identityText({ name: '郝伟', username: '59032' })).toBe('郝伟（59032）');
        expect(fns.identityText({ name: null, username: '59032' })).toBe('59032');
        expect(fns.identityText({ name: '郝伟', username: null })).toBe('郝伟');
        expect(fns.identityText(null)).toBe('');
    });

    test('整行渲染与局部刷新共用同一个 verifyHtml', () => {
        // 上一版两处各写一遍，结果一处显示身份一处不显示
        // 渲染与局部刷新都要走 verifyHtml，不能各拼一套
        expect(src).toMatch(/verifyHtml\(info\)/);
        const rowTpl = src.match(/if \(col\.key === 'status'\) \{[\s\S]*?\n            \}/)[0];
        expect(rowTpl).toContain('verifyHtml(');
        const updater = src.match(/function updateGitLabUserDisplay\(key\)[\s\S]*?\n}\n/)[0];
        expect(updater).toContain('verifyHtml(');
        // 两处都不该再自己拼 info.name / info.error
        expect(rowTpl).not.toContain('info.error');
        expect(updater).not.toContain('info.error');
    });
});

describe('凭据列表：用项目自带的 SmartTable，不手搓表格', () => {
    const src2 = fs.readFileSync(SRC, 'utf8');

    test('凭据列表用 SmartTable，不是手搓表格', () => {
        // 项目里已有 Web_UI/common/smart-table.js，自带排序/筛选/分页/列显隐；
        // 手搓一份等于把这些重做一遍还少一半。
        expect(src2).toContain('new SmartTable({');
        expect(src2).toContain("containerId: 'gitlab-tokens-list'");
        // 凭据列表容器由 SmartTable 生成，代码里不该出现给它的静态 thead
        const credSection = src2.slice(
            src2.indexOf('function renderCredentialSection'),
            src2.indexOf('function ', src2.indexOf('function renderCredentialSection') + 20));
        expect(credSection).not.toContain('<table');
        expect(credSection).not.toContain('<thead>');
    });

    test('SmartTable 的列定义覆盖筛选与排序所需字段', () => {
        // 分页/筛选依赖列的 key，漏了就没法按那一列筛选
        expect(src2).toContain("key: 'host'");
    });

    test('列定义包含用户关心的字段：地址/名称/服务/权限/验证结论', () => {
        const cols = src2.match(/const CREDENTIAL_COLUMNS = \[[\s\S]*?\];/);
        expect(cols).toBeTruthy();
        for (const k of ["key: 'host'", "key: 'label'", "key: 'service'", "key: 'scope'", "key: 'status'", "key: 'actions'"]) {
            expect(cols[0]).toContain(k);
        }
    });

    test('行内操作齐备：查看 / 重验 / 换 / 删除', () => {
        const fn = src2.match(/if \(col\.key === 'actions'\) \{[\s\S]*?\n            \}/);
        expect(fn).toBeTruthy();
        expect(fn[0]).toContain('removeGitLabToken');
        expect(fn[0]).toContain('reverifyCredential');
        expect(fn[0]).toContain('openReplaceCredential');
        // 「换」和「查看」都走弹窗，靠第二参数区分
        expect(fn[0]).toContain("'view'");
    });

    test('添加区在表格上方，且仍在凭据卡片内', () => {
        // 踩过：多了一个 </div> 提前闭合卡片，添加区掉到卡片外面去了
        const fn = src2.match(/function renderGitLabTokensUI\(\)[\s\S]*?container\.innerHTML/);
        expect(fn).toBeTruthy();
        const code = fn[0];
        const addPos = code.indexOf('id="new-cred-provider"');
        const tablePos = code.indexOf('id="gitlab-tokens-list"');
        expect(addPos).toBeGreaterThan(-1);
        expect(tablePos).toBeGreaterThan(-1);
        expect(addPos).toBeLessThan(tablePos);
        // 添加区之后到表格之间不该有提前闭合卡片的结构
        const between = code.slice(addPos, tablePos);
        expect(between).toContain('addGitLabToken');
    });

    test('换凭据走弹窗，表格里不再常驻输入框', () => {
        // 常驻输入框会把行高撑爆，也让"看看"和"改"混在一起
        expect(src2).not.toContain('id="gitlab-token-');
        expect(src2).toContain('function openReplaceCredential');
    });

    test('容器重建时丢掉旧 SmartTable 实例，否则操作指向已销毁的 DOM', () => {
        // 中间允许有别的失效缓存（如映射下拉的凭据列表），但必须先置空
        // 智能表格实例，再重建表格——否则操作会打到已销毁的 DOM 上
        expect(src2).toMatch(/credentialSmartTable = null;[\s\S]{0,400}?renderCredentialTable\(\);/);
    });

    test('查看弹窗的显示/隐藏按钮按 id 取，不用 nextElementSibling', () => {
        // 踩过：code.nextElementSibling 拿到的是包住按钮的 <div>，
        // 于是把整个 div 的内容换成纯文字——「复制」按钮一起消失，
        // 只剩一个文案没变的「隐藏」，点了也没反应。
        const fn = src2.match(/function toggleSavedSecret\(index\)[\s\S]*?\n}\n/);
        expect(fn).toBeTruthy();
        expect(fn[0]).not.toContain('nextElementSibling');
        expect(fn[0]).toContain('gitlab-secret-toggle-');
        // 按钮本身要有 id，否则拿不到
        expect(src2).toContain('id="gitlab-secret-toggle-${index}"');
    });

    test('复制是真写进剪贴板，不能退化成"选中让人按 Ctrl+C"', () => {
        // 平台是 http 部署，navigator.clipboard 只在安全上下文才有，
        // 必须有 execCommand('copy') 兜底。之前那句"已选中，请按 Ctrl+C"
        // 等于没复制——按钮白放。
        expect(src2).not.toContain('请按 Ctrl+C');
        expect(src2).not.toContain('已选中');
        const fn = src2.match(/function copySecretToClipboard\(secret\)[\s\S]*?\n}\n/);
        expect(fn).toBeTruthy();
        expect(fn[0]).toContain('navigator?.clipboard?.writeText');
        expect(fn[0]).toContain('legacyCopy(');
        const legacy = src2.match(/function legacyCopy\(text\)[\s\S]*?\n}\n/);
        expect(legacy).toBeTruthy();
        expect(legacy[0]).toContain("document.execCommand('copy')");
        // 兜底用完必须把临时节点清掉
        expect(legacy[0]).toContain('removeChild(ta)');
    });

    test('复制按钮存在且指向 copySavedSecret', () => {
        expect(src2).toContain('copySavedSecret(${index})');
        const fn = src2.match(/function copySavedSecret\(index\)[\s\S]*?\n}\n/);
        expect(fn).toBeTruthy();
        expect(fn[0]).toContain('copySecretToClipboard');
    });

    test('弹窗里"验证这份"只验不存，与保存分开', () => {
        const verifyFn = src2.match(/async function verifyReplaceCredential\(index\)[\s\S]*?\n}\n/);
        expect(verifyFn).toBeTruthy();
        expect(verifyFn[0]).toContain('/api/credentials/verify');
        expect(verifyFn[0]).not.toContain('saveCredentialRow');
    });

    test('弹窗遮罩/面板不许用未定义或语义错的变量', () => {
        // 踩过：遮罩用了 var(--shadow)——那是投影色且自身带透明度，
        // 铺满全屏只让背景稍暗，弹窗像浮在内容上；面板用了不存在的
        // var(--bg2)，整块透明，底下的表格直接透上来。
        const fn = src2.match(/function openReplaceCredential\(index, mode = 'replace'\)[\s\S]*?document\.body\.appendChild/);
        expect(fn).toBeTruthy();
        const code = fn[0];
        expect(code).not.toContain('var(--bg2)');
        // 遮罩必须是实打实的半透明色，不能是投影变量
        const overlay = code.match(/background:([^;']+);z-index:1000/);
        expect(overlay).toBeTruthy();
        expect(overlay[1]).not.toContain('--shadow');
        // 面板要用不透明的表面色
        expect(code).toContain('var(--surface-solid)');
    });

    test('凭据表里用的 CSS 变量都在 base.css 里有定义', () => {
        const css = fs.readFileSync(
            require('path').join(__dirname, '../../Web_UI/css/base.css'), 'utf8');
        const defined = new Set(css.match(/--[a-z0-9-]+(?=\s*:)/g) || []);
        // 只看本次新增的凭据表格/弹窗相关函数，避免被既有的 --t3 拖累
        for (const name of ['credentialScopeView', 'credentialServiceView', 'openReplaceCredential']) {
            const fn = src2.match(new RegExp(`function ${name}\\([\\s\\S]*?\\n}\\n`));
            if (!fn) continue;
            for (const v of fn[0].match(/var\((--[a-z0-9-]+)\)/g) || []) {
                expect(defined.has(v.slice(4, -1))).toBe(true);
            }
        }
    });

    test('显示/隐藏按钮有 id，切换文案时不必依赖 DOM 顺序', () => {
        expect(src2).toContain('cred-replace-reveal');
        const fn = src2.match(/function revealGitLabToken\(\)[\s\S]*?\n}\n/)[0];
        expect(fn).toContain('cred-replace-reveal');
        expect(fn).not.toContain("querySelector('button')");
        expect(fn).toContain('隐藏');
    });
});

describe('settings.js 里只能有一处结论文案', () => {
    test('自动验证与手动重验都走 runVerifyForRow，不各写一套', () => {
        // 两条入口都必须委托给同一个实现
        const auto = src.match(/async function validateSavedGitLabToken\(row\) \{[\s\S]*?\n}\n/);
        expect(auto).toBeTruthy();
        expect(auto[0]).toContain('runVerifyForRow');
        const manual = src.match(/function reverifyCredential\(index\) \{[\s\S]*?\n}\n/);
        expect(manual).toBeTruthy();
        expect(manual[0]).toContain('runVerifyForRow');
        // 旧的独立文案不该再散落在别处
        expect(src).not.toContain("name: '凭据可用' }");
    });

    test('http 地址不再"打个招呼就跳过验证"', () => {
        const auto = src.match(/async function validateSavedGitLabToken\(row\) \{[\s\S]*?\n}\n/)[0];
        // 历史 bug：if (isPlainHttpHost(...)) { ...warning; return; } 直接 return 没验证
        expect(auto).not.toMatch(/isPlainHttpHost[\s\S]{0,200}return;\s*\n\s*}\s*\n\s*try/);
        // 但它仍然要作为标签提示出现
        expect(src).toContain('明文传输');
    });

    test('渲染层不再输出 👤 (${username}) 这种取不到值的括号', () => {
        expect(src).not.toContain('info.username');
    });

    test('只缓存成功结论：失败一律现场重验（否则一次瞬时故障会永久红着）', () => {
        // 实测：git.sangfor.com 曾因 TLS 握手抖动被记成 check_error，
        // 之后每次打开页面都只读这条缓存、永不再验——早已恢复却一直显示失败。
        // 成功是稳定事实可以省请求；失败可能是瞬时的必须重验。
        const auto = src.match(/async function validateSavedGitLabToken\(row\) \{[\s\S]*?\n}\n/)[0];
        // 无错误 → 走缓存
        expect(auto).toContain('cacheOnly: !row.check_error');
        // 不允许再出现"有错误就只用缓存"的旧写法
        expect(auto).not.toContain('cacheOnly: !!row.check_error');
    });
});

describe('工作区 Agent 卡片：公共模板与我的执行机必须分开', () => {
    const src3 = fs.readFileSync(SRC, 'utf8');
    const fn = src3.match(/function renderWorkspaceAgents\(\)[\s\S]*?\n}\n/)[0];

    test('两个区块各有来源标签', () => {
        // 之前两类信息只隔一条细边框，视觉上同级，
        // 分不清"改了大家都变"和"只影响我自己那台机器"
        // 用标签自身的 HTML 定位，别被注释里的同名词带偏
        const pubTag = fn.indexOf('>公共模板</span>');
        const rtTag = fn.indexOf('>我的执行机</span>');
        expect(pubTag).toBeGreaterThan(-1);
        expect(rtTag).toBeGreaterThan(-1);
        expect(pubTag).toBeLessThan(rtTag);
    });

    test('公共模板区只放模板字段，不放运行时字段', () => {
        const pub = fn.slice(fn.indexOf('>公共模板</span>'), fn.indexOf('>我的执行机</span>'));
        for (const runtimeField of ['cloud_ip', 'device_id', 'daemon_id', 'codex_version', 'cs_cloud_version']) {
            expect(pub).not.toContain(runtimeField);
        }
    });

    test('运行时字段（IP/设备/版本）在表格里，且只在执行机区渲染', () => {
        expect(fn).toContain('cloud_ip');
        expect(fn).toContain('device_id');
        expect(fn).toContain('codex_version');
        // 两列表格：有表头（项目/值），不然分不清哪行是表头、哪行是内容
        expect(fn).toContain('wa-runtime-table');
        expect(fn).toContain('<thead>');
        expect(fn).toContain('>项目</th>');
        // 「值」表头里带一个"刷新信息"按钮，版本不会自己变
        expect(fn).toContain('值');
        expect(fn).toContain('waRefreshTools(');
        expect(fn).toContain('版本检测');
        expect(fn).toContain('<tbody>');
        const rtTag = fn.indexOf('>我的执行机</span>');
        const inserted = fn.lastIndexOf('${rtTable}');
        expect(inserted).toBeGreaterThan(rtTag);
    });

    test('初始化 / 更新能力按钮在执行机区，不在模板区', () => {
        // 它们动的是我自己的机器，不是公共模板
        const pubEnd = fn.indexOf('>我的执行机</span>');
        expect(fn.slice(0, pubEnd)).not.toContain('initWorkspaceAgentRuntime');
        const runtime = fn.slice(pubEnd);
        expect(runtime).toContain('initWorkspaceAgentRuntime');
        expect(runtime).toContain('syncWorkspaceSkills');
    });

    test('未初始化要说明"空是因为没连过我的机器"，不能只留空白', () => {
        expect(fn).toMatch(/还没有在你自己的机器上初始化/);
        // 原来自相矛盾的 "还没有在我自己的机器上初始化" 兜底已去掉
        expect(fn).not.toContain('还没有在我自己的机器上初始化');
    });

    test('「强制覆盖」说明它只作用于更新技能', () => {
        // 放在「能力部署」小节下，标题已给出上下文，说明只需讲清"覆盖什么"
        expect(fn).toContain('强制覆盖');
        expect(fn).toContain('即使已是最新版本也重新下载');
        // 不能光秃秃一个「强制覆盖」紧挨两个按钮（看不出管哪个）
        expect(fn).toMatch(/只影响「更新能力到执行机」/);
    });

    test('「强制覆盖」在更新技能按钮之后、单独一行', () => {
        const btnPos = fn.indexOf('↻ 更新能力到执行机');
        const cbPos = fn.indexOf('wa-force');
        expect(btnPos).toBeGreaterThan(-1);
        expect(cbPos).toBeGreaterThan(btnPos);
        // 勾选框不能和按钮挤在同一个 flex 行里
        const label = fn.slice(fn.lastIndexOf('<label', cbPos), cbPos);
        expect(label).not.toContain('margin-bottom:6px;flex-wrap:wrap');
    });

    test('自动更新入口紧挨更新能力，且仍在强制覆盖之前', () => {
        const updatePos = fn.indexOf('↻ 更新能力到执行机');
        const autoPos = fn.indexOf('定时把模板能力组同步到这台执行机');
        const forcePos = fn.indexOf('wa-force');
        expect(updatePos).toBeGreaterThan(-1);
        expect(autoPos).toBeGreaterThan(updatePos);
        expect(forcePos).toBeGreaterThan(autoPos);
        expect(fn).toContain('自动更新');
    });

    test('次要信息折叠，但原有表格/表单仍在 DOM 里', () => {
        expect(fn).toContain('<details class="wa-fold"');
        expect(fn).toContain('机器信息');
        expect(fn).toContain('wa-runtime-table');
        expect(fn).toContain('模板配置（添加能力');
        expect(fn).toContain('环境变量（已配');
        // 默认高度要压下来：机器信息表不再平铺
        expect(fn).toContain('class="wa-fold wa-mach"');
        // 新建模板表单也收起
        expect(src3).toContain('<details class="wa-new">');
        expect(src3).toContain('➕ 新建工作区模板</summary>');
    });

    test('自动更新开启时禁止拉取调试分支，但仍能展开面板恢复正式版', () => {
        const debugFn = src3.match(/function waDebugPanelHtml\(w\)[\s\S]*?\n}\n/)[0];
        expect(debugFn).toContain('auto_update_enabled');
        // 面板开关不能因为自动更新而锁死，否则升级时正在调试的人无法恢复
        expect(debugFn).not.toContain("autoOn ? 'disabled' : ''");
        expect(debugFn).toContain('const open = ui.open;');
        expect(debugFn).toContain('可查看/恢复正式版');
        expect(debugFn).toContain('waDebugNeedsAutoOff(');
        expect(debugFn).toContain('关闭后再拉取');
        const blockedFn = src3.match(/function waDebugNeedsAutoOff\(id\)[\s\S]*?\n}\n/)[0];
        expect(blockedFn).toContain('showToast');
        expect(blockedFn).toContain('waOpenAutoUpdateDialog');
    });

    test('自动更新弹窗覆盖开关/间隔/互斥/上次结果', () => {
        const dlg = src3.match(/async function waOpenAutoUpdateDialog\(id\)[\s\S]*?\n}\n/)[0];
        expect(dlg).toContain('/auto-update');
        expect(dlg).toContain('wa-auto-enabled');
        expect(dlg).toContain('wa-auto-interval');
        expect(dlg).toContain('与调试模式互斥');
        expect(dlg).toContain('resolved_items');
        expect(dlg).toContain('会同步');
        // 调试中只锁“开启”，已经开着的要允许关掉
        expect(dlg).toContain('enableLocked');
        expect(dlg).not.toContain("${debugActive ? 'disabled' : ''}");
        expect(dlg).toContain('limits');
        const save = src3.match(/async function waSaveAutoUpdate\(id, btn\)[\s\S]*?\n}\n/)[0];
        expect(save).toContain("method: 'PUT'");
        expect(save).toContain('/auto-update');
        expect(save).not.toContain('tags: waScopeTags(id)');
    });

    test('能力状态明细展示每个能力与版本', () => {
        const fnStatus = src3.match(
            /async function refreshWorkspaceSkillStatus\(id, el\)[\s\S]*?\n}\n/)[0];
        expect(fnStatus).toContain('wa-skill-detail');
        expect(fnStatus).toContain('local_version');
        expect(fnStatus).toContain('latest_version');
        expect(fnStatus).toContain('明细');
        expect(fnStatus).toContain('已最新');
        expect(fnStatus).toContain('未安装');
        expect(fnStatus).toContain('versions_reason');
        expect(fnStatus).toContain('无法比对最新版本');
        expect(fnStatus).toContain('已安装');
    });

    test('场景选择只存服务端，不再读写 localStorage', () => {
        const scopeFn = src3.match(/function waScopeTags\(id\)[\s\S]*?\n}\n/)[0];
        expect(scopeFn).toContain('waScopeCache');
        expect(scopeFn).not.toContain('localStorage');
        const fnScope = src3.match(/function waPersistScope\(id, tags\)[\s\S]*?\n}\n/)[0];
        expect(fnScope).toContain('/scope-tags');
        expect(fnScope).toContain("method: 'PUT'");
        const toggle = src3.match(/function waToggleScopeTag\([^)]*\)[\s\S]*?\n}\n/)[0];
        expect(toggle).toContain('waPersistScope(id, tags)');
        expect(src3).not.toContain('WA_SCOPE_TAGS_KEY');
    });

    test('429 提示说明网关单连接上限、重试无效，不再建议等待或强制覆盖', () => {
        const syncFn = src3.match(/function syncWorkspaceSkills\(id, btn\)[\s\S]*?\n}\n/)[0];
        expect(syncFn).not.toContain('开启强制覆盖重试');
        expect(syncFn).not.toMatch(/等几分钟再点/);
        expect(syncFn).toMatch(/逐个技能安装/);
    });

    // 失败原因曾经只写进 hint.title（悬停才看得见），加上进度框 1.2 秒后自动收起，
    // 页面上只剩一句"安装失败"——人看不到到底是限流、欠费还是 hub 上没这个技能。
    test('失败明细渲染在页面上，不只藏在 title 里', () => {
        const syncFn = src3.match(/function syncWorkspaceSkills\(id, btn\)[\s\S]*?\n}\n/)[0];
        expect(syncFn).toMatch(/waRenderSyncFailures\(/);
        expect(syncFn).not.toMatch(/hint\.textContent = ''; hint\.title = raw/);
    });

    test('失败时进度框不自动收起（明细就在里面）', () => {
        const syncFn = src3.match(/function syncWorkspaceSkills\(id, btn\)[\s\S]*?\n}\n/)[0];
        expect(syncFn).toMatch(/stop\(true\)/);
    });

    test('渲染函数逐条列出 slug / 阶段 / 错误码 / 执行机原始输出', () => {
        const fnBody = src3.match(/function waRenderSyncFailures\([\s\S]*?\n}\n/)[0];
        expect(fnBody).toMatch(/f\.slug/);
        expect(fnBody).toMatch(/f\.phase/);
        expect(fnBody).toMatch(/f\.error/);
        // 原始输出可选中复制，报障时要贴给人
        expect(fnBody).toMatch(/f\.detail/);
        expect(fnBody).toMatch(/textContent = d/);
    });

    test('重试成功会清掉上次的失败明细（不能同时说成功和列着旧错误）', () => {
        const syncFn = src3.match(/function syncWorkspaceSkills\(id, btn\)[\s\S]*?\n}\n/)[0];
        expect(syncFn).toMatch(/querySelectorAll\('\.wa-sync-fail'\)\.forEach/);
    });

    test('非维护人要被告知不能改模板', () => {
        expect(fn).toMatch(/你不是维护人/);
    });
});

describe('创建工作区的结论反馈：用气泡，不在按钮后留常驻文字', () => {
    const src4 = fs.readFileSync(SRC, 'utf8');
    const fn = src4.match(/async function createWorkspaceAgent\(\)[\s\S]*?\n}\n/)[0];

    test('成功后走 showToast，不再写「已创建」到状态位', () => {
        // 表单已清空、列表已刷新，那句"已创建"留在按钮旁就成了过期信息
        expect(fn).toContain('showToast(');
        // 注释里提到"已创建"没关系，不能再往状态位写
        expect(fn).not.toMatch(/setStatus\('[^']*已创建/);
    });

    test('校验失败与接口失败也用气泡', () => {
        expect(fn).not.toMatch(/setStatus\('❌/);
        expect(fn).toContain("showToast('请填写工作区名', 'error')");
        expect(fn).toContain("showToast('请填写工作路径', 'error')");
    });

    test('「创建中…」可以留在原地（瞬时状态），但必须先清掉上一次的结论', () => {
        expect(fn).toContain("setStatus('创建中…')");
        // 成功/失败分支都要把它清空，否则"创建中…"会一直挂着
        expect(fn).toContain("setStatus('')");
    });
});


describe('环境变量两层：模板声明需求，使用方各自绑凭据', () => {
    const src6 = fs.readFileSync(SRC, 'utf8');
    const editor = src6.match(/function renderEnvMapEditor\(scope, list\)[\s\S]*?\n}\n/);
    const readFn = src6.match(/function readEnvMapEditor\(scope\)[\s\S]*?\n}\n/);
    const section = src6.match(/function renderWorkspaceEnvMapSection\(w, canModify\)[\s\S]*?\n}\n/);
    const block = src6.match(/function knowledgeInjectBlock\(w, canOperate\)[\s\S]*?\n}\n/);
    const loader = src6.match(/async function loadKnowledgeInjectStatus\(workspaceId\)[\s\S]*?\n}\n/);
    const injectFn = src6.match(/async function injectKnowledgeToken\(workspaceId, btn\)[\s\S]*?\n}\n/);
    const rowFn = src6.match(/function envMapRowHtml\(scope, m, _i, isLast\)[\s\S]*?\n}\n/);
    const tableFn = block[0];   // 「我的执行机」的环境变量表（一行一个变量）
    const saveEnvMapFn = src6.match(/async function saveWorkspaceEnvMap\(workspaceId, btn\)[\s\S]*?\n}\n/)[0];
    const saveBindFn = src6.match(/async function saveEnvBindings\(workspaceId, btn\)[\s\S]*?\n}\n/)[0];

    test('模板侧一行只有「变量名 + 说明」，没有凭据字段', () => {
        expect(rowFn).toBeTruthy();
        // 模板是公共配置：绝不能出现 provider/host/label 这类"某人的凭据"
        expect(rowFn[0]).not.toContain("box('provider'");
        expect(rowFn[0]).not.toContain("box('host'");
        expect(rowFn[0]).not.toContain("box('label'");
        expect(rowFn[0]).toContain('wa-envmap-env_var');
        expect(rowFn[0]).toContain('wa-envmap-desc');
    });

    test('执行机侧是表格：变量 / 凭据 / 现状 三列，一行一个变量', () => {
        // 之前把"选凭据"和"看状态"拆成上下两块，同一件事说两遍；
        // 合成一行后一个变量只出现一次
        expect(tableFn).toContain('<table');
        expect(tableFn).toContain('wa-knowledge-table');
        expect(tableFn).toContain('wa-knowledge-state');   // 状态是同一行的单元格
        expect(tableFn).toContain('wa-bind-cred');         // 凭据下拉也是同一行
        // 变量名靠 data-env-var 关联，不靠行内文本
        expect(tableFn).toContain('data-env-var');
        expect(tableFn).not.toContain('<input');
    });

    test('表里一行只讲一个变量（不按变量重复渲染状态块）', () => {
        // 状态不再是独立的 map 区域，而是表格里的第 3 列
        expect(block[0]).not.toContain('wa-knowledge-map');
        expect(block[0]).toContain('wa-knowledge-state');
    });

    test('下拉选项来自已保存的凭据，删掉的凭据要标出来', () => {
        const optFn = src6.match(/function credentialOptionsHtml\(current\)[\s\S]*?\n}\n/)[0];
        expect(optFn).toContain('envMapCredentials');
        expect(optFn).toContain('凭据已不存在');
        expect(optFn).toContain('共享');
    });

    test('编辑器本身不带标题（标题由调用方给，避免同一块出现两遍）', () => {
        expect(editor).toBeTruthy();
        expect(editor[0]).not.toContain('凭据 → 执行机环境变量');
        expect(editor[0]).not.toContain('需要哪些环境变量');
        expect(editor[0]).toContain('wa-envmap-rows');
    });

    test('加/删变量：加号和删除键同一列，加号只在末行', () => {
        // 新增 = "再加一行"，所以加号跟删除键并排、只挂在最后一行的右侧，
        // 不用在表格下沿再找一次按钮
        expect(rowFn[0]).toContain('removeEnvMapRow(this)');
        expect(rowFn[0]).toContain('isLast');
        expect(rowFn[0]).toContain('addEnvMapRow');
        expect(rowFn[0]).toContain('wa-envmap-add');
        expect(src6).toMatch(/function addEnvMapRow\(scope\)/);
        expect(src6).toMatch(/function removeEnvMapRow\(btn\)/);
        // 增删后要把加号挪到新的末行
        expect(src6).toMatch(/function syncEnvMapAddSlot\(box\)/);
        // 增/删各调一次，保证加号始终停在末行
        const addFn = src6.match(/function addEnvMapRow\(scope\)[\s\S]*?\n}\n/)[0];
        const rmFn = src6.match(/function removeEnvMapRow\(btn\)[\s\S]*?\n}\n/)[0];
        expect(addFn).toContain('syncEnvMapAddSlot');
        expect(rmFn).toContain('syncEnvMapAddSlot');
    });

    test('一条都没有时也给一个空行，加号才有地方挂', () => {
        expect(editor[0]).toMatch(/items\.length[\s\S]{0,80}envMapRowHtml\(scope, \{\}, 0, true\)/);
    });

    test('读模板需求时跳过全空行（变量名和说明都空）', () => {
        expect(readFn).toBeTruthy();
        expect(readFn[0]).toContain('filter');
        expect(readFn[0]).toMatch(/v\.env_var \|\| v\.description/);
    });

    test('新建工作区提交的是 required_env_vars（不是凭据映射）', () => {
        const createFn = src6.match(/async function createWorkspaceAgent\(\)[\s\S]*?\n}\n/)[0];
        expect(createFn).toContain("readEnvMapEditor('new')");
        expect(createFn).toContain('required_env_vars: requiredEnvVars');
        expect(createFn).not.toContain('credential_env_map');
    });

    test('新建表单里能看到变量声明编辑器', () => {
        expect(src6).toContain("renderEnvMapEditor('new', [])");
        expect(src6).toContain('需要哪些环境变量');
    });

    test('已有的工作区在公共模板里能看/改变量需求；非维护人只读', () => {
        expect(section).toBeTruthy();
        const fn = section[0];
        expect(fn).toContain('canModify');
        expect(fn).toContain('saveWorkspaceEnvMap');
        // 非维护人分支在保存按钮之前就返回，不给编辑入口
        expect(fn).toMatch(/if \(!canModify\) \{/);
        expect(fn).not.toContain('credentialOptionsHtml');
    });

    test('变量需求区对两种人都要渲染（不能塞进只给维护人的分支）', () => {
        // 之前把整块放进 `canModify ? ... : '你不是维护人...'` 的三元里，
        // 非维护人连需求清单都看不到，也就不知道自己该在本机填哪几个变量
        const iEnv = src6.indexOf('${renderWorkspaceEnvMapSection(w, canModify)}');
        expect(iEnv).toBeGreaterThan(0);
        // 关键：该区域不能出现在 "你不是维护人" 那句的三元内
        const iNotOwner = src6.indexOf('你不是维护人，能力组不可改');
        expect(iNotOwner).toBeGreaterThan(0);
        expect(iNotOwner).toBeLessThan(iEnv);
        // 且必须在「我的执行机」之前（属于模板面板）
        expect(iEnv).toBeLessThan(src6.indexOf('② 我的执行机'));
        // 调用时传 canModify，内部自行降级为只读——两种人都能看到清单
        expect(src6.match(/function renderWorkspaceEnvMapSection\(w, canModify\)/)).toBeTruthy();
        // 空清单的文案对两种人都一样（"没有声明需要任何环境变量"）
        expect(section[0]).toContain('本模板没有声明需要任何环境变量');
    });

    test('保存变量需求只改模板声明，不动技能组、也不动任何人的绑定', () => {
        expect(saveEnvMapFn).toContain("method: 'PUT'");
        expect(saveEnvMapFn).toMatch(/body: JSON\.stringify\(\{ required_env_vars: list \}\)/);
        expect(saveEnvMapFn).not.toContain('env-bindings');
    });

    test('保存凭据选择走专门的 env-bindings 接口（只影响本机）', () => {
        expect(saveBindFn).toContain('/env-bindings');
        expect(saveBindFn).toContain("method: 'PUT'");
        expect(saveBindFn).toMatch(/body: JSON\.stringify\(\{ bindings \}\)/);
        // 保存后要重查结论（待绑定 → 未注入），否则停在旧结论上
        expect(saveBindFn).toContain('loadKnowledgeInjectStatus(');
    });

    test('允许只绑一部分变量，不强制全部选完', () => {
        // 模板声明的变量未必都用得上（只要经验库、不要别的）。
        // 强制全选才能保存等于逼人配一堆用不到的凭据；后端按变量逐条注入，
        // 缺的会在状态里显示"未选凭据"，不会静默失败。
        expect(saveBindFn).toContain('incomplete');
        expect(saveBindFn).not.toMatch(/if\s*\(\s*incomplete\.length\s*\)\s*\{\s*return showToast/);
        // 但一个都没选时仍要拦住（否则等于没保存任何东西）
        expect(saveBindFn).toContain('还没有为任何变量选择凭据');
    });

    test('有变量没绑凭据时给出可点引导，而不是一句灰字', () => {
        // 原来只在下拉框里放"请先到凭据管理添加"——不可点、也没说加什么，
        // 用户不知道该去哪儿、填什么 token。
        // 判据必须是"还有变量没绑"，不能是"凭据库为空"：
        // 实测库里已有 7 条、只差 1 个变量时，按库为空判断永不提示。
        const block = src6.slice(src6.indexOf('function knowledgeInjectBlock'));
        expect(block).toContain('wa-cred-guide');
        // 必须能一键跳到凭据页；用新窗口，避免挤掉本页正在填的绑定表单
        expect(block).toContain("settingsOpenTab('gitlab')");
        expect(block).not.toContain("settingsSwitchTab('gitlab')");
        // 必须说清是什么 token、怎么生成
        expect(block).toContain('read_repository');
        expect(block).toContain('Access Tokens');
        // 判据按"未绑定变量数"，且要逐个点名，用户才知道还差哪几个
        expect(block).toMatch(/const unbound = required\.filter/);
        expect(block).toContain('const showGuide = needCred > 0');
        expect(block).toMatch(/还差 \$\{needCred\} 个凭据/);
        // 不能用"凭据库是否为空"当开关（会漏掉"只差一个"的情形）
        expect(block).not.toContain('envMapCredentials.length === 0');
    });

    test('切回设置页时强制刷新凭据列表，添加后无需整页刷新', () => {
        // loadEnvMapCredentials 有缓存：不带 force 时直接返回旧列表，
        // 于是凭据页新增的项在本页下拉里看不到，必须刷整个页面。
        expect(src).toMatch(/loadEnvMapCredentials\(true\)/);
    });

    test('环境变量名不合法要在前端就挡住（后端也挡，但别等一个来回）', () => {
        expect(src6).toMatch(/\/\^\[A-Za-z_\]\[A-Za-z0-9_\]\*\$\/\.test\(m\.env_var\)/);
    });

    test('注入状态把三层结论分开说：没选凭据 / 凭据不可用 / 待注入 / 已注入', () => {
        expect(loader).toBeTruthy();
        const fn = loader[0];
        // 表格里每格只说短语，细节放 title
        expect(fn).toContain('未选凭据');
        expect(fn).toContain('凭据不可用');
        expect(fn).toContain('待注入');
        expect(fn).toContain('✓ 已注入');
        // 这三层不能合并成一句"未注入"
        expect(fn).toContain("e.code === 'NO_BINDING'");
    });

    test('状态查询走只读 GET，不改执行机', () => {
        expect(loader[0]).toContain('/knowledge-status');
        expect(loader[0]).not.toContain('method:');
    });

    test('重新注入会重启 codex，必须先让人确认', () => {
        expect(injectFn).toBeTruthy();
        expect(injectFn[0]).toContain('confirm(');
        expect(injectFn[0]).toContain('/inject-knowledge-token');
        expect(injectFn[0]).toContain("method: 'POST'");
    });

    test('只要模板声明了变量就渲染，不等初始化成功', () => {
        // 原来用 `w.ready` 判定，导致"配不了凭据 → 初始化不了 → 没有记录 →
        // 配不了"的死循环（用户报的"环境变量缺指引、看不到入口"）。
        // 凭据是初始化**之前**要配的东西，条件必须前置。
        expect(src6).toContain('const requiredVars = w.required_env_vars || [];');
        expect(src6).toMatch(/\$\{requiredVars\.length \? `[^`]*wa-knowledge/);
        expect(src6).not.toMatch(/\$\{w\.ready \? `[^`]*wa-knowledge/);
        // 未初始化时要明说下一步该干什么
        expect(src6).toContain('还没初始化成功');
        const loadFn = src6.match(/async function loadWorkspaceAgents\(\)[\s\S]*?\n}\n/)[0];
        expect(loadFn).toContain('.wa-knowledge[data-id]');
        expect(loadFn).toContain('loadKnowledgeInjectStatus(');
        // 首次拉到凭据后要重画的是"绑定的下拉"，不是模板编辑器
        expect(loadFn).toContain('.wa-bind-cred');
    });

    test('页面不得把 token 明文写进 DOM', () => {
        expect(block[0]).not.toMatch(/\.secret\b/);
        expect(loader[0]).not.toMatch(/\.secret\b/);
        expect(editor[0]).not.toMatch(/\.secret\b/);
        expect(tableFn).not.toMatch(/\.secret\b/);
        expect(src6.match(/function credentialOptionsHtml\(current\)[\s\S]*?\n}\n/)[0])
            .not.toMatch(/\.secret\b/);
    });

    test('初始化结果按「模板没声明 / 还没选凭据 / 注入失败 / 已注入」分别提示', () => {
        const initFn = src6.match(/async function initWorkspaceAgentRuntime\(btn\)[\s\S]*?\n}\n/)[0];
        // 模板没声明 → 成功，且说清"无需注入"，别让人以为漏了什么
        expect(initFn).toContain('NO_REQUIREMENT');
        expect(initFn).toContain('无需注入');
        // 声明了但没选凭据 → 警告，并告诉人去哪儿补
        expect(initFn).toContain('NO_BINDING');
        expect(initFn).toContain('还没选凭据');
        // 其它失败才报错（初始化现在还会带一句能力部署结果，插在"已初始化"之后）
        expect(initFn).toMatch(/else \{\s*showToast\(`工作区已初始化\$\{capNote\}，但环境变量未注入/);
        expect(initFn).toContain('环境变量已注入');
    });
});

describe('注入状态不能自相矛盾（模板没声明时不得说"已注入"）', () => {
    const src7 = fs.readFileSync(SRC, 'utf8');
    const loader = src7.match(/async function loadKnowledgeInjectStatus\(workspaceId\)[\s\S]*?\n}\n/)[0];

    test('模板没声明变量时结论是「未声明变量」，不拿执行机的托管块当结论', () => {
        // 先按"逐条结论是否为空"分叉，再谈 injected
        expect(loader).toContain('if (!list.length) {');
        expect(loader).toMatch(/未声明变量/);
        const idxNone = loader.indexOf('未声明变量');
        const idxInjected = loader.indexOf("'✅ 已注入'");
        expect(idxNone).toBeGreaterThan(0);
        expect(idxInjected).toBeGreaterThan(idxNone);
    });

    test('执行机有残留托管块而模板没声明 → 明确指出不一致', () => {
        expect(loader).toContain('本机配置里还有旧托管块');
        expect(loader).toContain('建议清掉');
    });

    test('有人没备好凭据时结论是「待绑定」，不能说"未注入"糊过去', () => {
        expect(loader).toContain('待绑定');
        // 判断只看"需要绑定的变量"里有没有没备好的——字面值变量
        // （OPS_USER_NAME 等平台自给的）不算，否则会被误报成待办
        expect(loader).toMatch(/list\.filter\(e => !e\.literal\)\.some\(e => !e\.ok\)/);
        // 待绑定分支必须在"已注入/未注入"之前
        expect(loader.indexOf('待绑定')).toBeLessThan(loader.indexOf("'✅ 已注入'"));
    });

    test('平台提供的变量显示「平台自动提供」，不给下拉框', () => {
        const block = src7.match(/function knowledgeInjectBlock\(w, canOperate\)[\s\S]*?\n}\n/)[0];
        expect(block).toContain('平台自动提供');
        // 来源判据是 source === 'platform'（与「注入方式」type 正交）
        expect(block).toContain("req.source === 'platform'");
    });

    test('模板编辑器 option 的 selected 必须带值，不能是裸 selected', () => {
        // 裸 `selected` 在属性边界畸形时会解析失败，整列回落到第一项
        // （实测三行平台字段全显示成"姓名"）。必须写 selected="selected"。
        const rowFn = src7.match(/function envMapRowHtml\(scope, m, _i, isLast\)[\s\S]*?\n}\n/)[0];
        expect(rowFn).toContain('selected="selected"');
        expect(rowFn).not.toMatch(/\? ' selected' : ''/);
        // 平台字段这一列必须按 platform 值判定，不能用别的字段
        expect(rowFn).toContain('o.value === platformField');
    });

    test('部分变量没进配置时给「部分注入」而不是笼统的已注入', () => {
        expect(loader).toContain('⚠ 部分注入');
        expect(loader).toMatch(/missing\.length/);
    });

    test('模板没声明变量时不给「重新注入」按钮（无从注入）', () => {
        const block = src7.match(/function knowledgeInjectBlock\(w, canOperate\)[\s\S]*?\n}\n/)[0];
        expect(block).toContain('const required = w.required_env_vars || [];');
        expect(block).toMatch(/if \(!required\.length\) \{[\s\S]*?return/);
    });

    test('公共模板区与我的执行机各只出现一次标题', () => {
        const section = src7.match(/function renderWorkspaceEnvMapSection\(w, canModify\)[\s\S]*?\n}\n/)[0];
        const block = src7.match(/function knowledgeInjectBlock\(w, canOperate\)[\s\S]*?\n}\n/)[0];
        expect(section).toContain('需要哪些环境变量');
        // 机器区不重复这个标题：那边讲的是"用我的哪条凭据 / 现状"
        expect(block).not.toContain('需要哪些环境变量');
    });

    test('新建表单的变量需求区有独立说明，讲清"模板只声明、凭据各自填"', () => {
        expect(src7).toContain('声明变量名、注入方式和用途');
        expect(src7).toContain('由每个使用者在自己的执行机上选');
    });

    test('落点是**每条一格**，不能在整个表下面统一写一句 config.toml', () => {
        const block = src7.match(/function knowledgeInjectBlock\(w, canOperate\)[\s\S]*?\n}\n/)[0];
        // 四种类型落点完全不同，统一文案只对 codex_env 成立
        expect(block).toContain('落点');
        expect(block).toContain('wa-knowledge-target');
        expect(block).toContain('envTypeTarget');
        // 旧的页脚统一文案（写入 <path>）已删
        expect(block).not.toContain('wa-knowledge-path');
        expect(block).not.toContain('pathInline');
    });

    test('落点回退值必须是真实路径，不能是类型短名', () => {
        const m = src7.match(/const ENV_TYPE_TARGETS = \{[\s\S]*?\n\};/);
        expect(m).toBeTruthy();
        const tbl = m[0];
        // 首屏还没查到后端 types 时用的是这张表——必须是落点
        expect(tbl).toContain('config.toml');
        expect(tbl).toContain('.git-credentials');
        expect(tbl).toContain('/etc/profile.d');
        // 不能把 label 当落点（曾经就是这样，列里显示成"git 凭据"）
        expect(tbl).not.toContain("'git 凭据'");
        expect(tbl).not.toContain("'系统环境变量'");
        expect(tbl).not.toContain("'codex 环境变量'");
    });

    test('类型短名与后端一致，不含含糊的「环境变量 / 系统变量」', () => {
        // 后端 describe().label 是单一来源，前端静态表必须对齐
        expect(src7).toContain("label: 'codex 环境变量'");
        expect(src7).toContain("label: '系统环境变量'");
        expect(src7).not.toContain("label: '环境变量'");
        expect(src7).not.toContain("label: '系统变量'");
    });
});

describe('模板与执行机分家：变量声明只在模板区，机器区只讲结果和我的选择', () => {
    const src8 = fs.readFileSync(SRC, 'utf8');
    const block = src8.match(/function knowledgeInjectBlock\(w, canOperate\)[\s\S]*?\n}\n/)[0];
    const section = src8.match(/function renderWorkspaceEnvMapSection\(w, canModify\)[\s\S]*?\n}\n/)[0];
    const loader = src8.match(/async function loadKnowledgeInjectStatus\(workspaceId\)[\s\S]*?\n}\n/)[0];

    test('机器区不能改变量声明（那是模板的事）', () => {
        expect(block).not.toContain('renderEnvMapEditor');
        expect(block).not.toContain('wa-envmap');
        expect(block).not.toContain('保存变量需求');
    });

    test('机器区放的是「我的凭据选择」表格', () => {
        expect(block).toContain('wa-bind-cred');
        expect(block).toContain('saveEnvBindings');
        expect(block).toContain('credentialOptionsHtml');
    });

    test('机器区读的是 my_runtime 上的绑定，不是模板上的字段', () => {
        expect(block).toContain('w.my_runtime && w.my_runtime.env_bindings');
        expect(block).not.toContain('my_env_bindings');
    });

    test('「我的执行机」的写操作看登录身份，不看模板属主，也不要求已有运行时记录', () => {
        // 用预置模板的人不是创建人，但技能/token 都是装在他自己机器上的。
        // 传进机器区块的必须是 canOperateMyRuntime，不能是 canModify。
        // 且不能用 `!!rt`：配凭据发生在初始化之前，那时还没有运行时记录，
        // 用 rt 判定会形成死循环（配不了 → 初始化不了 → 没有记录 → 配不了）。
        expect(src8).toContain('const canOperateMyRuntime = !!me;');
        expect(src8).not.toContain('const canOperateMyRuntime = !!rt;');
        expect(src8).toContain('knowledgeInjectBlock(w, canOperateMyRuntime)');
        // 技能部署按钮不应再被模板属主变量包住
        const syncIdx = src8.indexOf('syncWorkspaceSkills(');
        expect(syncIdx).toBeGreaterThan(-1);
        const around = src8.slice(Math.max(0, syncIdx - 400), syncIdx);
        expect(around).not.toContain('canModify');
        // 机器区块自身也不允许再引用模板属主变量
        expect(block).not.toContain('canModify');
    });

    test('模板区才是变量声明的编辑处', () => {
        expect(section).toContain('renderEnvMapEditor');
        expect(section).toContain('saveWorkspaceEnvMap');
    });

    test('表头标成「变量来源」，同时覆盖凭据与平台两种来源', () => {
        expect(block).toContain('变量来源');
        expect(block).not.toContain('用我的哪条凭据');
        expect(block).not.toContain('模板要求：');
        // 平台变量首屏是占位，实际值由 loader 回填
        expect(block).toContain('wa-knowledge-source');
        expect(block).toContain('平台提供 · 取值中');
        expect(loader).toContain('wa-knowledge-source');
        // 状态列与来源列同一行，不再有"模板要求 → 我的选择"两段式
        expect(loader).not.toContain('模板要求：');
    });
});

describe('默认 agent 检查按钮（读值 + 入库，不分离）', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../Web_UI/pages/settings.js'), 'utf8');

    test('检查成功后重载（结果已入库），页面以库为唯一真相', () => {
        const fn = src.match(/async function checkAgentBaseline\(id, btn\)[\s\S]*?\n}\n/)[0];
        expect(src).toContain('wa-agent-baseline-val');
        // 存进去了就重载，从库里读——前端不再自己拼"未入库"那种临时态
        expect(fn).toContain('if (d.saved)');
        expect(fn).toContain('await loadWorkspaceAgents()');
        expect(fn).not.toContain('未入库');
    });

    test('没存进去（机器还没初始化）才就地渲染，并如实说明', () => {
        const fn = src.match(/async function checkAgentBaseline\(id, btn\)[\s\S]*?\n}\n/)[0];
        expect(fn).toContain("closest('.wa-agent-baseline')");
        expect(fn).toContain('未能存库');
        expect(fn).toContain('还没初始化过');
    });

    test('检查失败路径要复原按钮', () => {
        const fn = src.match(/async function checkAgentBaseline\(id, btn\)[\s\S]*?\n}\n/)[0];
        expect(fn).toContain('catch (e)');
        expect(fn).toContain('btn.disabled = false');
    });

    test('后端：读成功才写库，且只碰 agent_baseline 一列', () => {
        const api = fs.readFileSync(
            path.join(__dirname, '../../Service/dfx_platform/workspace_agent_api.js'), 'utf8');
        const start = api.indexOf("router.post('/api/workspace-agents/:id/check-baseline'");
        expect(start).toBeGreaterThan(-1);
        const route = api.slice(start, api.indexOf("router.post('/api/workspace-agents/:id/restart-agent'", start));
        // 读成功且有登录工号才写库
        expect(route).toMatch(/if \(r\.ok && me && me\.id\)/);
        expect(route).toContain('updateAgentBaseline');
        expect(route).toContain('saved:');

        const wa = fs.readFileSync(
            path.join(__dirname, '../../Service/dfx_platform/workspace_agent.js'), 'utf8');
        const fnBody = wa.match(/async function updateAgentBaseline\([\s\S]*?\n\}/)[0];
        // 只更新一列：不能顺手改 init_status / token / 工具链版本
        expect(fnBody).toContain('SET agent_baseline = ?');
        expect(fnBody).not.toContain('init_status');
        expect(fnBody).not.toContain('shenma_token');
    });
});

describe('默认 agent 行的易用性说明', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../Web_UI/pages/settings.js'), 'utf8');

    test('每种状态都有说明：这值哪来的、怎么才存下来', () => {
        const m = src.match(/const blHint = !bl[\s\S]*?:\s*\(isCodex[\s\S]*?\);/);
        expect(m).toBeTruthy();
        const s = m[0];
        // 未检查：解释 csc 是内置默认 + 指出两个按钮的区别
        expect(s).toContain('还没检查过默认 agent');
        expect(s).toContain('cs-cloud 内置默认是 csc');
        expect(s).toContain('检查');
        expect(s).toContain('初始化/刷新');
        // 已入库：说明是上次检查存的、可能过时
        expect(s).toContain('已存库');
        expect(s).toContain('可能后来被改过');
    });

    test('未存进去时小 i 说明"没有绑定行可存、刷新就丢"', () => {
        const fn = src.match(/async function checkAgentBaseline\(id, btn\)[\s\S]*?\n}\n/)[0];
        // 说明收在小 i 的 title 里，不再是一行常驻小字（那会把表格撑高）
        expect(fn).toContain('wa-agent-baseline-info');
        expect(fn).toContain('info.title');
        expect(fn).toContain('没有绑定行可存');
        expect(fn).toContain('刷新后会丢');
    });

    test('「检查」按钮的 title 说清"检查并记录"，不是只读不保存', () => {
        expect(src).toMatch(/onclick="checkAgentBaseline\(\$\{w\.id\}, this\)"\s*\n?\s*title="[^"]*检查并记录/);
        expect(src).toMatch(/title="[^"]*结果存入记录/);
    });

    test('标签叫「cs-cloud 默认 agent」，说明收进小 i（悬停才看）', () => {
        expect(src).toContain('cs-cloud 默认 agent');
        // 小 i 带 title 且可悬停
        expect(src).toMatch(/class="wa-agent-baseline-info"\s+title="\$\{escapeHtml\(blHint\)\}"/);
        // 不再有常驻说明节点
        expect(src).not.toContain('wa-agent-baseline-hint');
    });
});
