/* Real Chromium pages and iframe events; model transport is intercepted, never billed. */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');
const root = path.resolve(__dirname, '../..');
const output = path.join(root, 'tests/.artifacts/docspace');
let browser, server, base;
before(async () => {
  fs.mkdirSync(output, { recursive: true });
  server = http.createServer((req, res) => {
    const file = path.resolve(root, '.' + decodeURIComponent(new URL(req.url, 'http://localhost').pathname === '/' ? '/index.html' : new URL(req.url, 'http://localhost').pathname));
    if (!file.startsWith(root + path.sep) || !/\.(html|js|css|svg|png|woff2?|ttf|jpg)$/.test(file)) { res.writeHead(404).end(); return; }
    const types = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
    fs.readFile(file, (err, data) => { if (err) res.writeHead(404).end(); else { res.setHeader('Content-Type', types[path.extname(file)] || 'application/octet-stream'); res.end(data); } });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = 'http://127.0.0.1:' + server.address().port;
  browser = await chromium.launch({ headless: true, ...(process.env.CANVAS_BROWSER_PATH ? { executablePath: process.env.CANVAS_BROWSER_PATH } : {}) });
  console.log('Browser:', await browser.version());
});
after(async () => { await browser?.close(); if (server) await new Promise((resolve) => server.close(resolve)); });
async function pageFor(t, { key = true, delay = 500, stream = false } = {}) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  if (key) await context.addInitScript(() => localStorage.setItem('lingxi_bailian_key', 'test-only-intercepted'));
  const requests = [], errors = [];
  if (stream) {
    await context.exposeBinding('recordStreamRequest', (_, value) => requests.push(value));
    await context.addInitScript(() => {
      const actualFetch = window.fetch;
      window.fetch = (url, options) => {
        if (!String(url).startsWith('https://dashscope.aliyuncs.com/')) return actualFetch(url, options);
        window.recordStreamRequest(JSON.parse(options.body));
        const encoder = new TextEncoder();
        return Promise.resolve(new Response(new ReadableStream({ start(controller) {
          const enqueue = (data) => controller.enqueue(encoder.encode('data: ' + JSON.stringify(data) + '\n\n'));
          setTimeout(() => enqueue({ choices: [{ delta: { content: '第一段' } }] }), 300);
          setTimeout(() => enqueue({ choices: [{ delta: { content: '第二段' } }] }), 1200);
          setTimeout(() => { enqueue({ choices: [{ delta: {}, finish_reason: 'stop' }] }); controller.enqueue(encoder.encode('data: [DONE]\n\n')); controller.close(); }, 2000);
        } }), { headers: { 'Content-Type': 'text/event-stream' } }));
      };
    });
  }
  await context.route('https://dashscope.aliyuncs.com/**', async (route) => {
    const payload = route.request().postDataJSON(); requests.push(payload);
    const number = requests.length;
    await new Promise((resolve) => setTimeout(resolve, delay));
    let answer = '页面模拟回答 ' + number;
    const edit = payload.messages[1]?.content || '';
    if (edit.startsWith('单元格：')) {
      const cells = JSON.parse(edit.split('单元格：\n')[1].split('\n\n')[0]);
      answer = JSON.stringify(Object.fromEntries(Object.keys(cells).map((key) => [key, '页面单元格回写 ' + number])));
    }
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ choices: [{ message: { content: answer }, finish_reason: 'stop' }] }) }).catch(() => {});
  });
  const page = await context.newPage(); page.on('pageerror', (error) => errors.push(error.message));
  t.after(async () => {
    await page.screenshot({ path: path.join(output, t.name.replace(/[^a-zA-Z0-9-]/g, '_') + '.png') }).catch(() => {});
    await context.close(); assert.deepEqual(errors, [], 'No page runtime errors');
  });
  await page.goto(base); await page.waitForSelector('[data-menu-id="docspace"]');
  await page.locator('.menu-item[data-session-id="demo"]').click();
  return { page, requests, errors, context };
}
const history = (page) => page.locator('.menu-item[data-session-id]').evaluateAll((nodes) => nodes.map((node) => node.dataset.sessionId));
async function open(page, id) {
  await page.evaluate((key) => Docspace.openPreview(key), id);
  const node = await page.waitForSelector('#ds-preview-' + id + ' iframe');
  const frame = await node.contentFrame();
  await frame.waitForFunction((key) => document.querySelector('#canvas-tabs .canvas-tab.active')?.dataset.tabId === key
    && !!document.querySelector('#canvas-file-name')?.textContent, id);
  return frame;
}
async function close(page, id) {
  await page.locator('#ds-tab-' + id).locator('..').locator('.ds-tab-close').click();
  await page.waitForSelector('#ds-preview-' + id, { state: 'detached' });
}
async function ask(frame, text, answer) {
  await frame.locator('#chat-input').fill(text);
  await frame.locator('.mic-btn[data-send="chat"]').click();
  await frame.waitForFunction((expected) => !document.querySelector('.mic-btn[data-send="chat"]').disabled
    && document.querySelector('#fr-stream')?.textContent.includes(expected), answer);
}

test('local-source-reopen-and-kdesign', { timeout: 40000 }, async (t) => {
  const { page, requests } = await pageFor(t);
  const initial = await history(page); assert.equal(initial.length, 8);
  const frame = await open(page, 'local-doc');
  assert.deepEqual(await history(page), initial);
  assert(await frame.locator('#fr-body').evaluate((node) => node.hidden));
  assert((await frame.locator('#canvas-file-name').textContent()).includes('[demo]'));
  const button = frame.locator('#btn-preview-new-task');
  await frame.locator('#canvas-float-composer').hover();
  await button.waitFor({ state: 'visible' });
  assert.equal(await button.evaluate((node) => getComputedStyle(node).height), '28px');
  assert.equal(await button.locator('svg').getAttribute('width'), '16');
  await button.hover(); assert(await frame.locator('#preview-new-task-tip').isVisible());
  assert.equal(await frame.locator('#send-tip').evaluate((node) => getComputedStyle(node).position), 'fixed');
  await ask(frame, '请概括这份报告', '页面模拟回答 1');
  assert.equal(requests.length, 1);
  assert(requests[0].messages[0].content.includes('local-doc'));
  assert.equal((await history(page))[0], 'demo');
  await close(page, 'local-doc');
  const reopened = await open(page, 'local-doc');
  assert((await reopened.locator('#fr-stream').textContent()).includes('页面模拟回答 1'));
  assert(await reopened.locator('#fr-body').evaluate((node) => node.hidden));
  assert.equal((await history(page)).length, initial.length);
  await ask(reopened, '再简短一点', '页面模拟回答 2');
  assert.equal(requests.length, 2);
});

