/* Real Chromium pages and iframe events; model transport is intercepted, never billed. */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');
const root = path.resolve(__dirname, '../..');
const output = path.join(root, 'tests/.artifacts/mini-reply');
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
async function pageFor(t, { key = true, delay = 500, stream = false, mode, streamEnd = 2000 } = {}) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  if (key) await context.addInitScript(() => localStorage.setItem('lingxi_bailian_key', 'test-only-intercepted'));
  if (mode !== undefined) await context.addInitScript((value) => {
    if (localStorage.getItem('lingxi_mini_reply_entry_mode') === null) localStorage.setItem('lingxi_mini_reply_entry_mode', value);
  }, mode);
  const requests = [], errors = [];
  if (stream) {
    await context.exposeBinding('recordStreamRequest', (_, value) => requests.push(value));
    await context.addInitScript((end) => {
      const actualFetch = window.fetch;
      window.fetch = (url, options) => {
        if (!String(url).startsWith('https://dashscope.aliyuncs.com/')) return actualFetch(url, options);
        window.recordStreamRequest(JSON.parse(options.body));
        const encoder = new TextEncoder();
        return Promise.resolve(new Response(new ReadableStream({ start(controller) {
          const enqueue = (data) => controller.enqueue(encoder.encode('data: ' + JSON.stringify(data) + '\n\n'));
          setTimeout(() => enqueue({ choices: [{ delta: { content: '第一段' } }] }), 300);
          setTimeout(() => enqueue({ choices: [{ delta: { content: '第二段' } }] }), 1200);
          setTimeout(() => { enqueue({ choices: [{ delta: {}, finish_reason: 'stop' }] }); controller.enqueue(encoder.encode('data: [DONE]\n\n')); controller.close(); }, end);
        } }), { headers: { 'Content-Type': 'text/event-stream' } }));
      };
    }, streamEnd);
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
  page.setDefaultTimeout(8000);
  t.after(async () => {
    await page.screenshot({ path: path.join(output, t.name.replace(/[^a-zA-Z0-9-]/g, '_') + '.png') }).catch(() => {});
    await context.close(); assert.deepEqual(errors, [], 'No page runtime errors');
  });
  await page.goto(base); await page.waitForSelector('[data-menu-id="docspace"]');
  await page.locator('.menu-item[data-session-id="demo"]').click();
  return { page, requests, errors, context };
}
const history = (page) => page.locator('.menu-item[data-session-id]').evaluateAll((nodes) => nodes.map((node) => node.dataset.sessionId));
async function mode(page, value) {
  await page.locator('#btn-settings').click();
  await page.locator('[data-entry-mode="' + value + '"]').click();
  await page.locator('#key-cancel').click();
}
async function state(frame, expected) {
  try { await frame.waitForFunction((value) => document.querySelector('#btn-mini-reply').dataset.state === value, expected, { timeout: 8000 }); }
  catch (error) {
    console.log('mini state mismatch', expected, await frame.evaluate(() => ({ actual: document.querySelector('#btn-mini-reply').dataset.state,
      expanded: !document.querySelector('#fr-body').hidden, label: document.querySelector('#btn-mini-reply').getAttribute('aria-label'),
      mode: localStorage.getItem('lingxi_mini_reply_entry_mode') })));
    throw error;
  }
}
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

test('entry-default-invalid-and-shared-preference-persist-without-viewing-or-sending', { timeout: 30000 }, async (t) => {
  const { page, context, requests } = await pageFor(t, { mode: 'invalid' });
  let frame = await open(page, 'local-doc');
  assert(!await frame.locator('#fr-bar').isVisible());
  await frame.locator('#chat-input').focus();
  assert(await frame.locator('#fr-bar').isVisible()); assert(!await frame.locator('#btn-mini-reply').isVisible());
  await page.locator('#btn-settings').click();
  assert.equal(await page.locator('[data-entry-mode="bar"]').getAttribute('aria-pressed'), 'true');
  await page.locator('[data-entry-mode="icon"]').click(); await page.locator('#key-cancel').click();
  await frame.locator('#btn-mini-reply').waitFor({ state: 'visible' });
  assert(!await frame.locator('#fr-bar').isVisible()); await state(frame, 'normal');
  const before = await history(page);
  await frame.locator('#btn-mini-reply').click(); await frame.locator('#fr-body .preview-open-chat').click();
  await page.locator('#feed .doc-card[data-document-id="local-doc"]').click();
  await page.locator('#btn-canvas-expand').click();
  await page.locator('#btn-mini-reply').waitFor({ state: 'visible' });
  assert(!await page.locator('#fr-bar').isVisible());
  await page.reload(); frame = await open(page, 'local-doc');
  assert(await frame.locator('#btn-mini-reply').isVisible()); await state(frame, 'normal');
  assert.deepEqual(await history(page), before); assert.equal(requests.length, 0);
  const noPreference = await context.newPage(); await noPreference.goto(base);
  await noPreference.evaluate(() => localStorage.removeItem('lingxi_mini_reply_entry_mode'));
  await noPreference.reload(); const fresh = await open(noPreference, 'local-sheet');
  assert(!await fresh.locator('#fr-bar').isVisible()); await fresh.locator('#chat-input').focus(); assert(await fresh.locator('#fr-bar').isVisible());
});

