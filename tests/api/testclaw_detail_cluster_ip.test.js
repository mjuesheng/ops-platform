'use strict';

/**
 * AI 运维详情记录弹窗顶部需要显示当前记录的集群IP，
 * 避免同一页多条异常时分不清环境。
 */
const fs = require('fs');
const path = require('path');

const SRC = fs.readFileSync(
    path.join(__dirname, '../../Web_UI/pages/testclaw-detail.js'), 'utf8');

describe('AI 运维详情记录弹窗', () => {
    test('顶部信息栏带集群IP', () => {
        expect(SRC).toContain('集群IP:');
        expect(SRC).toContain('detailCtx.cluster_ip');
        expect(SRC).toContain('detail.env_name');
    });
});
