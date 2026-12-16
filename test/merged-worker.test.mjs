// 整合版冒烟测试: IPF 地区筛选路由 + edgetunnel 原有路由不被劫持。
// 离线运行 (mock 上游数据源与 edgetunnel 的外部抓取), npm test 即可。
// 注: Node 的 WebCrypto 不支持 MD5 (Cloudflare Workers 支持), 本地测试需打补丁, 仅测试文件内生效。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const origDigest = globalThis.crypto.subtle.digest.bind(globalThis.crypto.subtle);
globalThis.crypto.subtle.digest = async (algo, data) => {
    const name = typeof algo === 'string' ? algo : algo.name;
    if (String(name).toUpperCase() === 'MD5') {
        const h = createHash('md5');
        h.update(Buffer.from(data instanceof ArrayBuffer ? new Uint8Array(data) : data));
        const d = h.digest();
        return d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength);
    }
    return origDigest(algo, data);
};

const FIXTURE = [
    '1.1.1.1:443#JP',
    '1.1.1.2:8443#JP',
    '2.2.2.1:443#US',
    '2.2.2.2:2053#US',
    '3.3.3.1:443#Unknown',
    '4.4.4.1:443#DE',
].join('\n');

globalThis.fetch = async (input) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url === 'https://zip.cm.edu.kg/all.txt') {
        return new Response(FIXTURE, { status: 200, headers: { 'content-type': 'text/plain' } });
    }
    return new Response('<!DOCTYPE html><title>dummy-home</title>', { status: 200, headers: { 'content-type': 'text/html' } });
};

const worker = (await import(new URL('../_worker.js', import.meta.url))).default;
const env = { ADMIN: 'test-admin-pass', UUID: '11111111-2222-4333-8444-555555555555' };

async function call(url) {
    const req = new Request(url);
    Object.defineProperty(req, 'cf', { value: { colo: 'NRT', country: 'JP' } });
    const res = await worker.fetch(req, env, { waitUntil() {} });
    return { status: res.status, body: await res.text() };
}

