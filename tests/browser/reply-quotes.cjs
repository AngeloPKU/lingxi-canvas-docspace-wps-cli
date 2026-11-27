/* Page-level interactions with intercepted API transport; no model quota used. */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { chromium } = require('playwright');
const root = path.resolve(__dirname, '../..'), output = path.join(root, 'tests/.artifacts/reply-quotes');
let browser, server, base;
before(async () => {
  fs.mkdirSync(output, { recursive: true });
  server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost'), file = path.resolve(root, '.' + decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname));
    if (!file.startsWith(root + path.sep)) { res.writeHead(404).end(); return; }
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404).end(); return; }
      res.setHeader('Content-Type', ({ '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' })[path.extname(file)] || 'application/octet-stream'); res.end(data);
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve)); base = 'http://127.0.0.1:' + server.address().port;
  browser = await chromium.launch({ headless: true, ...(process.env.CANVAS_BROWSER_PATH ? { executablePath: process.env.CANVAS_BROWSER_PATH } : {}) });
});
after(async () => { await browser?.close(); if (server) await new Promise((resolve) => server.close(resolve)); });
async function setup(t, { fixture, delay = 100, historyRounds = 0 } = {}) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, permissions: ['clipboard-read', 'clipboard-write'] });
  await context.addInitScript(() => localStorage.setItem('lingxi_bailian_key', 'test-intercepted'));
  const requests = [], errors = [];
  if (fixture) await context.route('**/js/data.js*', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, body: await response.text() + '\nDEMO_SEED.messages.push(' + JSON.stringify({ id: 'quote-fixture', role: 'ai', reply: { stepsHead: '回答已完成', steps: [], answer: fixture, reco: [] } })
      + ');for(let i=0;i<' + historyRounds + ';i++)DEMO_SEED.messages.push({role:"user",text:"后续问题"+i},{role:"ai",reply:{stepsHead:"完成",steps:[],answer:"后续回答"+i,reco:[]}});' });
  });
  await context.route('https://dashscope.aliyuncs.com/**', async (route) => {
    requests.push(route.request().postDataJSON()); await new Promise((resolve) => setTimeout(resolve, delay));
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ choices: [{ message: { content: '引用追问模拟回答' }, finish_reason: 'stop' }] }) });
  });
  const page = await context.newPage(); page.on('pageerror', (e) => errors.push(e.message)); page.setDefaultTimeout(8000);
  t.after(async () => { await page.screenshot({ path: path.join(output, t.name + '.png') }).catch(() => {}); await context.close(); assert.deepEqual(errors, []); });
  await page.goto(base); await page.waitForSelector('#feed .answer'); return { page, context, requests };
}
async function select(page, index = 0, start = 0, end = 32) {
  const answer = page.locator('#feed .answer').nth(index); await answer.scrollIntoViewIfNeeded();
  const text = await answer.evaluate((node, { start, end }) => {
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT), nodes = []; let textNode;
    while ((textNode = walker.nextNode())) nodes.push(textNode);
    const point = (at) => { for (const current of nodes) { if (at <= current.length) return [current, at]; at -= current.length; } return [nodes.at(-1), nodes.at(-1).length]; };
    const range = document.createRange(); range.setStart(...point(start)); range.setEnd(...point(Math.min(end, node.textContent.length)));
    const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range); return selection.toString().trim();
  }, { start, end });
  await page.waitForSelector('#reply-quote-toolbar:not([hidden])'); return text;
}
async function openNote(page, index, start, end) { const text = await select(page, index, start, end); await page.locator('#reply-quote-toolbar button').click(); await page.locator('#reply-quote-popover').waitFor({ state: 'visible' }); return text; }
async function add(page, index, start, end) { const text = await openNote(page, index, start, end); await page.locator('#reply-quote-done').click(); return text; }
async function send(page) {
  await page.locator('.mic-btn[data-send="chat"]').click();
  await page.waitForFunction(() => !document.querySelector('.mic-btn[data-send="chat"]').disabled && document.querySelector('#feed .ai-block:last-child .answer')?.textContent.includes('引用追问模拟回答'));
}
function serialized(request) { return JSON.parse(request.messages.at(-1).content.split('消息内容（按用户排列顺序）：\n')[1]); }

test('caret-insertion-and-unsent-source-highlight-preserve-draft', async (t) => {
  const { page, requests } = await setup(t); await page.locator('#chat-input').fill('前文后文');
  await page.locator('#chat-input').press('Home'); await page.locator('#chat-input').press('ArrowRight'); await page.locator('#chat-input').press('ArrowRight');
  const sourceText = await page.locator('#feed .answer').first().textContent(); const selected = await add(page, 0, 2, 62);
  await page.keyboard.type('有什么依据？');
  const visible = await page.locator('#chat-input').evaluate((input) => { const copy = input.cloneNode(true); copy.querySelectorAll('.rq-icon').forEach((n) => n.remove()); return copy.textContent; });
  assert(visible.startsWith('前文引用')); assert(visible.endsWith('有什么依据？后文'));
  const draft = await page.locator('#chat-input').innerHTML(); await page.locator('#chat-input .rq-open').click();
  assert.equal(await page.locator('#feed .reply-source-highlight').textContent(), selected);
  assert.equal(await page.locator('.reply-source-highlight').evaluate((node) => getComputedStyle(node).backgroundColor), 'rgb(166, 200, 255)');
  assert.equal(await page.locator('#feed .answer').first().textContent(), sourceText); assert.equal(await page.locator('#chat-input').innerHTML(), draft);
  const box = await page.locator('#feed .reply-source-highlight').boundingBox(), scroll = await page.locator('#chat-scroll').boundingBox(); assert(box.y >= scroll.y && box.y <= scroll.y + scroll.height);
  await page.locator('#feed .answer').first().screenshot({ path: path.join(output, 'blue-source-highlight.png') });
  await page.waitForSelector('.reply-source-highlight', { state: 'detached', timeout: 5000 }); assert.equal(requests.length, 0);
});

test('multiple-quotes-actual-payload-order-sent-tags-and-reopen', async (t) => {
  const { page, requests } = await setup(t); await page.locator('#chat-input').fill('先解释');
  const first = await add(page, 0, 0, 35); await page.keyboard.type('再对照'); const second = await add(page, 1, 4, 50); await page.keyboard.type('综合说明');
  await page.screenshot({ path: path.join(output, 'mixed-draft.png') });
  await page.locator('#chat-composer-wrap').screenshot({ path: path.join(output, 'mixed-composer.png') }); await send(page);
  assert.equal(requests.length, 1); const parts = serialized(requests[0]);
  assert.deepEqual(parts.map((p) => p.type), ['text', 'reply_quote', 'text', 'reply_quote', 'text']);
  assert.equal(parts[1].text, first); assert.equal(parts[3].text, second);
  for (const quote of parts.filter((p) => p.type === 'reply_quote')) { assert(quote.messageId); assert.equal(quote.sessionId, 'demo'); assert(Array.from(quote.before).length <= 120); assert(Array.from(quote.after).length <= 120); }
  assert.equal(await page.locator('#chat-input').textContent(), '');
  const sent = page.locator('#feed .me').last(); assert.equal(await sent.locator('.reply-quote-pill').count(), 2); assert.equal(await sent.locator('.kd-tag-close').count(), 0);
  await sent.locator('.rq-open').first().click(); assert.equal(await page.locator('.reply-source-highlight').textContent(), first);
  await page.locator('.menu-item[data-session-id="seed0"]').click(); await page.locator('.menu-item[data-session-id="demo"]').click();
  await page.locator('#feed .me').last().locator('.rq-open').nth(1).click(); assert.equal(await page.locator('.reply-source-highlight').textContent(), second);
});

test('shared-switch-modal-cancel-escape-confirm-only-clear-quote', async (t) => {
  const { page, requests } = await setup(t); await page.locator('#chat-input').fill('保留的要求'); await add(page, 0, 0, 25);
  await page.locator('#chat-plus').click(); await page.locator('[data-tool="upload"]').click(); await page.locator('[data-file="upload-data"]').click(); await page.locator('#mock-file-open').click();
  const draft = await page.locator('#chat-input').innerHTML(), title = await page.locator('#chat-title').textContent();
  await page.locator('.menu-item[data-session-id="seed0"]').click(); assert(await page.locator('#switch-mask').isVisible()); assert.equal(await page.locator('#switch-title').textContent(), '切换对话');
  await page.locator('#switch-cancel').click(); assert.equal(await page.locator('#chat-title').textContent(), title); assert.equal(await page.locator('#chat-input').innerHTML(), draft);
  await page.locator('.menu-item[data-session-id="seed0"]').click(); await page.keyboard.press('Escape'); assert.equal(await page.locator('#chat-input').innerHTML(), draft);
  await page.locator('.menu-item[data-session-id="seed0"]').click(); await page.locator('#switch-ok').click();
  assert.equal(await page.evaluate(() => document.activeElement.id), 'chat-input');
  assert.equal(await page.locator('#chat-input .reply-quote-pill').count(), 0); assert((await page.locator('#chat-input').textContent()).includes('保留的要求'));
  await page.locator('.menu-item[data-session-id="demo"]').click(); assert.equal(await page.locator('#chat-input .reply-quote-pill').count(), 0); assert.equal(await page.locator('#chat-attachments .ds-attachment').count(), 1); assert.equal(requests.length, 0);
});

