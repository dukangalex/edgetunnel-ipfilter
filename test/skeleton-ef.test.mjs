// 内嵌转换器骨架 empty-fallback 断言 (T569)。
// _worker.js 内嵌的 clash 骨架以 base64 形式存放; 内核对缺失
// empty-fallback 的组默认回落 COMPATIBLE (= 直连)。链式层级组
// (链式落地 / 链式入口及其自动子组) 成员运行时变空时, 缺字段即静默直连。
// 本测试解码内嵌骨架并断言每个组都显式带 empty-fallback。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../_worker.js', import.meta.url), 'utf8');
const m = src.match(/const skeletonClash = JSON\.parse\(new TextDecoder\(\)\.decode\(Uint8Array\.from\(atob\('([A-Za-z0-9+/=]+)'\)/);
assert.ok(m, 'embedded skeletonClash payload not found');
const skeleton = JSON.parse(Buffer.from(m[1], 'base64').toString('utf8'));

test('内嵌骨架每个组都显式带 empty-fallback', () => {
    const groups = skeleton['proxy-groups'] || [];
    assert.ok(groups.length > 0, 'no proxy-groups in embedded skeleton');
    const missing = groups.filter((g) => !g['empty-fallback']).map((g) => g.name);
    assert.deepEqual(missing, []);
});

test('链式层级组 empty-fallback 为 REJECT (失败关闭)', () => {
    for (const name of ['链式落地', '链式落地-自动选择', '链式入口', '链式入口-自动选择']) {
        const g = (skeleton['proxy-groups'] || []).find((x) => x.name === name);
        assert.ok(g, `${name} not found`);
        assert.equal(g['empty-fallback'], 'REJECT');
    }
});