test('entry-stream-collapse-unread-scheme-switch-and-next-round', { timeout: 30000 }, async (t) => {
  const { page, requests } = await pageFor(t, { mode: 'icon', stream: true });
  const frame = await open(page, 'local-doc');
  await frame.locator('#chat-input').fill('流式第一轮'); await frame.locator('.mic-btn[data-send="chat"]').click();
  await frame.locator('#fr-collapse').click(); await state(frame, 'loading');
  assert(await frame.locator('#btn-mini-reply').isVisible()); assert(!await frame.locator('#btn-mini-reply').isDisabled());
  await frame.locator('#btn-mini-reply').click();
  await frame.waitForFunction(() => document.querySelector('#fr-stream').textContent.includes('第一段'));
  await frame.locator('#fr-collapse').click();
  await frame.locator('#chat-input').fill('后续草稿保留');
  await state(frame, 'unread');
  await mode(page, 'bar'); await frame.locator('#chat-input').focus(); assert(await frame.locator('#fr-bar').isVisible());
  await mode(page, 'icon'); await state(frame, 'unread');
  assert.equal(await frame.locator('#chat-input').textContent(), '后续草稿保留');
  assert.equal(await frame.locator('#fr-stream .ai-block').count(), 1); assert.equal(requests.length, 1);
  await frame.locator('#btn-mini-reply').press('Enter');
  await state(frame, 'normal'); assert.equal(await frame.evaluate(() => document.activeElement.id), 'fr-collapse');
  await frame.locator('#fr-collapse').press('Space'); assert(await frame.locator('#btn-mini-reply').isVisible());
  await frame.locator('.mic-btn[data-send="chat"]').click();
  await state(frame, 'loading');
  await frame.waitForFunction(() => !document.querySelector('.mic-btn[data-send="chat"]').disabled);
  await state(frame, 'normal'); assert(!await frame.locator('#mini-reply-unread').isVisible());
  assert.equal(requests.length, 2);
});

test('entry-viewers-and-full-chat-reading-are-independent', { timeout: 30000 }, async (t) => {
  const { page } = await pageFor(t, { mode: 'icon', delay: 2200 });
  const a = await open(page, 'local-doc'); const b = await open(page, 'local-sheet');
  await open(page, 'local-doc'); await a.locator('#chat-input').fill('多入口未读'); await a.locator('.mic-btn[data-send="chat"]').click();
  await a.locator('#fr-collapse').click();
  await open(page, 'local-sheet'); await b.locator('#fr-collapse').click();
  await state(b, 'unread'); await state(a, 'unread');
  await open(page, 'local-doc'); await a.locator('#btn-mini-reply').click(); await state(a, 'normal'); await state(b, 'unread');
  await a.locator('#fr-body .preview-open-chat').click(); await page.locator('#view-chat').waitFor({ state: 'visible' }); await state(b, 'unread');
  await open(page, 'local-sheet'); await mode(page, 'bar');
  await b.locator('#chat-input').focus();
  await b.locator('#fr-bar .preview-open-chat').click(); await page.locator('#view-chat').waitFor({ state: 'visible' }); await state(b, 'normal');
  await open(page, 'local-sheet'); await mode(page, 'icon'); assert.equal(await b.locator('#btn-mini-reply').getAttribute('data-state'), 'normal');
});

test('entry-hidden-mini-and-hidden-parent-complete-unread-without-ghost-buttons', { timeout: 30000 }, async (t) => {
  const { page } = await pageFor(t, { mode: 'icon', delay: 1800 });
  const frame = await open(page, 'local-doc');
  await frame.locator('#chat-input').fill('隐藏后完成'); await frame.locator('.mic-btn[data-send="chat"]').click();
  await frame.locator('#canvas-float-composer').hover(); await frame.locator('#fc-hide').click();
  await state(frame, 'unread'); assert(!await frame.locator('#btn-mini-reply').isVisible());
  await frame.locator('#canvas-float-showzone').hover(); await frame.locator('#fc-show').click();
  await state(frame, 'normal'); // 展开的最终内容重新实际可见。
  await frame.locator('#fr-collapse').click();
  await frame.locator('#chat-input').fill('离开预览后完成'); await frame.locator('.mic-btn[data-send="chat"]').click();
  await open(page, 'local-sheet'); await state(frame, 'unread');
  await open(page, 'local-doc'); await state(frame, 'normal');
});

test('entry-cloud-reopen-and-local-history-follow-instance-lifecycle', { timeout: 30000 }, async (t) => {
  const { page, requests } = await pageFor(t, { mode: 'icon', delay: 1800 });
  let cloud = await open(page, 'cloud-funnel'); assert(!await cloud.locator('#btn-mini-reply').isVisible());
  await cloud.locator('#chat-input').fill('云文档首次'); await cloud.locator('.mic-btn[data-send="chat"]').click();
  await cloud.locator('#fr-collapse').click(); await state(cloud, 'unread');
  await close(page, 'cloud-funnel'); cloud = await open(page, 'cloud-funnel');
  assert(!await cloud.locator('#btn-mini-reply').isVisible()); assert.equal(await cloud.locator('#fr-stream .ai-block').count(), 0);
  await cloud.locator('#chat-input').fill('云文档新会话'); await cloud.locator('.mic-btn[data-send="chat"]').click();
  await cloud.locator('#fr-collapse').click(); await state(cloud, 'unread'); assert.equal(requests.length, 2);
  let local = await open(page, 'local-doc'); await state(local, 'normal');
  await local.locator('#chat-input').fill('本地产物请求'); await local.locator('.mic-btn[data-send="chat"]').click();
  await local.locator('#fr-collapse').click(); await state(local, 'unread');
  await close(page, 'local-doc'); local = await open(page, 'local-doc'); await state(local, 'normal');
});