test('same-conversation-and-new-task-confirmation', async (t) => {
  const { page } = await setup(t); await add(page, 0, 0, 30);
  await page.locator('.menu-item[data-session-id="demo"]').click(); assert(!await page.locator('#switch-mask').isVisible()); assert.equal(await page.locator('#chat-input .reply-quote-pill').count(), 1);
  await page.locator('[data-menu-id="new"]').click(); await page.locator('#switch-cancel').click(); assert(!await page.locator('#view-chat').isHidden());
  await page.locator('[data-menu-id="new"]').click(); await page.locator('#switch-ok').click(); assert(await page.locator('#view-home').isVisible());
  await page.locator('.menu-item[data-session-id="demo"]').click(); assert.equal(await page.locator('#chat-input .reply-quote-pill').count(), 0);
});

test('duplicate-occurrence-and-missing-source-never-highlight-wrong-text', async (t) => {
  const fixture = '前提甲：先从试点开始。\n前提乙：先从试点开始。'; const { page } = await setup(t, { fixture });
  const index = await page.locator('#feed .answer').count() - 1, start = fixture.lastIndexOf('先从试点开始');
  await add(page, index, start, start + 6); await page.locator('#chat-input .rq-open').click();
  const prefix = await page.locator('.reply-source-highlight').evaluate((mark) => { const range = document.createRange(); range.selectNodeContents(mark.parentElement); range.setEndBefore(mark); return range.toString(); });
  assert.equal(prefix.length, start);
  await page.locator('#feed .answer').nth(index).evaluate((node) => node.parentElement.remove()); await page.locator('#chat-input .rq-open').click();
  assert.equal(await page.locator('.reply-source-highlight').count(), 0); assert((await page.locator('#toast').textContent()).includes('无法定位')); assert.equal(await page.locator('#chat-input .reply-quote-pill').count(), 1);
});

test('native-edit-undo-cut-paste-preserves-quote-record-and-text', async (t) => {
  const { page, requests } = await setup(t); await page.locator('#chat-input').fill('解释'); const selected = await add(page, 0, 0, 30); await page.keyboard.type('的依据');
  await page.locator('#chat-input .kd-tag-close').click(); assert.equal(await page.locator('#chat-input .reply-quote-pill').count(), 0);
  await page.locator('#chat-input').press('Control+z'); assert.equal(await page.locator('#chat-input .reply-quote-pill').count(), 1);
  await page.locator('#chat-input').press('Control+a'); await page.locator('#chat-input').press('Control+x'); assert.equal(await page.locator('#chat-input .reply-quote-pill').count(), 0);
  await page.locator('#chat-input').press('Control+v'); assert.equal(await page.locator('#chat-input .reply-quote-pill').count(), 1);
  assert((await page.locator('#chat-input').textContent()).includes('的依据')); await send(page); assert.equal(serialized(requests[0]).find((p) => p.type === 'reply_quote').text, selected);
});

test('budget-retains-draft-and-reference-alone-is-normal-chat', async (t) => {
  const { page, requests } = await setup(t); await add(page, 0, 0, 20);
  await page.locator('#chat-input').evaluate((input) => input.append(document.createTextNode('长'.repeat(6001)))); await page.locator('.mic-btn[data-send="chat"]').click();
  assert.equal(requests.length, 0); assert((await page.locator('#toast').textContent()).includes('草稿已保留'));
  await page.locator('#chat-input').evaluate((input) => [...input.childNodes].filter((n) => n.nodeType === 3).forEach((n) => n.remove()));
  await send(page); assert.equal(requests.length, 1); assert.equal(serialized(requests[0])[0].type, 'reply_quote');
});

test('native-mouse-narrow-layout-keyboard-kdesign', async (t) => {
  const { page } = await setup(t); await page.setViewportSize({ width: 960, height: 800 });
  const answer = page.locator('#feed .answer').first(); await answer.scrollIntoViewIfNeeded();
  const points = await answer.evaluate((node) => {
    const a = document.createRange(), b = document.createRange(); a.setStart(node.firstChild, 0); a.collapse(true); b.setStart(node.firstChild, 16); b.collapse(true);
    const x = a.getBoundingClientRect(), y = b.getBoundingClientRect(); return [x.left, x.top + x.height / 2, y.left, y.top + y.height / 2];
  });
  await page.mouse.move(points[0], points[1]); await page.mouse.down(); await page.mouse.move(points[2], points[3], { steps: 10 }); await page.mouse.up();
  await page.waitForSelector('#reply-quote-toolbar:not([hidden])'); await page.screenshot({ path: path.join(output, 'selection-toolbar.png') });
  assert.equal(await page.locator('#reply-quote-toolbar button').innerText(), '添加到对话');
  await page.locator('#reply-quote-toolbar button').click(); await page.locator('#reply-quote-done').click(); const open = page.locator('#chat-input .rq-open'); await open.focus(); await open.press('Enter');
  assert.equal(await page.locator('.reply-source-highlight').count(), 1);
  const metrics = await page.locator('#chat-input .reply-quote-pill').evaluate((node) => ({ height: node.getBoundingClientRect().height, font: getComputedStyle(node).fontSize, fits: node.getBoundingClientRect().right <= innerWidth }));
  assert.equal(metrics.height, 28); assert.equal(metrics.font, '13px'); assert(metrics.fits);
});

test('early-reference-full-text-and-independent-context-survive-history-window', async (t) => {
  const before = '前提😀\n'.repeat(50), selected = '建议先从小团队试点。', after = '后续 Ab。'.repeat(45);
  const { page, requests } = await setup(t, { fixture: before + selected + after, historyRounds: 8 });
  const index = await page.locator('#feed .answer').evaluateAll((nodes) => nodes.findIndex((node) => node.parentElement.dataset.messageId === 'quote-fixture'));
  await add(page, index, before.length, before.length + selected.length); await page.keyboard.type('解释引用中的建议'); await send(page);
  const request = requests[0], quote = serialized(request).find((part) => part.type === 'reply_quote');
  assert.equal(quote.text, selected); assert.equal(quote.before, Array.from(before).slice(-120).join('')); assert.equal(quote.after, Array.from(after).slice(0, 120).join(''));
  assert(!request.messages.some((message) => message.role === 'assistant' && message.content.includes(selected)));
});

test('canvas-target-keeps-reference-source-and-existing-file-confirm', async (t) => {
  const { page, requests } = await setup(t); await page.locator('#feed .doc-card').filter({ hasText: '.docx' }).first().click();
  await page.locator('.doc-sheet p').first().evaluate((node) => { const range = document.createRange(); range.selectNodeContents(node); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(range); });
  await page.locator('#sel-toolbar .st-ai').click(); await page.locator('#sel-pop-input').fill('参考后面的引用改写'); await page.locator('#sel-pop-add').click();
  const selected = await add(page, 0, 0, 30); await page.locator('.mic-btn[data-send="chat"]').click();
  await page.waitForFunction(() => !document.querySelector('.mic-btn[data-send="chat"]').disabled && document.querySelector('#feed').textContent.includes('好的，已修改完成。'), null, { timeout: 30000 });
  assert.equal(requests.length, 1);
  const sent = JSON.parse(requests[0].messages[1].content.split('本轮完整消息（按用户排列顺序）：\n')[1].split('\n\n本次目标：')[0]);
  assert.equal(sent.filter((p) => p.type === 'selection').length, 1); assert.equal(sent.find((p) => p.type === 'reply_quote').text, selected);
  assert(requests[0].messages[1].content.includes('本次目标：选区 1'));
  await page.locator('.doc-sheet p').first().evaluate((node) => { const range = document.createRange(); range.selectNodeContents(node); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(range); });
  await page.locator('#sel-toolbar .st-ai').click(); await page.locator('#sel-pop-add').click(); await add(page, 0, 0, 20);
  await page.locator('#feed .doc-card').filter({ hasText: '.xlsx' }).first().click();
  assert.equal(await page.locator('#switch-title').textContent(), '切换文件'); await page.locator('#switch-cancel').click();
  assert.equal(await page.locator('#chat-input .sel-pill').count(), 1); assert.equal(await page.locator('#chat-input .reply-quote-pill').count(), 1);
});

test('mini-replies-do-not-offer-new-quote-entry', async (t) => {
  const { page } = await setup(t); await page.evaluate(() => Docspace.openPreview('local-doc'));
  const iframe = await page.waitForSelector('#ds-preview-local-doc iframe'), frame = await iframe.contentFrame();
  await frame.waitForSelector('.doc-sheet p'); await frame.locator('#chat-input').focus(); await frame.locator('#fr-expand').click();
  await frame.locator('#fr-stream .answer').evaluate((node) => { const range = document.createRange(); range.selectNodeContents(node); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(range); });
  await frame.waitForTimeout(50); assert(!await frame.locator('#reply-quote-toolbar').isVisible());
});

test('long-reply-middle-locates-exact-visible-fragment', async (t) => {
  const fixture = Array.from({ length: 140 }, (_, i) => '第' + i + '段：这是一段较长的演示回复，用来核对历史滚动位置。').join('\n\n');
  const selected = '第90段：这是一段较长的演示回复', start = fixture.indexOf(selected), { page } = await setup(t, { fixture });
  const index = await page.locator('#feed .answer').count() - 1;
  await add(page, index, start, start + selected.length); await page.locator('#chat-input .rq-open').click();
  assert.equal(await page.locator('.reply-source-highlight').textContent(), selected);
  const target = await page.locator('.reply-source-highlight').boundingBox(), viewport = await page.locator('#chat-scroll').boundingBox();
  assert(target.y >= viewport.y && target.y + target.height <= viewport.y + viewport.height);
});