test('cloud-same-tab-continuity-and-reopen-starts-a-new-session', { timeout: 40000 }, async (t) => {
  const { page, requests } = await pageFor(t), count = (await history(page)).length;
  const frame = await open(page, 'cloud-funnel');
  await frame.locator('#chat-input').fill('尚未发送的草稿');
  await frame.locator('#canvas-float-composer').hover();
  assert(await frame.locator('#preview-new-task').evaluate((node) => node.hidden));
  assert.equal((await history(page)).length, count);
  await ask(frame, '请总结表格', '页面模拟回答 1');
  assert.equal((await history(page)).length, count + 1);
  const bound = (await history(page))[0];
  assert.equal(await frame.locator('#preview-new-task').evaluate((node) => node.hidden), false);
  await frame.locator('#fr-body .preview-open-chat').click();
  assert.equal(await page.locator('.menu-item[data-session-id].active').getAttribute('data-session-id'), bound);
  await page.locator('#chat-input').fill('从完整对话继续'); await page.locator('.mic-btn[data-send="chat"]').click();
  await page.waitForFunction(() => document.querySelector('#feed').textContent.includes('页面模拟回答 2') && !document.querySelector('.mic-btn[data-send="chat"]').disabled);
  await open(page, 'cloud-funnel');
  assert((await frame.locator('#fr-stream').textContent()).includes('页面模拟回答 2'));
  await frame.locator('#chat-input').fill('切换时保留草稿'); await open(page, 'local-doc'); await open(page, 'cloud-funnel');
  assert.equal(await frame.locator('#chat-input').textContent(), '切换时保留草稿');
  await ask(frame, '本次打开继续分析', '页面模拟回答 3');
  assert.equal((await history(page))[0], bound); assert.equal((await history(page)).length, count + 1);
  assert(requests[2].messages.some((m) => m.role === 'assistant' && m.content.includes('页面模拟回答 1')));
  const cell = frame.locator('.et-grid tbody tr td .cell').first();
  await cell.click(); await cell.fill('云文档重开后保留内容'); await cell.press('Enter');
  await close(page, 'cloud-funnel');
  const reopened = await open(page, 'cloud-funnel');
  assert.equal(await reopened.locator('#fr-stream .ai-block').count(), 0);
  assert(await reopened.locator('#preview-new-task').evaluate((node) => node.hidden));
  assert((await reopened.locator('#canvas-content').textContent()).includes('云文档重开后保留内容'));
  assert.equal((await history(page)).length, count + 1);
  await ask(reopened, '重开后首次分析', '页面模拟回答 4');
  assert.notEqual((await history(page))[0], bound); assert((await history(page)).includes(bound));
  assert.equal((await history(page)).length, count + 2); assert.equal(requests.length, 4);
  assert.equal(requests[3].messages.length, 2);
  assert(requests[3].messages[0].content.includes('云文档重开后保留内容'));
  const existing = await open(page, 'cloud-report');
  assert.equal(await existing.locator('#fr-stream .ai-block').count(), 0);
  assert(await existing.locator('#preview-new-task').evaluate((node) => node.hidden));
  assert((await history(page)).includes('cloud-review'));
});

test('multiple-files-and-full-chat-share-state-without-replacing-drafts', { timeout: 40000 }, async (t) => {
  const { page, requests } = await pageFor(t);
  const a = await open(page, 'local-doc'); await a.locator('#chat-input').fill('A 中尚未发送的草稿');
  const b = await open(page, 'local-sheet');
  await ask(b, '请总结这份表格', '页面模拟回答 1');
  await a.waitForFunction(() => document.querySelector('#fr-stream').textContent.includes('页面模拟回答 1'));
  assert.equal(await a.locator('#chat-input').textContent(), 'A 中尚未发送的草稿');
  assert(requests[0].messages[0].content.includes('"file":"小米YU7与ModelY焕新版核心数据对比.xlsx"'));
  await b.locator('#chat-input').fill('B 中尚未发送的草稿');
  await b.locator('#fr-body .preview-open-chat').click();
  assert.equal(await page.locator('.menu-item[data-session-id].active').getAttribute('data-session-id'), 'demo');
  await page.locator('#chat-input').fill('从完整对话继续分析'); await page.locator('.mic-btn[data-send="chat"]').click();
  await page.waitForFunction(() => !document.querySelector('.mic-btn[data-send="chat"]').disabled && document.querySelector('#feed').textContent.includes('页面模拟回答 2'));
  await a.waitForFunction(() => document.querySelector('#fr-stream').textContent.includes('页面模拟回答 2'));
  await b.waitForFunction(() => document.querySelector('#fr-stream').textContent.includes('页面模拟回答 2'));
  assert.equal(await a.locator('#chat-input').textContent(), 'A 中尚未发送的草稿');
  assert.equal(await b.locator('#chat-input').textContent(), 'B 中尚未发送的草稿');
  assert((await a.locator('#canvas-file-name').textContent()).endsWith('.docx'));
  assert((await b.locator('#canvas-file-name').textContent()).endsWith('.xlsx'));
  assert.equal(requests.length, 2);
});

test('new-task-keeps-original-binding-and-collects-new-products', { timeout: 50000 }, async (t) => {
  const { page } = await pageFor(t), count = (await history(page)).length;
  const a = await open(page, 'local-doc');
  await a.locator('#chat-input').fill('来源 mini 草稿保留');
  await a.locator('#btn-preview-new-task').click();
  await page.waitForSelector('#view-home:not([hidden])');
  assert.equal((await history(page)).length, count);
  assert.equal(await page.locator('#home-attachments .ds-attachment').count(), 1);
  assert((await page.locator('#home-attachments').textContent()).includes('调研报告.docx'));
  assert.equal(await a.locator('#chat-input').textContent(), '来源 mini 草稿保留');
  assert.equal(await page.locator('#ds-tab-local-doc').count(), 1);
  await page.locator('#home-input').fill('生成一份迭代计划文档');
  await page.locator('.mic-btn[data-send="home"]').click();
  await page.waitForSelector('#feed .doc-card');
  await page.waitForFunction(() => !document.querySelector('.mic-btn[data-send="chat"]').disabled);
  const newSession = (await history(page))[0]; assert.notEqual(newSession, 'demo');
  assert.equal((await history(page)).length, count + 1);
  assert.equal(await page.locator('#canvas-tabs .canvas-tab:not(.canvas-workbench-tab)').count(), 0, 'Generated products open only on click');
  await page.locator('#feed .doc-card').click();
  const generatedId = await page.locator('#canvas-tabs .canvas-tab:not(.canvas-workbench-tab)').getAttribute('data-tab-id');
  assert((await page.locator('#canvas-file-name').textContent()).includes('[' + newSession + ']'));
  const generated = await open(page, generatedId);
  assert(await generated.locator('#fr-body').evaluate((node) => node.hidden));
  const meta = await page.evaluate((id) => Docspace.makePreviewDoc(id), generatedId);
  assert.equal(meta.sourceSessionId, newSession);
  const source = await open(page, 'local-doc');
  assert.equal(await source.locator('#chat-input').textContent(), '来源 mini 草稿保留');
  await source.locator('#chat-input').focus();
  await source.locator('#fr-bar .preview-open-chat').click();
  assert.equal(await page.locator('.menu-item[data-session-id].active').getAttribute('data-session-id'), 'demo');
});