test('/ips/<地区> 原生路径 (line 格式, limit 生效)', async () => {
    const { status, body } = await call('https://x.test/ips/JP?limit=1');
    assert.equal(status, 200);
    assert.match(body, /^1\.1\.1\.\d+:(443|8443)#🇯🇵 日本 /);
});

test('/CFnew/<地区> 兼容旧链接 (cf_line_short 格式)', async () => {
    const { body } = await call('https://x.test/CFnew/JP');
    assert.equal(body, '1.1.1.1:443#🇯🇵 日本¹\n1.1.1.2:8443#🇯🇵 日本²');
});

test('/edgetunnel/<地区> 兼容旧链接, 多地区 limit', async () => {
    const { body } = await call('https://x.test/edgetunnel/JP-US?limit=1');
    assert.equal(body.split('\n').length, 2);
});

test('?get_regions=1 不含 Unknown 误读的假地区', async () => {
    const { body } = await call('https://x.test/?get_regions=1');
    assert.deepEqual(JSON.parse(body), ['JP', 'US', 'DE']);
});

test('?api=1 参数式接口与 base64', async () => {
    const plain = await call('https://x.test/?api=1&region=DE&format=cf_line');
    assert.equal(plain.body, '4.4.4.1:443#🇩🇪 德国¹-443');
    const encoded = await call('https://x.test/ips/JP?base64=1&limit=1');
    assert.ok(Buffer.from(encoded.body, 'base64').toString('utf8').includes('#🇯🇵 日本'));
});

test('/ips-ui 筛选界面可访问', async () => {
    const { status, body } = await call('https://x.test/ips-ui');
    assert.equal(status, 200);
    assert.ok(body.includes('regionGrid'));
    assert.ok(!body.includes('cdn.tailwindcss.com') && !body.includes('unpkg.com') && !body.includes('fonts.googleapis.com'), '筛选页不得再依赖任何 CDN');
    assert.ok(body.includes('Tailwind CSS v3.4'), '筛选页应内嵌预编译样式');
    assert.ok(!body.includes('666OS/ClashMac/raw'), '筛选页不得外链第三方装饰图');
    assert.ok(body.includes('特别鸣谢') && body.includes('ClashMac'), '筛选页页脚致谢应完整');
    assert.ok(body.includes('数据来源：Cloudflare 优选 IP 数据集'), '筛选页应标明数据来源');
    assert.ok(body.includes('viewBox="0 0 24 24"'), '图标应已内联为 SVG');
});

test('angela-uxui 四件: 转换页四件齐全 + 优选页复制变勾', async () => {
    const conv = await call('https://x.test/convert');
    assert.equal(conv.status, 200);
    assert.ok(conv.body.includes('Lucian UX/UI Prompt #008, #244, #434, #438'), '转换页应带组件署名');
    assert.ok(conv.body.includes('button.cp.is-copied'), '#008 复制变勾样式应在转换页');
    assert.ok(conv.body.includes('goState') && conv.body.includes('data-s'), '#438 生成按钮两段状态应在转换页');
    assert.ok(conv.body.includes('flagField'), '#244 报错定位应在转换页');
    assert.ok(conv.body.includes('.is-bad'), '#434 输入状态统一应在转换页');
    const ips = await call('https://x.test/ips-ui');
    assert.equal(ips.status, 200);
    assert.ok(ips.body.includes('id="copyAllBtn"') && ips.body.includes('flashCopyBtn'), '#008 复制变勾应在优选页');
    assert.ok(ips.body.includes('Lucian UX/UI Prompt #008 · MIT License'), '优选页应带 #008 署名');
});

test('设计令牌: 转换页使用本项目视觉令牌', async () => {
    const { status, body } = await call('https://x.test/convert');
    assert.equal(status, 200);
    assert.ok(body.includes('#060809'), '转换页应使用本项目画布色');
    assert.ok(!body.includes('#0a84ff'), '转换页不得残留旧强调蓝');
});

test('edgetunnel 原有路由不被 IPF 劫持', async () => {
    for (const path of ['/version', '/login', '/']) {
        const { status, body } = await call('https://x.test' + path);
        assert.equal(status, 200, path);
        assert.ok(!body.includes('regionGrid'), path + ' 不应返回 IPF 界面');
    }
});

// --- 整合核心: ipf:// 进程内展开 + 配置缓存 -----------------------------------
function md5md5(text) {
    const first = createHash('md5').update(text).digest('hex');
    return createHash('md5').update(first.slice(7, 27)).digest('hex');
}

test('订阅经 ipf:// 条目进程内生成 (整合闭环) 且 config.json 只读 KV 一次', async () => {
    const testUuid = '11111111-2222-4333-8444-555555555555';
    const configFixture = {
        协议类型: 'vless', 传输协议: 'ws',
        优选订阅生成: {
            local: true,
            本地IP库: { 随机IP: false, 随机数量: 16, 指定端口: -1 },
            SUB: null, SUBNAME: 'edgetunnel', SUBUpdateTime: 3,
        },
        订阅转换配置: {
            SUBAPI: '', SUBCONFIG: 'https://config.example.invalid/x.ini',
            SUBEMOJI: false, SUBLIST: false, UDP: false, XUDP: false, TLS13: false,
            APPEND_TYPE: false, SORT: false, EXPAND: true,
        },
        CF: { Usage: { success: false, pages: 0, workers: 0, total: 0, max: 100000 } },
        反代: { PROXYIP: 'auto', SOCKS5: { 启用: null, 全局: false, 账号: '', 白名单: [] } },
        TG: { 启用: false, BotToken: null, ChatID: null },
    };
    const getCounts = {};
    const kvStore = {
        'config.json': JSON.stringify(configFixture),
        'ADD.txt': 'ipf://JP-US?limit=1',
    };
    const env2 = {
        ADMIN: 'test-admin-pass', UUID: testUuid,
        KV: {
            async get(k) { getCounts[k] = (getCounts[k] || 0) + 1; return kvStore[k] ?? null; },
            async put(k, v) { kvStore[k] = v; },
        },
    };
    const token = md5md5('x.test' + testUuid);
    async function callSub() {
        const req = new Request(`https://x.test/sub?token=${token}`, { headers: { 'User-Agent': 'subconverter' } });
        Object.defineProperty(req, 'cf', { value: { colo: 'NRT', country: 'JP' } });
        const res = await worker.fetch(req, env2, { waitUntil() {} });
        let body = await res.text();
        if (!body.startsWith('vless://')) {
            try { body = Buffer.from(body, 'base64').toString('utf8'); } catch { /* keep raw */ }
        }
        return body;
    }
    const first = await callSub();
    const links = first.split('\n').filter(l => l.startsWith('vless://'));
    assert.equal(links.length, 2, 'JP 与 US 各展开 1 条');
    assert.ok(links.some(l => l.includes('@1.1.1.')), '含 JP 筛选池地址');
    assert.ok(links.some(l => l.includes('@2.2.2.')), '含 US 筛选池地址');
    assert.ok(decodeURIComponent(first).includes('日本'), '节点备注带国家名');
    const second = await callSub();
    assert.ok(second.includes('vless://'));
    assert.equal(getCounts['config.json'], 1, '30 秒内第二次请求应命中配置缓存');
    assert.equal(getCounts['ADD.txt'], 2, 'ADD.txt 不缓存, 每次订阅都读');
});

// 与上一个用例共用同一份 config 语义 (随机IP 关), 只换 ADD.txt 内容。
async function callSubWithAdd(addText) {
    const testUuid = '11111111-2222-4333-8444-555555555555';
    const configFixture = {
        协议类型: 'vless', 传输协议: 'ws',
        优选订阅生成: {
            local: true,
            本地IP库: { 随机IP: false, 随机数量: 16, 指定端口: -1 },
            SUB: null, SUBNAME: 'edgetunnel', SUBUpdateTime: 3,
        },
        订阅转换配置: {
            SUBAPI: '', SUBCONFIG: 'https://config.example.invalid/x.ini',
            SUBEMOJI: false, SUBLIST: false, UDP: false, XUDP: false, TLS13: false,
            APPEND_TYPE: false, SORT: false, EXPAND: true,
        },
        CF: { Usage: { success: false, pages: 0, workers: 0, total: 0, max: 100000 } },
        反代: { PROXYIP: 'auto', SOCKS5: { 启用: null, 全局: false, 账号: '', 白名单: [] } },
        TG: { 启用: false, BotToken: null, ChatID: null },
    };
    const kvStore = { 'config.json': JSON.stringify(configFixture) };
    if (addText !== null) kvStore['ADD.txt'] = addText;
    const envX = {
        ADMIN: 'test-admin-pass', UUID: testUuid,
        KV: {
            async get(k) { return kvStore[k] ?? null; },
            async put(k, v) { kvStore[k] = v; },
        },
    };
    const token = md5md5('x.test' + testUuid);
    const req = new Request(`https://x.test/sub?token=${token}`, { headers: { 'User-Agent': 'subconverter' } });
    Object.defineProperty(req, 'cf', { value: { colo: 'NRT', country: 'JP' } });
    const res = await worker.fetch(req, envX, { waitUntil() {} });
    let body = await res.text();
    if (!body.startsWith('vless://')) {
        try { body = Buffer.from(body, 'base64').toString('utf8'); } catch { /* keep raw */ }
    }
    callSubWithAdd.lastStore = kvStore;
    return body.split('\n').filter(l => l.startsWith('vless://'));
}

test('多条 ipf:// 条目可混排 (不同地区/数量 + 手写 IP 并存)', async () => {
    const links = await callSubWithAdd('ipf://JP?limit=1\n9.9.9.9:443#手动节点\nipf://US?limit=2');
    assert.equal(links.length, 4, 'JP 1 + 手写 1 + US 2');
    assert.ok(links.some(l => l.includes('@9.9.9.9:443')), '手写条目原样保留');
    assert.equal(links.filter(l => l.includes('@1.1.1.')).length, 1, 'JP 只取 limit=1');
    assert.equal(links.filter(l => l.includes('@2.2.2.')).length, 2, 'US 取满 limit=2');
});

test('未设置 ADD.txt 时使用内置筛选默认条目 (新装开箱即优选)', async () => {
    const links = await callSubWithAdd(null);
    assert.equal(links.length, 4, '默认条目 JP-HK-SG-US?limit=10, 夹具中 JP/US 各 2 条');
    assert.ok(links.every(l => l.includes('@1.1.1.') || l.includes('@2.2.2.')));
});

test('活池: 订阅生成时剔除死节点、选最快、健康档案落盘', async () => {
    globalThis.__IPF_TEST_PROBE = async (ip) => {
        if (ip === '1.1.1.2:8443') return { alive: false, ms: 0 };
        return { alive: true, ms: ip === '2.2.2.2:2053' ? 20 : 50 };
    };
    try {
        const links = await callSubWithAdd('ipf://JP-US?limit=1');
        assert.equal(links.length, 2);
        assert.ok(links.some(l => l.includes('@1.1.1.1:443')), 'JP 应选存活节点');
        assert.ok(!links.some(l => l.includes('1.1.1.2')), 'JP 死节点应被剔除');
        assert.ok(links.some(l => l.includes('@2.2.2.2:2053')), 'US 应选最快节点');
        const healthRaw = callSubWithAdd.lastStore['IPF_health_v1'];
        assert.ok(healthRaw, '健康档案应写入 KV');
        const health = JSON.parse(healthRaw);
        assert.ok(health.ips['1.1.1.2:8443'][1] >= 1, '死节点失败计数应落盘');
        assert.ok(health.ips['2.2.2.2:2053'][0] >= 1, '存活节点成功计数应落盘');
    } finally {
        delete globalThis.__IPF_TEST_PROBE;
    }
});

test('代理检测 (CHK): 未登录拦截, 登录后页面/接口可用', async () => {
    const ua = 'Mozilla/5.0 (Test) AppleWebKit/537.36';
    const secret = '勿动此默认密钥，有需求请自行通过添加变量KEY进行修改';
    const envC = { ADMIN: 'test-admin-pass', UUID: '11111111-2222-4333-8444-555555555555' };
    const cookie = 'auth=' + md5md5(ua + secret + 'test-admin-pass');
    function reqC(path, { auth = false, method = 'GET', body } = {}) {
        const headers = { 'User-Agent': ua };
        if (auth) headers.Cookie = cookie;
        if (body) headers['Content-Type'] = 'application/json';
        const r = new Request('https://x.test' + path, { method, headers, body });
        Object.defineProperty(r, 'cf', { value: { colo: 'NRT', country: 'JP', asn: 64500, asOrganization: 'Test Org', city: 'Tokyo', region: 'Tokyo', timezone: 'Asia/Tokyo', longitude: '139.7', latitude: '35.7' } });
        return r;
    }
    const ctx = { waitUntil() {} };

    const pageAnon = await worker.fetch(reqC('/socks5-ui'), envC, ctx);
    assert.equal(pageAnon.status, 302, '未登录打开检测页应跳转登录');
    assert.ok((pageAnon.headers.get('location') || '').endsWith('/login'));

    const apiAnon = await worker.fetch(reqC('/socks5/check?proxy=socks5://1.2.3.4:1080'), envC, ctx);
    assert.equal(apiAnon.status, 401, '未登录调用检测接口应 401');

    const page = await worker.fetch(reqC('/socks5-ui', { auth: true }), envC, ctx);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.ok(html.includes('代理检测功能由 CF-Workers-CheckSocks5 提供'), '页脚应为整合版中性页脚');
    assert.ok(html.includes("'/socks5/check?proxy='"), '前端检测接口应已改挂 /socks5 前缀');
    assert.ok(!html.includes('tongji'), '不得包含上游第三方访问统计');
    assert.ok(!html.includes('ipdata.co'), '国旗图不得再外呼第三方服务');
    assert.ok(html.includes('data:image/svg+xml'), '国旗应改为内联 emoji SVG');
    assert.ok(!html.includes('fonts.googleapis.com'), '检测页不得再依赖 Google Fonts');

    const ipRes = await worker.fetch(reqC('/socks5/ip.json', { auth: true }), envC, ctx);
    assert.equal(ipRes.status, 200);
    const ipJson = JSON.parse(await ipRes.text());
    assert.ok('colo' in ipJson, 'ip.json 应返回机房信息');

    const batch = await worker.fetch(reqC('/socks5/resolve-batch', { auth: true, method: 'POST', body: JSON.stringify({ targets: ['socks5://1.2.3.4:1080'] }) }), envC, ctx);
    assert.equal(batch.status, 200);
    const batchJson = JSON.parse(await batch.text());
    assert.equal(batchJson.results.length, 1);
    assert.ok(batchJson.results[0].targets.includes('1.2.3.4:1080'), 'IP 字面量应直接展平为 ip:port');
});

const CHN_VLESS = (host, name) => `vless://11111111-2222-4333-8444-555555555555@${host}:443?encryption=none&security=tls&sni=${host}&type=ws&host=${host}&path=%2F#${encodeURIComponent(name)}`;

test('订阅转换 (CHN): 页面/直出/链式/短链/规则懒镜像', async () => {
    const kvStore = {};
    const env = {
        UUID: '11111111-2222-4333-8444-555555555555',
        KV: {
            async get(k, opts) {
                const v = kvStore[k];
                if (v === undefined) return null;
                if (opts && opts.type === 'arrayBuffer') return v instanceof ArrayBuffer ? v : new TextEncoder().encode(String(v)).buffer;
                return typeof v === 'string' ? v : null;
            },
            async put(k, v) { kvStore[k] = v; },
        },
    };
    const ctx = { waitUntil() {} };
    const reqCHN = (path, init) => {
        const r = new Request('https://x.test' + path, init);
        Object.defineProperty(r, 'cf', { value: { colo: 'NRT', country: 'JP' } });
        return r;
    };
    const prevFetch = globalThis.fetch;
    const exitText = [CHN_VLESS('exit1.example.com', '🇯🇵 日本-出口'), CHN_VLESS('exit2.example.com', '🇺🇸 美国-出口')].join('\n');
    const entryText = [CHN_VLESS('entry1.example.com', '🇭🇰 香港-入口')].join('\n');
    globalThis.fetch = async (input) => {
        const u = typeof input === 'string' ? input : input.url;
        if (u.startsWith('https://subs.test/exit')) return new Response(Buffer.from(exitText, 'utf8').toString('base64'), { status: 200 });
        if (u.startsWith('https://subs.test/entry')) return new Response(Buffer.from(entryText, 'utf8').toString('base64'), { status: 200 });
        if (u.includes('raw.githubusercontent.com')) return new Response(new Uint8Array(256).fill(7), { status: 200 });
        return new Response('not found', { status: 404 });
    };
    try {
        const page = await worker.fetch(reqCHN('/convert'), env, ctx);
        assert.equal(page.status, 200);
        const pageText = await page.text();
        assert.ok(pageText.includes('订阅转换') && pageText.includes('/shorten'), '转换页应完整下发');

        const conv = await worker.fetch(reqCHN('/conv?target=clash&url=' + encodeURIComponent('https://subs.test/exit')), env, ctx);
        assert.equal(conv.status, 200);
        const convText = await conv.text();
        assert.ok(convText.includes('proxies:') && convText.includes('日本-出口') && convText.includes('美国-出口'), '普通转换应包含全部节点');
        assert.ok(convText.includes('https://x.test/rules/clash/'), '规则 URL 应指向本部署 /rules/');
        assert.ok(!convText.includes('__PUBLIC_ORIGIN__'), '骨架占位符必须全部替换');

        const chain = await worker.fetch(reqCHN('/chain?target=clash&entry=' + encodeURIComponent('https://subs.test/entry') + '&exit=' + encodeURIComponent('https://subs.test/exit')), env, ctx);
        assert.equal(chain.status, 200);
        const chainText = await chain.text();
        assert.ok(chainText.includes('dialer-proxy'), '链式 Clash 应有 dialer-proxy');
        assert.ok(chainText.includes('链式入口') && chainText.includes('链式落地'), '链式应有链式入口/链式落地组');
        assert.ok(chainText.includes('⛓/'), '出口节点应带 ⛓/ 标记保留原名');

        const shorten = await worker.fetch(reqCHN('/shorten', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ target: 'singbox', entry: 'https://subs.test/entry', exit: 'https://subs.test/exit' }) }), env, ctx);
        assert.equal(shorten.status, 200);
        const shortUrl = await shorten.text();
        const code = shortUrl.split('/').pop();
        assert.ok(shortUrl.includes('/c/' + code), '短链应为 /c/<code> 自适应形式: ' + shortUrl);

        const viaShort = await worker.fetch(reqCHN('/s/' + code), env, ctx);
        assert.equal(viaShort.status, 200);
        const sb = JSON.parse(await viaShort.text());
        assert.ok(sb.outbounds.some((o) => o.detour === '链式入口'), 'sing-box 链式应有 detour 指向入口优选');

        const viaShortClash = await worker.fetch(reqCHN('/m/' + code), env, ctx);
        assert.equal(viaShortClash.status, 200);
        assert.ok((await viaShortClash.text()).includes('dialer-proxy'), '同码换 /m/ 应出 Clash 版');

        const viaAdaptiveSb = await worker.fetch(reqCHN('/c/' + code, { headers: { 'User-Agent': 'sing-box/1.11' } }), env, ctx);
        assert.equal(viaAdaptiveSb.status, 200);
        assert.ok(JSON.parse(await viaAdaptiveSb.text()).outbounds.some((o) => o.detour === '链式入口'), '/c/ 带 sing-box UA 应自适应出 sing-box 链式');

        const viaAdaptiveFallback = await worker.fetch(reqCHN('/c/' + code, { headers: { 'User-Agent': 'SomeUnknownClient/1.0' } }), env, ctx);
        assert.equal(viaAdaptiveFallback.status, 200);
        assert.ok(JSON.parse(await viaAdaptiveFallback.text()).outbounds, '/c/ 认不出 UA 应回退记录的生成格式 (singbox)');

        const viaLoon = await worker.fetch(reqCHN('/l/' + code), env, ctx);
        assert.equal(viaLoon.status, 200, '同码换 /l/ 应出 Loon 版');

        const viaSurge = await worker.fetch(reqCHN('/g/' + code), env, ctx);
        assert.equal(viaSurge.status, 502, '/g/ 遇 Surge 无法原生承载的 VLESS 链应如实报错, 不冒充其它格式');

        const linkInfo = await worker.fetch(reqCHN('/api/link/' + code), env, ctx);
        assert.equal(linkInfo.status, 200);
        const rec = JSON.parse(await linkInfo.text());
        assert.equal(rec.kind, 'chain');
        assert.equal(rec.entry, 'https://subs.test/entry');

        const shorten2 = await worker.fetch(reqCHN('/shorten', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ target: 'clash', entry: 'https://subs.test/entry', exit: 'https://subs.test/exit' }) }), env, ctx);
        assert.equal(await shorten2.text(), shortUrl, '同内容换 target 应复用同一短码且同为 /c/ 自适应链接');

        const rule = await worker.fetch(reqCHN('/rules/clash/private.mrs'), env, ctx);
        assert.equal(rule.status, 200, '规则首次访问应懒镜像成功');
        assert.equal(rule.headers.get('content-type'), 'application/octet-stream');
        assert.ok(kvStore['chn_rule:clash/private.mrs'] instanceof ArrayBuffer, '规则应已写入 KV 镜像');
        const rule404 = await worker.fetch(reqCHN('/rules/clash/not-a-rule.mrs'), env, ctx);
        assert.equal(rule404.status, 404, '白名单外规则应 404');
    } finally {
        globalThis.fetch = prevFetch;
    }
});