test('entry-keyboard-kdesign-and-narrow-outside-buttons', { timeout: 30000 }, async (t) => {
  const { page } = await pageFor(t, { mode: 'icon' }); const frame = await open(page, 'local-doc');
  const button = frame.locator('#btn-mini-reply');
  await button.focus(); assert(await frame.locator('#mini-reply-tip').isVisible());
  assert((await button.evaluate((node) => getComputedStyle(node).outlineStyle)) !== 'none');
  await button.press('Escape'); assert(!await frame.locator('#mini-reply-tip').isVisible());
  await button.press('Space'); assert(await frame.locator('#fr-body').isVisible());
  await frame.locator('#fr-collapse').press('Enter'); assert.equal(await frame.evaluate(() => document.activeElement.id), 'btn-mini-reply');
  const colors = await frame.evaluate(() => { const n = document.createElement('span'); document.body.append(n);
    const values = ['--kd-color-state-hover', '--kd-color-state-pressed'].map((v) => { n.style.background = 'var(' + v + ')'; return getComputedStyle(n).backgroundColor; }); n.remove(); return values; });
  await button.hover(); await frame.waitForFunction((color) => getComputedStyle(document.querySelector('#btn-mini-reply')).backgroundColor === color, colors[0]);
  await page.mouse.down(); await frame.waitForFunction((color) => getComputedStyle(document.querySelector('#btn-mini-reply')).backgroundColor === color, colors[1]); await page.mouse.up();
  await frame.locator('#fr-collapse').click();
  for (const width of [320, 360, 480]) {
    await page.locator('#ds-preview-local-doc').evaluate((node, w) => { node.style.flex = '0 0 ' + w + 'px'; node.style.width = w + 'px'; }, width);
    await frame.waitForFunction(() => document.querySelector('#canvas-panel').classList.contains('mini-narrow'));
    await frame.locator('#chat-input').fill('窄屏输入内容保留');
    await frame.locator('#canvas-float-composer').hover();
    const bounds = await frame.evaluate(() => { const rect = (id) => { const r = document.querySelector(id).getBoundingClientRect(); return { x:r.x, right:r.right, y:r.y, bottom:r.bottom, width:r.width }; };
      return {left:rect('#btn-mini-reply'), composer:rect('.composer.compact'), right:rect('#btn-preview-new-task'), input:rect('#chat-input'), send:rect('.mic-btn[data-send="chat"]'), viewport:innerWidth}; });
    assert(bounds.left.right <= bounds.composer.x - 7, JSON.stringify(bounds)); assert(bounds.composer.right <= bounds.right.x - 7, JSON.stringify(bounds));
    assert(bounds.left.x >= 8 && bounds.right.right <= width - 8, JSON.stringify(bounds)); assert(bounds.input.right <= bounds.composer.right);
    assert(bounds.send.right <= bounds.composer.right); assert.equal(bounds.left.width, 28);
    await button.focus(); const tip = await frame.locator('#mini-reply-tip').boundingBox(); const iframe = await page.locator('#ds-preview-local-doc iframe').boundingBox();
    assert(tip.x >= iframe.x && tip.x + tip.width <= iframe.x + width);
    const composer = await frame.locator('#canvas-float-composer').boundingBox(); assert(tip.y + tip.height <= composer.y - 7);
    await button.press('Enter'); const bubble = await frame.locator('#fr-body').boundingBox();
    assert(bubble.x >= iframe.x && bubble.x + bubble.width <= iframe.x + width); await frame.locator('#fr-collapse').press('Enter');
    await page.screenshot({ path: path.join(output, 'narrow-' + width + '.png'), clip: iframe });
  }
});

test('entry-no-key-provider-failure-and-stream-interruption-finish-loading', { timeout: 45000 }, async (t) => {
  const { page, context, requests } = await pageFor(t, { mode: 'icon', key: false });
  const frame = await open(page, 'cloud-funnel');
  for (const kind of ['no-key', '503', 'interrupted']) {
    if (kind !== 'no-key') {
      await page.locator('#btn-settings').click(); await page.locator('#key-input').fill('test-only-intercepted'); await page.locator('#key-save').click();
      await context.unroute('https://dashscope.aliyuncs.com/**');
      await context.route('https://dashscope.aliyuncs.com/**', (route) => {
        requests.push(route.request().postDataJSON());
        return kind === '503' ? route.fulfill({ status: 503, contentType: 'application/json', body: '{}' }) : route.abort('failed');
      });
    }
    await frame.locator('#chat-input').fill('检查兜底 ' + kind); await frame.locator('.mic-btn[data-send="chat"]').click();
    await frame.locator('#fr-collapse').click(); await state(frame, 'loading');
    await state(frame, 'unread'); assert(await frame.locator('#mini-reply-unread').isVisible());
    await frame.locator('#btn-mini-reply').click(); await state(frame, 'normal');
  }
  assert.equal(requests.length, 2); assert.equal(await frame.locator('#fr-stream .ai-block').count(), 1);
});

test('entry-platform-fullscreen-stream-and-retained-a-mode', { timeout: 30000 }, async (t) => {
  const { page, requests } = await pageFor(t, { mode: 'icon', stream: true });
  await page.locator('.menu-item[data-session-id="demo"]').click(); await page.locator('#feed .doc-card').first().click();
  await page.locator('#btn-canvas-expand').click(); await page.locator('#btn-mini-reply').waitFor({ state: 'visible' });
  await page.locator('#chat-input').fill('平台全屏请求'); await page.locator('.mic-btn[data-send="chat"]').click();
  await page.locator('#fr-collapse').click(); await state(page, 'loading'); await state(page, 'unread');
  await page.locator('#btn-mini-reply').click(); await state(page, 'normal');
  await page.locator('#fr-collapse').click();
  await page.locator('#btn-settings').click(); await page.locator('[data-rmode="A"]').click(); await page.locator('#key-cancel').click();
  await page.locator('#chat-input').fill('平台 A 请求'); await page.locator('.mic-btn[data-send="chat"]').click();
  await page.waitForFunction(() => !document.querySelector('.main').classList.contains('canvas-full'));
  assert(!await page.locator('#btn-mini-reply').isVisible());
  await page.waitForFunction(() => !document.querySelector('.mic-btn[data-send="chat"]').disabled);
  assert.equal(requests.length, 2);
});