test('new-task-draft-during-preview-or-parent-execution-keeps-results-in-origin', { timeout: 50000 }, async (t) => {
  const { page, requests } = await pageFor(t, { delay: 1800 }), count = (await history(page)).length;
  const a = await open(page, 'local-doc');
  await a.locator('#chat-input').fill('mini 发起的原任务'); await a.locator('.mic-btn[data-send="chat"]').click();
  await a.waitForFunction(() => document.querySelector('.mic-btn[data-send="chat"]').disabled);
  await a.locator('#chat-input').fill('mini 中后续草稿'); await a.locator('#btn-preview-new-task').click();
  await page.waitForSelector('#view-home:not([hidden])');
  assert.equal((await history(page)).length, count);
  await page.locator('#home-input').fill('处理中暂不能发送的新草稿');
  await page.locator('.mic-btn[data-send="home"]').click();
  assert.equal(await page.locator('#home-attachments .ds-attachment').count(), 1);
  assert.equal(await page.locator('#home-input').inputValue(), '处理中暂不能发送的新草稿');
  await a.waitForFunction(() => document.querySelector('#fr-stream').textContent.includes('页面模拟回答 1') && !document.querySelector('.mic-btn[data-send="chat"]').disabled);
  assert.equal(await a.locator('#chat-input').textContent(), 'mini 中后续草稿');
  await open(page, 'local-doc'); await a.locator('#fr-body .preview-open-chat').click();
  await page.locator('#chat-input').fill('完整对话发起的原任务'); await page.locator('.mic-btn[data-send="chat"]').click();
  await page.waitForFunction(() => document.querySelector('.mic-btn[data-send="chat"]').disabled);
  const b = await open(page, 'local-sheet'); await b.locator('#canvas-float-composer').hover(); await b.locator('#btn-preview-new-task').click();
  await page.waitForSelector('#view-home:not([hidden])');
  await b.waitForFunction(() => document.querySelector('#fr-stream').textContent.includes('页面模拟回答 2') && !document.querySelector('.mic-btn[data-send="chat"]').disabled);
  assert.equal((await history(page)).length, count);
  assert.equal(requests.length, 2);
  assert((await page.locator('#home-attachments').textContent()).includes('.xlsx'));
});

test('closing-running-preview-keeps-one-executor-and-reopens-current-stream', { timeout: 40000 }, async (t) => {
  const { page, requests } = await pageFor(t, { delay: 2200 });
  const a = await open(page, 'local-doc');
  await a.locator('#chat-input').fill('关闭后仍需完成的请求'); await a.locator('.mic-btn[data-send="chat"]').click();
  await a.waitForFunction(() => document.querySelector('.mic-btn[data-send="chat"]').disabled);
  await close(page, 'local-doc');
  const reopened = await open(page, 'local-doc');
  await reopened.waitForFunction(() => document.querySelector('#fr-stream').textContent.includes('页面模拟回答 1') && !document.querySelector('.mic-btn[data-send="chat"]').disabled);
  assert.equal(requests.length, 1);
  await page.waitForSelector('.ds-preview[data-retired="true"]', { state: 'detached' });
  assert.equal((await history(page)).length, 8);
});

async function selectText(frame, selector) {
  await frame.locator(selector).first().scrollIntoViewIfNeeded();
  await frame.evaluate((query) => {
    const node = document.querySelector(query), range = document.createRange(); range.selectNodeContents(node);
    const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
  }, selector);
}
async function selectionSend(page, frame, type, mode, onStarted) {
  await frame.evaluate((value) => localStorage.setItem('lingxi_sel_mode', value), mode);
  if (type === 'xlsx') {
    const index = await frame.locator('.et-grid tbody tr').evaluateAll((rows) => rows.findIndex((row) => row.querySelectorAll('td .cell').length >= 2));
    assert(index >= 0, 'Choose a row with distinct editable cells');
    const row = frame.locator('.et-grid tbody tr').nth(index);
    const first = await row.locator('td').nth(0).boundingBox();
    const second = await row.locator('td').nth(1).boundingBox();
    await page.mouse.move(first.x + first.width / 2, first.y + first.height / 2); await page.mouse.down();
    await page.mouse.move(second.x + second.width / 2, second.y + second.height / 2, { steps: 8 }); await page.mouse.up();
  } else await selectText(frame, type === 'pptx' ? '.ppt-canvas [data-field="t"]' : '.doc-sheet p');
  if (mode === 'C') {
    await frame.locator('#sel-toolbar .st-add').click();
    await frame.locator('#chat-input').pressSequentially('保留数字，口语一点');
    await frame.locator('.mic-btn[data-send="chat"]').click();
  } else {
    await frame.locator('#sel-toolbar .st-ai').click();
    await frame.locator('#sel-pop-input').fill('保留数字，口语一点');
    if (mode === 'B') {
      await frame.locator('#sel-pop-send').hover(); assert(await frame.locator('#send-tip').isVisible());
    }
    await frame.locator('#sel-pop-send').click();
  }
  await frame.waitForFunction(() => document.querySelector('.mic-btn[data-send="chat"]').disabled);
  if (onStarted) await onStarted();
  await frame.waitForFunction(() => !document.querySelector('.mic-btn[data-send="chat"]').disabled
    && (document.querySelector('#fr-stream').textContent + document.querySelector('#feed').textContent).includes('好的，已修改完成。'), null, { timeout: 30000 });
}

test('word-excel-ppt-manual-and-ai-edits-sync-across-real-views', { timeout: 100000 }, async (t) => {
  const { page, requests } = await pageFor(t, { delay: 100 });
  for (const [type, id, mode] of [['docx', 'local-doc', 'A'], ['xlsx', 'local-sheet', 'B'], ['pptx', 'local-slides', 'C']]) {
    await page.locator('.menu-item[data-session-id="demo"]').click();
    await page.locator('#feed .doc-card[data-document-id="' + id + '"]').click();
    const marker = '跨入口手动修改-' + type;
    if (type === 'xlsx') {
      const cell = page.locator('.et-grid tbody tr td .cell').first(); await cell.click(); await cell.fill(marker); await cell.press('Enter');
    } else await page.locator(type === 'pptx' ? '.ppt-canvas [data-field="t"]' : '.doc-sheet p').first().fill(marker);
    await page.locator('#canvas-file-name').click();
    await page.waitForFunction(({ key, text }) => { const doc = Docspace.cachedDoc(key); return JSON.stringify(doc).includes(text); }, { key: id, text: marker });
    const frame = await open(page, id);
    assert((await frame.locator('#canvas-content').textContent()).includes(marker));
    await selectionSend(page, frame, type, mode);
    const expected = type === 'xlsx' ? '页面单元格回写 ' + requests.length : '页面模拟回答 ' + requests.length;
    assert((await frame.locator('#canvas-content').textContent()).includes(expected));
    await page.waitForFunction((text) => document.querySelector('#canvas-content').textContent.includes(text), expected);
    assert(requests.at(-1).messages[1].content.includes('保留数字，口语一点'));
    assert(requests.at(-1).messages[0].content.includes(marker));
    assert.equal(modelFiles(requests.at(-1)).filter((doc) => doc.id === id).length, 1);
    assert.equal(await frame.locator('#feed .me').last().locator('.user-attachment').count(), 0);
    await close(page, id); const reopened = await open(page, id);
    assert((await reopened.locator('#canvas-content').textContent()).includes(expected));
  }
  assert.equal(requests.length, 3);
});