test('订阅转换 (CHN): edgetunnel /sub 经内置转换器出 Clash (无外部 SUBAPI)', async () => {
    const testUuid = '11111111-2222-4333-8444-555555555555';
    const configFixture = {
        协议类型: 'trojan', 传输协议: 'ws',
        优选订阅生成: { local: true, 本地IP库: { 随机IP: false, 随机数量: 16, 指定端口: -1 }, SUB: null, SUBNAME: 'edgetunnel', SUBUpdateTime: 3 },
        订阅转换配置: { SUBAPI: '', SUBCONFIG: '', SUBEMOJI: false, SUBLIST: false, UDP: false, XUDP: false, TLS13: false, APPEND_TYPE: false, SORT: false, EXPAND: true },
        CF: { Usage: { success: false, pages: 0, workers: 0, total: 0, max: 100000 } },
        反代: { PROXYIP: 'auto', SOCKS5: { 启用: null, 全局: false, 账号: '', 白名单: [] } },
        TG: { 启用: false, BotToken: null, ChatID: null },
    };
    const kvStore = { 'config.json': JSON.stringify(configFixture), 'ADD.txt': 'ipf://JP-US?limit=1' };
    const env = {
        ADMIN: 'test-admin-pass', UUID: testUuid,
        KV: { async get(k) { return kvStore[k] ?? null; }, async put(k, v) { kvStore[k] = v; } },
    };
    const token = md5md5('x.test' + testUuid);
    const req = new Request(`https://x.test/sub?token=${token}`, { headers: { 'User-Agent': 'clash-verge/2.2.3' } });
    Object.defineProperty(req, 'cf', { value: { colo: 'NRT', country: 'JP' } });
    const res = await worker.fetch(req, env, { waitUntil() {} });
    assert.equal(res.status, 200);
    const body = await res.text();
    assert.ok(body.includes('proxies:'), '应返回 Clash YAML 而非转换后端异常');
    assert.ok(body.includes('1.1.1.'), '应包含筛选池展开的 JP 节点');
    assert.ok(body.includes('2.2.2.'), '应包含筛选池展开的 US 节点');
    assert.ok(!body.includes('订阅转换后端异常'), '不得出现外部后端异常');
});

test('上游 UI 管理台 (3.1): 页面自带零代理, 登录流与鉴权完整, 能力已融为页面自身形态', async () => {
    const src = readFileSync(new URL('../_worker.js', import.meta.url), 'utf8');
    assert.ok(!src.includes('fetch(Pages静态页面'), '不得再从 edt-pages 抓取任何页面');
    assert.ok(!src.includes('__IPF_ADMIN_B64__') && !src.includes('IPF_注入管理页'), '旧注入机制应已移除');
    assert.ok(src.includes('preferredSubscriptionModule'), '应内嵌上游 UI 管理页');
    assert.ok(src.includes('id="regionSection"') && src.includes('value="region"') && src.includes('__ipfRegionDone'), '地区筛选应是优选模块自己的模式且呈现不拦用户切换');
    assert.ok(src.includes('testBuiltinSubAPI') && src.includes('validURL === undefined'), '内置转换(默认)应可实测验证, 且验证后可确认切回默认');
    assert.ok(src.includes('header-tools') && src.includes('href="/convert"') && src.includes('href="/ips-ui"') && src.includes('href="/socks5-ui"'), '页眉应有整合工具入口(转换/地区优选/SOCKS5 检测)');
    assert.ok(src.includes('IPF_脱敏日志URL(request.url)') && src.includes('log.URL === 日志内容.URL'), '日志写入前应脱敏 URL 中的 token/源订阅参数');
    assert.ok(src.includes('log.TYPE === 请求类型 && log.IP === 访问IP') && !src.includes('请求类型 !== "Get_SUB"'), 'Get_SUB 日志应与其它类型同样做 30 分钟去重, 减少 KV 写入');
    const fsMod = await import('node:fs');
    const cl = fsMod.readFileSync(new URL('../CHANGELOG', import.meta.url), 'utf8');
    const topV = cl.match(/## \[integration (\d+\.\d+\.\d+)\]/)[1];
    assert.ok(src.includes('整合版 ' + topV) && src.includes('edgetunnel-ipfilter integration ' + topV), '版本徽章与更新检查应使用本项目整合版号 (与 CHANGELOG 顶部一致), 不跟随上游版本号');
    assert.ok(src.includes('id="regionAddChips"') && src.includes('get_regions'), '地区筛选应有全量国家/地区下拉');
    assert.ok(src.includes('...currentConfig.订阅转换配置'), '转换模块保存应保留其不认识的配置键');
    assert.ok(!src.includes('id="chainEntry"'), '链式入口字段已按用户要求取消, 不应再出现');
    assert.ok(!src.includes('ipfChainModule') && !src.includes('ipfToolsModule') && !src.includes('ipfRegionBlock') && !src.includes('本项目功能'), '不得再有运行时注入的独立模块与外来标签');
    assert.ok(src.includes('登录设置页面'), '应内嵌上游 UI 登录页');

    const ua = 'ipf-test-ua';
    const secret = '勿动此默认密钥，有需求请自行通过添加变量KEY进行修改';
    const cookie = md5md5(ua + secret + 'test-admin-pass');
    const kvStore = {};
    const envA = {
        ADMIN: 'test-admin-pass', UUID: '11111111-2222-4333-8444-555555555555',
        KV: { async get(k) { return kvStore[k] ?? null; }, async put(k, v) { kvStore[k] = v; } },
    };
    async function callA(url, opts = {}) {
        const headers = { 'User-Agent': ua };
        if (opts.cookie) headers.Cookie = 'auth=' + cookie;
        const req = new Request(url, { headers, method: opts.method || 'GET', body: opts.body });
        Object.defineProperty(req, 'cf', { value: { colo: 'NRT', country: 'JP' } });
        return worker.fetch(req, envA, { waitUntil() {} });
    }
    // 未登录: /admin -> 302 /login
    let res = await callA('https://x.test/admin');
    assert.equal(res.status, 302, '/admin 未登录应跳转');
    assert.equal(res.headers.get('location'), 'https://x.test/login');
    // 未登录: /login -> 自研登录页
    res = await callA('https://x.test/login');
    assert.equal(res.status, 200);
    let body = await res.text();
    assert.ok(body.includes('登录设置页面') && body.includes('edgetunnel-ipfilter'), '登录页应为本项目登录页');
    assert.ok(body.includes('github.com/dukangalex/edgetunnel-ipfilter'), '登录页应带本项目联系方式');
    // 已登录: /login -> 302 /admin; /admin -> 自研管理台
    res = await callA('https://x.test/login', { cookie: true });
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), 'https://x.test/admin');
    res = await callA('https://x.test/admin', { cookie: true });
    assert.equal(res.status, 200);
    body = await res.text();
    assert.ok(body.includes('preferredSubscriptionModule'), '/admin 应返回上游 UI 管理页');
    assert.ok(body.includes('优选订阅生成') && body.includes('regionSection') && !body.includes('chainEntry') && !body.includes('ipfChainModule'), '管理台应含上游模块与已融合的地区模式, 且无链式入口字段');
    assert.equal(res.headers.get('cache-control'), 'no-store');
    // POST /login 正确密码 -> success + auth cookie (与校验同式)
    res = await callA('https://x.test/login', { method: 'POST', body: new URLSearchParams({ password: 'test-admin-pass' }) });
    const j = await res.json();
    assert.equal(j.success, true, '正确密码应登录成功');
    assert.ok((res.headers.get('set-cookie') || '').includes('auth=' + cookie), '登录应下发 auth cookie');
    // POST /login 错误密码 -> 回到自研登录页, 不下发成功标记
    res = await callA('https://x.test/login', { method: 'POST', body: new URLSearchParams({ password: 'wrong-pass' }) });
    body = await res.text();
    assert.ok(!body.includes('"success":true') && body.includes('登录设置页面'), '错误密码应回到登录页');
    // /logout -> 302 且清除 cookie
    res = await callA('https://x.test/logout', { cookie: true });
    assert.equal(res.status, 302);
    assert.ok((res.headers.get('set-cookie') || '').includes('Max-Age=0'), '退出应清除 cookie');
});