test('user-whitespace-and-cross-message-selections-do-not-offer-reference', async (t) => {
  const { page } = await setup(t);
  await page.locator('#feed .user-msg').first().evaluate((node) => { const range = document.createRange(); range.selectNodeContents(node); const s = getSelection(); s.removeAllRanges(); s.addRange(range); });
  await page.waitForTimeout(40); assert(!await page.locator('#reply-quote-toolbar').isVisible());
  await page.evaluate(() => { const nodes = document.querySelectorAll('#feed .answer'), range = document.createRange(); range.setStart(nodes[0].firstChild, 0); range.setEnd(nodes[1].firstChild, 10); const s = getSelection(); s.removeAllRanges(); s.addRange(range); });
  await page.waitForTimeout(40); assert(!await page.locator('#reply-quote-toolbar').isVisible());
});

test('button-surface-matches-hit-area-and-preview-has-secondary-hierarchy', async (t) => {
  const { page } = await setup(t); await select(page, 0, 0, 38);
  const shell = await page.locator('#reply-quote-toolbar').boundingBox(), button = await page.locator('#reply-quote-toolbar button').boundingBox();
  assert.equal(shell.width, button.width); assert.equal(shell.height, button.height); assert.equal(button.height, 32);
  const styles = await page.locator('#reply-quote-toolbar button').evaluate((node) => ({ gap: getComputedStyle(node).columnGap, font: getComputedStyle(node).fontFamily }));
  assert.equal(styles.gap, '8px'); assert(styles.font.includes('Microsoft YaHei'));
  await page.mouse.move(button.x + 4, button.y + 4);
  assert(await page.locator('#reply-quote-toolbar button').evaluate((node) => node.matches(':hover')));
  await page.screenshot({ path: path.join(output, 'quote-button.png'), clip: { x: shell.x - 6, y: shell.y - 6, width: shell.width + 12, height: shell.height + 12 } });
  await page.mouse.click(button.x + button.width - 4, button.y + 4);
  assert(await page.locator('#reply-quote-popover').isVisible()); await page.locator('#reply-quote-done').click();
  assert.equal(await page.locator('#chat-input .reply-quote-pill').count(), 1);
  const hierarchy = await page.locator('#chat-input .rq-open').evaluate((node) => {
    const label = getComputedStyle(node.querySelector('.rq-type')), preview = getComputedStyle(node.querySelector('.rq-preview'));
    return { label: label.color, preview: preview.color, labelSize: label.fontSize, previewSize: preview.fontSize, fontWeight: getComputedStyle(node).fontWeight };
  });
  assert.equal(hierarchy.labelSize, hierarchy.previewSize); assert.notEqual(hierarchy.label, hierarchy.preview); assert.equal(hierarchy.fontWeight, '400');
  const brightness = (color) => color.match(/[\d.]+/g).slice(0, 3).reduce((sum, channel) => sum + Number(channel), 0);
  assert(brightness(hierarchy.preview) > brightness(hierarchy.label));
});

test('hover-preview-is-exact-selected-text-for-draft-and-sent-tags', async (t) => {
  const before = '这部分不在选区内。\n', selected = '建议先在小团队中试点，确认实际使用需求，再决定是否扩大范围。\n\n试点期间，重点观察用户是否能准确指出处理对象，以及模型能否围绕被引用的内容继续回答。\n保留具体例子、标点和换行 😀。', after = '\n后面的相邻上下文也不在选区内。';
  const { page } = await setup(t, { fixture: before + selected + after });
  await add(page, (await page.locator('#feed .answer').count()) - 1, before.length, before.length + selected.length);
  const open = page.locator('#chat-input .rq-open'), tip = page.locator('#reply-quote-tip');
  await open.hover(); await tip.waitFor({ state: 'visible' });
  assert.equal(await tip.textContent(), selected);
  assert.equal(await tip.locator('.rq-tip-text').evaluate((node) => getComputedStyle(node).whiteSpace), 'pre-wrap');
  const popup = await tip.boundingBox(), input = await page.locator('#chat-input').boundingBox();
  await page.screenshot({ path: path.join(output, 'full-text-preview.png'), clip: { x: input.x - 8, y: popup.y - 8, width: input.width + 16, height: input.y + input.height - popup.y + 16 } });
  await page.mouse.move(1, 1); await tip.waitFor({ state: 'hidden' });
  await open.focus(); await tip.waitFor({ state: 'visible' }); assert.equal(await tip.textContent(), selected);
  await open.press('Escape'); assert(!await tip.isVisible());
  await send(page); await page.locator('#feed .user-msg .rq-open').hover();
  await tip.waitFor({ state: 'visible' }); assert.equal(await tip.textContent(), selected);
});

test('long-preview-stays-open-for-scroll-and-fits-narrow-window', async (t) => {
  const fixture = Array.from({ length: 70 }, (_, i) => '第' + i + '段：完整引用保留全部内容，鼠标进入浮层后可以继续滚动查看。').join('\n\n');
  const { page } = await setup(t, { fixture }); await page.setViewportSize({ width: 720, height: 620 });
  await add(page, (await page.locator('#feed .answer').count()) - 1, 0, fixture.length);
  const tip = page.locator('#reply-quote-tip'), body = tip.locator('.rq-tip-text');
  await page.locator('#chat-input .rq-open').hover(); await tip.waitFor({ state: 'visible' });
  assert.equal(await body.textContent(), fixture);
  assert.equal(await body.evaluate((node) => node.scrollTop), 0);
  const bounds = await tip.boundingBox();
  assert(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= 720 && bounds.y + bounds.height <= 620);
  assert(await body.evaluate((node) => node.scrollHeight > node.clientHeight && node.scrollWidth <= node.clientWidth));
  await body.hover(); await page.mouse.wheel(0, 600); await page.waitForTimeout(180);
  assert(await tip.isVisible()); assert(await body.evaluate((node) => node.scrollTop > 0));
  await body.focus(); await body.press('Control+End');
  await page.waitForFunction(() => { const node = document.querySelector('#reply-quote-tip .rq-tip-text'); return node.scrollTop + node.clientHeight >= node.scrollHeight - 1; }, null, { timeout: 2000 });
  await body.press('Escape'); assert(!await tip.isVisible());
});

test('sent-quote-bubbles-fit-visible-tags-and-text-instead-of-full-reference', async (t) => {
  const fixture = '正。研究中间件（研究计划和证据台账）也保存在同一目录下，可供回溯核查。如果需要，我可以将报告转为 PPT 演示文稿或 PDF 格式。';
  const { page } = await setup(t, { fixture });
  const source = (await page.locator('#feed .answer').count()) - 1;
  const compact = async (box) => box.evaluate((node) => {
    const outer = node.getBoundingClientRect(), style = getComputedStyle(node);
    const rights = [...node.childNodes].map((child) => {
      if (child.nodeType === 1) return child.getBoundingClientRect().right + parseFloat(getComputedStyle(child).marginRight);
      const range = document.createRange(); range.selectNodeContents(child);
      return Math.max(...[...range.getClientRects()].map((rect) => rect.right));
    });
    return { width: outer.width, extraRight: outer.right - Math.max(...rights) - parseFloat(style.paddingRight) };
  });
  for (const item of [
    { start: 0, end: 1, before: '', after: '222' },
    { start: 2, end: fixture.length, before: '', after: '这是啥意思' },
    { start: 2, end: fixture.length, before: '', after: '' },
    { start: 2, end: fixture.length, before: '解释', after: '的依据' },
  ]) {
    await page.locator('#chat-input').fill(item.before); await add(page, source, item.start, item.end);
    if (item.after) await page.keyboard.type(item.after);
    await send(page);
    const box = page.locator('#feed .user-msg').last(), result = await compact(box);
    assert(Math.abs(result.extraRight) < 1, JSON.stringify({ item, result }));
    if (item.after === '这是啥意思') await box.screenshot({ path: path.join(output, 'sent-quote-compact.png') });
  }
  await page.locator('.menu-item[data-session-id="seed0"]').click();
  await page.locator('.menu-item[data-session-id="demo"]').click();
  for (const box of await page.locator('#feed .user-msg').filter({ has: page.locator('.reply-quote-pill') }).all()) {
    const result = await compact(box); assert(Math.abs(result.extraRight) < 1, JSON.stringify(result));
  }
  await page.setViewportSize({ width: 720, height: 700 });
  assert(await page.locator('#feed .user-msg').filter({ has: page.locator('.reply-quote-pill') }).evaluateAll((nodes) => nodes.every((node) => {
    const bounds = node.getBoundingClientRect(), feed = document.querySelector('#feed').getBoundingClientRect();
    return bounds.left >= feed.left - 1 && bounds.right <= feed.right + 1 && [...node.querySelectorAll('.reply-quote-pill')].every((pill) => {
      const tag = pill.getBoundingClientRect(); return tag.left >= bounds.left && tag.right <= bounds.right;
    });
  })));
});

async function auditTagLayout(host) {
  const result = await host.evaluate((node) => {
    const box = node.getBoundingClientRect();
    return { overflow: node.scrollWidth - node.clientWidth, tags: [...node.querySelectorAll('.reply-quote-pill')].map((pill) => {
      const tag = pill.getBoundingClientRect(), open = pill.querySelector('.rq-open').getBoundingClientRect(), icon = pill.querySelector('.rq-icon').getBoundingClientRect();
      const label = getComputedStyle(pill.querySelector('.rq-type')), preview = getComputedStyle(pill.querySelector('.rq-preview'));
      return { height: tag.height, width: tag.width, inside: tag.left >= box.left - 1 && tag.right <= box.right + 1,
        openInside: open.left >= tag.left && open.right <= tag.right + 1, icon: icon.width,
        labelSize: label.fontSize, previewSize: preview.fontSize, labelColor: label.color, previewColor: preview.color,
        weight: getComputedStyle(pill).fontWeight };
    }) };
  });
  assert(result.overflow <= 1, JSON.stringify(result));
  for (const tag of result.tags) {
    assert.equal(tag.height, 28); assert(tag.width <= 320.01); assert(tag.inside && tag.openInside, JSON.stringify(tag));
    assert.equal(tag.icon, 16); assert.equal(tag.labelSize, '13px'); assert.equal(tag.previewSize, tag.labelSize);
    assert.notEqual(tag.labelColor, tag.previewColor); assert.equal(tag.weight, '400');
  }
}