test('all-generation-entries-collect-without-auto-opening-and-url-stays-excluded', { timeout: 90000 }, async (t) => {
  const { page, requests } = await pageFor(t);
  async function generated(target, text, selector, attachmentCount = 0) {
    await target.locator('#chat-input').fill(text); await target.locator('.mic-btn[data-send="chat"]').click();
    await target.waitForFunction(() => document.querySelector('.mic-btn[data-send="chat"]').disabled);
    await target.waitForFunction(() => !document.querySelector('.mic-btn[data-send="chat"]').disabled, null, { timeout: 25000 });
    assert.equal(await target.locator('#feed .me').last().locator('.user-attachment').count(), attachmentCount);
    const key = await target.locator(selector).last().getAttribute('data-document-id');
    const doc = await page.evaluate((id) => Docspace.makePreviewDoc(id), key); assert(doc?.sourceSessionId); return doc;
  }
  const ordinary = await generated(page, '生成表格', '#feed .doc-card'); assert.equal(ordinary.sourceSessionId, 'demo');
  await page.locator('#feed .doc-card[data-document-id="local-doc"]').click();
  await page.locator('#btn-canvas-expand').click();
  const active = await page.locator('#canvas-tabs .canvas-tab.active').getAttribute('data-tab-id');
  const full = await generated(page, '生成PPT', '#fr-stream .doc-card'); assert.equal(full.sourceSessionId, 'demo');
  assert.equal(await page.locator('#canvas-tabs .canvas-tab.active').getAttribute('data-tab-id'), active);
  const frame = await open(page, 'cloud-funnel');
  const cloudProduct = await generated(frame, '生成文档', '#fr-stream .doc-card', 1);
  assert.equal(cloudProduct.sourceSessionId, (await history(page))[0]);
  const followupProduct = await generated(frame, '生成表格', '#fr-stream .doc-card');
  assert.equal(followupProduct.sourceSessionId, cloudProduct.sourceSessionId);
  assert.equal((await page.evaluate(() => Docspace.makePreviewDoc('cloud-funnel'))).sourceKind, 'cloud');
  await page.evaluate(() => Docspace.open()); await page.locator('#ds-tab-space').click();
  await page.locator('#ds-input').fill('生成表格'); await page.locator('#ds-send').click();
  await page.waitForSelector('#feed .doc-card');
  await page.waitForFunction(() => !document.querySelector('.mic-btn[data-send="chat"]').disabled);
  const homeProduct = await page.locator('#feed .doc-card').last().getAttribute('data-document-id');
  assert.equal((await page.evaluate((id) => Docspace.makePreviewDoc(id), homeProduct)).sourceSessionId, (await history(page))[0]);
  const web = await open(page, 'my-note');
  await web.locator('#chat-input').fill('生成网页'); await web.locator('.mic-btn[data-send="chat"]').click();
  await web.waitForSelector('#fr-stream .url-card'); await web.waitForFunction(() => !document.querySelector('.mic-btn[data-send="chat"]').disabled);
  const webSession = (await history(page))[0];
  await page.locator('#ds-tab-space').click(); await page.locator('.ds-tree-select').filter({ hasText: '本地产物' }).click();
  assert.equal(await page.locator('.ds-file-row[data-id="local-session-' + webSession + '"]').count(), 0);
  assert.equal(await page.locator('.ds-file-row[data-id="local-task"]').count(), 1);
  await page.locator('.ds-tree-select').filter({ hasText: '网页应用' }).click();
  await page.locator('.ds-file-row[data-id="app-dashboard"]').dblclick();
  const app = await (await page.locator('#ds-preview-app-dashboard iframe').elementHandle()).contentFrame();
  await app.waitForSelector('h1'); assert((await app.locator('h1').textContent()).includes('看板'));
  assert.equal(requests.length, 0, 'Fixed generation stories never call the model');
});

test('kdesign-keyboard-narrow-path-and-source-draft-preservation', { timeout: 40000 }, async (t) => {
  const { page } = await pageFor(t), count = (await history(page)).length;
  await page.setViewportSize({ width: 1000, height: 820 });
  const frame = await open(page, 'local-doc');
  await frame.evaluate(() => localStorage.setItem('lingxi_sel_mode', 'C'));
  await selectText(frame, '.doc-sheet p'); await frame.locator('#sel-toolbar .st-add').click();
  await frame.locator('#chat-input').pressSequentially('保留的文字草稿');
  await frame.locator('#chat-plus').click(); await frame.locator('[data-tool="upload"]').click();
  await frame.locator('[data-file="upload-data"]').click(); await frame.locator('#mock-file-open').click();
  assert.equal(await frame.locator('#chat-input .sel-pill').count(), 1);
  assert.equal(await frame.locator('#chat-attachments .ds-attachment').count(), 1);
  const button = frame.locator('#btn-preview-new-task');
  const withEntry = await frame.locator('#chat-input').boundingBox();
  await frame.locator('#preview-new-task').evaluate((node) => { node.hidden = true; });
  const withoutEntry = await frame.locator('#chat-input').boundingBox();
  assert.deepEqual(withEntry, withoutEntry, 'Entry never reserves input space');
  await frame.locator('#preview-new-task').evaluate((node) => { node.hidden = false; });
  await button.focus();
  const colors = await frame.evaluate(() => ['hover', 'pressed'].map((state) => {
    const probe = document.createElement('div'); probe.style.backgroundColor = 'var(--kd-color-state-' + state + ')';
    document.body.appendChild(probe); const color = getComputedStyle(probe).backgroundColor; probe.remove(); return color;
  }));
  await button.hover(); await frame.waitForFunction((color) => getComputedStyle(document.querySelector('#btn-preview-new-task')).backgroundColor === color, colors[0]);
  await page.mouse.down(); await frame.waitForFunction((color) => getComputedStyle(document.querySelector('#btn-preview-new-task')).backgroundColor === color, colors[1]);
  assert.notEqual(colors[0], colors[1]); await page.mouse.move(0, 0); await page.mouse.up();
  await button.press('Tab'); await page.keyboard.press('Shift+Tab');
  const box = await button.boundingBox(), composer = await frame.locator('#chat-composer-wrap > .composer').boundingBox(), send = await frame.locator('.mic-btn[data-send="chat"]').boundingBox();
  assert.equal(box.width, 28); assert.equal(box.height, 28);
  assert(Math.abs(box.x - composer.x - composer.width - 8) < 1, 'Button sits 8px outside the input border');
  assert(Math.abs(box.y - send.y) < 1, 'External button aligns with send');
  assert.equal(await button.evaluate((node) => !!node.closest('.composer')), false, 'No button slot inside the input');
  assert(await button.evaluate((node) => node.getBoundingClientRect().right <= innerWidth - 8), 'External button fits the narrow preview');
  assert.equal(await button.evaluate((node) => getComputedStyle(node).outlineStyle), 'solid');
  assert(await frame.locator('#preview-new-task-tip').isVisible());
  const tipFits = await frame.locator('#preview-new-task-tip').evaluate((node) => { const r = node.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth; }); assert(tipFits);
  const pathInfo = await frame.locator('#canvas-file-name').evaluate((node) => ({ title: node.title, ellipsis: getComputedStyle(node).textOverflow, width: node.clientWidth, scroll: node.scrollWidth }));
  assert(pathInfo.title.includes('[demo]')); assert.equal(pathInfo.ellipsis, 'ellipsis'); assert(pathInfo.scroll > pathInfo.width);
  await page.screenshot({ path: path.join(output, 'kdesign-focus-narrow.png') });
  await button.press('Enter'); await page.waitForSelector('#view-home:not([hidden])');
  assert.equal((await history(page)).length, count); assert.equal(await page.locator('#home-attachments .ds-attachment').count(), 1);
  assert.equal(await page.locator('#home-input').inputValue(), ''); assert.equal(await page.locator('#home-selection .sel-pill').count(), 0);
  assert.equal(await frame.locator('#chat-input .sel-pill').count(), 1); assert.equal(await frame.locator('#chat-attachments .ds-attachment').count(), 1);
  assert((await frame.locator('#chat-input').textContent()).includes('保留的文字草稿'));
});