test('整合版默认: SUBAPI 留空走内置转换 (源码默认 + 新装配置)', async () => {
    const src = readFileSync(new URL('../_worker.js', import.meta.url), 'utf8');
    assert.ok(src.includes("SUBAPI: '',"), '默认配置 SUBAPI 应为空 (内置转换)');
    assert.ok(!src.includes('SUBAPI: `https://SUBAPI.'), '不得再把上游公共后端写成默认');
    const ua = 'ipf-test-ua';
    const secret = '勿动此默认密钥，有需求请自行通过添加变量KEY进行修改';
    const cookie = md5md5(ua + secret + 'test-admin-pass');
    const kvStore = {};
    const envD = {
        ADMIN: 'test-admin-pass', UUID: '11111111-2222-4333-8444-555555555555',
        KV: { async get(k) { return kvStore[k] ?? null; }, async put(k, v) { kvStore[k] = v; } },
    };
    const req = new Request('https://x.test/admin/config.json', { headers: { 'User-Agent': ua, Cookie: 'auth=' + cookie } });
    Object.defineProperty(req, 'cf', { value: { colo: 'NRT', country: 'JP' } });
    const res = await worker.fetch(req, envD, { waitUntil() {} });
    assert.equal(res.status, 200);
    const cfg = JSON.parse(await res.text());
    assert.equal(cfg.订阅转换配置.SUBAPI, '', '新装默认 SUBAPI 应为空');
    assert.ok(src.includes("地区筛选: { 地区: 'JP-HK-SG-US', 数量: 10 }"), '种子配置应带地区筛选默认值 (运行时断言见 fresh-defaults.test.mjs)');
});

function surgeEnv(extra) {
    const testUuid = '11111111-2222-4333-8444-555555555555';
    const configFixture = {
        协议类型: 'trojan', 传输协议: 'ws',
        优选订阅生成: { local: true, 本地IP库: { 随机IP: false, 随机数量: 16, 指定端口: -1 }, SUB: null, SUBNAME: 'edgetunnel', SUBUpdateTime: 3 },
        订阅转换配置: { SUBAPI: '', SUBCONFIG: '', SUBEMOJI: false, SUBLIST: false, UDP: false, XUDP: false, TLS13: false, APPEND_TYPE: false, SORT: false, EXPAND: true },
        CF: { Usage: { success: false, pages: 0, workers: 0, total: 0, max: 100000 } },
        反代: { PROXYIP: 'auto', SOCKS5: { 启用: null, 全局: false, 账号: '', 白名单: [] } },
        TG: { 启用: false, BotToken: null, ChatID: null },
    };
    const kvStore = { 'config.json': JSON.stringify(configFixture), 'ADD.txt': 'ipf://JP-US?limit=1' };
    return {
        testUuid,
        configFixture,
        env: Object.assign({
            ADMIN: 'test-admin-pass', UUID: testUuid,
            KV: { async get(k) { return kvStore[k] ?? null; }, async put(k, v) { kvStore[k] = v; } },
        }, extra || {}),
    };
}

test('订阅转换 (CHN): 内置模式下 Surge 由内置转换原生生成 (零外部依赖)', async () => {
    // 即使还设着 EXTERNAL_SUBCONVERTER_URL 变量, 也不许再被调用
    const { testUuid, env } = surgeEnv({ EXTERNAL_SUBCONVERTER_URL: 'https://conv.example.invalid' });
    // 配置在 isolate 内有 30 秒缓存且先于本例的测试已缓存了 vless 配置;
    // 用带查询串的新模块实例 (独立 isolate 状态) 保证本例的 trojan 配置生效。
    const freshWorker = (await import(new URL('../_worker.js?surge-native', import.meta.url))).default;
    let sawExternal = '';
    const prevFetch = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
        const u = typeof input === 'string' ? input : input.url;
        if (u.startsWith('https://conv.example.invalid/')) { sawExternal = u; return new Response('EXTERNAL-USED', { status: 200 }); }
        return prevFetch(input, init);
    };
    try {
        const token = md5md5('x.test' + testUuid);
        const req = new Request(`https://x.test/sub?token=${token}`, { headers: { 'User-Agent': 'Surge/5.5.0' } });
        Object.defineProperty(req, 'cf', { value: { colo: 'NRT', country: 'JP' } });
        const res = await freshWorker.fetch(req, env, { waitUntil() {} });
        assert.equal(res.status, 200);
        const body = await res.text();
        assert.equal(sawExternal, '', '不许再调用任何外部转换后端');
        assert.ok(!body.includes('EXTERNAL-USED'), '输出不许来自外部后端');
        assert.ok(body.includes('[Proxy]'), 'Surge 应有 [Proxy] 段: ' + body.slice(0, 200));
        assert.equal((body.match(/= trojan,/g) || []).length, 2, '两个 trojan 节点应全部原生渲染');
        assert.ok(body.includes('[Proxy Group]'), 'Surge 应有 [Proxy Group] 段');
        assert.ok(body.includes('[Rule]'), 'Surge 应有 [Rule] 段');
    } finally {
        globalThis.fetch = prevFetch;
    }
});

test('订阅转换 (CHN): V2Ray / Loon / Quantumult X 直出与链式原生生成', async () => {
    const kvStore = {};
    const env = {
        UUID: '11111111-2222-4333-8444-555555555555',
        KV: {
            async get(k, opts) {
                const v = kvStore[k];
                if (v === undefined) return null;
                if (opts && opts.type === 'arrayBuffer') return v instanceof ArrayBuffer ? v : new TextEncoder().encode(String(v)).buffer;
                return typeof v === 'string' ? v : null;
            },
            async put(k, v) { kvStore[k] = v; },
        },
    };
    const ctx = { waitUntil() {} };
    const reqCHN = (path, init) => {
        const r = new Request('https://x.test' + path, init);
        Object.defineProperty(r, 'cf', { value: { colo: 'NRT', country: 'JP' } });
        return r;
    };
    const prevFetch = globalThis.fetch;
    const exitText = [CHN_VLESS('exit1.example.com', '🇯🇵 日本-出口'), CHN_VLESS('exit2.example.com', '🇺🇸 美国-出口')].join('\n');
    const entryText = [CHN_VLESS('entry1.example.com', '🇭🇰 香港-入口')].join('\n');
    globalThis.fetch = async (input) => {
        const u = typeof input === 'string' ? input : input.url;
        if (u.startsWith('https://subs.test/exit')) return new Response(Buffer.from(exitText, 'utf8').toString('base64'), { status: 200 });
        if (u.startsWith('https://subs.test/entry')) return new Response(Buffer.from(entryText, 'utf8').toString('base64'), { status: 200 });
        if (u.includes('raw.githubusercontent.com')) return new Response(new Uint8Array(256).fill(7), { status: 200 });
        return new Response('not found', { status: 404 });
    };
    try {
        const v2 = await worker.fetch(reqCHN('/conv?target=v2ray&url=' + encodeURIComponent('https://subs.test/exit')), env, ctx);
        assert.equal(v2.status, 200);
        const v2decoded = Buffer.from((await v2.text()).replace(/\s/g, ''), 'base64').toString('utf8');
        assert.equal((v2decoded.match(/vless:\/\//g) || []).length, 2, 'V2Ray 应是可解码的链接集合, 含 2 个 vless 链接');

        const qx = await worker.fetch(reqCHN('/conv?target=quanx&url=' + encodeURIComponent('https://subs.test/exit')), env, ctx);
        assert.equal(qx.status, 200);
        const qxText = await qx.text();
        assert.ok(qxText.includes('[server_local]'), 'Quantumult X 应使用真实段名 [server_local]');
        assert.ok(!qxText.includes('[proxy_local]'), 'Quantumult X 没有 [proxy_local] 段, 不许出现');
        assert.equal((qxText.match(/vless=/g) || []).length, 2, 'QuanX 两个 vless 节点应全部渲染');

        const loonChain = await worker.fetch(reqCHN('/chain?target=loon&entry=' + encodeURIComponent('https://subs.test/entry') + '&exit=' + encodeURIComponent('https://subs.test/exit')), env, ctx);
        assert.equal(loonChain.status, 200);
        const loonText = await loonChain.text();
        assert.ok(loonText.includes('[Proxy Chain]'), 'Loon 链式应使用 [Proxy Chain] 段');
        assert.ok(loonText.includes('⛓ 链式代理'), 'Loon 链式应有 ⛓ 链式代理 定义');

        const shorten = await worker.fetch(reqCHN('/shorten', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ target: 'quanx', url: 'https://subs.test/exit' }) }), env, ctx);
        assert.equal(shorten.status, 200);
        const shortUrl = await shorten.text();
        const code = shortUrl.split('/').pop();
        assert.ok(shortUrl.includes('/c/' + code), 'quanx 短链应为 /c/<code> 形式: ' + shortUrl);
        const viaShort = await worker.fetch(reqCHN('/c/' + code), env, ctx);
        assert.equal(viaShort.status, 200);
        assert.ok((await viaShort.text()).includes('[server_local]'), '短链出件应为 QuanX 原生输出');

        const surgeVless = await worker.fetch(reqCHN('/conv?target=surge&url=' + encodeURIComponent('https://subs.test/exit')), env, ctx);
        assert.equal(surgeVless.status, 502, 'Surge 不支持 VLESS, 应明确失败而不是输出空壳');
        assert.ok((await surgeVless.text()).includes('没有 Surge 可用的节点'), '失败信息应说明原因');
    } finally {
        globalThis.fetch = prevFetch;
    }
});

