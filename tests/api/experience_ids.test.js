'use strict';

/**
 * 经验库「经验ID」索引：只认正文表格里的 `| **经验ID** | xxxxxxxx |` 行，
 * 返回 id -> 文件路径。前端拿它判断哪些 8 位 hex 是经验（避免把
 * commit / thread id 误标成链接），并支持 `#experience-library?expId=...` 定位。
 *
 * 这里直接从源码抽出纯函数执行，不启动 express、不依赖 git 工作副本。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = fs.readFileSync(
    path.join(__dirname, '../../Service/dfx_platform/experience_library.js'), 'utf8');

function extractFunction(name) {
    const start = SRC.indexOf(`function ${name}(`);
    if (start < 0) throw new Error(`函数未找到: ${name}`);
    let i = SRC.indexOf('{', start);
    let depth = 0;
    for (; i < SRC.length; i++) {
        if (SRC[i] === '{') depth++;
        else if (SRC[i] === '}') {
            depth--;
            if (depth === 0) return SRC.slice(start, i + 1);
        }
    }
    throw new Error(`函数未闭合: ${name}`);
}

const sandbox = {};
vm.createContext(sandbox);
vm.runInContext(`${extractFunction('parseExperienceIds')}
    this.parseExperienceIds = parseExperienceIds;`, sandbox);
const parseExperienceIds = sandbox.parseExperienceIds;

describe('parseExperienceIds', () => {
    test('解析表格行里的 8 位经验ID（大小写归一小写）', () => {
        const md = [
            '| 属性 | 值 |',
            '|------|-----|',
            '| **经验ID** | 99A46443 |',
            '| **结论类型** | known_bug |',
        ].join('\n');
        expect(parseExperienceIds(md)).toEqual(['99a46443']);
    });

    test('一段正文可含多条，按出现顺序返回', () => {
        const md = '| **经验ID** | a1b2c3d4 |\n| **经验ID** | 00112233 |';
        expect(parseExperienceIds(md)).toEqual(['a1b2c3d4', '00112233']);
    });

    test('重复ID只保留一次', () => {
        const md = '| **经验ID** | deadbeef |\n\n| **经验ID** | deadbeef |';
        expect(parseExperienceIds(md)).toEqual(['deadbeef']);
    });

    test('正文里裸写的 hex 不算经验ID', () => {
        const md = '属于经验 99a46443 的已知问题范围，commit 后为 99a46443。';
        expect(parseExperienceIds(md)).toEqual([]);
    });

    test('长度不是 8 的不匹配', () => {
        expect(parseExperienceIds('| **经验ID** | 99a4644 |')).toEqual([]);
        expect(parseExperienceIds('| **经验ID** | 99a464431 |')).toEqual([]);
        expect(parseExperienceIds('| **经验ID** | zzzzzzzz |')).toEqual([]);
    });
});
