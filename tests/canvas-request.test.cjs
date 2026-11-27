/* Run with: node --test tests/canvas-request.test.cjs. No model or browser dependency. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const app = fs.readFileSync(path.join(root, 'js/app.js'), 'utf8');
const model = fs.readFileSync(path.join(root, 'js/model-chat.js'), 'utf8');

function element(tag = 'div', children = [], options = {}) {
  const classes = new Set(options.classes || []);
  const node = { nodeType: 1, tagName: tag.toUpperCase(), childNodes: children, dataset: options.dataset || {},
    classList: { contains: (name) => classes.has(name), add: (...names) => names.forEach((name) => classes.add(name)),
      remove: (...names) => names.forEach((name) => classes.delete(name)),
      toggle: (name, value) => { const on = value ?? !classes.has(name); on ? classes.add(name) : classes.delete(name); return on; } },
    querySelector: () => null, querySelectorAll: () => [], ...options };
  children.forEach((child, index) => { child.nextSibling = children[index + 1] || null; });
  return node;
}
const text = (value) => ({ nodeType: 3, textContent: value });
const pill = (id) => element('span', [text('display only'), element('button', [text('remove')])], { classes: ['sel-pill'], dataset: { sel: id } });
const json = (value) => JSON.parse(JSON.stringify(value));
function selection(id = 'one', type = 'docx') {
  return { id, type, text: `原文-${id}`, instruction: '过期要求：正式一点',
    doc: { id: 'doc', name: '示例.' + type, type }, cells: type === 'xlsx' ? [{ addr: 'B2', v: '32' }] : undefined };
}
function harness({ search = '', saved, children = [], sels = [], key = 'test-only-not-a-real-key' } = {}) {
  const storage = new Map();
  if (saved !== undefined) storage.set('lingxi_full_reply_mode', saved);
  if (key) storage.set('lingxi_bailian_key', key);
  const nodes = { '#chat-input': element('div', children), '.main': element('main', [], { classes: ['canvas-full'] }) };
  const captured = [];
  const context = vm.createContext({ URLSearchParams, AbortController, setTimeout, clearTimeout,
    MiniReplyState: require('../js/mini-reply-state.js'),
    PopoverGuard: { protect: () => false },
    location: { search }, document: { querySelector: (selector) => nodes[selector], querySelectorAll: () => [] },
    DOMParser: class { parseFromString(value) { return { body: element('div', [text(value)]), querySelector: () => null, querySelectorAll: () => [] }; } },
    localStorage: { getItem: (name) => storage.get(name) ?? null, setItem: (name, value) => storage.set(name, String(value)) },
    fetch: async (url, options) => {
      const request = { url, ...JSON.parse(options.body) };
      captured.push(request);
      const target = /本次目标：选区 (\d+)/.exec(request.messages[1]?.content || '')?.[1];
      return { ok: true, json: async () => ({ choices: [{ message: { content: '测试修改结果-' + (target || 'chat') }, finish_reason: 'stop' }] }) };
    } });
  context.window = context;
  vm.runInContext(model, context, { filename: 'js/model-chat.js' });
  const instrumented = app.replace(/  init\(\);\s*\}\)\(\);\s*$/, `
    window.testApi = { composerSegments, plainSegments, editOneSel, applyAiResult, getReplyMode, getSelMode,
      setSelections(values) { values.forEach((sel) => selById.set(sel.id, sel)); },
      setDisplayed(doc) { displayedDoc = doc; },
      async runFlow(segments, doc) {
        const events = []; const session = { id: 'test', messages: [] };
        sessions = [session]; currentId = session.id; displayedDoc = doc;
        showView = () => {}; renderMenu = () => {}; saveCanvasEdits = () => {};
        touchSession = (s) => { s.streaming = true; };
        renderUserMsg = (parts) => events.push({ type: 'user', segments: parts });
        setSending = () => {}; refreshEditbar = () => {}; publishPreview = () => {};
        renderCanvas = () => {}; scrollBottom = () => {}; renderActions = () => {};
        toast = (value) => events.push({ type: 'toast', value });
        renderAiShell = () => ({ block: Object.assign(document.createElement('div'), { dataset: {} }), headText: {}, detail: {}, answer: {} });
        renderSteps = (host, steps) => steps.map(() => ({ querySelector: () => ({}) }));
        attachFloatShell = () => events.push({ type: 'float' });
        typeText = async (node, value) => { node.textContent = value; };
        await runSelFlow(segments);
        return { events, session, running };
      },
      routeComposer() {
        const routed = []; const session = { id: 'test', messages: [], draftFiles: [] };
        sessions = [session]; currentId = session.id;
        clearComposer = () => {}; renderChatFiles = () => {};
        setFullscreen = (on) => { routed.push(['fullscreen', on]); $('.main').classList.toggle('canvas-full', on); };
        sendMessage = (text, files) => routed.push(['chat', text, files]);
        runSelFlow = (segments, files) => routed.push(['selection', segments, files]);
        sendComposer(); return routed;
      }
    };
  })();`);
  assert.notEqual(instrumented, app, 'Test entry must replace only application initialization');
  vm.runInContext(instrumented.replace('new Promise((r) => setTimeout(r, ms))', 'Promise.resolve()'), context, { filename: 'js/app.js' });
  context.testApi.setSelections(sels);
  return { api: context.testApi, context, captured, storage, nodes };
}
function orderedMessage(content) {
  return JSON.parse(content.split('本轮完整消息（按用户排列顺序）：\n')[1].split('\n\n本次目标：')[0]);
}

test('reply reference keeps original fields without becoming a numbered Canvas target', async () => {
  const h = harness(), sel = selection(), quote = { id: 'q', sessionId: 's', messageId: 'reply', replyNumber: 2, text: '参考原文', before: '前文', after: '后文', start: 2, end: 6 };
  const segments = h.api.plainSegments([{ t: 'text', v: '参考' }, { t: 'quote', quote }, { t: 'text', v: '改写' }, { t: 'sel', sel }]);
  quote.text = '之后的变化'; assert.equal(segments[1].quote.text, '参考原文');
  await h.api.editOneSel(sel, segments, 1);
  const sent = orderedMessage(h.captured[0].messages[1].content);
  assert.deepEqual(sent.map((part) => part.type), ['text', 'reply_quote', 'text', 'selection']); assert.equal(sent[3].index, 1);
  assert.equal(sent[1].messageId, 'reply'); assert.equal(sent[1].before, '前文'); assert.equal(sent[1].after, '后文');
});

test('nested mixed composer preserves latest text, pill order and line breaks without stale instructions', () => {
  const sel = selection();
  const h = harness({ sels: [sel], children: [text('保留数字'), element('div', [element('b', [pill(sel.id)]),
    text('口语一点'), element('br'), text('不要增加事实')]), element('div', [text('保持篇幅')])] });
  const segments = json(h.api.composerSegments());
  assert.deepEqual(segments.map((part) => part.t === 'text' ? part.v : part.sel.id),
    ['保留数字\n', 'one', '口语一点\n不要增加事实\n保持篇幅']);
  assert(!JSON.stringify(segments).includes('正式一点'));
  sel.cells = [{ addr: 'B2', v: '32' }];
  const copy = h.api.plainSegments([{ t: 'sel', sel }]);
  sel.cells[0].v = '99';
  assert.equal(copy[0].sel.cells[0].v, '32');
  assert.equal(copy[0].sel.doc, sel.doc, 'Keep write-back document identity');
});

test('actual model transport receives edited requirements, whole-message constraints and explicit target', async () => {
  const sel = selection();
  const h = harness({ sels: [sel], children: [text('保留数字，'), pill(sel.id), text('口语一点\n不要增加事实')] });
  const segments = h.api.composerSegments();
  await h.api.editOneSel(segments[1].sel, segments, 1);
  assert.equal(h.captured.length, 1);
  const req = h.captured[0];
  assert.equal(req.model, 'qwen-flash');
  assert.equal(req.stream, false);
  const content = req.messages[1].content;
  assert(content.includes('口语一点'));
  assert(!content.includes('正式一点'));
  assert(content.includes('本次目标：选区 1'));
  assert.deepEqual(orderedMessage(content).map((part) => part.text), ['保留数字，', sel.text, '口语一点\n不要增加事实']);
  const history = h.context.ModelChat.context({ messages: [{ role: 'user', segments: [{ t: 'sel', sel }, { t: 'text', v: '口语一点' }] }] });
  assert(history.messages[1].content.includes('口语一点'));
  assert(!history.messages[1].content.includes('正式一点'));
});

test('deleted local instructions use visible global requirements, then component defaults only if text is empty', async () => {
  for (const type of ['docx', 'xlsx', 'pptx']) {
    const sel = selection('one', type); const h = harness();
    await h.api.editOneSel(sel, [{ t: 'text', v: '保留数字，统一语气' }, { t: 'sel', sel }], 1);
    assert(!h.captured[0].messages[1].content.includes('默认修改要求'));
    assert(!h.captured[0].messages[1].content.includes('正式一点'));
    await h.api.editOneSel(sel, [{ t: 'sel', sel }, { t: 'text', v: ' \n ' }], 1);
    const content = h.captured[1].messages[1].content;
    assert(content.includes(type === 'xlsx' ? '校对并规范化' : '润色这段文字'));
    assert(!content.includes('正式一点'));
    if (type === 'xlsx') assert(content.includes('"B2":"32"'));
  }
});

test('multiple selections use final order and distinct targets; deleted pills do not submit', async () => {
  const one = selection('one'); const two = selection('two');
  const h = harness({ sels: [one, two], children: [text('保留数字，'), pill('two'), text('压缩到一句；'), pill('one'), text('口语一点')] });
  const segments = h.api.composerSegments();
  const targets = segments.filter((part) => part.t === 'sel').map((part) => part.sel);
  const results = await Promise.all(targets.map((sel, index) => h.api.editOneSel(sel, segments, index + 1)));
  assert.equal(h.captured.length, 2);
  h.captured.forEach((req, index) => {
    const content = req.messages[1].content;
    assert(content.includes(`本次目标：选区 ${index + 1}`));
    assert.deepEqual(orderedMessage(content).filter((part) => part.type === 'selection').map((part) => part.text), [two.text, one.text]);
  });
  const contents = { one: one.text, two: two.text, untouched: '保留内容' };
  const doc = one.doc; two.doc = doc;
  const rootEl = { get innerHTML() { return JSON.stringify(contents); }, set innerHTML(value) {},
    querySelector(query) {
      const id = /\[data-anchor="([^"]+)"\]/.exec(query)?.[1];
      return id && id in contents ? { replaceWith(node) { contents[id] = node.textContent; } } : null;
    } };
  h.context.document.createElement = () => rootEl; h.context.document.createTextNode = text;
  for (let index = 0; index < targets.length; index++) {
    targets[index].doc = doc; targets[index].anchorId = targets[index].id;
    assert.equal(await h.api.applyAiResult(targets[index], results[index]), 'ok');
  }
  assert.deepEqual(contents, { one: '测试修改结果-2', two: '测试修改结果-1', untouched: '保留内容' });
  h.nodes['#chat-input'].childNodes = [text('保留数字，'), pill('one'), text('口语一点')];
  const remaining = h.api.composerSegments();
  assert.deepEqual(json(remaining).filter((part) => part.t === 'sel').map((part) => part.sel.id), ['one']);
  await h.api.editOneSel(remaining[1].sel, remaining, 1);
  assert.equal(h.captured.length, 3);
  assert.deepEqual(orderedMessage(h.captured[2].messages[1].content).filter((part) => part.type === 'selection').map((part) => part.text), [one.text]);
});

test('Word, Excel and PPT results write only to their original targets', async () => {
  for (const type of ['docx', 'xlsx', 'pptx']) {
    const h = harness(); const sel = selection('one', type); const doc = sel.doc;
    let rootEl;
    if (type === 'docx') {
      const targets = { one: sel.text, untouched: '保留内容' };
      rootEl = { get innerHTML() { return Object.values(targets).join('|'); }, set innerHTML(value) {},
        querySelector: (query) => query === '[data-anchor="one"]' ? { replaceWith(node) { targets.one = node.textContent; } } : null };
      sel.anchorId = 'one'; h.context.document.createTextNode = text;
      doc.html = rootEl.innerHTML;
    } else if (type === 'xlsx') {
      const cells = [{ tagName: 'TD', cellIndex: 1, textContent: 'unchanged', querySelector: () => null },
        { tagName: 'TD', cellIndex: 2, textContent: '32', querySelector: () => null }];
      rootEl = { get innerHTML() { return cells.map((cell) => cell.textContent).join('|'); }, set innerHTML(value) {},
        querySelectorAll: () => [{ rowIndex: 2, children: cells }] };
    } else doc.pages = [{ t: sel.text, s: '保留内容' }, { t: '另一页' }];
    h.context.document.createElement = () => rootEl;
    const result = type === 'xlsx' ? '{"B2":"测试修改结果"}' : '测试修改结果';
    assert.equal(await h.api.applyAiResult(sel, { text: result }), 'ok');
    if (type === 'pptx') assert.deepEqual(doc.pages, [{ t: '测试修改结果', s: '保留内容' }, { t: '另一页' }]);
    else assert.equal(doc.html, type === 'xlsx' ? 'unchanged|测试修改结果' : '测试修改结果|保留内容');
  }
});

test('real selection execution submits the snapshot once per target, writes results and retains latest history', async () => {
  const sel = selection(); sel.anchorId = sel.id;
  const h = harness({ sels: [sel], children: [text('保留数字，'), pill(sel.id), text('口语一点')] });
  let anchored = true; let content = sel.text;
  const rootEl = { get innerHTML() { return content; }, querySelectorAll: () => [],
    querySelector: () => anchored ? { classList: { add() {} }, replaceWith(node) { content = node.textContent; anchored = false; } } : null };
  h.nodes['#canvas-content'] = rootEl; h.nodes['#status-text'] = {};
  h.context.document.createTextNode = text;
  h.context.document.createElement = () => ({ appendChild() {}, remove() {} });
  h.context.Docspace = { updatePreviewDoc() {}, cachedDoc() { return null; } };
  const segments = h.api.composerSegments();
  const result = await h.api.runFlow(segments, sel.doc);
  assert.equal(h.captured.length, 1);
  assert(h.captured[0].messages[1].content.includes('口语一点'));
  assert.equal(sel.doc.html, '测试修改结果-1');
  assert.equal(result.session.messages.length, 2);
  assert(!JSON.stringify(result.session.messages).includes('正式一点'));
  assert.equal(result.running, false);
  assert(result.events.some((event) => event.type === 'float'));
});

test('selection calls carry one current-document context without changing target format or constraints', async () => {
  const h = harness();
  const current = { id: 'doc', name: '上下文.pptx', type: 'pptx', position: { page: 2 }, pages: [{ t: '发送时最新正文' }] };
  const other = { id: 'other', name: '主动附件.pptx', type: 'pptx', pages: [{ t: '主动附件正文' }] };
  const prepared = h.context.ModelChat.prepareDocuments({ contextFiles: [current], messages: [{ role: 'user', text: '按上下文修改', files: [other] }] }, current);
  for (const type of ['docx', 'xlsx', 'pptx']) {
    const sel = selection('target', type), segments = [{ t: 'sel', sel }, { t: 'text', v: '保留数字，口语一点' }];
    await h.api.editOneSel(sel, segments, 1, prepared.text);
    const messages = h.captured.at(-1).messages;
    assert(messages[0].content.includes('发送时最新正文'));
    assert(messages[0].content.includes('主动附件正文'));
    assert.equal(messages[0].content.split('发送时最新正文').length - 1, 1);
    assert(messages[0].content.includes('"page":2'));
    assert(messages[1].content.startsWith(type === 'xlsx' ? '单元格：' : '原文：'));
    assert(messages[1].content.includes('本次目标：选区 1'));
    assert(messages[1].content.includes('保留数字，口语一点'));
    assert(!messages[0].content.includes('上一轮'));
  }
});

test('reply-mode fallback preserves valid preferences without writing defaults or other settings', () => {
  for (const saved of [undefined, '', 'invalid', 'A', 'B']) {
    const h = harness({ saved });
    h.storage.set('lingxi_mini_visible_chat_demo-user', 'hidden');
    const before = [...h.storage];
    assert.equal(h.api.getReplyMode(), saved === 'A' ? 'A' : 'B');
    assert.deepEqual([...h.storage], before);
    assert.equal(harness({ saved, search: '?preview=cloud-report' }).api.getReplyMode(), 'B');
  }
});

test('composer routes deleted selections to chat, and exits fullscreen only for saved A', () => {
  for (const saved of [undefined, '', 'invalid', 'A', 'B']) {
    const h = harness({ saved, children: [text('普通问题')] });
    const routed = json(h.api.routeComposer());
    assert.deepEqual(routed, saved === 'A' ? [['fullscreen', false], ['chat', '普通问题', []]] : [['chat', '普通问题', []]]);
  }
  const sel = selection();
  const h = harness({ sels: [sel], children: [pill('one'), text('口语一点')] });
  const routed = json(h.api.routeComposer());
  assert.equal(routed[0][0], 'selection');
  assert.equal(routed[0][1][1].v, '口语一点');
  assert(!JSON.stringify(routed).includes('正式一点'));
});
