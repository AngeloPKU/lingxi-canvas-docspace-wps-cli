const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const runtime = vm.createContext({}); runtime.window = runtime;
vm.runInContext(fs.readFileSync(path.join(__dirname, '../js/model-chat.js'), 'utf8'), runtime);
const model = runtime.ModelChat;
const clone = (value) => JSON.parse(JSON.stringify(value));
const doc = (id, text, name = id + '.pptx') => ({ id, name, type: 'pptx', pages: [{ t: text }], contentVersion: 1 });

test('current reply references serialize all fields in visible order beyond the history window', () => {
  const quote = { id: 'q', sessionId: 's', messageId: 'early', replyNumber: 1, text: '较早建议', before: '两人团队', after: '先验证', start: 4, end: 8 };
  const messages = [{ role: 'ai', id: 'early', reply: { answer: '两人团队较早建议先验证' } },
    ...Array.from({ length: 8 }, (_, i) => [{ role: 'user', text: '问题' + i }, { role: 'ai', reply: { answer: '回答' + i } }]).flat(),
    { role: 'user', segments: [{ t: 'text', v: '请解释' }, { t: 'quote', quote }, { t: 'text', v: '的依据' }] }];
  const prepared = model.context({ messages }), submitted = JSON.parse(prepared.messages.at(-1).content.split('\n')[1]);
  assert.deepEqual(clone(submitted).map((part) => part.type), ['text', 'reply_quote', 'text']);
  assert.equal(submitted[1].text, quote.text); assert.equal(submitted[1].before, quote.before); assert.equal(submitted[1].after, quote.after);
  assert.equal(submitted[1].messageId, 'early'); assert(!prepared.messages.some((m) => m.role === 'assistant' && m.content.includes(quote.text)));
});

test('implicit current snapshot wins over history and repository without creating user attachments', () => {
  const old = doc('A', '旧内容'), current = doc('A', '发送时最新内容');
  current.position = { page: 2 };
  const session = { contextFiles: [old], messages: [{ role: 'user', text: '总结', files: [], documentContext: { id: 'A' } }] };
  const before = JSON.stringify(session);
  const prepared = clone(model.context(session, current, () => doc('A', '接受后发生的其他修改')));
  assert.equal(prepared.payload.length, 1); assert(prepared.payload[0].content.includes('发送时最新内容'));
  assert.equal(prepared.position.page, 2); assert.equal(prepared.position.id, 'A');
  assert.equal(prepared.messages[1].content, '总结');
  assert(!prepared.messages[0].content.includes('旧内容'));
  assert.equal(JSON.stringify(session), before);
});

test('visible, implicit and historical references dedupe by id and preserve namesakes', () => {
  const a = doc('A', 'A 正文', '同名.pptx'), b = doc('B', 'B 正文', '同名.pptx');
  const session = { contextFiles: [a, b], messages: [{ role: 'user', text: '对照', files: [a, a, b] }] };
  const prepared = clone(model.context(session, a, (file) => file.id === 'A' ? a : b));
  assert.deepEqual(prepared.payload.map((f) => f.id), ['B', 'A']);
  assert.equal(prepared.payload.filter((f) => f.id === 'A').length, 1);
  assert(prepared.messages[1].content.includes('附带文件：'));
});

test('switching current file updates position while keeping the latest six conversation turns', () => {
  const a = doc('A', 'A 正文'), b = doc('B', 'B 正文');
  const messages = Array.from({ length: 8 }, (_, i) => [{ role: 'user', text: '问题' + i, files: [] },
    { role: 'ai', reply: { answer: '回答' + i } }]).flat();
  const session = { messages, contextFiles: [a, b] };
  assert.equal(model.context(session, a).position.id, 'A');
  const prepared = clone(model.context(session, b));
  assert.equal(prepared.position.id, 'B');
  assert.equal(prepared.messages.filter((m) => m.role === 'user').length, 6);
  assert.equal(prepared.messages[1].content, '问题2');
  assert.equal(prepared.messages.at(-2).content, '问题7');
  assert.equal(model.context(session, null).position, null, 'No active document on workbench');
});

test('document limits retain the current file and do not exceed existing payload budgets', () => {
  const files = Array.from({ length: 10 }, (_, i) => doc('F' + i, '长'.repeat(10000)));
  const current = doc('current', '当前文件正文'.repeat(3000));
  const prepared = clone(model.prepareDocuments({ contextFiles: files, messages: [] }, current));
  assert.equal(prepared.files.length, 8); assert.equal(prepared.payload.at(-1).id, 'current');
  assert.equal(prepared.truncated, true);
  assert(prepared.payload.every((f) => f.content.includes('内容超过演示长度上限')));
  assert(prepared.payload.every((f) => f.content.split('\n[内容超过')[0].length <= 2250));
  const one = clone(model.prepareDocuments({ messages: [] }, current));
  assert.equal(one.payload[0].content.split('\n[内容超过')[0].length, 6000);
});

test('image context stays a placeholder and legacy attachment messages remain intact', () => {
  const image = { id: 'image', name: '示例.svg', type: 'image', html: '不应发送的图片内容' };
  const session = { messages: [{ role: 'user', text: '看看', files: [image] }] };
  const before = JSON.stringify(session), prepared = clone(model.context(session, image));
  assert.equal(prepared.payload[0].content, '[图片]');
  assert(prepared.messages[1].content.includes('附带文件：示例.svg'));
  assert(!prepared.messages[0].content.includes('不应发送'));
  assert.equal(JSON.stringify(session), before);
});