test('一体化: /socks5/self-nodes 返回当前订阅节点与活池状态, 未登录 401', async () => {
    const ua = 'ipf-test-ua';
    const secret = '勿动此默认密钥，有需求请自行通过添加变量KEY进行修改';
    const cookie = 'auth=' + md5md5(ua + secret + 'test-admin-pass');
    const kvStore = { 'ADD.txt': 'ipf://JP-US?limit=1' };
    const env = {
        ADMIN: 'test-admin-pass', UUID: '11111111-2222-4333-8444-555555555555',
        KV: { async get(k) { return kvStore[k] ?? null; }, async put(k, v) { kvStore[k] = v; } },
    };
    const ctx = { waitUntil() {} };
    function reqS(path, auth) {
        const headers = { 'User-Agent': ua };
        if (auth) headers.Cookie = cookie;
        const r = new Request('https://x.test' + path, { headers });
        Object.defineProperty(r, 'cf', { value: { colo: 'NRT', country: 'JP' } });
        return r;
    }
    globalThis.__IPF_TEST_PROBE = async () => ({ alive: true, ms: 42 });
    try {
        const anon = await worker.fetch(reqS('/socks5/self-nodes', false), env, ctx);
        assert.equal(anon.status, 401, '未登录应 401');
        const res = await worker.fetch(reqS('/socks5/self-nodes', true), env, ctx);
        assert.equal(res.status, 200);
        const data = JSON.parse(await res.text());
        assert.equal(data.total, 2, 'JP/US 各 limit=1');
        assert.equal(data.alive, 2, '探测全活');
        assert.ok(data.nodes.every(n => n.address && n.ms === 42), '节点应带地址与探测延迟');
        const page = await worker.fetch(reqS('/socks5-ui', true), env, ctx);
        const html = await page.text();
        assert.ok(html.includes('ipf-self-panel'), '检测页应注入一体化面板脚本');
    } finally {
        delete globalThis.__IPF_TEST_PROBE;
    }
});

test('一体化: /socks5/check-config 检测已配置 SOCKS5 且凭据不外泄', async () => {
    const ua = 'ipf-test-ua';
    const secret = '勿动此默认密钥，有需求请自行通过添加变量KEY进行修改';
    const cookie = 'auth=' + md5md5(ua + secret + 'test-admin-pass');
    const kvStore = {};
    const env = {
        ADMIN: 'test-admin-pass', UUID: '11111111-2222-4333-8444-555555555555',
        KV: { async get(k) { return kvStore[k] ?? null; }, async put(k, v) { kvStore[k] = v; } },
    };
    const ctx = { waitUntil() {} };
    // 读-改-写: 先取完整配置 (空 KV 会播种默认配置), 只改 SOCKS5 账号再存回,
    // 避免手写配置缺字段被保存校验拒绝 (配置不完整)。
    const getReq = new Request('https://x.test/admin/config.json', { headers: { 'User-Agent': ua, Cookie: cookie } });
    Object.defineProperty(getReq, 'cf', { value: { colo: 'NRT', country: 'JP' } });
    const getRes = await worker.fetch(getReq, env, ctx);
    assert.equal(getRes.status, 200, '读取配置应成功');
    const cfg = JSON.parse(await getRes.text());
    cfg.反代 = cfg.反代 || {};
    cfg.反代.SOCKS5 = Object.assign({}, cfg.反代.SOCKS5, { 启用: 'socks5', 账号: 'user:pass@127.0.0.1:9' });
    const saveReq = new Request('https://x.test/admin/config.json', {
        method: 'POST',
        headers: { 'User-Agent': ua, Cookie: cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify(cfg),
    });
    Object.defineProperty(saveReq, 'cf', { value: { colo: 'NRT', country: 'JP' } });
    const saveRes = await worker.fetch(saveReq, env, ctx);
    assert.equal(saveRes.status, 200, '配置保存应成功: ' + (await saveRes.text()).slice(0, 100));
    const req = new Request('https://x.test/socks5/check-config', { headers: { 'User-Agent': ua, Cookie: cookie } });
    Object.defineProperty(req, 'cf', { value: { colo: 'NRT', country: 'JP' } });
    const res = await worker.fetch(req, env, ctx);
    assert.equal(res.status, 200);
    const text = await res.text();
    const data = JSON.parse(text);
    assert.equal(data.configured, true, '应识别到已配置的 SOCKS5');
    assert.equal(data.checks.length, 1);
    assert.equal(data.checks[0].target, '127.0.0.1:9', '目标只应出现主机:端口');
    assert.equal(typeof data.checks[0].success, 'boolean');
    assert.ok(!text.includes('user:pass') && !text.includes('pass@'), '响应不得包含代理凭据');
});

test('一体化: 转换按国家筛选 (名称判定 + IP 数据集反查 + 未知保留)', async () => {
    const kvStore = {};
    const env = {
        UUID: '11111111-2222-4333-8444-555555555555',
        KV: { async get(k) { return kvStore[k] ?? null; }, async put(k, v) { kvStore[k] = v; } },
    };
    const items = [
        CHN_VLESS('1.1.1.2', '🇺🇸 美国节点'),
        CHN_VLESS('2.2.2.1', '🇯🇵 日本节点'),
        CHN_VLESS('2.2.2.2', 'node-01'),
        CHN_VLESS('203.0.113.7', 'plain-node'),
    ].join('|');
    const qs = new URLSearchParams({ target: 'clash', regions: 'JP', url: items });
    const req = new Request('https://x.test/conv?' + qs.toString());
    Object.defineProperty(req, 'cf', { value: { colo: 'NRT', country: 'JP' } });
    const res = await worker.fetch(req, env, { waitUntil() {} });
    assert.equal(res.status, 200);
    const body = await res.text();
    assert.ok(body.includes('2.2.2.1'), 'JP 名称节点应保留');
    assert.ok(body.includes('203.0.113.7'), '地区未知节点应保留');
    assert.ok(!body.includes('1.1.1.2'), 'US 名称节点应被筛掉');
    assert.ok(!body.includes('2.2.2.2'), 'IP 反查为 US 的节点应被筛掉');

    const pageReq = new Request('https://x.test/convert');
    Object.defineProperty(pageReq, 'cf', { value: { colo: 'NRT', country: 'JP' } });
    const page = await worker.fetch(pageReq, env, { waitUntil() {} });
    const html = await page.text();
    assert.ok(!html.includes('ipf-conv-bar'), '转换页不应再有外挂筛选条');
    assert.ok(!html.includes('rgChips'), '转换页跟随独立版: 普通表单不再带地区点选 (筛选走链接参数与短链记录)');
    assert.ok(html.includes('ipf-contact-footer'), '转换页应带页脚联系方式');
    assert.ok(html.includes('github.com/dukangalex/edgetunnel-ipfilter'), '页脚应含项目仓库链接');
    assert.ok(html.includes('t.me/AngelaNexus'), '页脚应含交流频道链接');
});

test('一体化: 短链携带地区筛选 (创建存记录, 取用时过滤)', async () => {
    const kvStore = {};
    const env = {
        UUID: '11111111-2222-4333-8444-555555555555',
        KV: { async get(k) { return kvStore[k] ?? null; }, async put(k, v) { kvStore[k] = v; } },
    };
    const items = [
        CHN_VLESS('1.1.1.2', '🇺🇸 美国节点'),
        CHN_VLESS('2.2.2.1', '🇯🇵 日本节点'),
    ].join('|');
    const mk = new Request('https://x.test/shorten', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ target: 'clash', url: items, regions: 'JP' }) });
    Object.defineProperty(mk, 'cf', { value: { colo: 'NRT', country: 'JP' } });
    const mkRes = await worker.fetch(mk, env, { waitUntil() {} });
    assert.equal(mkRes.status, 200);
    const link = (await mkRes.text()).trim();
    const code = link.split('/').pop();
    const get = new Request('https://x.test/m/' + code);
    Object.defineProperty(get, 'cf', { value: { colo: 'NRT', country: 'JP' } });
    const res = await worker.fetch(get, env, { waitUntil() {} });
    assert.equal(res.status, 200);
    const body = await res.text();
    assert.ok(body.includes('2.2.2.1'), '短链取用应保留 JP 节点');
    assert.ok(!body.includes('1.1.1.2'), '短链取用应筛掉 US 节点');
});

test('本项目指向: /api/ipinfo 由本部署回答 (登录把关, 字段与页面预期一致)', async () => {
    const ua = 'ipf-test-ua';
    const secret = '勿动此默认密钥，有需求请自行通过添加变量KEY进行修改';
    const cookie = 'auth=' + md5md5(ua + secret + 'test-admin-pass');
    const env = { ADMIN: 'test-admin-pass', UUID: '11111111-2222-4333-8444-555555555555', KV: { async get() { return null; }, async put() {} } };
    const ctx = { waitUntil() {} };
    function reqI(auth) {
        const headers = { 'User-Agent': ua, 'CF-Connecting-IP': '203.0.113.9' };
        if (auth) headers.Cookie = cookie;
        const r = new Request('https://x.test/api/ipinfo', { headers });
        Object.defineProperty(r, 'cf', { value: { colo: 'NRT', country: 'JP', asn: 64500, asOrganization: 'Test Org' } });
        return r;
    }
    const anon = await worker.fetch(reqI(false), env, ctx);
    assert.equal(anon.status, 401, '未登录应 401');
    const res = await worker.fetch(reqI(true), env, ctx);
    assert.equal(res.status, 200);
    const data = JSON.parse(await res.text());
    assert.equal(data.ip, '203.0.113.9');
    assert.equal(data.country_code, 'JP');
    assert.equal(data.asn, 'AS64500');
    assert.equal(data.as_name, 'Test Org');
});