test('entry-mixed-selection-attachment-draft-survives-switch-and-narrow-layout', { timeout: 30000 }, async (t) => {
  const { page, requests } = await pageFor(t, { mode: 'icon' }); const frame = await open(page, 'local-doc');
  await frame.locator('.doc-sheet p').first().scrollIntoViewIfNeeded();
  await frame.evaluate(() => { const range = document.createRange(); range.selectNodeContents(document.querySelector('.doc-sheet p'));
    const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range); document.dispatchEvent(new Event('selectionchange')); });
  await frame.locator('#sel-toolbar .st-ai').click(); await frame.locator('#sel-pop-input').fill('保留数字'); await frame.locator('#sel-pop-add').click();
  await frame.locator('#chat-plus').click(); await frame.locator('[data-tool="upload"]').click();
  await frame.locator('[data-file="upload-data"]').click(); await frame.locator('#mock-file-open').click();
  const draft = await frame.locator('#chat-input').innerHTML();
  await mode(page, 'bar'); await mode(page, 'icon');
  assert.equal(await frame.locator('#chat-input').innerHTML(), draft); assert.equal(await frame.locator('#chat-input .sel-pill').count(), 1);
  assert.equal(await frame.locator('#chat-attachments .ds-attachment').count(), 1); assert.equal(requests.length, 0);
  await mode(page, 'bar'); await frame.locator('#chat-input').focus(); await frame.locator('#fr-label').click();
  await frame.locator('#canvas-file-name').click(); assert(!await frame.locator('#fr-body').isVisible());
  await frame.locator('#chat-input').focus(); assert(await frame.locator('#fr-body').isVisible());
  assert.equal(await frame.locator('#chat-input').innerHTML(), draft);
  await page.locator('#ds-preview-local-doc').evaluate((node) => { node.style.flex = '0 0 320px'; });
  await frame.waitForFunction(() => document.querySelector('#canvas-panel').classList.contains('mini-narrow'));
  const fits = await frame.evaluate(() => { const composer = document.querySelector('.composer.compact').getBoundingClientRect();
    return [...document.querySelectorAll('#chat-input,#chat-input .sel-pill,#chat-attachments .ds-attachment,.mic-btn[data-send="chat"]')]
      .every((node) => { const r=node.getBoundingClientRect(); return r.x >= composer.x && r.right <= composer.right + 1; }); });
  assert(fits); await page.screenshot({ path: path.join(output, 'mixed-draft-320.png') });
  assert(await frame.locator('#fr-expand').isVisible()); await frame.locator('#fr-label').click();
  assert(!await frame.locator('#fr-body').isVisible());
});

test('entry-short-viewport-zoom-and-accessibility-tree', { timeout: 30000 }, async (t) => {
  const { page } = await pageFor(t, { mode: 'icon' }); const frame = await open(page, 'local-doc');
  await page.setViewportSize({ width: 1000, height: 500 });
  await frame.locator('#btn-mini-reply').focus();
  const tree = await frame.locator('#chat-composer-wrap').ariaSnapshot();
  fs.writeFileSync(path.join(output, 'accessibility.txt'), tree);
  assert(tree.includes('button "查看最近回复"')); fs.writeFileSync(path.join(output, 'accessibility.txt'), tree);
  await frame.locator('#btn-mini-reply').press('Enter');
  const bubble = await frame.locator('#fr-body').boundingBox(); assert(bubble.y >= 0);
  assert(await frame.locator('#fr-collapse').isVisible()); await frame.locator('#fr-collapse').click();
  // 1440×1000 物理画面在 200% 下对应 720×500 逻辑视口及 2 倍像素比。
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 720, height: 500, deviceScaleFactor: 2, mobile: false });
  assert.deepEqual(await page.evaluate(() => [innerWidth, devicePixelRatio]), [720, 2]);
  await frame.locator('#btn-mini-reply').click(); await frame.locator('#fr-collapse').click();
  const zoomFits = await frame.evaluate(() => {
    const left = document.querySelector('#btn-mini-reply').getBoundingClientRect(), right = document.querySelector('#btn-preview-new-task').getBoundingClientRect();
    return left.x >= 8 && right.right <= innerWidth - 8;
  });
  assert(zoomFits);
  const zoomCapture = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false, fromSurface: true });
  fs.writeFileSync(path.join(output, 'zoom-200.png'), Buffer.from(zoomCapture.data, 'base64'));
  await cdp.send('Emulation.clearDeviceMetricsOverride');
  await page.locator('#btn-settings').click();
  assert.equal(await page.locator('#key-mask [role="dialog"] .kd-modal-body-card').count(), 1);
  await page.waitForFunction(() => getComputedStyle(document.querySelector('#key-mask .kd-modal-content')).opacity === '1');
  const style = await page.locator('#key-mask .kd-modal-content').evaluate((n) => ({ background:getComputedStyle(n).backgroundColor, width:n.getBoundingClientRect().width }));
  assert.equal(style.width, 480); assert(style.background !== 'rgba(0, 0, 0, 0)');
  await page.screenshot({ path: path.join(output, 'settings-short.png') });
  await page.keyboard.press('Escape'); assert(!await page.locator('#key-mask').isVisible());
});

