const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
function data() {
  const context = vm.createContext({}); context.window = context;
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../js/data.js'), 'utf8') + '\nglobalThis.seed = WORKSPACE_SEED;', context);
  return context;
}
function checkedDelivery(reply) {
  assert(reply.doc, 'The generated Office file must remain available');
  const call = reply.steps.findIndex((step) => step.tool === 'wps-cli');
  assert(call > 0, 'WPS must run after file construction');
  assert.equal(reply.steps.filter((step) => step.tool === 'wps-cli').length, 1);
  assert.equal(reply.steps[call].title, '调用 WPS CLI 导出图片');
  assert.equal(reply.steps[call].durationMs, 8000);
  assert.equal(reply.steps[call].toolCall.fileId, reply.doc.id);
  assert.equal(reply.steps[call].toolCall.fileName, reply.doc.name);
  assert(reply.steps[call].toolCall.outputs.length > 0);
  assert.match(reply.stepsHead, /^运行了 .*个命令/);
  assert.equal(reply.steps[call + 1].kind, 'image');
  assert.equal(reply.steps.at(-1).title, '保存文件');
  assert(call + 1 < reply.steps.length - 1, 'Visual checking must finish before delivery');
  assert(!reply.steps[call + 1].tool, 'Lingxi performs the visual check');
}
test('all Office generation routes check WPS-rendered pages before file delivery', () => {
  const context = data();
  for (const [query, type] of [['生成季度分析文档', 'docx'], ['生成PPT', 'pptx'], ['生成表格', 'xlsx']]) {
    const reply = context.buildReply(query);
    assert.equal(reply.doc.type, type); checkedDelivery(reply);
  }
});
test('seed source conversations retain the WPS identity with every file generation record', () => {
  const context = data();
  for (const session of context.seed.sessions) for (const message of session.messages) {
    if (message.reply?.doc) checkedDelivery(message.reply);
  }
});
test('ordinary questions and URL generation do not acquire a WPS tool step', () => {
  const context = data(); context.MockFiles = { webDocument: () => ({ id: 'url', type: 'web', url: 'https://example.com' }) };
  for (const query of ['你好', '总结这份PPT', '生成url']) {
    assert(!context.buildReply(query).steps.some((step) => step.tool === 'wps-cli'));
  }
});

test('different generations keep independent call identities including same-name files', () => {
  const context = data();
  const first = context.buildReply('生成季度分析文档'), second = context.buildReply('生成季度分析文档');
  assert.equal(first.doc.name, second.doc.name);
  const a = first.steps.find((step) => step.toolCall).toolCall, b = second.steps.find((step) => step.toolCall).toolCall;
  assert.notEqual(a.id, b.id); assert.notEqual(a.fileId, b.fileId);
});

test('document process keeps typed events, script progress metadata and matching summary', () => {
  const context = data();
  for (const query of ['生成一个请假条吧', '生成邀请函', '生成PPT', '生成表格']) {
    const reply = context.buildReply(query);
    checkedDelivery(reply);
    assert.equal(reply.steps.length, 17);
    assert.equal(reply.steps[0].kind, 'read');
    assert.equal(reply.steps[0].lineCount, 35);
    assert(reply.steps.some(step => step.kind === 'reasoning'));
    const write = reply.steps.find(step => step.kind === 'write');
    assert.equal(write.charCount, 1558);
    assert.equal(new Set(reply.steps.map(step => step.eventId)).size, reply.steps.length);
    assert.equal(reply.stepsHead, '运行了 6 个命令，查看了 5 个文件，编辑了 1 个文件');
    assert.equal(reply.process.elapsedMs, reply.steps.reduce((sum, step) => sum + step.durationMs, 0));
  }
});