test('audit-short-long-multiline-unbroken-and-unicode-text-in-draft-and-sent-layouts', async (t) => {
  const cases = ['正', '，？！', 'A short English reference.', '方案 A：增长 12.5%，保留 👩‍💻 与研发 / 运营。',
    '第一段保留原意。\n\n第二段保留数字 123 和标点。', 'https://example.com/' + 'unbroken-reference-'.repeat(18),
    '完整的长引用应准确预览与定位，不因为显示省略而丢失内容。'.repeat(22), '<b>原文</b> & <script>只是被引用的文字</script>'];
  const fixture = cases.join('\n\n分隔\n\n'), { page, requests } = await setup(t, { fixture });
  const source = (await page.locator('#feed .answer').count()) - 1;
  for (let i = 0; i < cases.length; i++) {
    const text = cases[i], start = fixture.indexOf(text);
    await page.setViewportSize({ width: 1440, height: 1000 }); await page.locator('#chat-input').fill('请解释');
    await add(page, source, start, start + text.length); await page.keyboard.type('的含义');
    for (const width of [1440, 960, 720]) { await page.setViewportSize({ width, height: 850 }); await auditTagLayout(page.locator('#chat-input')); }
    await page.locator('#chat-input .rq-open').hover(); await page.locator('#reply-quote-tip').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#reply-quote-tip').textContent(), text);
    await page.locator('#chat-input .rq-open').click(); assert.equal(await page.locator('.reply-source-highlight').allTextContents().then((parts) => parts.join('')), text);
    assert.equal(await page.locator('#chat-input .reply-quote-pill').count(), 1);
    await send(page); assert.equal(serialized(requests.at(-1)).find((part) => part.type === 'reply_quote').text, text);
    const sent = page.locator('#feed .user-msg').last(); assert.equal(await sent.locator('.kd-tag-close').count(), 0);
    for (const width of [1440, 960, 720]) { await page.setViewportSize({ width, height: 850 }); await auditTagLayout(sent); }
    await sent.locator('.rq-open').hover(); await page.locator('#reply-quote-tip').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#reply-quote-tip').textContent(), text);
    await sent.locator('.rq-open').click(); assert.equal(await page.locator('.reply-source-highlight').allTextContents().then((parts) => parts.join('')), text);
  }
  assert.equal(requests.length, cases.length);
});

test('audit-six-quotes-and-line-breaks-preserve-mixed-order-and-wrap-in-both-contexts', async (t) => {
  const texts = ['长引用甲：' + '需要保留完整背景，明确说明处理对象。'.repeat(12), '短乙', '跨段落丙。\n\n第二段包含数据 18% 与 emoji 😀。'];
  const fixture = texts.join('\n分隔\n'), { page, requests } = await setup(t, { fixture });
  const source = (await page.locator('#feed .answer').count()) - 1, order = [];
  await page.locator('#chat-input').fill('分别解释：');
  for (let i = 0; i < 6; i++) {
    const text = texts[i % texts.length], start = fixture.indexOf(text); order.push(text);
    await add(page, source, start, start + text.length); await page.keyboard.type('第' + (i + 1) + '项；');
    if (i === 2) await page.keyboard.press('Shift+Enter');
  }
  for (const width of [1440, 960, 720]) {
    await page.setViewportSize({ width, height: 900 }); await auditTagLayout(page.locator('#chat-input'));
    const input = await page.locator('#chat-input').boundingBox(), bar = await page.locator('#chat-composer-wrap .composer-bar').boundingBox();
    assert(input.y + input.height <= bar.y + 1);
  }
  await page.locator('#chat-composer-wrap').screenshot({ path: path.join(output, 'audit-six-quotes-draft.png') });
  for (let i = 0; i < order.length; i++) {
    await page.locator('#chat-input .rq-open').nth(i).hover(); await page.locator('#reply-quote-tip').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#reply-quote-tip').textContent(), order[i]);
  }
  await send(page); const parts = serialized(requests[0]);
  assert.deepEqual(parts.filter((part) => part.type === 'reply_quote').map((part) => part.text), order);
  assert(parts.filter((part) => part.type === 'text').map((part) => part.text).join('').includes('\n'));
  const sent = page.locator('#feed .user-msg').last(); assert.equal(await sent.locator('.rq-open').count(), 6);
  for (const width of [1440, 960, 720]) { await page.setViewportSize({ width, height: 900 }); await auditTagLayout(sent); }
  await sent.screenshot({ path: path.join(output, 'audit-six-quotes-sent.png') });
  for (let i = 0; i < order.length; i++) {
    await sent.locator('.rq-open').nth(i).scrollIntoViewIfNeeded();
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await sent.locator('.rq-open').nth(i).hover(); await page.locator('#reply-quote-tip').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#reply-quote-tip').textContent(), order[i]);
    await sent.locator('.rq-open').nth(i).click(); assert.equal(await page.locator('.reply-source-highlight').allTextContents().then((items) => items.join('')), order[i]);
  }
});

test('audit-preview-switch-delete-undo-and-keyboard-lifecycle', async (t) => {
  const { page, requests } = await setup(t); const first = await add(page, 0, 0, 60), second = await add(page, 1, 3, 65);
  const tip = page.locator('#reply-quote-tip'), opens = page.locator('#chat-input .rq-open');
  await opens.first().hover(); await tip.waitFor({ state: 'visible' }); assert.equal(await tip.textContent(), first);
  await opens.nth(1).hover(); assert.equal(await tip.textContent(), second);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'chat-input');
  await page.keyboard.press('Control+a'); await page.keyboard.press('Backspace');
  assert.equal(await opens.count(), 0); await tip.waitFor({ state: 'hidden', timeout: 700 });
  await page.locator('#chat-input').press('Control+z'); assert.equal(await opens.count(), 2);
  assert.equal(await opens.first().getAttribute('aria-label'), '查看原回复：' + first);
  await page.mouse.move(1, 1);
  await opens.first().focus(); await tip.waitFor({ state: 'visible' }); assert.equal(await tip.textContent(), first);
  await opens.first().press('Escape'); assert(!await tip.isVisible());
  await opens.nth(1).focus(); await opens.nth(1).press('Space');
  assert.equal(await page.locator('.reply-source-highlight').textContent(), second); assert.equal(requests.length, 0);
  await page.locator('#chat-input .kd-tag-close').first().focus(); await page.locator('#chat-input .kd-tag-close').first().press('Enter');
  assert.equal(await opens.count(), 1); assert.equal(requests.length, 0); assert(!await tip.isVisible());
});

test('audit-preview-bottom-placement-and-scroll-dismissal-for-sent-tag', async (t) => {
  const fixture = '选中内容：' + '长内容在窗口上沿展示时应该向下展开，并能查看全部原文。'.repeat(18);
  const { page } = await setup(t, { fixture }); const source = (await page.locator('#feed .answer').count()) - 1;
  await add(page, source, 0, fixture.length); await page.keyboard.type('解释'); await send(page);
  const sent = page.locator('#feed .user-msg').filter({ has: page.locator('.rq-open') }).last();
  for (let i = 0; i < 4; i++) { await page.locator('#chat-input').fill('继续说明' + i); await send(page); }
  await page.setViewportSize({ width: 960, height: 700 }); await sent.scrollIntoViewIfNeeded();
  await page.locator('#chat-scroll').evaluate((scroll) => {
    const node = [...document.querySelectorAll('#feed .user-msg')].find((item) => item.querySelector('.rq-open'));
    scroll.scrollTop += node.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 4;
  });
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await sent.locator('.rq-open').hover(); const tip = page.locator('#reply-quote-tip'); await tip.waitFor({ state: 'visible' });
  assert.equal(await tip.getAttribute('data-placement'), 'bottom');
  const bounds = await tip.boundingBox(); assert(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= 960 && bounds.y + bounds.height <= 700);
  assert.equal(await tip.textContent(), fixture);
  await page.locator('#chat-scroll').evaluate((scroll) => { scroll.scrollTop -= 40; }); await tip.waitFor({ state: 'hidden' });
  await page.mouse.move(1, 1);
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await sent.locator('.rq-open').hover(); await tip.waitFor({ state: 'visible' }); await page.setViewportSize({ width: 720, height: 700 });
  await tip.waitFor({ state: 'hidden', timeout: 700 });
});

test('audit-repeated-locate-resets-blue-highlight-and-keeps-draft-intact', async (t) => {
  const phrase = '同一句建议：先从试点开始。', fixture = '第一处前提\n' + phrase + '\n\n' + '中间内容。'.repeat(400) + '\n\n第二处前提\n' + phrase;
  const { page, requests } = await setup(t, { fixture }); const source = (await page.locator('#feed .answer').count()) - 1;
  await page.locator('#chat-input').fill('比较两处前提：');
  await add(page, source, fixture.indexOf(phrase), fixture.indexOf(phrase) + phrase.length); await page.keyboard.type('与');
  await add(page, source, fixture.lastIndexOf(phrase), fixture.lastIndexOf(phrase) + phrase.length); await page.keyboard.type('有哪些不同？');
  const original = await page.locator('#chat-input').textContent(), opens = page.locator('#chat-input .rq-open');
  await opens.first().click(); await page.waitForTimeout(1700); await opens.nth(1).click();
  const prefix = await page.locator('.reply-source-highlight').evaluate((mark) => { const range = document.createRange(); range.selectNodeContents(mark.parentElement); range.setEndBefore(mark); return range.toString(); });
  assert.equal(prefix.length, fixture.lastIndexOf(phrase));
  const target = await page.locator('.reply-source-highlight').boundingBox(), viewport = await page.locator('#chat-scroll').boundingBox();
  assert(target.y >= viewport.y && target.y + target.height <= viewport.y + viewport.height);
  await page.waitForTimeout(1500); assert.equal(await page.locator('.reply-source-highlight').textContent(), phrase);
  assert.equal(await page.locator('#chat-input').textContent(), original); assert.equal(requests.length, 0);
  await page.waitForSelector('.reply-source-highlight', { state: 'detached', timeout: 2200 });
  assert.equal(await page.locator('#feed .answer').nth(source).textContent(), fixture);
});