async function barSurface(page, kind) {
  if (kind === 'docspace') return open(page, 'local-doc');
  await page.locator('.menu-item[data-session-id="demo"]').click();
  await page.locator('#feed .doc-card[data-document-id="local-doc"]').click();
  await page.locator('#btn-canvas-expand').click();
  return page;
}
const finished = (frame) => frame.waitForFunction(() => !document.querySelector('.mic-btn[data-send="chat"]').disabled
  && document.querySelector('#btn-mini-reply').dataset.state !== 'loading', null, {timeout:20000});

test('bar-empty-hover-region-keyboard-and-owned-picker', { timeout: 30000 }, async (t) => {
  const { page, requests } = await pageFor(t, { mode: 'bar' });
  const frame = await open(page, 'cloud-funnel');
  await frame.locator('#chat-input').hover(); assert(!await frame.locator('#fr-bar').isVisible());
  await frame.locator('#chat-input').focus();
  assert.equal(await frame.locator('#fr-label').textContent(), '最近的对话');
  assert(await frame.locator('#fr-expand').isDisabled());
  await frame.locator('[data-composer-plus="chat"]').click();
  await frame.locator('[data-tool="upload"]').click();
  await frame.locator('#mock-file-list [data-file]').first().focus();
  assert(await frame.locator('#fr-bar').isVisible());
  await frame.locator('#mock-file-cancel').click();
  assert(await frame.locator('#fr-bar').isVisible());
  await frame.locator('#canvas-file-name').click();
  assert(!await frame.locator('#fr-bar').isVisible());
  const local = await open(page, 'local-doc');
  await local.locator('#chat-input').focus(); await local.locator('#fr-expand').press('Enter');
  assert(await local.locator('#fr-body').isVisible());
  await local.locator('#fr-stream').evaluate((node) => { const r=document.createRange();r.selectNodeContents(node);getSelection().removeAllRanges();getSelection().addRange(r); });
  await local.locator('#fr-stream').click();
  await local.locator('#fr-body').evaluate((node) => node.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 20 })));
  assert(await local.locator('#fr-body').isVisible());
  await local.locator('#fr-collapse').press('Enter');
  assert.equal(await local.evaluate(() => document.activeElement.id), 'fr-expand');
  await local.locator('#canvas-file-name').evaluate((node) => { node.tabIndex=0;node.focus(); });
  assert(!await local.locator('#fr-bar').isVisible()); assert.equal(requests.length, 0);
});

for (const kind of ['docspace', 'platform']) {
  test('bar-' + kind + '-stream-choice-completion-hold-and-hidden-wake', { timeout: 40000 }, async (t) => {
    const { page, requests } = await pageFor(t, { mode: 'bar', stream: true, streamEnd: 3200 });
    const frame = await barSurface(page, kind);
    assert(!await frame.locator('#fr-bar').isVisible());
    await frame.locator('#chat-input').fill('收起时发起新请求');
    await frame.locator('.mic-btn[data-send="chat"]').click(); await state(frame, 'loading');
    assert.equal(await frame.locator('#fr-label').textContent(), '正在处理中');
    assert(!await frame.locator('#fr-body').isVisible());
    await frame.waitForFunction(() => document.querySelector('#fr-stream').textContent.includes('第一段'));
    assert(!await frame.locator('#fr-body').isVisible());
    await frame.locator('#fr-label').click();
    await frame.locator('#canvas-file-name').click();
    assert(await frame.locator('#fr-bar').isVisible()); assert(await frame.locator('#fr-body').isVisible());
    await frame.locator('#fr-collapse').click();
    await frame.locator('#chat-input').fill('未发送草稿保留');
    await frame.waitForFunction(() => document.querySelector('#fr-stream').textContent.includes('第二段'));
    assert(!await frame.locator('#fr-body').isVisible());
    await finished(frame); await frame.locator('#fr-body').waitFor({ state: 'visible' });
    await page.screenshot({path:path.join(output,'bar-'+kind+'-expanded.png')});
    assert.equal(await frame.evaluate(() => document.activeElement.id), 'chat-input');
    assert.equal(await frame.locator('#chat-input').textContent(), '未发送草稿保留');
    await frame.locator('#canvas-file-name').click(); assert(await frame.locator('#fr-body').isVisible());
    // 已展开时开始下一轮：切换到新任务内容，保持展开。
    await frame.locator('#chat-input').fill('展开时发起新请求');
    await frame.locator('.mic-btn[data-send="chat"]').click(); await state(frame, 'loading');
    assert(await frame.locator('#fr-body').isVisible());
    await frame.locator('#canvas-float-composer').hover(); await frame.locator('#fc-hide').click();
    assert(!await frame.locator('#fr-bar').isVisible());
    assert.equal(await frame.locator('#chat-input').evaluate((node) => node.closest('[inert]') !== null), true);
    await finished(frame); await frame.locator('#fr-body').waitFor({ state: 'visible' });
    assert(await frame.locator('#canvas-float-composer').isVisible());
    assert(!await frame.locator('#canvas-float-composer').evaluate((node) => node.classList.contains('fc-hidden')));
    if (kind === 'platform') assert.equal(await frame.evaluate(() => localStorage.getItem('lingxi_mini_visible_chat_demo-user')), 'visible');
    await frame.locator('#fr-collapse').click(); await frame.locator('#canvas-file-name').click();
    assert(!await frame.locator('#fr-bar').isVisible());
    await frame.locator('#chat-input').focus(); assert(await frame.locator('#fr-bar').isVisible());
    assert(!await frame.locator('#fr-body').isVisible()); assert.equal(requests.length, 2);
  });
}

