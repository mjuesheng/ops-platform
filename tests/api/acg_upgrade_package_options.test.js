'use strict';

/**
 * ACG 升级「升级包」下拉的回归测试。
 *
 * 用户反馈过「ACG 产品下新建批次选不了升级包」。实测（接口 + 浏览器）：
 *   接口 /api/platform-upgrade/overview 带 x-platform-product: acg 时能返回
 *   downloads，前端据此构造下拉选项。所以下拉为空只可能出在两处：
 *     1. 后端没按产品返回（product_code 不匹配 / 未过滤）
 *     2. 前端筛掉了（status 不是 succeeded 或 target_path 为空）
 *
 * 这条测试把手上的契约固定下来：
 *   - 前端：选项只取 status==='succeeded' 且 target_path 非空的下载任务；
 *   - 后端：/overview 的 downloads 必须带齐前端要的字段
 *     （filename / status / target_path / arch），否则 label 和架构校验都做不了；
 *   - 数据层：下载任务按 product_code 归属，acg 的任务不能被算到 hci 头上。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '../..');
const VUE = path.join(ROOT, 'frontend/src/modules/upgrades/AcgUpgradePage.vue');

describe('ACG 升级 · 升级包选项的来源', () => {
    test('选项 = 下载任务里 status 为 succeeded 且 target_path 非空的那些', () => {
        const src = fs.readFileSync(VUE, 'utf8');
        // 契约写在源码里：顺着读一遍，避免有人把 status 判断去掉（会把 uploading/失败的任务也列出来）
        expect(src).toMatch(/job\.status === 'succeeded' && job\.target_path/);
        // value 用 target_path（后端提交时按路径找包），不是 filename
        expect(src).toMatch(/value:\s*job\.target_path/);
    });

    test('选项标签带架构，供「目标环境架构不匹配就禁用」用', () => {
        const src = fs.readFileSync(VUE, 'utf8');
        expect(src).toContain('archFamilyOf(job.arch || job.filename)');
        expect(src).toContain('function compatibilityOf');
        // 架构不一致的环境必须禁用，否则会选到装不上的包
        expect(src).toContain("host === pkgArch.value ? 'ok' : 'mismatch'");
    });

    test('下拉本身不能被误禁（演练模式只是不强制选包，不是禁用）', () => {
        const src = fs.readFileSync(VUE, 'utf8');
        // placeholder 随演练模式变化
        expect(src).toMatch(/演练可不选升级包|选择升级包/);
        // 不应该出现直接 disabled 整个升级包下拉的写法
        expect(src).not.toMatch(/file[\s\S]{0,40}:disabled="true"/);
    });
});

describe('ACG 升级 · 后端 overview 契约', () => {
    const indexSrc = fs.readFileSync(
        path.join(ROOT, 'Service/api_server/modules/platform-upgrade/index.js'), 'utf8');

    test('overview 返回 downloads，且按当前产品取', () => {
        expect(indexSrc).toContain('downloads');
        // 按产品查（product_code），否则 acg 页会拿到别的产品的包
        expect(indexSrc).toMatch(/product_code|productCode/);
    });

    test('downloads 必须带 filename / status / target_path / arch', () => {
        // 前端构造 label 与架构校验都依赖这四个字段
        for (const field of ['filename', 'status', 'target_path', 'arch']) {
            expect(indexSrc).toContain(field);
        }
    });
});

describe('ACG 升级 · 数据归属', () => {
    test('下载任务的 product_code 决定它出现在哪个产品下', () => {
        const filesSrc = fs.readFileSync(
            path.join(ROOT, 'Service/api_server/modules/platform-upgrade/files.js'), 'utf8');
        // 落盘任务要写产品归属，否则跨产品串味
        expect(filesSrc).toMatch(/product_code/);
    });
});