test('audit-canvas-selection-and-two-reply-quotes-share-visible-order-and-styles', async (t) => {
  const { page, requests } = await setup(t); await page.locator('#feed .doc-card').filter({ hasText: '.docx' }).first().click();
  await page.locator('.doc-sheet p').first().evaluate((node) => { const range = document.createRange(); range.selectNodeContents(node); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(range); });
  await page.locator('#sel-toolbar .st-ai').click(); await page.locator('#sel-pop-input').fill('参考'); await page.locator('#sel-pop-add').click();
  const first = await add(page, 0, 0, 80); await page.keyboard.type('并对照'); const second = await add(page, 1, 0, 75); await page.keyboard.type('改写，保留数字');
  await auditTagLayout(page.locator('#chat-input')); assert.equal(await page.locator('#chat-input .sel-pill').count(), 1);
  await page.locator('#chat-composer-wrap').screenshot({ path: path.join(output, 'audit-canvas-mixed-draft.png') });
  await page.locator('.mic-btn[data-send="chat"]').click();
  await page.waitForFunction(() => !document.querySelector('.mic-btn[data-send="chat"]').disabled && document.querySelector('#feed').textContent.includes('好的，已修改完成。'), null, { timeout: 30000 });
  assert.equal(requests.length, 1);
  const parts = JSON.parse(requests[0].messages[1].content.split('本轮完整消息（按用户排列顺序）：\n')[1].split('\n\n本次目标：')[0]);
  assert.deepEqual(parts.filter((part) => part.type === 'reply_quote').map((part) => part.text), [first, second]); assert.equal(parts.filter((part) => part.type === 'selection').length, 1);
  const sent = page.locator('#feed .user-msg').last(); await auditTagLayout(sent);
  assert.equal(await sent.locator('.sel-pill').count(), 1); assert.equal(await sent.locator('.rq-open').count(), 2);
  await sent.screenshot({ path: path.join(output, 'audit-canvas-mixed-sent.png') });
  await sent.locator('.rq-open').nth(1).hover(); assert.equal(await page.locator('#reply-quote-tip').textContent(), second);
  await sent.locator('.rq-open').first().click(); assert.equal(await page.locator('.reply-source-highlight').textContent(), first);
});

test('reference-button-waits-for-mouse-release-and-hides-through-reselection', async (t) => {
  const { page, requests } = await setup(t), answer = page.locator('#feed .answer').first(); await answer.scrollIntoViewIfNeeded();
  const points = await answer.evaluate((node) => [0, 8, 18, 32].map((at) => {
    const range = document.createRange(); range.setStart(node.firstChild, at); range.collapse(true);
    const rect = range.getBoundingClientRect(); return { x: rect.left, y: rect.top + rect.height / 2 };
  }));
  const toolbar = page.locator('#reply-quote-toolbar');
  await page.mouse.move(points[0].x, points[0].y); await page.mouse.down();
  await page.mouse.move(points[1].x, points[1].y, { steps: 6 });
  await page.waitForFunction(() => getSelection().toString().length > 0); assert(!await toolbar.isVisible());
  await page.mouse.move(points[2].x, points[2].y, { steps: 6 }); await page.waitForTimeout(160);
  assert(!await toolbar.isVisible());
  await page.mouse.up(); await toolbar.waitFor({ state: 'visible' });
  await page.mouse.move(points[3].x, points[3].y); await page.mouse.down(); assert(!await toolbar.isVisible());
  await page.mouse.move(points[1].x, points[1].y, { steps: 8 }); await page.waitForTimeout(80); assert(!await toolbar.isVisible());
  const finalText = await page.evaluate(() => getSelection().toString().trim());
  await page.mouse.up(); await toolbar.waitFor({ state: 'visible' });
  await toolbar.locator('button').click(); await page.locator('#reply-quote-done').click(); assert.equal(await page.locator('#chat-input .rq-preview').textContent(), finalText);
  assert.equal(requests.length, 0);
  await page.mouse.click(points[0].x, points[0].y); assert(!await toolbar.isVisible());
});

test('double-click-and-keyboard-selection-still-offer-reference-after-mouse-release', async (t) => {
  const { page } = await setup(t), answer = page.locator('#feed .answer').first(); await answer.scrollIntoViewIfNeeded();
  const point = await answer.evaluate((node) => { const range = document.createRange(); range.setStart(node.firstChild, 0); range.collapse(true); const rect = range.getBoundingClientRect(); return { x: rect.left, y: rect.top + rect.height / 2 }; });
  await page.mouse.dblclick(point.x + 8, point.y); await page.locator('#reply-quote-toolbar').waitFor({ state: 'visible' });
  const initial = await page.evaluate(() => getSelection().toString().trim());
  await page.keyboard.press('Shift+ArrowRight'); await page.keyboard.press('Shift+ArrowRight'); await page.keyboard.press('Shift+ArrowRight');
  const text = await page.evaluate(() => getSelection().toString().trim()); assert(text); assert.notEqual(text, initial);
  await page.locator('#reply-quote-toolbar').waitFor({ state: 'visible' }); await page.locator('#reply-quote-toolbar button').click(); await page.locator('#reply-quote-done').click();
  assert.equal(await page.locator('#chat-input .rq-preview').textContent(), text);
});

test('outside-control-click-does-not-restore-old-reference-button', async (t) => {
  const { page } = await setup(t); await select(page, 0, 0, 24);
  await page.evaluate(() => { const button = document.createElement('button'); button.id = 'outside-quote-control'; button.textContent = '其他操作'; button.style.cssText = 'position:fixed;left:8px;top:8px;z-index:2000'; document.body.append(button); });
  await page.locator('#outside-quote-control').click();
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert(!await page.locator('#reply-quote-toolbar').isVisible());
});

test('note-completion-matrix-keeps-caret-order-plain-text-and-single-undo', async (t) => {
  const { page, requests } = await setup(t);
  for (const method of ['button', 'enter']) for (const value of ['', ' \n\t ', ' 解释 <b>普通文字</b> 😀\n保留数据。 ']) {
    await page.locator('#chat-input').fill('前文后文'); await page.locator('#chat-input').press('Home');
    await page.locator('#chat-input').press('ArrowRight'); await page.locator('#chat-input').press('ArrowRight');
    const selected = await openNote(page, 0, 0, 35);
    assert.equal(await page.locator('#chat-input').textContent(), '前文后文');
    assert.equal(await page.locator('#chat-input .reply-quote-pill').count(), 0);
    assert.equal(await page.locator('.reply-draft-highlight').allTextContents().then((parts) => parts.join('')), selected);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'reply-quote-note');
    await page.locator('#reply-quote-note').fill(value);
    if (method === 'button') await page.locator('#reply-quote-done').click();
    else await page.locator('#reply-quote-note').press('Enter');
    assert(!await page.locator('#reply-quote-popover').isVisible()); assert.equal(await page.locator('.reply-draft-highlight').count(), 0);
    assert.equal(await page.locator('#chat-input .reply-quote-pill').count(), 1); assert.equal(await page.locator('#chat-input b').count(), 0);
    const text = await page.locator('#chat-input').evaluate((input) => { const copy = input.cloneNode(true); copy.querySelectorAll('.reply-quote-pill').forEach((pill) => pill.replaceWith(document.createTextNode('[引用]'))); return copy.textContent; });
    assert.equal(text, '前文[引用] ' + value.trim() + '后文');
    const caretPrefix = await page.locator('#chat-input').evaluate((input) => {
      const range = document.createRange(), current = getSelection().getRangeAt(0); range.selectNodeContents(input); range.setEnd(current.startContainer, current.startOffset);
      const copy = range.cloneContents(); copy.querySelectorAll('.reply-quote-pill').forEach((pill) => pill.replaceWith(document.createTextNode('[引用]'))); return copy.textContent;
    });
    assert.equal(caretPrefix, '前文[引用] ' + value.trim());
    await page.locator('#chat-input').press('Control+z');
    assert.equal(await page.locator('#chat-input').textContent(), '前文后文'); assert.equal(await page.locator('#chat-input .reply-quote-pill').count(), 0);
    await page.locator('#chat-input').press('Control+y'); assert.equal(await page.locator('#chat-input .reply-quote-pill').count(), 1);
    if (value.trim()) {
      await page.locator('#chat-input .kd-tag-close').click(); assert((await page.locator('#chat-input').textContent()).includes(value.trim()));
      await page.locator('#chat-input').press('Control+z'); assert.equal(await page.locator('#chat-input .reply-quote-pill').count(), 1);
    }
  }
  assert.equal(requests.length, 0);
});