test('bar-lifecycle-reopen-while-processing-history-cloud-and-disabled-mini', { timeout: 40000 }, async (t) => {
  const {page}=await pageFor(t,{mode:'bar',delay:1800});
  let local=await open(page,'local-doc');
  await local.locator('#chat-input').fill('关闭后恢复正在处理'); await local.locator('.mic-btn[data-send="chat"]').click(); await state(local,'loading');
  await close(page,'local-doc'); local=await open(page,'local-doc'); await state(local,'loading');
  assert(!await local.locator('#fr-body').isVisible());
  await finished(local); await local.locator('#fr-body').waitFor({state:'visible'});
  await close(page,'local-doc'); local=await open(page,'local-doc');
  assert(!await local.locator('#fr-bar').isVisible()); assert(!await local.locator('#fr-body').isVisible());
  let cloud=await open(page,'cloud-funnel');
  await cloud.locator('#chat-input').fill('关闭云文档不唤起新入口'); await cloud.locator('.mic-btn[data-send="chat"]').click(); await state(cloud,'loading');
  await close(page,'cloud-funnel'); cloud=await open(page,'cloud-funnel');
  await page.waitForFunction(()=>!document.querySelector('.ds-preview[data-retired="true"]'));
  assert.equal(await cloud.locator('#fr-stream .ai-block').count(),0); assert(!await cloud.locator('#fr-bar').isVisible());
  await open(page,'local-doc'); await local.locator('#chat-input').fill('关闭 mini 方案期间完成'); await local.locator('.mic-btn[data-send="chat"]').click(); await state(local,'loading');
  await page.locator('#btn-settings').click(); await page.locator('label.kd-switch').click(); await page.locator('#key-cancel').click();
  await finished(local); assert(!await local.locator('#canvas-float-composer').isVisible()); assert(!await local.locator('#fr-body').isVisible());
  await page.locator('#btn-settings').click(); await page.locator('label.kd-switch').click(); await page.locator('#key-cancel').click();
  assert(!await local.locator('#fr-body').isVisible());
});

test('bar-narrow-layout-scheme-switch-preserves-content-and-does-not-replay', {timeout:30000}, async(t)=>{
  const {page,requests}=await pageFor(t,{mode:'bar'}); const frame=await open(page,'local-doc');
  await ask(frame,'窄屏回复检查','页面模拟回答 1');
  await frame.locator('#chat-input').fill('保持草稿');
  await mode(page,'icon'); assert(await frame.locator('#fr-body').isVisible());
  await mode(page,'bar'); assert(await frame.locator('#fr-body').isVisible());
  for(const width of [320,360,480]) {
    await page.locator('#ds-preview-local-doc').evaluate((node,w)=>{node.style.flex='0 0 '+w+'px';node.style.width=w+'px';},width);
    await frame.waitForFunction(()=>document.querySelector('#canvas-panel').classList.contains('mini-narrow'));
    const fits=await frame.evaluate(()=>['#fr-bar','#fr-body','#fr-expand','#chat-input','.mic-btn[data-send="chat"]'].every(s=>{
      const r=document.querySelector(s).getBoundingClientRect();return r.left>=0&&r.right<=innerWidth+1&&r.top>=0;
    })); assert(fits);
  }
  await page.screenshot({path:path.join(output,'bar-expanded-480.png')});
  await frame.locator('#fr-collapse').click(); await mode(page,'icon'); await mode(page,'bar');
  await frame.locator('#chat-input').focus(); assert(!await frame.locator('#fr-body').isVisible());
  await mode(page,'icon'); await frame.locator('#btn-mini-reply').click();
  await mode(page,'bar'); await frame.locator('#chat-input').focus();
  assert(!await frame.locator('#fr-body').isVisible(), 'icon opening does not overwrite existing bar memory');
  await frame.locator('#fr-label').click(); await mode(page,'icon'); await frame.locator('#fr-collapse').click();
  await mode(page,'bar'); await frame.locator('#chat-input').focus();
  assert(await frame.locator('#fr-body').isVisible(), 'icon collapse does not overwrite bar memory');
  assert.equal(await frame.locator('#chat-input').textContent(),'保持草稿'); assert.equal(requests.length,1);
});

test('bar-viewers-share-start-choice-complete-in-background-and-dedupe', { timeout: 40000 }, async (t) => {
  const { page, requests } = await pageFor(t, { mode: 'bar', delay: 1500 });
  const a=await open(page,'local-doc'), b=await open(page,'local-sheet');
  await b.evaluate(() => window.addEventListener('message', (event) => {
    if(event.data?.type==='session-sync') window.lastTestSession=event.data.session;
    if(event.data?.type==='preview-visibility') window.lastTestVisibility=event.data;
  }));
  await open(page,'local-doc'); await ask(a,'第一轮同步结果','页面模拟回答 1');
  assert(await a.locator('#fr-body').isVisible());
  assert.equal(await b.locator('#fr-body').evaluate(node=>node.hidden), false);
  await a.locator('#fr-collapse').click();
  await b.waitForFunction(()=>document.querySelector('#fr-body').hidden);
  await state(b, 'unread');
  await a.locator('#chat-input').fill('第二轮同步请求'); await a.locator('.mic-btn[data-send="chat"]').click(); await state(a,'loading');
  await state(b,'loading');
  const processing=await b.evaluate(()=>window.lastTestSession);
  await page.evaluate((s)=>Docspace.updatePreviewSession(s),processing);
  assert(!await a.locator('#fr-body').isVisible());
  assert.equal(await b.locator('#fr-body').evaluate(node=>node.hidden), true);
  await a.locator('#canvas-float-composer').hover(); await a.locator('#fc-hide').click();
  await open(page,'local-sheet'); await b.locator('#chat-input').fill('B 自己的草稿');
  await finished(b); assert(await b.locator('#fr-body').isVisible());
  await open(page,'local-doc'); assert(await a.locator('#fr-body').isVisible());
  await a.locator('#fr-collapse').click();
  const snapshot=await b.evaluate(()=>window.lastTestSession);
  await page.evaluate((s)=>Docspace.updatePreviewSession({...s,revision:s.revision+100}),snapshot);
  await page.evaluate((s)=>Docspace.updatePreviewSession({...s,revision:s.revision-1,streaming:true}),processing);
  await b.evaluate(()=>{ if(window.lastTestVisibility) window.dispatchEvent(new MessageEvent('message',{
    source:parent,data:window.lastTestVisibility
  })); });
  await a.waitForTimeout(100); assert(!await a.locator('#fr-body').isVisible());
  await open(page,'local-sheet'); assert.equal(await b.locator('#chat-input').textContent(),'B 自己的草稿');
  await b.locator('#chat-input').focus(); assert(!await b.locator('#fr-body').isVisible()); assert.equal(requests.length,2);
});