test('refresh-resets-runtime-binding-and-direct-file-entry-works', { timeout: 40000 }, async (t) => {
  const { page } = await pageFor(t);
  const cloud = await open(page, 'cloud-funnel'); await ask(cloud, '建立本次运行中的绑定', '页面模拟回答 1');
  assert.equal((await history(page)).length, 9);
  await page.evaluate(() => localStorage.setItem('lingxi_full_reply_mode', 'A'));
  await page.reload(); await page.waitForSelector('[data-menu-id="docspace"]');
  assert.equal((await history(page)).length, 8);
  assert.equal(await page.evaluate(() => localStorage.getItem('lingxi_full_reply_mode')), 'A');
  const reset = await open(page, 'cloud-funnel'); assert(await reset.locator('#preview-new-task').evaluate((node) => node.hidden));
  assert.equal(await reset.locator('#fr-stream .ai-block').count(), 0);
  const entry = pathToFileURL(path.join(root, 'index.html')); entry.searchParams.set('preview', 'local-doc');
  await page.goto(entry.href); await page.waitForSelector('#ds-preview-local-doc iframe');
  const local = await (await page.locator('#ds-preview-local-doc iframe').elementHandle()).contentFrame();
  await local.waitForFunction(() => document.querySelector('#canvas-file-name').textContent.includes('[demo]'));
  await ask(local, '从直接打开的本地文件提问', '页面模拟回答 2');
  assert.equal((await history(page)).length, 8);
});

test('incremental-stream-and-busy-entry-preserve-draft-and-execute-once', { timeout: 30000 }, async (t) => {
  const { page, requests } = await pageFor(t, { stream: true });
  const a = await open(page, 'local-doc'), b = await open(page, 'local-sheet');
  await open(page, 'local-doc');
  await a.locator('#chat-input').fill('逐步流式输出'); await a.locator('.mic-btn[data-send="chat"]').click();
  await b.waitForFunction(() => document.querySelector('#fr-stream').textContent.includes('第一段') && !document.querySelector('#fr-stream').textContent.includes('第二段'), null, { polling: 50, timeout: 10000 });
  assert(await b.locator('.mic-btn[data-send="chat"]').isDisabled());
  await a.locator('#fr-expand').click();
  await a.locator('#fr-body .preview-open-chat').click();
  await page.waitForFunction(() => document.querySelector('#feed').textContent.includes('第一段'));
  await open(page, 'local-sheet'); await b.locator('#chat-input').fill('处理中保留的草稿'); await b.locator('#chat-input').press('Enter');
  assert.equal(await b.locator('#chat-input').textContent(), '处理中保留的草稿');
  await b.waitForFunction(() => document.querySelector('#fr-stream').textContent.includes('第一段第二段') && !document.querySelector('.mic-btn[data-send="chat"]').disabled);
  assert.equal(requests.length, 1); assert.equal(await a.locator('#fr-stream .ai-block').count(), 1);
  await b.locator('#fr-body .preview-open-chat').click();
  await page.waitForFunction(() => document.querySelector('#feed').textContent.includes('第一段第二段'));
  assert.equal(await page.locator('#feed .me').count(), 4);
});

test('cloud-new-task-does-not-copy-history-or-rebind-source', { timeout: 30000 }, async (t) => {
  const { page, requests } = await pageFor(t), count = (await history(page)).length;
  const cloud = await open(page, 'cloud-report');
  assert(await cloud.locator('#preview-new-task').evaluate((node) => node.hidden));
  await ask(cloud, '当前 tab 的首次分析', '页面模拟回答 1'); const sourceSession = (await history(page))[0];
  await cloud.locator('#chat-input').fill('保留云文档草稿');
  await cloud.locator('#btn-preview-new-task').focus(); await cloud.locator('#btn-preview-new-task').press('Space'); await page.waitForSelector('#view-home:not([hidden])');
  assert.equal((await history(page)).length, count + 1);
  await page.locator('#home-input').fill('独立分析当前附件'); await page.locator('.mic-btn[data-send="home"]').click();
  await page.waitForFunction(() => document.querySelector('#feed').textContent.includes('页面模拟回答 2') && !document.querySelector('.mic-btn[data-send="chat"]').disabled);
  assert.equal(requests[1].messages.length, 2); assert.equal((await history(page)).length, count + 2);
  await open(page, 'cloud-report'); assert.equal(await cloud.locator('#chat-input').textContent(), '保留云文档草稿');
  assert((await cloud.locator('#fr-stream').textContent()).includes('页面模拟回答 1'));
  await cloud.locator('#chat-input').focus(); await cloud.locator('.preview-open-chat:visible').first().click();
  assert.equal(await page.locator('.menu-item[data-session-id].active').getAttribute('data-session-id'), sourceSession);
  await open(page, 'cloud-report'); await close(page, 'cloud-report'); const reopened = await open(page, 'cloud-report');
  assert(await reopened.locator('#preview-new-task').evaluate((node) => node.hidden));
  assert.equal(await reopened.locator('#fr-stream .ai-block').count(), 0);
});

test('reply-modes-attachments-workbench-and-no-mini-selection-retain-behavior', { timeout: 70000 }, async (t) => {
  const { page, requests } = await pageFor(t, { delay: 100 });
  await page.locator('#feed .doc-card[data-document-id="local-doc"]').click(); await page.locator('#btn-canvas-expand').click();
  await ask(page, '普通全屏 mini 提问', '页面模拟回答 1');
  assert(await page.locator('.main').evaluate((node) => node.classList.contains('canvas-full')));
  assert.equal(await page.locator('#feed .me').last().locator('.user-attachment').count(), 0);
  await page.locator('#chat-plus').click(); await page.locator('[data-tool="upload"]').click();
  await page.locator('[data-file="upload-data"]').click(); await page.locator('#mock-file-open').click();
  await ask(page, '使用主动上传的附件', '页面模拟回答 2');
  assert.equal(await page.locator('#feed .me').last().locator('.user-attachment').count(), 1);
  await page.locator('#btn-settings').click(); await page.locator('[data-rmode="A"]').click(); await page.locator('#key-cancel').click();
  await page.locator('#chat-input').fill('A 模式回复'); await page.locator('.mic-btn[data-send="chat"]').click();
  await page.waitForFunction(() => document.querySelector('#feed').textContent.includes('页面模拟回答 3') && !document.querySelector('.mic-btn[data-send="chat"]').disabled);
  assert.equal(await page.locator('.main').evaluate((node) => node.classList.contains('canvas-full')), false);
  await page.locator('#canvas-tabs [data-tab-id="local-doc"] .tab-x').click();
  assert.equal(await page.locator('#canvas-tabs .canvas-workbench-tab.active').count(), 1);
  assert((await page.locator('#canvas-content').textContent()).includes('任务结束'));
  await page.locator('#btn-settings').click(); await page.locator('#preview-composer-switch').locator('..').click();
  assert.equal(await page.locator('#preview-composer-switch').isChecked(), false); await page.locator('#key-cancel').click();
  const frame = await open(page, 'local-doc');
  assert.equal(await frame.locator('#canvas-float-composer').isVisible(), false);
  const before = (await history(page)).length;
  await frame.locator('#btn-preview-add-chat').click(); await page.waitForSelector('#view-home:not([hidden])');
  assert.equal((await history(page)).length, before); assert.equal(await page.locator('#home-attachments .ds-attachment').count(), 1);
  await open(page, 'local-doc'); await frame.evaluate(() => localStorage.setItem('lingxi_sel_mode', 'A'));
  await selectText(frame, '.doc-sheet p'); await frame.locator('#sel-toolbar .st-ai').click(); await frame.locator('#sel-pop-input').fill('无 mini 的选区修改');
  await frame.locator('#sel-pop-add').click(); await page.waitForSelector('#view-home:not([hidden])');
  assert.equal(await page.locator('#home-selection .sel-pill').count(), 1); assert((await page.locator('#home-input').inputValue()).includes('无 mini 的选区修改'));
  await open(page, 'local-doc'); await selectText(frame, '.doc-sheet p'); await frame.locator('#sel-toolbar .st-ai').click();
  await frame.locator('#sel-pop-input').fill('无 mini 直接发送'); await frame.locator('#sel-pop-send').click();
  await page.waitForFunction(() => document.querySelector('.mic-btn[data-send="chat"]').disabled);
  await page.waitForFunction(() => !document.querySelector('.mic-btn[data-send="chat"]').disabled && document.querySelector('#feed').textContent.includes('好的，已修改完成。'), null, { timeout: 30000 });
  assert.equal((await history(page)).length, before + 1);
  assert.equal((await page.evaluate(() => Docspace.makePreviewDoc('local-doc'))).sourceSessionId, 'demo');
  assert((await frame.locator('#canvas-content').textContent()).includes('页面模拟回答 4'));
  assert.equal(requests.length, 4);
});