test('note-escape-preserves-existing-draft-and-attachment-and-reopens-empty', async (t) => {
  const { page, requests } = await setup(t); await page.locator('#chat-input').fill('已有要求'); await add(page, 0, 0, 12);
  await page.locator('#chat-plus').click(); await page.locator('[data-tool="upload"]').click(); await page.locator('[data-file="upload-data"]').click(); await page.locator('#mock-file-open').click();
  const before = await page.locator('#chat-input').textContent(), source = await page.locator('#feed .answer').nth(1).textContent();
  await openNote(page, 1, 0, 55); await page.locator('#reply-quote-note').fill('取消的注释'); await page.locator('#reply-quote-note').press('Escape');
  assert.equal(await page.locator('#chat-input').textContent(), before); assert.equal(await page.locator('#chat-attachments .ds-attachment').count(), 1);
  assert.equal(await page.locator('.reply-draft-highlight').count(), 0); assert.equal(await page.locator('#feed .answer').nth(1).textContent(), source);
  await openNote(page, 1, 0, 55); assert.equal(await page.locator('#reply-quote-note').inputValue(), '');
  await page.locator('#reply-quote-note').press('Escape'); assert.equal(requests.length, 0);
});

test('note-kdesign-default-growth-scroll-and-window-bounds', async (t) => {
  const { page } = await setup(t); await openNote(page, 0, 0, 38);
  const field = page.locator('#reply-quote-popover .rq-note-field'), note = page.locator('#reply-quote-note'), pop = page.locator('#reply-quote-popover');
  assert.equal((await field.boundingBox()).height, 32); assert.equal((await page.locator('#reply-quote-done').boundingBox()).height, 32);
  const frame = await pop.evaluate((node) => {
    const outer = node.getBoundingClientRect(), button = node.querySelector('.rq-note-done').getBoundingClientRect();
    return { radius: getComputedStyle(node).borderRadius, innerBorder: getComputedStyle(node.querySelector('.rq-note-field')).borderColor,
      buttonRadius: getComputedStyle(node.querySelector('.rq-note-done')).borderRadius,
      contained: button.left > outer.left && button.right < outer.right && button.top > outer.top && button.bottom < outer.bottom };
  });
  assert.equal(frame.radius, '16px'); assert.equal(frame.innerBorder, 'rgba(0, 0, 0, 0)'); assert.equal(frame.buttonRadius, '999px'); assert(frame.contained);
  const style = await note.evaluate((node) => ({ size: getComputedStyle(node).fontSize, weight: getComputedStyle(node).fontWeight, family: getComputedStyle(node).fontFamily }));
  assert.equal(style.size, '13px'); assert.equal(style.weight, '400'); assert(style.family.includes('Microsoft YaHei'));
  assert.equal(await page.locator('#reply-quote-done svg path').evaluate((node) => getComputedStyle(node).stroke), 'rgb(255, 255, 255)');
  await pop.screenshot({ path: path.join(output, 'note-popover-empty.png') });
  const long = '长注释自动换行并保留完整内容。'.repeat(70) + '\n最后一行'; await note.fill(long);
  assert.equal((await field.boundingBox()).height, 120); assert(await note.evaluate((node) => node.scrollHeight > node.clientHeight));
  await note.hover(); await page.mouse.wheel(0, 300); await page.waitForTimeout(160); assert(await pop.isVisible());
  for (const width of [1440, 960, 720]) {
    await page.setViewportSize({ width, height: 700 });
    await page.waitForFunction(() => { const box = document.querySelector('#reply-quote-popover').getBoundingClientRect(); return box.x >= 8 && box.y >= 8 && box.right <= innerWidth - 7 && box.bottom <= innerHeight - 7; });
    const box = await pop.boundingBox();
    assert(box.x >= 8 && box.y >= 8 && box.x + box.width <= width - 7 && box.y + box.height <= 693);
    assert.equal(await note.inputValue(), long);
  }
  await pop.screenshot({ path: path.join(output, 'note-popover-long.png') });
  await note.press('Enter'); assert((await page.locator('#chat-input').textContent()).includes(long));
});

test('note-ime-shift-enter-key-repeat-and-keyboard-opener-do-not-send', async (t) => {
  const { page, requests } = await setup(t); await openNote(page, 0, 0, 34); const note = page.locator('#reply-quote-note');
  await note.fill('中文要求'); await note.dispatchEvent('compositionstart');
  await note.press('Enter'); await note.press('Escape'); assert(await page.locator('#reply-quote-popover').isVisible()); assert.equal(await page.locator('#chat-input .reply-quote-pill').count(), 0);
  await note.dispatchEvent('compositionend'); await note.fill('中文要求'); await note.press('End'); await note.press('Shift+Enter'); await page.keyboard.type('第二段');
  assert.equal(await note.inputValue(), '中文要求\n第二段');
  await page.keyboard.down('Enter'); await page.keyboard.down('Enter'); await page.keyboard.up('Enter');
  await page.locator('#reply-quote-done').dispatchEvent('click'); assert.equal(await page.locator('#chat-input .reply-quote-pill').count(), 1); assert.equal(requests.length, 0);
  await select(page, 1, 0, 28); await page.locator('#reply-quote-toolbar button').focus();
  await page.keyboard.down('Enter'); await page.keyboard.down('Enter'); assert(await page.locator('#reply-quote-popover').isVisible());
  await page.keyboard.up('Enter'); await note.press('Escape'); assert.equal(await page.locator('#chat-input .reply-quote-pill').count(), 1); assert.equal(requests.length, 0);
});

test('note-outside-send-warns-discards-and-explicit-completion-sends-ordered-context', async (t) => {
  const before = '前提😀。'.repeat(60), selected = '处理对象是一段明确选中的完整原文。', after = '后续条件。'.repeat(60);
  const { page, requests } = await setup(t, { fixture: before + selected + after }); const index = (await page.locator('#feed .answer').count()) - 1;
  await page.locator('#chat-input').fill('请参考'); await openNote(page, index, before.length, before.length + selected.length);
  const annotation = '解释 <b>文本</b> 的依据\n保留数字 123 😀'; await page.locator('#reply-quote-note').fill(annotation);
  await page.locator('.mic-btn[data-send="chat"]').click(); assert.equal(requests.length, 0); assert.equal(await page.locator('#chat-input .reply-quote-pill').count(), 0);
  assert(await page.locator('#reply-quote-popover').isVisible());
  await page.locator('.mic-btn[data-send="chat"]').click(); assert(!await page.locator('#reply-quote-popover').isVisible()); assert.equal(requests.length, 0);
  await openNote(page, index, before.length, before.length + selected.length); await page.locator('#reply-quote-note').fill(annotation); await page.locator('#reply-quote-done').click();
  await send(page); assert.equal(requests.length, 1);
  const parts = serialized(requests[0]); assert.deepEqual(parts.map((part) => part.type), ['text', 'reply_quote', 'text']);
  assert.equal(parts[1].text, selected); assert.equal(parts[1].before, Array.from(before).slice(-120).join('')); assert.equal(parts[1].after, Array.from(after).slice(0, 120).join(''));
  assert.equal(parts[2].text.trim(), annotation); assert(!('note' in parts[1])); assert(!('instruction' in parts[1]));
  const sent = page.locator('#feed .user-msg').last(); assert((await sent.textContent()).includes(annotation)); await sent.locator('.rq-open').hover(); assert.equal(await page.locator('#reply-quote-tip').textContent(), selected);
});

test('note-outside-session-and-new-task-protect-pending-and-confirm-existing-draft', async (t) => {
  const { page, requests } = await setup(t);
  for (const target of ['.menu-item[data-session-id="seed0"]', '[data-menu-id="new"]']) {
    await page.locator('#chat-input').fill('原草稿'); await add(page, 1, 0, 15); const title = await page.locator('#chat-title').textContent();
    await openNote(page, 0, 0, 30); await page.locator('#reply-quote-note').fill('补充要求'); await page.locator(target).click();
    assert(!await page.locator('#switch-mask').isVisible()); assert.equal(await page.locator('#chat-title').textContent(), title);
    assert.equal(await page.locator('#chat-input .reply-quote-pill').count(), 1); assert(!(await page.locator('#chat-input').textContent()).includes('补充要求'));
    await page.locator(target).click(); assert(!await page.locator('#reply-quote-popover').isVisible()); assert(!await page.locator('#switch-mask').isVisible());
    await page.locator(target).click(); assert(await page.locator('#switch-mask').isVisible()); await page.locator('#switch-cancel').click();
    assert.equal(await page.locator('#chat-input .reply-quote-pill').count(), 1);
  }
  assert.equal(requests.length, 0);
});

test('note-scroll-resize-blur-and-source-rebuild-keep-transaction', async (t) => {
  const { page } = await setup(t); const source = await page.locator('#feed .answer').first().textContent();
  const selected = await openNote(page, 0, 0, 40); await page.locator('#reply-quote-note').fill('保留的注释');
  await page.locator('#chat-scroll').evaluate((node) => { node.scrollTop += 120; }); await page.setViewportSize({ width: 900, height: 720 });
  await page.evaluate(() => dispatchEvent(new Event('blur'))); assert(await page.locator('#reply-quote-popover').isVisible());
  assert.equal(await page.locator('#reply-quote-note').inputValue(), '保留的注释'); assert.equal(await page.locator('#chat-input .reply-quote-pill').count(), 0);
  await page.locator('#feed .answer').first().evaluate((node, value) => { node.textContent = value; }, source);
  await page.setViewportSize({ width: 960, height: 740 }); await page.waitForSelector('.reply-draft-highlight'); await page.waitForTimeout(3100);
  assert.equal(await page.locator('.reply-draft-highlight').textContent(), selected); await page.locator('#reply-quote-done').click();
  assert.equal(await page.locator('#feed .answer').first().textContent(), source); assert.equal(await page.locator('.reply-draft-highlight').count(), 0);
  assert((await page.locator('#chat-input').textContent()).includes('保留的注释'));
});