for (const kind of ['docspace', 'platform']) {
  test('bar-' + kind + '-body-click-blur-memory-and-keyboard', { timeout: 25000 }, async (t) => {
    const { page, requests } = await pageFor(t, { mode: 'bar' });
    const frame = await barSurface(page, kind);
    await frame.locator('#chat-input').fill('草稿保留');
    await frame.locator('#fr-label').click();
    assert(await frame.locator('#fr-body').isVisible());
    await frame.locator('#canvas-file-name').click();
    assert(!await frame.locator('#fr-bar').isVisible()); assert(!await frame.locator('#fr-body').isVisible());
    await frame.locator('#chat-input').focus();
    assert(await frame.locator('#fr-body').isVisible());
    if (kind === 'docspace') {
      await page.locator('#btn-settings').click();
      assert(!await frame.locator('#fr-bar').isVisible(), 'leaving the iframe interaction region hides ordinary viewing');
      await page.locator('#key-cancel').click(); await frame.locator('#chat-input').focus();
      assert(await frame.locator('#fr-body').isVisible());
    }
    // 长条留白与独立箭头各只切换一次。
    await frame.locator('#fr-bar').click({ position: { x: 8, y: 8 } });
    assert(!await frame.locator('#fr-body').isVisible());
    await frame.locator('#canvas-file-name').click(); await frame.locator('#chat-input').focus();
    assert(!await frame.locator('#fr-body').isVisible());
    await frame.locator('#fr-expand').press('Space'); assert(await frame.locator('#fr-body').isVisible());
    assert.equal(await frame.locator('#fr-expand').getAttribute('aria-expanded'), 'true');
    await frame.locator('#canvas-file-name').click(); await frame.locator('#chat-input').focus();
    assert(await frame.locator('#fr-body').isVisible());
    await frame.locator('#canvas-float-composer').hover(); await frame.locator('#fc-hide').click();
    assert(!await frame.locator('#fr-body').isVisible());
    await frame.locator('#fc-show').click(); await frame.locator('#chat-input').focus();
    assert(await frame.locator('#fr-body').isVisible());
    assert.equal(await frame.locator('#chat-input').textContent(), '草稿保留'); assert.equal(requests.length, 0);
  });
}

test('bar-session-memory-reopen-platform-isolation-refresh-and-ui-protocol', { timeout: 35000 }, async (t) => {
  const { page, requests } = await pageFor(t, { mode: 'bar' });
  let a = await open(page, 'local-doc');
  await a.locator('#chat-input').focus(); await a.locator('#fr-label').click();
  await a.locator('#canvas-file-name').click();
  await close(page, 'local-doc'); a = await open(page, 'local-doc');
  await a.locator('#chat-input').focus(); assert(await a.locator('#fr-body').isVisible());
  const b = await open(page, 'local-sheet');
  await b.locator('#chat-input').fill('B 独立草稿'); assert(await b.locator('#fr-body').isVisible());
  await b.evaluate(() => {
    window.barRpc = (type, payload) => new Promise((resolve) => {
      const callId = 'test-' + Math.random();
      const listener = (event) => { if (event.source === parent && event.data?.callId === callId) {
        removeEventListener('message', listener); resolve(event.data.result);
      } };
      addEventListener('message', listener); parent.postMessage({ channel: 'lingxi-docspace', type, callId, ...payload }, '*');
    });
  });
  const current = await b.evaluate(() => barRpc('bar-reply-view-read', { sessionId: 'demo', expanded: false }));
  assert(current.accepted); assert(current.view.expanded);
  const closed = await b.evaluate(() => barRpc('bar-reply-view-update', { sessionId: 'demo', expanded: false, operationId: 'duplicate' }));
  const duplicate = await b.evaluate(() => barRpc('bar-reply-view-update', { sessionId: 'demo', expanded: true, operationId: 'duplicate' }));
  assert.deepEqual(duplicate, closed);
  await b.evaluate((view) => dispatchEvent(new MessageEvent('message', { source: parent,
    data: { channel: 'lingxi-docspace', type: 'bar-reply-view-sync', view } })), current.view);
  assert(!await b.locator('#fr-body').isVisible());
  const invalid = await b.evaluate(() => barRpc('bar-reply-view-update', { sessionId: 'other-session', expanded: true, operationId: 'invalid' }));
  assert.equal(invalid.accepted, false);
  await open(page, 'local-doc'); await a.locator('#chat-input').focus(); assert(!await a.locator('#fr-body').isVisible());
  await a.locator('#fr-label').click();
  const platform = await barSurface(page, 'platform');
  await platform.locator('#chat-input').focus(); assert(await platform.locator('#fr-body').isVisible());
  await platform.locator('#fr-label').click();
  await open(page, 'local-sheet'); await b.locator('#chat-input').focus(); assert(!await b.locator('#fr-body').isVisible());
  assert.equal(await b.locator('#chat-input').textContent(), 'B 独立草稿');
  const cloud = await open(page, 'cloud-funnel'); await cloud.locator('#chat-input').focus();
  assert(await cloud.locator('#fr-expand').isDisabled()); assert.equal(await cloud.locator('#fr-stream .ai-block').count(), 0);
  await ask(cloud, '独立云会话', '页面模拟回答 1');
  assert(await cloud.locator('#fr-body').isVisible());
  await open(page, 'local-doc'); await a.locator('#chat-input').focus(); assert(!await a.locator('#fr-body').isVisible());
  await a.locator('#fr-label').click(); await page.reload();
  a = await open(page, 'local-doc'); await a.locator('#chat-input').focus(); assert(!await a.locator('#fr-body').isVisible());
  assert.equal(requests.length, 1); assert(!JSON.stringify(requests).includes('viewRevision'));
});