test('订阅转换 (CHN): 远控工具组 DIRECT + 订阅名双头', async () => {
    const kvStore = {};
    const env = {
        UUID: '11111111-2222-4333-8444-555555555555',
        KV: {
            async get(k, opts) {
                const v = kvStore[k];
                if (v === undefined) return null;
                if (opts && opts.type === 'arrayBuffer') return v instanceof ArrayBuffer ? v : new TextEncoder().encode(String(v)).buffer;
                return typeof v === 'string' ? v : null;
            },
            async put(k, v) { kvStore[k] = v; },
        },
    };
    const ctx = { waitUntil() {} };
    const reqN = (path, init) => {
        const r = new Request('https://x.test' + path, init);
        Object.defineProperty(r, 'cf', { value: { colo: 'NRT', country: 'JP' } });
        return r;
    };
    const prevFetch = globalThis.fetch;
    const exitText = [CHN_VLESS('exit1.example.com', '🇯🇵 日本-出口'), CHN_VLESS('exit2.example.com', '🇺🇸 美国-出口')].join('\n');
    const entryText = [CHN_VLESS('entry1.example.com', '🇭🇰 香港-入口')].join('\n');
    globalThis.fetch = async (input) => {
        const u = typeof input === 'string' ? input : input.url;
        if (u.startsWith('https://subs.test/exit')) return new Response(Buffer.from(exitText, 'utf8').toString('base64'), { status: 200 });
        if (u.startsWith('https://subs.test/entry')) return new Response(Buffer.from(entryText, 'utf8').toString('base64'), { status: 200 });
        if (u.includes('raw.githubusercontent.com')) return new Response(new Uint8Array(256).fill(7), { status: 200 });
        return new Response('not found', { status: 404 });
    };
    const remoteGroupOrder = (text) => {
        const i = text.indexOf('name: 远控工具');
        assert.ok(i >= 0, '应有远控工具组定义');
        const block = text.slice(i, i + 400);
        const a = block.indexOf('默认代理'), b = block.indexOf('DIRECT'), c = block.indexOf('REJECT-DROP');
        assert.ok(a >= 0 && b > a && c > b, '远控工具成员顺序应为 默认代理 → DIRECT → REJECT-DROP');
    };
    try {
        const conv = await worker.fetch(reqN('/conv?target=clash&url=' + encodeURIComponent('https://subs.test/exit')), env, ctx);
        assert.equal(conv.status, 200);
        remoteGroupOrder(await conv.text());

        const chain = await worker.fetch(reqN('/chain?target=clash&entry=' + encodeURIComponent('https://subs.test/entry') + '&exit=' + encodeURIComponent('https://subs.test/exit')), env, ctx);
        assert.equal(chain.status, 200);
        remoteGroupOrder(await chain.text());

        const shorten = await worker.fetch(reqN('/shorten', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ target: 'clash', url: 'https://subs.test/exit', name: 'UR丹佛' }) }), env, ctx);
        assert.equal(shorten.status, 200);
        const link = await shorten.text();
        const code = link.split('/c/')[1];
        assert.ok(code, '应返回 /c/ 短链');

        const info = await worker.fetch(reqN('/api/link/' + code), env, ctx);
        const rec = JSON.parse(await info.text());
        assert.equal(rec.name, 'UR丹佛', '记录应存订阅名');

        const via = await worker.fetch(reqN('/m/' + code, { headers: { 'User-Agent': 'ClashMeta/1.19' } }), env, ctx);
        assert.equal(via.status, 200);
        assert.equal(via.headers.get('content-disposition'), "attachment; filename*=UTF-8''" + encodeURIComponent('UR丹佛'), '应带 Content-Disposition 名');
        assert.equal(via.headers.get('profile-title'), 'base64:' + Buffer.from('UR丹佛', 'utf8').toString('base64'), '应带 profile-title 名');
        await via.text();

        const again = await worker.fetch(reqN('/shorten', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ target: 'clash', url: 'https://subs.test/exit', name: '新名字' }) }), env, ctx);
        assert.equal((await again.text()).split('/c/')[1], code, '同内容应命中同一短链');
        const info2 = await worker.fetch(reqN('/api/link/' + code), env, ctx);
        assert.equal(JSON.parse(await info2.text()).name, '新名字', '重生成带名应同步到旧记录');

        const named = await worker.fetch(reqN('/conv?target=clash&url=' + encodeURIComponent('https://subs.test/exit') + '&name=' + encodeURIComponent('长链名')), env, ctx);
        assert.equal(named.headers.get('profile-title'), 'base64:' + Buffer.from('长链名', 'utf8').toString('base64'), '长链 name 参数应带名');
        await named.text();

        const dirty = await worker.fetch(reqN('/shorten', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ target: 'clash', url: 'https://subs.test/entry', name: 'a"b\nc' }) }), env, ctx);
        const dirtyCode = (await dirty.text()).split('/c/')[1];
        const dirtyInfo = await worker.fetch(reqN('/api/link/' + dirtyCode), env, ctx);
        assert.equal(JSON.parse(await dirtyInfo.text()).name, 'a b c', '名字应清洗引号与控制字符');
    } finally {
        globalThis.fetch = prevFetch;
    }
});

test('订阅转换 (CHN): 流量响应头 + 链式出口组收紧 15/50 (3.1.29)', async () => {
    const kvStore = {};
    const env = {
        UUID: '11111111-2222-4333-8444-555555555555',
        KV: {
            async get(k, opts) {
                const v = kvStore[k];
                if (v === undefined) return null;
                if (opts && opts.type === 'arrayBuffer') return v instanceof ArrayBuffer ? v : new TextEncoder().encode(String(v)).buffer;
                return typeof v === 'string' ? v : null;
            },
            async put(k, v) { kvStore[k] = v; },
        },
    };
    const ctx = { waitUntil() {} };
    const reqT = (path, init) => {
        const r = new Request('https://x.test' + path, init);
        Object.defineProperty(r, 'cf', { value: { colo: 'NRT', country: 'JP' } });
        return r;
    };
    const prevFetch = globalThis.fetch;
    const exitText = [CHN_VLESS('exit1.example.com', '🇯🇵 日本-出口'), CHN_VLESS('exit2.example.com', '🇺🇸 美国-出口')].join('\n');
    const entryText = [CHN_VLESS('entry1.example.com', '🇭🇰 香港-入口')].join('\n');
    globalThis.fetch = async (input) => {
        const u = typeof input === 'string' ? input : input.url;
        if (u.startsWith('https://subs.test/exit')) return new Response(Buffer.from(exitText, 'utf8').toString('base64'), { status: 200 });
        if (u.startsWith('https://subs.test/entry')) return new Response(Buffer.from(entryText, 'utf8').toString('base64'), { status: 200 });
        if (u.includes('raw.githubusercontent.com')) return new Response(new Uint8Array(256).fill(7), { status: 200 });
        return new Response('not found', { status: 404 });
    };
    const groupBlock = (text, name) => {
        const i = text.indexOf('name: ' + name);
        assert.ok(i >= 0, '应有组定义 ' + name);
        return text.slice(i, i + 400);
    };
    try {
        // 流量: 短链存字节数, 取用带 subscription-userinfo 头
        const shorten = await worker.fetch(reqT('/shorten', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ target: 'clash', url: 'https://subs.test/exit', traffic: '100G' }) }), env, ctx);
        assert.equal(shorten.status, 200);
        const code = (await shorten.text()).split('/c/')[1];
        assert.ok(code, '应返回 /c/ 短链');
        const info = await worker.fetch(reqT('/api/link/' + code), env, ctx);
        assert.equal(JSON.parse(await info.text()).traffic, 100000000000, '记录应存流量字节数 (100G 十进制)');
        const via = await worker.fetch(reqT('/m/' + code, { headers: { 'User-Agent': 'ClashMeta/1.19' } }), env, ctx);
        assert.equal(via.status, 200);
        assert.equal(via.headers.get('subscription-userinfo'), 'upload=0; download=0; total=100000000000', '取用应带流量头');
        await via.text();

        // 同内容重生成带新流量: 同一短码, 记录同步新值
        const again = await worker.fetch(reqT('/shorten', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ target: 'clash', url: 'https://subs.test/exit', traffic: '1TB' }) }), env, ctx);
        assert.equal((await again.text()).split('/c/')[1], code, '同内容应命中同一短链');
        const info2 = await worker.fetch(reqT('/api/link/' + code), env, ctx);
        assert.equal(JSON.parse(await info2.text()).traffic, 1000000000000, '重生成带流量应同步到旧记录');

        // 长链 traffic 参数; 不带则无头
        const named = await worker.fetch(reqT('/conv?target=clash&url=' + encodeURIComponent('https://subs.test/exit') + '&traffic=500M'), env, ctx);
        assert.equal(named.headers.get('subscription-userinfo'), 'upload=0; download=0; total=500000000', '长链 traffic 参数应带头');
        await named.text();
        const plain = await worker.fetch(reqT('/conv?target=clash&url=' + encodeURIComponent('https://subs.test/exit')), env, ctx);
        assert.equal(plain.headers.get('subscription-userinfo'), null, '不填流量不应带头');
        await plain.text();

        // 链式自动子组与 AngelaMihomo 对齐: interval 180 / tolerance 200
        const chain = await worker.fetch(reqT('/chain?target=clash&entry=' + encodeURIComponent('https://subs.test/entry') + '&exit=' + encodeURIComponent('https://subs.test/exit')), env, ctx);
        assert.equal(chain.status, 200);
        const chainText = await chain.text();
        const exitBlock = groupBlock(chainText, '链式落地-自动选择');
        assert.ok(exitBlock.includes('interval: 180'), '落地自动子组检测间隔应为 180');
        assert.ok(exitBlock.includes('tolerance: 200'), '落地自动子组容差应为 200');
        const entryBlock = groupBlock(chainText, '链式入口-自动选择');
        assert.ok(entryBlock.includes('interval: 180'), '入口自动子组检测间隔应为 180');
        assert.ok(entryBlock.includes('tolerance: 200'), '入口自动子组容差应为 200');
    } finally {
        globalThis.fetch = prevFetch;
    }
});