test('note-outside-file-switch-and-existing-tag-do-not-execute-during-protection', async (t) => {
  const { page, requests } = await setup(t); await page.locator('#feed .doc-card').filter({ hasText: '.docx' }).first().click();
  const active = await page.locator('.canvas-tab.active').textContent(); await add(page, 0, 0, 35); await openNote(page, 1, 0, 18);
  await page.locator('#feed .doc-card').filter({ hasText: '.xlsx' }).first().click(); assert.equal(await page.locator('.canvas-tab.active').textContent(), active);
  await page.locator('#feed .doc-card').filter({ hasText: '.xlsx' }).first().click(); assert.notEqual(await page.locator('.canvas-tab.active').textContent(), active);
  const selected = await page.locator('#chat-input .rq-preview').textContent(); await openNote(page, 1, 0, 40); await page.locator('#reply-quote-note').fill('待丢弃');
  await page.locator('#chat-input .rq-open').first().click(); assert.equal(await page.locator('#chat-input .reply-quote-pill').count(), 1); assert.equal(await page.locator('.reply-source-highlight').count(), 0);
  await page.locator('#chat-input .rq-open').first().click(); assert(!await page.locator('#reply-quote-popover').isVisible()); assert.equal(await page.locator('.reply-source-highlight').count(), 0);
  await page.locator('#chat-input .rq-open').first().click(); assert.equal(await page.locator('.reply-source-highlight').textContent(), selected); assert.equal(requests.length, 0);
});

test('note-can-be-added-to-draft-during-an-existing-request-without-submitting', async (t) => {
  const { page, requests } = await setup(t, { delay: 1800 }); await page.locator('#chat-input').fill('先说明一下'); await page.locator('.mic-btn[data-send="chat"]').click();
  await page.waitForFunction(() => document.querySelector('.mic-btn[data-send="chat"]').disabled); await openNote(page, 0, 0, 35);
  await page.locator('#reply-quote-note').fill('下一轮要求'); await page.locator('#reply-quote-note').press('Enter');
  assert.equal(requests.length, 1); await page.waitForFunction(() => !document.querySelector('.mic-btn[data-send="chat"]').disabled);
  assert.equal(await page.locator('#chat-input .reply-quote-pill').count(), 1); assert((await page.locator('#chat-input').textContent()).includes('下一轮要求'));
});

test('new-references-start-separate-lines-and-keep-sent-and-model-line-breaks', async (t) => {
  const { page, requests } = await setup(t); await page.locator('#chat-input').fill('请分别解释');
  await add(page, 0, 0, 30); await openNote(page, 1, 0, 30); await page.locator('#reply-quote-note').fill('第二段的注释'); await page.locator('#reply-quote-done').click();
  await add(page, 2, 0, 30);
  const positions = await page.locator('#chat-input .reply-quote-pill').evaluateAll((nodes) => nodes.map((node) => { const r = node.getBoundingClientRect(); return { x: r.x, y: r.y }; }));
  assert.equal(positions.length, 3); assert(positions[1].y > positions[0].y + 20 && positions[2].y > positions[1].y + 20);
  assert(positions.every((point) => Math.abs(point.x - positions[0].x) < 1));
  await page.locator('#chat-composer-wrap').screenshot({ path: path.join(output, 'references-auto-new-lines.png') });
  await send(page); const parts = serialized(requests[0]);
  for (let i = 0; i < parts.length; i++) if (parts[i].type === 'reply_quote') assert(i > 0 && parts[i - 1].type === 'text' && parts[i - 1].text.endsWith('\n'));
  const sent = await page.locator('#feed .user-msg').last().locator('.reply-quote-pill').evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().y));
  assert(sent[1] > sent[0] + 20 && sent[2] > sent[1] + 20);
  await page.locator('#chat-input').fill('已有文字\n'); await add(page, 0, 0, 18); await send(page);
  assert.equal(serialized(requests[1])[0].text, '已有文字\n');
  await page.locator('#chat-input').fill(''); await add(page, 0, 0, 18); await send(page); assert.equal(serialized(requests[2])[0].type, 'reply_quote');
});

async function inputSnapshot(input) {
  return input.evaluate((node) => ({ value: node.value, start: node.selectionStart, end: node.selectionEnd,
    direction: node.selectionDirection, scroll: node.scrollTop, focus: node.ownerDocument.activeElement.id }));
}
async function draftMarkup(page) {
  return page.locator('#chat-input').evaluate((node) => {
    const clone = node.cloneNode(true); clone.querySelectorAll('[style=""]').forEach((item) => item.removeAttribute('style')); return clone.innerHTML;
  });
}
async function openCanvasNote(page, frame = page, type = 'docx', mode = 'A') {
  await frame.evaluate((value) => localStorage.setItem('lingxi_sel_mode', value), mode);
  if (type === 'xlsx') {
    const rows = frame.locator('.et-grid tbody tr');
    const index = await rows.evaluateAll((nodes) => nodes.findIndex((row) => row.querySelectorAll('td .cell').length >= 2));
    const row = rows.nth(index); await row.scrollIntoViewIfNeeded();
    const a = await row.locator('td').nth(0).boundingBox(), b = await row.locator('td').nth(1).boundingBox();
    await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2); await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 6 }); await page.mouse.up();
  } else {
    const text = frame.locator(type === 'pptx' ? '.ppt-canvas [data-field="t"]' : '.doc-sheet p').first();
    await text.scrollIntoViewIfNeeded(); await text.evaluate((node) => { const range = document.createRange(); range.selectNodeContents(node); const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range); document.dispatchEvent(new Event('selectionchange')); });
  }
  await frame.locator('#sel-toolbar .st-ai').click(); await frame.locator('#sel-pop-input').waitFor({ state: 'visible' });
}
async function previewFrame(page, id) {
  await page.evaluate((value) => Docspace.openPreview(value), id);
  const frame = await (await page.waitForSelector('#ds-preview-' + id + ' iframe')).contentFrame();
  await frame.waitForSelector('#canvas-file-name'); return frame;
}

test('refine-equivalent-body-boundaries-capture-same-text-and-reject-card-overlap', async (t) => {
  const { page, requests } = await setup(t);
  const answer = page.locator('#feed .answer').filter({ hasText: '研究中间件' }).first(); await answer.scrollIntoViewIfNeeded();
  for (const variant of ['text', 'end-parent', 'whole-parent', 'start-parent', 'trailing-newline']) {
    const expected = await answer.evaluate((node, variant) => {
      const source = node.textContent, walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT), texts = []; let next;
      while ((next = walker.nextNode())) texts.push(next);
      const point = (at) => { for (const n of texts) { if (at <= n.length) return [n, at]; at -= n.length; } return [texts.at(-1), texts.at(-1).length]; };
      let start = source.lastIndexOf('\n\n') + 2, end = source.length;
      const range = document.createRange(); range.setStart(...point(start)); range.setEnd(...point(end));
      if (variant === 'end-parent') range.setEndAfter(node);
      if (variant === 'whole-parent') { range.selectNode(node); start = 0; }
      if (variant === 'start-parent') { range.setStartBefore(node); range.setEnd(...point(20)); start = 0; end = 20; }
      if (variant === 'trailing-newline') { const newline = document.createTextNode('\n'); node.after(newline); range.setEndAfter(newline); }
      const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range); document.dispatchEvent(new Event('selectionchange'));
      return { text: source.slice(start, end).trim(), source, start, end };
    }, variant);
    await page.locator('#reply-quote-toolbar button').click(); await page.locator('#reply-quote-done').click();
    await send(page); const actual = serialized(requests.at(-1)).find((part) => part.type === 'reply_quote');
    assert.equal(actual.text, expected.text); assert.equal(expected.source.slice(actual.start, actual.end), actual.text);
    assert.equal(actual.before, Array.from(expected.source.slice(0, actual.start)).slice(-120).join(''));
    assert.equal(actual.after, Array.from(expected.source.slice(actual.end)).slice(0, 120).join(''));
    await page.locator('#chat-input').fill('');
  }
  await answer.evaluate((node) => { const range = document.createRange(); range.selectNodeContents(node); range.setEndAfter(node.parentElement.querySelector('.doc-card')); const s = getSelection(); s.removeAllRanges(); s.addRange(range); document.dispatchEvent(new Event('selectionchange')); });
  assert(!await page.locator('#reply-quote-toolbar').isVisible()); assert.equal(requests.length, 5);
});

test('refine-native-forward-reverse-last-paragraph-release-and-keyboard', async (t) => {
  const { page } = await setup(t); const answer = page.locator('#feed .answer').filter({ hasText: '研究中间件' }).first();
  for (const reverse of [false, true]) {
    await answer.scrollIntoViewIfNeeded();
    const points = await answer.evaluate((node) => {
      const text = node.firstChild, start = text.textContent.lastIndexOf('\n\n') + 2;
      const point = (at) => { const range = document.createRange(); range.setStart(text, at); range.collapse(true); const r = range.getBoundingClientRect(); return { x: r.left + 1, y: r.top + r.height / 2 }; };
      return { a: point(start), b: point(text.length), text: text.textContent.slice(start).trim() };
    });
    const from = reverse ? points.b : points.a, to = reverse ? points.a : points.b;
    await page.mouse.move(from.x, from.y); await page.mouse.down(); await page.mouse.move(to.x, to.y, { steps: 12 });
    assert(!await page.locator('#reply-quote-toolbar').isVisible()); await page.mouse.up();
    await page.locator('#reply-quote-toolbar button').click(); await page.locator('#reply-quote-done').click();
    assert.equal(await page.locator('#chat-input .rq-preview').textContent(), points.text); await page.locator('#chat-input').fill('');
  }
  await answer.evaluate((node) => { const range = document.createRange(); range.selectNodeContents(node); const s = getSelection(); s.removeAllRanges(); s.addRange(range); });
  await page.keyboard.press('Shift+ArrowLeft'); await page.locator('#reply-quote-toolbar').waitFor({ state: 'visible' });
});