test('no-key-and-provider-failure-keep-demo-and-cloud-binding-usable', { timeout: 40000 }, async (t) => {
  const { page, requests, context } = await pageFor(t, { key: false });
  await page.locator('#chat-input').fill('未配置 Key 的普通问题'); await page.locator('.mic-btn[data-send="chat"]').click();
  await page.waitForFunction(() => document.querySelector('.mic-btn[data-send="chat"]').disabled);
  await page.waitForFunction(() => !document.querySelector('.mic-btn[data-send="chat"]').disabled);
  assert.equal(requests.length, 0); assert((await page.locator('#feed .answer').last().textContent()).length > 0);
  let failed = 0;
  await context.route('https://dashscope.aliyuncs.com/**', async (route) => { failed++; await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { code: 'test-unavailable' } }) }); });
  await page.evaluate(() => localStorage.setItem('lingxi_bailian_key', 'test-only-intercepted'));
  const count = (await history(page)).length, frame = await open(page, 'cloud-funnel');
  await frame.locator('#chat-input').fill('模拟接口失败后继续'); await frame.locator('.mic-btn[data-send="chat"]').click();
  await frame.waitForFunction(() => document.querySelector('.mic-btn[data-send="chat"]').disabled);
  await frame.waitForFunction(() => !document.querySelector('.mic-btn[data-send="chat"]').disabled);
  assert.equal(failed, 1); assert.equal((await history(page)).length, count + 1);
  assert.equal(await frame.locator('#preview-new-task').evaluate((node) => node.hidden), false);
  assert.deepEqual(await visibleMessageFiles(frame), [1]);
  await frame.locator('#chat-input').fill('失败后继续同一会话'); await frame.locator('.mic-btn[data-send="chat"]').click();
  await frame.waitForFunction(() => document.querySelector('.mic-btn[data-send="chat"]').disabled);
  await frame.waitForFunction(() => !document.querySelector('.mic-btn[data-send="chat"]').disabled);
  assert.equal(failed, 2); assert.equal((await history(page)).length, count + 1);
  assert.deepEqual(await visibleMessageFiles(frame), [1, 0]);
  await close(page, 'cloud-funnel'); const reopened = await open(page, 'cloud-funnel');
  assert.equal(await reopened.locator('#fr-stream .ai-block').count(), 0); assert.equal((await history(page)).length, count + 1);
  assert(await reopened.locator('#preview-new-task').evaluate((node) => node.hidden));
});

test('mini-clears-sent-attachments-and-keeps-attachments-added-during-processing', { timeout: 30000 }, async (t) => {
  const { page, requests } = await pageFor(t, { delay: 2500 });
  const frame = await open(page, 'local-doc');
  async function upload(id) {
    await frame.locator('#chat-plus').click(); await frame.locator('[data-tool="upload"]').click();
    await frame.locator('[data-file="' + id + '"]').click(); await frame.locator('#mock-file-open').click();
  }
  await upload('upload-data'); await frame.locator('#chat-input').fill('带附件发送');
  await frame.locator('.mic-btn[data-send="chat"]').click();
  await frame.waitForFunction(() => document.querySelector('.mic-btn[data-send="chat"]').disabled);
  assert.equal(await frame.locator('#chat-attachments .ds-attachment').count(), 0);
  await upload('upload-image');
  await frame.waitForFunction(() => !document.querySelector('.mic-btn[data-send="chat"]').disabled);
  assert.equal(await frame.locator('#chat-attachments .ds-attachment').count(), 1);
  assert((await frame.locator('#chat-attachments').textContent()).includes('团队协作流程图.svg'));
  assert.equal(requests.length, 1);
  assert(requests[0].messages.at(-1).content.includes('季度经营数据.xlsx'));
  assert.equal(requests[0].messages.at(-1).content.includes('团队协作流程图.svg'), false);
});

test('parent-ai-write-keeps-current-file-and-can-continue-after-switching-back', { timeout: 40000 }, async (t) => {
  const { page, requests } = await pageFor(t, { delay: 100 });
  await page.locator('#feed .doc-card[data-document-id="local-doc"]').click();
  await page.locator('#feed .doc-card[data-document-id="local-sheet"]').click();
  const sheet = await page.locator('#canvas-content').textContent();
  await page.locator('#canvas-tabs [data-tab-id="local-doc"]').click();
  await selectionSend(page, page, 'docx', 'A', () => page.locator('#canvas-tabs [data-tab-id="local-sheet"]').click());
  assert.equal(await page.locator('#canvas-tabs .active').getAttribute('data-tab-id'), 'local-sheet');
  assert.equal(await page.locator('#canvas-content').textContent(), sheet);
  await page.locator('#canvas-tabs [data-tab-id="local-doc"]').click();
  assert((await page.locator('#canvas-content').textContent()).includes('页面模拟回答 1'));
  await page.locator('#chat-input').fill('继续分析修改后的文件'); await page.locator('.mic-btn[data-send="chat"]').click();
  await page.waitForFunction(() => document.querySelector('#feed').textContent.includes('页面模拟回答 2') && !document.querySelector('.mic-btn[data-send="chat"]').disabled);
  assert.equal(requests.length, 2); assert(requests[1].messages[0].content.includes('页面模拟回答 1'));
});