test('订阅转换 (CHN): XHTTP 节点捕获/原生/降级/回带 (3.1.30)', async () => {
    const kvStore = {};
    const mkEnv = (extra) => ({
        UUID: '11111111-2222-4333-8444-555555555555',
        KV: {
            async get(k, opts) {
                const v = kvStore[k];
                if (v === undefined) return null;
                if (opts && opts.type === 'arrayBuffer') return v instanceof ArrayBuffer ? v : new TextEncoder().encode(String(v)).buffer;
                return typeof v === 'string' ? v : null;
            },
            async put(k, v) { kvStore[k] = v; },
        },
        ...extra,
    });
    const ctx = { waitUntil() {} };
    const reqT = (path, init) => {
        const r = new Request('https://x.test' + path, init);
        Object.defineProperty(r, 'cf', { value: { colo: 'NRT', country: 'JP' } });
        return r;
    };
    const XHTTP_LINK = 'vless://11111111-2222-4333-8444-555555555555@xhttp.example.com:443?security=tls&type=xhttp&path=%2Ftestpath&host=cdn.example.com&mode=stream-one&extra=%7B%22xmux%22%3A%7B%22maxConnections%22%3A4%2C%22hMaxRequestTimes%22%3A600%7D%2C%22xPaddingObfsMode%22%3Atrue%2C%22xPaddingKey%22%3A%22_555555%22%2C%22xPaddingHeader%22%3A%22999999%22%2C%22xPaddingPlacement%22%3A%22queryInHeader%22%2C%22xPaddingMethod%22%3A%22tokenish%22%7D&alpn=h2&sni=xhttp.example.com#XHTTPTest';
    const prevFetch = globalThis.fetch;
    globalThis.fetch = async (input) => {
        const u = typeof input === 'string' ? input : input.url;
        if (u.startsWith('https://subs.test/xhttp')) return new Response(XHTTP_LINK, { status: 200 });
        if (u.includes('raw.githubusercontent.com')) return new Response(new Uint8Array(256).fill(7), { status: 200 });
        return new Response('not found', { status: 404 });
    };
    try {
        // 显式关闭 (XHTTP_CLASH=0): Clash 输出降级为 WS, path/host 完整, 无 xhttp-opts
        const off = await worker.fetch(reqT('/conv?target=clash&url=' + encodeURIComponent('https://subs.test/xhttp')), mkEnv({ XHTTP_CLASH: '0' }), ctx);
        assert.equal(off.status, 200);
        const offText = await off.text();
        assert.ok(offText.includes('network: ws'), '默认应降级为 ws');
        assert.ok(offText.includes('ws-opts') && offText.includes('path: /testpath') && offText.includes('Host: cdn.example.com'), '降级应保留 path/host');
        assert.ok(!offText.includes('xhttp-opts'), '默认不应出现 xhttp-opts');

        // 缺省 (未设变量): Clash 输出原生 xhttp 节点 (含 reuse-settings 与 alpn)
        const on = await worker.fetch(reqT('/conv?target=clash&url=' + encodeURIComponent('https://subs.test/xhttp')), mkEnv({}), ctx);
        assert.equal(on.status, 200);
        const onText = await on.text();
        assert.ok(onText.includes('network: xhttp'), '开启时应保留 network: xhttp');
        assert.ok(onText.includes('xhttp-opts'), '开启时应有 xhttp-opts');
        assert.ok(onText.includes('path: /testpath') && onText.includes('host: cdn.example.com') && onText.includes('mode: stream-one'), 'xhttp-opts 应含 path/host/mode (链接 mode 原样保留, 不再统一改写)');
        assert.ok(onText.includes('max-connections: 4') && onText.includes('h-max-request-times: 600'), 'xmux 应映射为 reuse-settings');
        assert.ok(onText.includes('no-grpc-header: true'), '必须关掉 grpc 内容类型头: CF 边缘会 403 掉 application/grpc 的 POST, XHTTP 根本到不了 Worker');
        assert.ok(onText.includes('x-padding-obfs-mode: true'), 'x-padding-obfs-mode 必须开启, 否则 Mihomo 忽略 key/header/placement 改用默认 Referer 填充');
        assert.ok(onText.includes('x-padding-key: _555555') && onText.includes('queryInHeader') && onText.includes('tokenish'), 'padding 特征字段应映射为 x-padding-* (服务端靠它路由到 XHTTP 处理)');
        assert.ok(onText.includes('- h2'), '应带 alpn h2');

        // sing-box: 永远降级为 ws 传输 (sing-box 无 XHTTP)
        const sb = await worker.fetch(reqT('/conv?target=singbox&url=' + encodeURIComponent('https://subs.test/xhttp')), mkEnv({ XHTTP_CLASH: '1' }), ctx);
        assert.equal(sb.status, 200);
        const sbJson = JSON.parse(await sb.text());
        const leaf = sbJson.outbounds.find((o) => o.type === 'vless');
        assert.ok(leaf && leaf.transport && leaf.transport.type === 'ws' && leaf.transport.path === '/testpath', 'sing-box 应降级为 ws 传输');
        assert.equal((leaf.transport.headers || {}).Host, 'cdn.example.com');

        // v2ray 分享链接: xhttp 参数完整回带
        const v2 = await worker.fetch(reqT('/conv?target=v2ray&url=' + encodeURIComponent('https://subs.test/xhttp')), mkEnv({}), ctx);
        assert.equal(v2.status, 200);
        const v2Text = Buffer.from(await v2.text(), 'base64').toString('utf8');
        assert.ok(v2Text.includes('type=xhttp') && v2Text.includes('path=%2Ftestpath') && v2Text.includes('mode=stream-one') && v2Text.includes('host=cdn.example.com'), '分享链接应回带 xhttp 参数 (mode 原样保留)');
        assert.ok(v2Text.includes('extra=') && decodeURIComponent(v2Text.split('extra=')[1].split('&')[0]).includes('"maxConnections":4'), '分享链接 extra 应含 xmux');
        assert.ok(decodeURIComponent(v2Text.split('extra=')[1].split('&')[0]).includes('"xPaddingKey":"_555555"'), '分享链接 extra 应回带 padding 特征');

        // 链式 + 开关开: 入口/出口都保留原生 xhttp
        const chain = await worker.fetch(reqT('/chain?target=clash&entry=' + encodeURIComponent('https://subs.test/xhttp') + '&exit=' + encodeURIComponent('https://subs.test/xhttp')), mkEnv({ XHTTP_CLASH: '1' }), ctx);
        assert.equal(chain.status, 200);
        const chainText = await chain.text();
        assert.ok(chainText.includes('network: xhttp') && chainText.includes('xhttp-opts') && chainText.includes('dialer-proxy'), '链式开启时应保留原生 xhttp 并带 dialer-proxy');
    } finally {
        globalThis.fetch = prevFetch;
    }
});

test('Free CPU 保护: 配置解析与预算计入 (3.1.30)', async () => {
    const ctx = { waitUntil() {} };
    const reqT = (path, env) => {
        const r = new Request('https://x.test' + path);
        Object.defineProperty(r, 'cf', { value: { colo: 'NRT', country: 'JP' } });
        return worker.fetch(r, env, ctx);
    };
    const baseEnv = { ADMIN: 'test-admin-pass', UUID: '11111111-2222-4333-8444-555555555555' };
    // 关 (默认): 钩子存在但连接预算为 null (零行为变化的前提)
    await reqT('/ips-ui', baseEnv);
    const hook = globalThis.__IPF_测试钩子;
    assert.ok(hook && typeof hook.IPF_解析FreeCPU === 'function', '测试钩子应暴露 Free CPU 逻辑');
    assert.equal(hook.IPF_解析FreeCPU({}), null, '未设 FREECPU 应为关');
    assert.equal(hook.IPF_解析FreeCPU({ FREECPU: '0' }), null, 'FREECPU=0 应为关');
    assert.deepEqual(hook.IPF_解析FreeCPU({ FREECPU: '1' }), { 字节: 33554432, 块: 4096 }, '默认预算应为 32MiB/4096');
    assert.deepEqual(hook.IPF_解析FreeCPU({ FREECPU: 'true', FREECPU_BYTES: '1000', FREECPU_CHUNKS: '3' }), { 字节: 1000, 块: 3 }, '变量覆盖应生效');
    assert.deepEqual(hook.IPF_解析FreeCPU({ FREECPU: '1', FREECPU_BYTES: '-5', FREECPU_CHUNKS: 'abc' }), { 字节: 33554432, 块: 4096 }, '非法值应回落默认');
    const w0 = {};
    assert.equal(hook.IPF_连接预算(w0), null, '关时连接预算应为 null');
    // 开: 预算按连接创建, 双向任一超限即拒
    await reqT('/ips-ui', { ...baseEnv, FREECPU: '1', FREECPU_BYTES: '1000', FREECPU_CHUNKS: '3' });
    const w1 = {};
    const st = hook.IPF_连接预算(w1);
    assert.ok(st && st.上限字节 === 1000 && st.上限块 === 3, '应按当前配置创建预算');
    assert.equal(hook.IPF_连接预算(w1), st, '同一连接应复用同一预算 (重试不重置)');
    assert.equal(hook.IPF_计入预算(st, 400), true);
    assert.equal(hook.IPF_计入预算(st, 400), true);
    assert.equal(hook.IPF_计入预算(st, 400), false, '字节超限应拒 (1200 > 1000)');
    const w2 = {};
    const st2 = hook.IPF_连接预算(w2);
    assert.equal(hook.IPF_计入预算(st2, 1), true);
    assert.equal(hook.IPF_计入预算(st2, 1), true);
    assert.equal(hook.IPF_计入预算(st2, 1), true);
    assert.equal(hook.IPF_计入预算(st2, 1), false, '块数超限应拒 (4 > 3)');
    // 复位全局配置, 不影响后续测试
    await reqT('/ips-ui', baseEnv);
    assert.equal(hook.IPF_连接预算({}), null, '复位后应回到关态');
});