test('refine-quote-warning-preserves-caret-scroll-content-edits-reset-and-discard-is-clean', async (t) => {
  const { page, requests } = await setup(t); await page.locator('#chat-input').fill('保留草稿'); await add(page, 1, 0, 12);
  const draft = await draftMarkup(page); await openNote(page, 0, 0, 35);
  const note = page.locator('#reply-quote-note'), pop = page.locator('#reply-quote-popover');
  await note.fill(('保留光标与内容\n').repeat(25)); await note.evaluate((node) => { node.setSelectionRange(5, 11, 'backward'); node.scrollTop = 100; });
  await pop.evaluate((node) => node.addEventListener('animationstart', (event) => { node._guardMotion = { name: event.animationName, frames: node.getAnimations()[0]?.effect.getKeyframes().map((frame) => frame.transform) }; }));
  const before = await inputSnapshot(note), bounds = await pop.boundingBox();
  await page.locator('#chat-title').click(); assert(await pop.isVisible()); assert.equal(await pop.getAttribute('data-popover-warning'), 'true');
  await page.waitForFunction(() => !!document.querySelector('#reply-quote-popover')._guardMotion);
  const motion = await pop.evaluate((node) => node._guardMotion); assert.equal(motion.name, 'popover-guard-nudge'); assert(motion.frames.some((value) => value.includes('4px')));
  assert.deepEqual(await inputSnapshot(note), before); assert.equal(await draftMarkup(page), draft);
  await page.waitForTimeout(300); assert.deepEqual(await pop.boundingBox(), bounds); assert.equal(await pop.getAttribute('class').then((v) => v.includes('popover-guard-shake')), false);
  await pop.screenshot({ path: path.join(output, 'refine-quote-warning-preserved.png') });
  await note.press('ArrowRight'); await page.keyboard.type('修改'); const changed = await inputSnapshot(note);
  await page.locator('#chat-title').click(); assert(await pop.isVisible()); assert.deepEqual(await inputSnapshot(note), changed);
  await page.locator('#chat-title').click(); assert(!await pop.isVisible()); assert.equal(await note.inputValue(), '');
  assert.equal(await draftMarkup(page), draft); assert.equal(await page.locator('.reply-draft-highlight').count(), 0);
  for (const empty of ['', ' \n\t ']) { await openNote(page, 0, 0, 35); await note.fill(empty); await page.locator('#chat-title').click(); assert(!await pop.isVisible()); }
  await openNote(page, 0, 0, 35); assert.equal(await note.inputValue(), ''); await note.press('Escape'); assert.equal(requests.length, 0);
});

test('refine-canvas-docx-xlsx-pptx-and-modes-preserve-warning-and-discard', async (t) => {
  const { page, requests } = await setup(t);
  for (const [type, mode] of [['docx', 'A'], ['docx', 'B'], ['docx', 'C'], ['xlsx', 'A'], ['pptx', 'A']]) {
    await page.locator('#feed .doc-card').filter({ hasText: '.' + type }).first().click();
    await page.locator('#chat-input').fill('已有普通要求'); const draft = await page.locator('#chat-input').innerHTML(), source = await page.locator('#canvas-content').textContent();
    await openCanvasNote(page, page, type, mode); const note = page.locator('#sel-pop-input'), pop = page.locator('#sel-popover');
    await note.fill('保留数字并精简这一段'); await note.evaluate((node) => node.setSelectionRange(2, 5, 'backward')); const before = await inputSnapshot(note);
    const selection = await page.locator('.sel-mark,td.et-range').count(); assert(selection > 0);
    await page.locator('#chat-title').click(); assert(await pop.isVisible()); assert.deepEqual(await inputSnapshot(note), before);
    assert.equal(await page.locator('.sel-mark,td.et-range').count(), selection);
    await page.waitForTimeout(300); await pop.screenshot({ path: path.join(output, 'refine-canvas-' + type + '-' + mode + '.png') });
    await page.locator('#chat-title').click(); assert(!await pop.isVisible()); assert.equal(await note.inputValue(), '');
    assert.equal(await page.locator('.sel-mark,td.et-range').count(), 0); assert.equal(await page.locator('#canvas-content').textContent(), source);
    assert.equal(await page.locator('#chat-input').innerHTML(), draft);
    await openCanvasNote(page, page, type, mode); assert.equal(await note.inputValue(), ''); await page.locator('#chat-title').click(); assert(!await pop.isVisible());
  }
  assert.equal(requests.length, 0);
});

test('refine-canvas-iframe-external-parent-clicks-and-edit-reset-do-not-navigate', async (t) => {
  const { page, requests } = await setup(t), frame = await previewFrame(page, 'local-doc');
  await openCanvasNote(page, frame); const note = frame.locator('#sel-pop-input'), pop = frame.locator('#sel-popover');
  await note.fill('保留在预览中'); await note.evaluate((node) => node.setSelectionRange(2, 2)); const before = await inputSnapshot(note);
  await page.locator('[data-menu-id="new"]').click(); assert(await pop.isVisible()); assert.deepEqual(await inputSnapshot(note), before);
  assert(await page.locator('#view-docspace').isVisible());
  await note.press('End'); await page.keyboard.type('修改'); await page.locator('[data-menu-id="new"]').click(); assert(await pop.isVisible());
  await page.locator('[data-menu-id="new"]').click(); assert(!await pop.isVisible()); assert.equal(await note.inputValue(), ''); assert(await page.locator('#view-docspace').isVisible());
  await page.locator('[data-menu-id="new"]').click(); assert(await page.locator('#view-home').isVisible()); assert.equal(requests.length, 0);
});

test('refine-outside-counters-are-independent-and-reduced-motion-keeps-position', async (t) => {
  const { page, requests } = await setup(t);
  await page.emulateMedia({ reducedMotion: 'reduce' }); await openNote(page, 0, 0, 25); await page.locator('#reply-quote-note').fill('减少动态效果');
  const pop = page.locator('#reply-quote-popover'), before = await pop.boundingBox(); await page.locator('#chat-title').click();
  assert.equal(await pop.evaluate((node) => getComputedStyle(node).animationName), 'popover-guard-still'); assert.deepEqual(await pop.boundingBox(), before);
  await page.locator('#reply-quote-note').press('Escape');
  await page.locator('#feed .doc-card').filter({ hasText: '.docx' }).first().click(); await openCanvasNote(page); await page.locator('#sel-pop-input').fill('独立的一次提醒');
  await page.locator('#chat-title').click(); assert(await page.locator('#sel-popover').isVisible()); assert.equal(await page.locator('#sel-popover').getAttribute('data-popover-warning'), 'true');
  await page.locator('#chat-title').click(); assert(!await page.locator('#sel-popover').isVisible());
  await openNote(page, 0, 0, 25); await page.locator('#reply-quote-note').fill('新的一次提醒'); await page.locator('#chat-title').click(); assert(await pop.isVisible());
  await page.locator('#reply-quote-note').press('Escape'); assert.equal(requests.length, 0);
});

test('refine-rapid-two-clicks-discard-once-and-do-not-recover-cancelled-content', async (t) => {
  const { page, requests } = await setup(t); await page.locator('#chat-input').fill('保留的草稿'); await openNote(page, 0, 0, 30);
  await page.locator('#reply-quote-note').fill('快速两次外点将丢弃'); await page.locator('#chat-title').dblclick();
  assert(!await page.locator('#reply-quote-popover').isVisible()); assert.equal(await page.locator('#chat-input').textContent(), '保留的草稿');
  await openNote(page, 0, 0, 30); assert.equal(await page.locator('#reply-quote-note').inputValue(), ''); await page.locator('#reply-quote-note').press('Escape');
  await page.locator('#feed .doc-card').filter({ hasText: '.docx' }).first().click(); await openCanvasNote(page); await page.locator('#sel-pop-input').fill('同样不恢复');
  await page.locator('#chat-title').dblclick(); assert(!await page.locator('#sel-popover').isVisible()); assert.equal(await page.locator('.sel-mark,td.et-range').count(), 0);
  await openCanvasNote(page); assert.equal(await page.locator('#sel-pop-input').inputValue(), ''); await page.locator('#sel-pop-input').fill(' \n '); await page.locator('#chat-title').click();
  assert(!await page.locator('#sel-popover').isVisible()); assert.equal(requests.length, 0);
});

test('refine-direct-file-preview-keeps-outside-protection-across-parent', async (t) => {
  const { page, requests } = await setup(t);
  await page.goto(require('node:url').pathToFileURL(path.join(root, 'index.html')).href);
  await page.waitForSelector('#feed .answer'); const frame = await previewFrame(page, 'local-doc'); await openCanvasNote(page, frame);
  await frame.locator('#sel-pop-input').fill('直接打开文件也保留');
  const before = await inputSnapshot(frame.locator('#sel-pop-input'));
  t.diagnostic('file parent DOM access: ' + await frame.evaluate(() => { try { return !!parent.document; } catch (_) { return false; } }));
  await page.locator('[data-menu-id="new"]').click(); await frame.locator('#sel-popover[data-popover-warning="true"]').waitFor({ state: 'visible' });
  assert.deepEqual(await inputSnapshot(frame.locator('#sel-pop-input')), before);
  await page.locator('[data-menu-id="new"]').click(); await frame.locator('#sel-popover').waitFor({ state: 'hidden' });
  assert(await page.locator('#view-docspace').isVisible()); assert.equal(requests.length, 0);
});