test('cloud-close-during-mini-or-parent-execution-keeps-new-tab-unbound', { timeout: 70000 }, async (t) => {
  const { page, requests } = await pageFor(t, { delay: 3500 });
  for (const owner of ['mini', 'parent']) {
    const cloud = await open(page, 'cloud-funnel');
    if (owner === 'parent') {
      await ask(cloud, '建立这次打开的会话', '页面模拟回答 ' + (requests.length + 1));
      await cloud.locator('#fr-body .preview-open-chat').click();
    }
    const before = (await history(page)).length, number = requests.length + 1;
    const target = owner === 'mini' ? cloud : page;
    await target.locator('#chat-input').fill('关闭前由 ' + owner + ' 执行的请求');
    await target.locator('.mic-btn[data-send="chat"]').click();
    await page.waitForFunction((n) => document.querySelectorAll('.menu-item[data-session-id]').length === n, before + (owner === 'mini' ? 1 : 0));
    const original = (await history(page))[0];
    if (owner === 'parent') await open(page, 'cloud-funnel');
    await close(page, 'cloud-funnel'); const reopened = await open(page, 'cloud-funnel');
    assert.equal(await reopened.locator('#fr-stream .ai-block').count(), 0);
    assert(await reopened.locator('#preview-new-task').evaluate((node) => node.hidden));
    const count = (await history(page)).length;
    await reopened.locator('#chat-input').fill('忙碌时保留的新 tab 草稿'); await reopened.locator('#chat-input').press('Enter');
    await reopened.waitForFunction(() => document.querySelector('#toast').textContent.includes('草稿已保留'));
    assert.equal(await reopened.locator('#chat-input').textContent(), '忙碌时保留的新 tab 草稿');
    assert.equal((await history(page)).length, count);
    await page.locator('.menu-item[data-session-id="' + original + '"]').click();
    await page.waitForFunction((answer) => document.querySelector('#feed').textContent.includes(answer) && !document.querySelector('.mic-btn[data-send="chat"]').disabled, '页面模拟回答 ' + number);
    assert.equal(requests.length, number);
    await open(page, 'cloud-funnel');
    assert.equal(await reopened.locator('#fr-stream .ai-block').count(), 0);
    assert.equal(await reopened.locator('#chat-input').textContent(), '忙碌时保留的新 tab 草稿');
    assert(await reopened.locator('#preview-new-task').evaluate((node) => node.hidden));
    await ask(reopened, '重开后正式提问', '页面模拟回答 ' + (number + 1));
    assert.notEqual((await history(page))[0], original); assert.equal((await history(page)).length, count + 1);
    assert.equal(requests.at(-1).messages.length, 2); assert((await history(page)).includes(original));
    await close(page, 'cloud-funnel');
  }
});

test('cloud-stream-syncs-with-full-chat-within-the-open-tab-only', { timeout: 30000 }, async (t) => {
  const { page, requests } = await pageFor(t, { stream: true });
  const cloud = await open(page, 'cloud-report');
  await cloud.locator('#chat-input').fill('云文档流式分析'); await cloud.locator('.mic-btn[data-send="chat"]').click();
  await cloud.waitForFunction(() => document.querySelector('#fr-stream').textContent.includes('第一段'), null, { polling: 50 });
  const sid = (await history(page))[0]; await cloud.locator('#fr-body .preview-open-chat').click();
  await page.waitForFunction(() => document.querySelector('#feed').textContent.includes('第一段'));
  await open(page, 'cloud-report');
  await cloud.waitForFunction(() => document.querySelector('#fr-stream').textContent.includes('第一段第二段') && !document.querySelector('.mic-btn[data-send="chat"]').disabled);
  assert.equal((await history(page))[0], sid); assert.equal(requests.length, 1);
  await close(page, 'cloud-report'); const reopened = await open(page, 'cloud-report');
  assert.equal(await reopened.locator('#fr-stream .ai-block').count(), 0);
  assert(await reopened.locator('#preview-new-task').evaluate((node) => node.hidden));
  assert((await history(page)).includes(sid));
});

test('cloud-products-from-two-tab-openings-keep-independent-source-folders', { timeout: 50000 }, async (t) => {
  const { page, requests } = await pageFor(t); const products = [];
  for (const text of ['生成PPT', '生成文档']) {
    const cloud = await open(page, 'cloud-report');
    assert.equal(await cloud.locator('#fr-stream .ai-block').count(), 0);
    await cloud.locator('#chat-input').fill(text); await cloud.locator('.mic-btn[data-send="chat"]').click();
    await cloud.waitForSelector('#fr-stream .doc-card');
    await cloud.waitForFunction(() => !document.querySelector('.mic-btn[data-send="chat"]').disabled);
    const key = await cloud.locator('#fr-stream .doc-card').getAttribute('data-document-id');
    const product = await page.evaluate((id) => Docspace.makePreviewDoc(id), key);
    assert.equal(product.sourceSessionId, (await history(page))[0]); products.push(product);
    assert.equal(await page.locator('#ds-tab-' + product.id).count(), 0);
    assert.equal(await page.locator('#ds-tab-cloud-report').count(), 1);
    assert.deepEqual(await visibleMessageFiles(cloud), [1]);
    await close(page, 'cloud-report');
  }
  assert.notEqual(products[0].sourceSessionId, products[1].sourceSessionId);
  for (const product of products) {
    const stored = await page.evaluate((id) => Docspace.makePreviewDoc(id), product.id);
    assert.equal(stored.sourceSessionId, product.sourceSessionId); assert(stored.path.includes(product.sourceSessionId));
    const local = await open(page, product.id); await local.locator('#chat-input').focus(); await local.locator('.preview-open-chat:visible').first().click();
    assert.equal(await page.locator('.menu-item[data-session-id].active').getAttribute('data-session-id'), product.sourceSessionId);
  }
  assert.equal((await page.evaluate(() => Docspace.makePreviewDoc('cloud-report'))).sourceKind, 'cloud');
  assert.equal(requests.length, 0);
});

function modelFiles(request) {
  return JSON.parse(request.messages[0].content.split('文档上下文：\n')[1].split('\n部分文档')[0]);
}
async function uploadInto(frame, id) {
  await frame.locator('#chat-plus').click(); await frame.locator('[data-tool="upload"]').click();
  await frame.locator('[data-file="' + id + '"]').click(); await frame.locator('#mock-file-open').click();
}
async function openFullChat(page, frame, expectedMessage) {
  await frame.locator('#chat-input').focus();
  await frame.locator('.preview-open-chat:visible').first().click();
  await page.waitForFunction((expected) => !document.querySelector('#view-chat').hidden
    && document.querySelector('#feed').textContent.includes(expected), expectedMessage);
}
const visibleMessageFiles = (frame) => frame.locator('#feed .me').evaluateAll((messages) => {
  const counts = new Map();
  messages.forEach((message, index) => {
    const id = message.dataset.messageId?.replace(/-files$/, '') || 'unkeyed-' + index;
    counts.set(id, (counts.get(id) || 0) + message.querySelectorAll('.user-attachment').length);
  });
  return [...counts.values()];
});