for (const kind of ['docspace', 'platform']) {
  test('bar-' + kind + '-fixed-generation-and-selection-preserve-start', { timeout: 45000 }, async (t) => {
    const { page, requests } = await pageFor(t, { mode: 'bar' });
    const frame=await barSurface(page,kind);
    await frame.locator('#chat-input').fill('生成PPT'); await frame.locator('.mic-btn[data-send="chat"]').click();
    await state(frame,'loading'); assert(!await frame.locator('#fr-body').isVisible());
    await finished(frame); await frame.locator('#fr-body .doc-card').waitFor({state:'visible'});
    await frame.locator('#chat-input').fill('生成PPT'); await frame.locator('.mic-btn[data-send="chat"]').click();
    await state(frame,'loading'); assert(await frame.locator('#fr-body').isVisible());
    await finished(frame);
    await frame.locator('#fr-collapse').click();
    for(const expanded of [false,true]) {
      await frame.locator('.doc-sheet p').first().scrollIntoViewIfNeeded();
      await frame.evaluate(()=>{const range=document.createRange();range.selectNodeContents(document.querySelector('.doc-sheet p'));
        getSelection().removeAllRanges();getSelection().addRange(range);document.dispatchEvent(new Event('selectionchange'));});
      await frame.locator('#sel-toolbar .st-ai').click(); await frame.locator('#sel-pop-input').fill('保留数字并精简');
      await frame.locator('#sel-pop-add').click(); await frame.locator('.mic-btn[data-send="chat"]').click();
      await state(frame,'loading'); assert.equal(await frame.locator('#fr-body').isVisible(),expanded);
      await finished(frame); await frame.locator('#fr-body').waitFor({state:'visible'});
      assert((await frame.locator('#fr-stream').textContent()).includes('好的，已修改完成'));
    }
    assert.equal(requests.length,2,'Fixed generation does not call the model; each selection executes once');
  });
  test('bar-' + kind + '-fallback-empty-termination-and-next-task', { timeout: 60000 }, async (t) => {
    const { page, context }=await pageFor(t,{mode:'bar',key:false});
    const frame=await barSurface(page,kind);
    for(const fallback of ['no-key','503','interrupted']) {
      if(fallback!=='no-key') {
        await page.locator('#btn-settings').click(); await page.locator('#key-input').fill('test-only-intercepted'); await page.locator('#key-save').click();
        await context.unroute('https://dashscope.aliyuncs.com/**');
        await context.route('https://dashscope.aliyuncs.com/**',(route)=>fallback==='503'
          ? route.fulfill({status:503,contentType:'application/json',body:'{}'}) : route.abort('failed'));
      }
      await frame.locator('#chat-input').fill('检查长条兜底 '+fallback); await frame.locator('.mic-btn[data-send="chat"]').click();
      await state(frame,'loading'); assert(!await frame.locator('#fr-body').isVisible());
      await finished(frame); await frame.locator('#fr-body').waitFor({state:'visible'}); await frame.locator('#fr-collapse').click();
    }
    await frame.evaluate(()=>{window.savedTestBuilder=window.buildReply;window.buildReply=()=>{throw Error('simulated result construction failure');};});
    await frame.locator('#chat-input').fill('无结果异常终止'); await frame.locator('.mic-btn[data-send="chat"]').click();
    await frame.waitForFunction(()=>document.querySelector('#toast').textContent.includes('未能完成'));
    await finished(frame); assert(!await frame.locator('#fr-body').isVisible());
    assert.equal(await frame.locator('#fr-label').textContent(),'最近的对话');
    assert.equal(await frame.locator('#status-text').textContent(),'灵犀已就绪');
    assert((await frame.locator('#toast').textContent()).includes('未能完成'));
    // 无结果结束也保留展开记忆，并可继续查看上一条有效历史。
    await frame.locator('#fr-label').click(); assert(await frame.locator('#fr-body').isVisible());
    await frame.evaluate(()=>{ document.querySelector('#toast').textContent=''; });
    await frame.locator('#chat-input').fill('展开记忆下无结果终止'); await frame.locator('.mic-btn[data-send="chat"]').click();
    await frame.waitForFunction(()=>document.querySelector('#toast').textContent.includes('未能完成'));
    await finished(frame); assert(await frame.locator('#fr-body').isVisible());
    await frame.evaluate(()=>{window.buildReply=window.savedTestBuilder;delete window.savedTestBuilder;});
    await frame.locator('#chat-input').fill('异常后的下一轮'); await frame.locator('.mic-btn[data-send="chat"]').click();
    await finished(frame); await frame.locator('#fr-body').waitFor({state:'visible'});
  });
}