test('XHTTP packet-up 会话层: 认领/校验/拨号失败口径 (3.1.31)', async () => {
    const ctx = { waitUntil() {} };
    const UUID = '11111111-2222-4333-8444-555555555555';
    const cfg = { UUID, '传输协议': 'xhttp', PATH: '/' };
    const kvStore = { 'config.json': JSON.stringify(cfg) };
    const envPU = {
        ADMIN: 'test-admin-pass', UUID,
        KV: { async get(k) { return kvStore[k] ?? null; }, async put(k, v) { kvStore[k] = v; } },
    };
    const 标识头 = UUID.slice(1, 7), 标识键 = '_' + UUID.slice(25, 31);
    const marker = { [标识头]: 'https://x.test/?' + 标识键 + '=' + 'A'.repeat(400) };
    const reqPU = (path, init = {}) => {
        const r = new Request('https://x.test' + path, init);
        Object.defineProperty(r, 'cf', { value: { colo: 'NRT', country: 'JP' } });
        return r;
    };
    const vlessPacket = (uuidStr, host, port) => {
        const hex = uuidStr.replace(/-/g, '');
        const ub = new Uint8Array(16);
        for (let i = 0; i < 16; i++) ub[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
        const hb = new TextEncoder().encode(host);
        const out = new Uint8Array(1 + 16 + 1 + 1 + 2 + 1 + 1 + hb.length);
        let o = 0;
        out[o++] = 0; out.set(ub, o); o += 16; out[o++] = 0; out[o++] = 1;
        out[o++] = (port >> 8) & 255; out[o++] = port & 255;
        out[o++] = 2; out[o++] = hb.length; out.set(hb, o);
        return out;
    };
    // 会话层在 Durable Object 里 (3.1.31 定版): Worker 侧只认领并转交。
    // 本测试环境不绑 PU_SESSION, 所有被认领的请求应回 503 明示缺绑定
    // (不静默掉进基底流式路径); DO 内部的解析/会话/拨号口径由线上
    // E2E 实测覆盖 (Node 测试环境无 DO 运行时)。
    const sid2 = 'b1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d5';
    const post0 = await worker.fetch(reqPU('/' + sid2 + '/0', { method: 'POST', headers: marker, body: vlessPacket(UUID, 'example.com', 443) }), envPU, ctx);
    assert.equal(post0.status, 503, 'POST /0 应被认领, 缺 DO 绑定回 503');
    const getRes = await worker.fetch(reqPU('/' + sid2, { method: 'GET', headers: marker }), envPU, ctx);
    assert.equal(getRes.status, 503, '下行 GET 应被认领, 缺 DO 绑定回 503');
    if (getRes.body) await getRes.body.cancel().catch(() => {});
    // 续包同样被认领 (DO 内部的 409/400 口径在 E2E 验)
    const sid4 = 'd1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d7';
    const orphan = await worker.fetch(reqPU('/' + sid4 + '/1', { method: 'POST', headers: marker, body: new Uint8Array([1, 2, 3]) }), envPU, ctx);
    assert.equal(orphan.status, 503, '续包应被认领, 缺 DO 绑定回 503');
    // Xray 形态会话号 (带连字符 UUID): POST 与 GET 同样应被认领
    const sidX = 'a1b2c3d4-e5f6-a1b2-c3d4-e5f6a1b2c3d4';
    const postX = await worker.fetch(reqPU('/' + sidX + '/0', { method: 'POST', headers: marker, body: vlessPacket(UUID, 'example.com', 443) }), envPU, ctx);
    assert.equal(postX.status, 503, 'Xray 带连字符会话号的 POST /0 应被认领');
    const getX = await worker.fetch(reqPU('/' + sidX, { method: 'GET', headers: marker }), envPU, ctx);
    assert.equal(getX.status, 503, 'Xray 带连字符会话号的 GET 应被认领');
    if (getX.body) await getX.body.cancel().catch(() => {});
    // 无特征标记的同形态 GET: 不认领 (交还基底, 不应是 octet-stream)
    const sid5 = 'e1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d8';
    const noMark = await worker.fetch(reqPU('/' + sid5, { method: 'GET' }), envPU, ctx);
    assert.ok(!(noMark.headers.get('content-type') || '').includes('application/octet-stream'), '无特征标记不应被会话层认领');
    if (noMark.body) await noMark.body.cancel().catch(() => {});
});

test('伯乐优选: ipf://bole 指令展开种子节点 + 种子接口 (3.1.32)', async () => {
    const links = await callSubWithAdd('ipf://bole?limit=3');
    assert.equal(links.length, 3, 'bole limit=3 应出 3 个节点');
    assert.ok(links.every(l => decodeURIComponent(l).includes('伯乐优选-HKG-')), '节点名应带伯乐优选标记');
    const mixed = await callSubWithAdd('ipf://bole?limit=2\nipf://JP?limit=1');
    assert.equal(mixed.length, 3, '混合: 伯乐 2 + 地区 1');
    const seedRes = await call('https://x.test/bole-seed.json');
    assert.equal(seedRes.status, 200);
    const seed = JSON.parse(seedRes.body);
    assert.ok(Array.isArray(seed.entries) && seed.entries.length >= 10, '种子条目应随包交付');
    assert.ok(seed.entries.every(e => e.ip && e.colo), '种子条目含 IP 与机房');
    assert.ok(!/userpc|probe|carrier|192\.168/.test(seedRes.body), '种子不得含私人信息标记');
});

test('订阅转换 (CHN): 用量中继 + 手填已用/到期 (3.1.32)', async () => {
    const kvStore = {};
    const env = {
        UUID: '11111111-2222-4333-8444-555555555555',
        KV: {
            async get(k, opts) {
                const v = kvStore[k];
                if (v === undefined) return null;
                if (opts && opts.type === 'arrayBuffer') return v instanceof ArrayBuffer ? v : new TextEncoder().encode(String(v)).buffer;
                return typeof v === 'string' ? v : null;
            },
            async put(k, v) { kvStore[k] = v; },
        },
    };
    const ctx = { waitUntil() {} };
    const reqCHN = (path, init) => {
        const r = new Request('https://x.test' + path, init);
        Object.defineProperty(r, 'cf', { value: { colo: 'NRT', country: 'JP' } });
        return r;
    };
    const prevFetch = globalThis.fetch;
    const nodeText = CHN_VLESS('relay1.example.com', '中继节点');
    globalThis.fetch = async (input) => {
        const u = typeof input === 'string' ? input : input.url;
        if (u.startsWith('https://subs.test/relay')) {
            return new Response(Buffer.from(nodeText, 'utf8').toString('base64'), {
                status: 200,
                headers: { 'subscription-userinfo': 'upload=100; download=200; total=100000000000; expire=1893456000' },
            });
        }
        if (u.includes('raw.githubusercontent.com')) return new Response(new Uint8Array(256).fill(7), { status: 200 });
        return new Response('not found', { status: 404 });
    };
    try {
        // 中继: 源订阅用量头应回伺到转换后订阅
        const conv = await worker.fetch(reqCHN('/conv?target=clash&url=' + encodeURIComponent('https://subs.test/relay')), env, ctx);
        assert.equal(conv.status, 200);
        assert.equal(conv.headers.get('subscription-userinfo'),
            'upload=100; download=200; total=100000000000; expire=1893456000', '源用量应中继');
        // 手填: 短链存 used/expire, 取用时出头; 记录可回填
        const shorten = await worker.fetch(reqCHN('/shorten', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ target: 'clash', url: nodeText, traffic: '100G', used: '20G', expire: '2030-01-01' }),
        }), env, ctx);
        assert.equal(shorten.status, 200);
        const code = (await shorten.text()).split('/').pop();
        const viaShort = await worker.fetch(reqCHN('/m/' + code), env, ctx);
        assert.equal(viaShort.status, 200);
        const ui = viaShort.headers.get('subscription-userinfo') || '';
        assert.ok(ui.includes('download=20000000000') && ui.includes('total=100000000000'), '手填已用/总量应出头: ' + ui);
        assert.ok(/expire=\d{10}/.test(ui), '手填到期应出头: ' + ui);
        const recRes = await worker.fetch(reqCHN('/api/link/' + code), env, ctx);
        const rec = JSON.parse(await recRes.text());
        assert.equal(rec.used, 20000000000, '记录应存 used');
        assert.ok(rec.expire > 0, '记录应存 expire');
    } finally {
        globalThis.fetch = prevFetch;
    }
});

test('伯乐种子远程更新: 镜像新名单生效, 旧名单不覆盖 (3.1.33)', async () => {
    const prevFetch = globalThis.fetch;
    const remoteSeed = {
        name: 'bole-seed', version: '2099-01-01.1', generated_at: '2099-01-01T00:00:00Z',
        vantage: '境内家宽晚高峰', ttl_hours: 48, source: 'self-measured',
        entries: [
            { ip: '203.0.113.7', colo: 'HKG', tcp_ms: 60, tls_ms: 70, success_rate: 1, download_mbps: 2 },
            { ip: '203.0.113.8', colo: 'HKG', tcp_ms: 61, tls_ms: 71, success_rate: 1, download_mbps: 2 },
        ],
    };
    globalThis.fetch = async (input) => {
        const u = typeof input === 'string' ? input : input.url;
        if (u.includes('bole-seed.json')) return new Response(JSON.stringify(remoteSeed), { status: 200, headers: { 'content-type': 'application/json' } });
        if (u === 'https://zip.cm.edu.kg/all.txt') return new Response(FIXTURE, { status: 200 });
        return new Response('<!DOCTYPE html><title>dummy-home</title>', { status: 200 });
    };
    try {
        const waits = [];
        const ctx = { waitUntil(p) { waits.push(p); } };
        const req1 = new Request('https://x.test/bole-seed.json');
        Object.defineProperty(req1, 'cf', { value: { colo: 'NRT', country: 'JP' } });
        await worker.fetch(req1, env, ctx);
        await Promise.all(waits);
        const res2 = await call('https://x.test/bole-seed.json');
        const seed = JSON.parse(res2.body);
        assert.equal(seed.version, '2099-01-01.1', '远程新种子应生效');
        assert.equal(seed.entries.length, 2);
        const links = await callSubWithAdd('ipf://bole?limit=2');
        assert.ok(links.every(l => l.includes('@203.0.113.')), '展开应使用远程种子 IP');
    } finally {
        globalThis.fetch = prevFetch;
    }
});