test('cloud-source-attachment-only-on-accepted-first-message', { timeout: 50000 }, async (t) => {
  const { page, requests } = await pageFor(t, { delay: 100 }), initial = (await history(page)).length;
  const cloud = await open(page, 'cloud-funnel');
  await cloud.locator('#chat-input').fill('未发送草稿');
  assert.equal(await cloud.locator('#chat-attachments .ds-attachment').count(), 0);
  assert.equal((await history(page)).length, initial);
  await ask(cloud, '首条来源记录', '页面模拟回答 1');
  const first = (await history(page))[0]; assert.deepEqual(await visibleMessageFiles(cloud), [1]);
  await openFullChat(page, cloud, '首条来源记录');
  assert.deepEqual(await visibleMessageFiles(page), [1]);
  await page.locator('#feed .user-attachment').click();
  assert.equal(await page.locator('#canvas-tabs .canvas-tab.active').getAttribute('data-tab-id'), 'cloud-funnel');
  await open(page, 'cloud-funnel');
  const cell = cloud.locator('.et-grid tbody tr td .cell').first();
  await cell.click(); await cell.fill('每轮读取的最新隐式正文'); await cell.press('Enter');
  await ask(cloud, '这次不展示自动附件', '页面模拟回答 2');
  assert.deepEqual(await visibleMessageFiles(cloud), [1, 0]);
  assert(!requests[1].messages.at(-1).content.includes('附带文件：'));
  assert(requests[1].messages[0].content.includes('每轮读取的最新隐式正文'));
  assert.equal(modelFiles(requests[1]).filter((f) => f.id === 'cloud-funnel').length, 1);
  await openFullChat(page, cloud, '这次不展示自动附件');
  await page.locator('.menu-item[data-session-id="demo"]').click();
  await page.locator('.menu-item[data-session-id="' + first + '"]').click();
  assert.deepEqual(await visibleMessageFiles(page), [1, 0]);
  await open(page, 'cloud-funnel'); await close(page, 'cloud-funnel');
  const reopened = await open(page, 'cloud-funnel');
  assert.equal(await reopened.locator('#chat-attachments .ds-attachment').count(), 0);
  assert.equal(await reopened.locator('#fr-stream .ai-block').count(), 0);
  const current = await page.evaluate(() => Docspace.makePreviewDoc('cloud-funnel'));
  await reopened.evaluate((file) => MockFiles.catalog.push({ ...file, topic: file.name }, { ...file, id: 'upload-namesake', topic: '不同身份正文' }), current);
  await uploadInto(reopened, current.id); await uploadInto(reopened, 'upload-namesake');
  assert.equal(await reopened.locator('#chat-attachments .ds-attachment').count(), 2);
  await ask(reopened, '首发与主动附件去重', '页面模拟回答 3');
  assert.deepEqual(await visibleMessageFiles(reopened), [2]);
  assert.equal(modelFiles(requests[2]).filter((f) => f.id === current.id).length, 1);
  assert.equal(modelFiles(requests[2]).filter((f) => f.id === 'upload-namesake').length, 1);
  assert.equal((await history(page)).length, initial + 2); assert.notEqual((await history(page))[0], first);
  assert.equal((await page.evaluate(() => Docspace.makePreviewDoc('cloud-funnel'))).sourceKind, 'cloud');
});

test('local-current-context-shared-session-keeps-explicit-attachments-visible', { timeout: 50000 }, async (t) => {
  const { page, requests } = await pageFor(t, { delay: 100 });
  const a = await open(page, 'local-doc'), b = await open(page, 'local-sheet');
  await open(page, 'local-doc'); await ask(a, '本地首次提问', '页面模拟回答 1');
  assert.equal(await a.locator('#feed .me').last().locator('.user-attachment').count(), 0);
  assert(requests[0].messages[0].content.includes('"id":"local-doc"'));
  await open(page, 'local-sheet'); await ask(b, '同来源另一份文件', '页面模拟回答 2');
  assert(requests[1].messages[0].content.includes('"file":"小米YU7与ModelY焕新版核心数据对比.xlsx","id":"local-sheet"'));
  assert.equal(await b.locator('#feed .me').last().locator('.user-attachment').count(), 0);
  const file = await page.evaluate(() => Docspace.makePreviewDoc('local-sheet'));
  await b.evaluate((doc) => MockFiles.catalog.push({ ...doc, topic: doc.name }), file);
  await uploadInto(b, file.id); assert.equal(await b.locator('#chat-attachments .ds-attachment').count(), 1);
  await ask(b, '主动添加当前文件应显示', '页面模拟回答 3');
  assert.equal(await b.locator('#feed .me').last().locator('.user-attachment').count(), 1);
  assert.equal(modelFiles(requests[2]).filter((f) => f.id === file.id).length, 1);
  await uploadInto(b, file.id); await b.locator('#chat-attachments .ds-attachment-remove').click();
  await ask(b, '移除主动附件仍读取当前文件', '页面模拟回答 4');
  assert.equal(await b.locator('#feed .me').last().locator('.user-attachment').count(), 0);
  assert.equal(modelFiles(requests[3]).filter((f) => f.id === file.id).length, 1);
  await close(page, 'local-sheet'); const reopened = await open(page, 'local-sheet');
  await openFullChat(page, reopened, '移除主动附件仍读取当前文件');
  assert.deepEqual((await visibleMessageFiles(page)).slice(-4), [0, 0, 1, 0]);
  assert.equal(await page.locator('.menu-item[data-session-id].active').getAttribute('data-session-id'), 'demo');
});

test('cloud-first-selection-and-followup-keep-hidden-current-document-context', { timeout: 75000 }, async (t) => {
  const { page, requests } = await pageFor(t, { delay: 100 });
  const cloud = await open(page, 'cloud-report');
  await cloud.locator('.doc-sheet').focus();
  await cloud.locator('.doc-sheet p').first().fill('选区首发前最新文档内容');
  await page.waitForFunction(() => Docspace.cachedDoc('cloud-report').html.includes('选区首发前最新文档内容'));
  await selectionSend(page, cloud, 'docx', 'A');
  assert.deepEqual(await visibleMessageFiles(cloud), [1]);
  assert(requests[0].messages[0].content.includes('选区首发前最新文档内容'), JSON.stringify({ files: modelFiles(requests[0]), target: requests[0].messages[1].content }));
  assert.equal(modelFiles(requests[0]).filter((f) => f.id === 'cloud-report').length, 1);
  await selectionSend(page, cloud, 'docx', 'C');
  assert.deepEqual(await visibleMessageFiles(cloud), [1, 0]);
  assert(requests[1].messages[0].content.includes('页面模拟回答 1'));
  assert(requests[1].messages[1].content.includes('保留数字，口语一点'));
  assert.equal(await cloud.locator('#feed .me').last().locator('.sel-pill').count(), 1);
  await ask(cloud, '读取修改后的当前文件', '页面模拟回答 3');
  assert.deepEqual(await visibleMessageFiles(cloud), [1, 0, 0]);
  assert(requests[2].messages[0].content.includes('页面模拟回答 2'));
  await openFullChat(page, cloud, '读取修改后的当前文件'); assert.deepEqual(await visibleMessageFiles(page), [1, 0, 0]);
});

test('ordinary-fullscreen-mini-switches-implicit-current-file-without-auto-attachments', { timeout: 45000 }, async (t) => {
  const { page, requests } = await pageFor(t, { delay: 100 });
  await page.locator('#feed .doc-card[data-document-id="local-doc"]').click(); await page.locator('#btn-canvas-expand').click();
  await ask(page, '全屏首次仍用隐式当前文件', '页面模拟回答 1');
  assert.equal(await page.locator('#feed .me').last().locator('.user-attachment').count(), 0);
  assert(requests[0].messages[0].content.includes('"id":"local-doc"'));
  await page.locator('#btn-canvas-add').click(); await page.locator('[data-file="upload-data"]').click(); await page.locator('#mock-file-open').click();
  await ask(page, '改为这份表格', '页面模拟回答 2');
  assert.equal(await page.locator('#feed .me').last().locator('.user-attachment').count(), 0);
  assert(requests[1].messages[0].content.includes('"file":"季度经营数据.xlsx","id":"upload-data"'));
  await uploadInto(page, 'upload-image'); await ask(page, '带主动图片附件', '页面模拟回答 3');
  assert.equal(await page.locator('#feed .me').last().locator('.user-attachment').count(), 1);
  assert.equal(modelFiles(requests[2]).find((f) => f.id === 'upload-image').content, '[图片]');
  assert.equal((await history(page))[0], 'demo');
  assert(await page.locator('.main').evaluate((node) => node.classList.contains('canvas-full')));
});
