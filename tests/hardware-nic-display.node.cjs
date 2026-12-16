'use strict';

const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const assert = require('node:assert/strict');

const panel = { innerHTML: '' };
const context = vm.createContext({
    addEventListener() {},
    removeEventListener() {},
    localStorage: { getItem() { return null; } },
    document: {
        addEventListener() {},
        removeEventListener() {},
        querySelector() { return null; },
        querySelectorAll() { return []; },
        getElementById() { return panel; },
        createElement() {
            return {
                textContent: '',
                get innerHTML() {
                    return String(this.textContent).replace(/[&<>]/g, char => ({
                        '&': '&amp;', '<': '&lt;', '>': '&gt;'
                    }[char]));
                },
            };
        },
    },
});
context.window = context;
vm.runInContext(readFileSync(path.join(__dirname, '../Web_UI/common/utils.js'), 'utf8'), context);
vm.runInContext(readFileSync(path.join(__dirname, '../Web_UI/pages/environments.js'), 'utf8'), context);

const intel = 'Intel Corporation Ethernet Controller X710 for 10GbE SFP+ [8086:1572] (rev 02)';
const broken = { max_speed: '10Gbps', model: '\uFFFD'.repeat(15) + 'Broadnet Digo ' + '\uFFFD'.repeat(100), vendor: 'Broadnet Digo' };

test('硬件配件网卡按速率保留总量和正常型号，乱码型号按可读厂商归组', () => {
    const row = { cluster_ip: '192.0.2.5', nics: [
        broken, { ...broken, model: broken.model + '070156' },
        { max_speed: 10000, model: intel }, { max_speed: '10000', model: intel },
    ] };
    const table = context.renderHwNicRows([{ env: row, rows: [row] }]);
    assert.match(table, /10G<\/span>\s*<span class="hw-nic-count">4 张/);
    assert.ok(table.includes(intel + ' ×2'));
    assert.ok(table.includes('Broadnet Digo（型号未识别） ×2'));
    assert.doesNotMatch(table, /\uFFFD|070156/);
});

test('机架详情不显示乱码原值，支持中文型号和厂商缺失', () => {
    const data = { nics: [
        { ...broken, dev_name: 'eth0' },
        { max_speed: 10000, model: '型号\u0000损坏', vendor: '\uFFFD' },
        { max_speed: 1000, model: '千兆 网卡', vendor: '厂商' },
    ] };
    context.renderHardwareDetailPanel(data, panel);
    assert.ok(panel.innerHTML.includes('Broadnet Digo（型号未识别）'));
    assert.ok(panel.innerHTML.includes('>型号未识别</span>'));
    assert.ok(panel.innerHTML.includes('千兆 网卡'));
    assert.doesNotMatch(panel.innerHTML, /\uFFFD|\x00/);
});
