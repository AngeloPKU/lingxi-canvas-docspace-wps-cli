const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { create } = require('../js/workspace-state.js');
const clone = (value) => JSON.parse(JSON.stringify(value));
const root = path.resolve(__dirname, '..');
function fixtures() {
  const context = vm.createContext({}); context.window = context;
  vm.runInContext(fs.readFileSync(path.join(root, 'js/data.js'), 'utf8') + '\nglobalThis.seed = WORKSPACE_SEED;', context);
  const seed = clone(context.seed);
  for (const file of ['composer-tools.js', 'docspace.js']) vm.runInContext(fs.readFileSync(path.join(root, 'js', file), 'utf8'), context);
  seed.documents = clone(context.Docspace.seedDocuments());
  seed.documents.push(...['cloud-empty', 'cloud-other'].map((id) => ({ id, name: id + '.docx', type: 'docx', sourceKind: 'cloud', html: '<p>' + id + '</p>' })));
  return seed;
}
const begin = (world, sessionId = 'demo', extra = {}) => world.begin({ sessionId, owner: 'parent', title: '新任务', message: { role: 'user', text: '请分析', files: [] }, ...extra });
function finish(world, accepted, extra = {}) {
  const s = clone(accepted.session);
  s.messages.push({ role: 'ai', id: accepted.requestId + '-reply', reply: { answer: '已完成', ...extra } });
  s.streaming = false;
  assert(world.publish(s, s.requestOwner, 1));
}

test('all preset local products use the exact file identity in their source messages and folder', () => {
  const world = create(fixtures());
  assert.deepEqual(world.validateSeeds(), []);
  const local = world.catalog().filter((item) => item.type !== 'folder');
  assert.equal(local.length, 4);
  assert.equal(world.catalog().filter((item) => item.type === 'folder').length, 2);
  for (const doc of local) {
    const source = world.snapshot(world.associated(doc.id));
    assert(source.messages.some((m) => m.reply?.doc?.id === doc.id));
    assert(doc.path.includes(source.id));
    assert.equal(world.document(doc.id).html, doc.html);
  }
});
test('local reopen and multiple viewers share session but retain distinct file membership', () => {
  const world = create(fixtures()), before = world.sessions.map((s) => [s.id, s.lastSentAt]);
  const a = world.join('A', 'local-doc'), b = world.join('B', 'local-sheet');
  assert.equal(a.session.id, b.session.id);
  world.leave('A');
  assert.equal(world.join('A2', 'local-doc').session.id, 'demo');
  assert.deepEqual(world.sessions.map((s) => [s.id, s.lastSentAt]), before);
  const accepted = begin(world, null, { documentId: 'local-sheet', owner: 'B' });
  assert(accepted.accepted);
  assert.deepEqual(accepted.session.messages.at(-1).files, []);
  assert.equal(accepted.message.documentContext.id, 'local-sheet');
  assert.equal(accepted.currentDocument.id, 'local-sheet');
  assert.equal(accepted.createdSession, false);
  finish(world, accepted);
  assert.equal(world.join('B2', 'local-sheet').session.messages.at(-1).reply.answer, '已完成');
});
test('cloud opens are unbound, the same tab reuses its session and reopening starts another', () => {
  const world = create(fixtures()), count = world.sessions.length;
  assert.equal(world.join('C', 'cloud-empty').session, null);
  assert.equal(world.sessions.length, count);
  const accepted = begin(world, null, { documentId: 'cloud-empty', owner: 'C' });
  assert(accepted.accepted); assert.equal(world.sessions.length, count + 1);
  assert.equal(accepted.createdSession, true);
  assert.deepEqual(accepted.message.files.map((f) => f.id), ['cloud-empty']);
  finish(world, accepted, { source: 'fallback' });
  assert.equal(world.associated('cloud-empty', 'C'), accepted.session.id);
  assert.equal(world.associated('cloud-empty'), null);
  assert.equal(world.join('C', 'cloud-empty').session.id, accepted.session.id);
  const next = begin(world, null, { documentId: 'cloud-empty', owner: 'C' });
  assert.equal(next.createdSession, false); assert.deepEqual(next.message.files, []);
  assert.equal(next.message.documentContext.id, 'cloud-empty');
  assert.equal(next.session.id, accepted.session.id); finish(world, next);
  assert.equal(world.sessions.length, count + 1);
  world.leave('C');
  assert.equal(world.join('C2', 'cloud-empty').session, null);
  assert.equal(world.associated('cloud-empty', 'C'), null);
  assert.equal(world.sessions.length, count + 1);
  const reopened = begin(world, null, { documentId: 'cloud-empty', owner: 'C2' });
  assert.notEqual(reopened.session.id, accepted.session.id);
  assert.equal(reopened.session.messages.length, 1); finish(world, reopened);
  assert.equal(world.sessions.length, count + 2);
  assert.equal(world.snapshot(accepted.session.id).messages.length, 4);
  assert.equal(world.join('C3', 'cloud-other').session, null);
  assert.equal(world.join('historical', 'cloud-report').session, null);
  assert(world.snapshot('cloud-review').messages.length > 0);
});

test('cloud sessions belong to the opening instance, not every viewer of the file', () => {
  const world = create(fixtures()), recipients = [];
  world.join('C', 'cloud-empty'); world.join('C-other-view', 'cloud-empty');
  world.subscribe((event) => { if (event.type === 'session') recipients.push([...world.previews.values()].filter((p) => !p.retired && p.sessionId === event.sessionId).map((p) => p.instanceId)); });
  const first = begin(world, null, { documentId: 'cloud-empty', owner: 'C' });
  assert.equal(world.join('C-other-view', 'cloud-empty').session, null);
  finish(world, first);
  assert.equal(world.join('C', 'cloud-empty').session.id, first.session.id);
  const second = begin(world, null, { documentId: 'cloud-empty', owner: 'C-other-view' });
  assert.notEqual(second.session.id, first.session.id); finish(world, second);
  assert.deepEqual(recipients, [['C'], ['C'], ['C-other-view'], ['C-other-view']]);
  assert.equal(world.join('C', 'cloud-other'), null);
});

test('closed cloud executor keeps its history and products without binding the reopened tab', () => {
  const world = create(fixtures()); world.join('old', 'cloud-empty');
  const accepted = begin(world, null, { documentId: 'cloud-empty', owner: 'old' }), count = world.sessions.length;
  world.leave('old'); assert(world.previews.get('old').retired);
  assert.equal(world.associated('cloud-empty', 'old'), null);
  assert.equal(world.join('old', 'cloud-empty'), null);
  assert.equal(world.join('new', 'cloud-empty').session, null);
  assert.equal(begin(world, null, { documentId: 'cloud-empty', owner: 'new' }).reason, 'busy');
  assert.equal(world.sessions.length, count);
  const doc = world.document('cloud-empty');
  assert(world.updateDocument({ ...doc, html: '<p>原任务修改后的内容</p>' }, doc.contentVersion, 'old').accepted);
  finish(world, accepted, { doc: { id: 'old-cloud-product', type: 'docx', name: '同名报告.docx', html: '<p>原任务产物</p>' } });
  assert(!world.previews.has('old')); assert.equal(world.join('new', 'cloud-empty').session, null);
  assert.equal(world.document('cloud-empty').html, '<p>原任务修改后的内容</p>');
  const next = begin(world, null, { documentId: 'cloud-empty', owner: 'new' });
  assert.notEqual(next.session.id, accepted.session.id); assert.equal(next.session.messages.length, 1);
  assert.equal(next.session.messages[0].files[0].html, '<p>原任务修改后的内容</p>');
  finish(world, next, { doc: { id: 'new-cloud-product', type: 'docx', name: '同名报告.docx', html: '<p>新任务产物</p>' } });
  assert.equal(world.associated('old-cloud-product'), accepted.session.id);
  assert.equal(world.associated('new-cloud-product'), next.session.id);
  assert.equal(world.catalog().filter((item) => item.type === 'folder').length, 4);
  assert(!world.publish({ ...accepted.session, streaming: false }, 'old', 2));
  assert.equal(world.associated('cloud-empty', 'new'), next.session.id);
});
test('busy and duplicate submissions do not create empty cloud sessions or second executions', () => {
  const world = create(fixtures()); world.join('C', 'cloud-empty');
  const accepted = begin(world, 'demo', { requestId: 'request-one' }), count = world.sessions.length;
  assert.equal(begin(world, 'demo', { requestId: 'request-one' }).reason, 'duplicate-request');
  assert.equal(begin(world, null, { documentId: 'cloud-empty', owner: 'C' }).reason, 'busy');
  assert.equal(world.associated('cloud-empty'), null); assert.equal(world.sessions.length, count);
  finish(world, accepted);
  assert.equal(world.snapshot('demo').messages.filter((m) => m.id === 'request-one').length, 1);
});
test('snapshots fan out by session, reject delayed sequences and wrong request owners', () => {
  const world = create(fixtures()), observed = [];
  world.join('A', 'local-doc'); world.join('B', 'local-sheet'); world.join('U', 'local-quarter');
  world.subscribe((event) => { if (event.type === 'session') observed.push([...world.previews.values()].filter((p) => p.sessionId === event.sessionId).map((p) => p.instanceId)); });
  const accepted = begin(world, null, { documentId: 'local-doc', owner: 'A' });
  const streamed = clone(accepted.session); streamed.messages.push({ role: 'ai', reply: { answer: '部分内容', streaming: true } });
  assert(world.publish(streamed, 'A', 2));
  assert(!world.publish(streamed, 'A', 1)); assert(!world.publish(streamed, 'B', 3));
  streamed.messages.at(-1).reply = { answer: '完整回复' }; streamed.streaming = false;
  assert(world.publish(streamed, 'A', 3)); assert(!world.publish(streamed, 'A', 4));
  assert(observed.every((views) => JSON.stringify(views) === '["A","B"]'));
  assert.equal(world.snapshot('demo').messages.at(-1).reply.answer, '完整回复');
});
test('retired executor finishes once; reopened view observes and cannot take over', () => {
  const world = create(fixtures()); world.join('old', 'local-doc');
  const accepted = begin(world, null, { documentId: 'local-doc', owner: 'old' });
  world.leave('old'); assert(world.previews.get('old').retired);
  const reopened = world.join('new', 'local-doc'); assert(reopened.session.streaming);
  assert.equal(begin(world, null, { documentId: 'local-doc', owner: 'new' }).reason, 'busy');
  finish(world, accepted, { doc: { id: 'generated-after-close', type: 'xlsx', name: '执行结果.xlsx', html: '<p>结果</p>' } });
  assert(!world.previews.has('old')); assert(world.previews.has('new'));
  assert.equal(world.associated('generated-after-close'), 'demo');
  assert.equal(world.catalog().filter((item) => item.id === 'generated-after-close').length, 1);
});
test('document versions protect current content from history and stale writers across sessions', () => {
  const world = create(fixtures()), doc = world.document('local-doc');
  const updated = world.updateDocument({ ...doc, html: '<p>人工编辑后</p>' }, doc.contentVersion, 'editor');
  assert(updated.accepted); assert.equal(updated.doc.contentVersion, 1);
  assert(!world.updateDocument({ ...doc, html: '<p>过期编辑</p>' }, 0).accepted);
  const accepted = begin(world, 'quarter-analysis', { message: { text: '参考文件', files: [doc] } });
  assert.equal(accepted.session.messages.at(-1).files[0].html, '<p>人工编辑后</p>');
  finish(world, accepted, { doc });
  assert.equal(world.document(doc.id).html, '<p>人工编辑后</p>');
  assert.equal(world.associated(doc.id), 'demo');
});
test('folders are created only for new file identities; same names and referenced files never merge origins', () => {
  const world = create(fixtures()), accepted = begin(world, null);
  assert(!world.catalog().some((item) => item.sessionId === accepted.session.id));
  const source = world.document('local-doc'), fresh = { ...source, id: 'same-name-new-id', sourceKind: undefined };
  finish(world, accepted, { doc: fresh });
  assert.equal(world.associated(fresh.id), accepted.session.id);
  assert.equal(world.associated(source.id), 'demo');
  world.registerArtifact('demo', fresh);
  assert.equal(world.catalog().filter((item) => item.id === fresh.id).length, 1);
  const next = begin(world, accepted.session.id); finish(world, next, { doc: { id: 'second-file', type: 'pptx', name: '汇报.pptx', pages: [] } });
  assert.equal(world.catalog().filter((item) => item.sessionId === accepted.session.id && item.type === 'folder').length, 1);
});
test('URLs and upload references are excluded; runtime additions reset with a fresh workspace', () => {
  const seed = fixtures(), world = create(seed), accepted = begin(world, null);
  finish(world, accepted, { urlDoc: { id: 'url', type: 'web', url: 'https://demo.example' } });
  world.registerArtifact(accepted.session.id, { id: 'upload', type: 'docx', sourceKind: 'upload', name: '上传.docx' });
  assert(!world.catalog().some((item) => item.sessionId === accepted.session.id));
  const next = begin(world, accepted.session.id); finish(world, next, { doc: { id: 'runtime-file', name: '新增.docx', type: 'docx', html: '<p>新增</p>' } });
  assert(world.document('runtime-file'));
  const reset = create(seed); assert.equal(reset.document('runtime-file'), null); assert.equal(reset.sessions.length, seed.sessions.length);
});

test('identical session titles and file names still create independent folders and file identities', () => {
  const world = create(fixtures()), ids = [];
  for (let n = 0; n < 2; n++) {
    const accepted = begin(world, null, { title: '同名任务' }); ids.push(accepted.session.id);
    finish(world, accepted, { doc: { id: 'duplicate-name-' + n, type: 'docx', name: '同名文件.docx', html: '<p>' + n + '</p>' } });
  }
  const folders = world.catalog().filter((item) => item.type === 'folder' && item.name === '同名任务');
  assert.equal(folders.length, 2); assert.notEqual(folders[0].id, folders[1].id);
  assert.notEqual(world.document('duplicate-name-0').path, world.document('duplicate-name-1').path);
  assert.equal(world.associated('duplicate-name-0'), ids[0]); assert.equal(world.associated('duplicate-name-1'), ids[1]);
});


test('preview source ignores temporary session ids, dedupes explicit first attachments and preserves rejected drafts', () => {
  const world = create(fixtures()), count = world.sessions.length;
  assert.equal(begin(world, 'preview-view-C', { owner: 'unknown', documentId: 'cloud-empty' }).reason, 'unknown-preview');
  assert.equal(world.sessions.length, count);
  world.join('C', 'cloud-empty');
  const cloud = world.document('cloud-empty');
  const first = begin(world, 'preview-view-C', { owner: 'C', documentId: cloud.id, message: { text: '首发', files: [cloud, cloud] } });
  assert(first.createdSession); assert.deepEqual(first.message.files.map(f => f.id), [cloud.id]);
  assert.equal(first.message.documentContext.id, cloud.id);
  assert.equal(begin(world, null, { owner: 'C', documentId: cloud.id, requestId: first.requestId }).reason, 'duplicate-request');
  finish(world, first, { source: 'fallback' });
  const next = begin(world, null, { owner: 'C', documentId: cloud.id, message: { text: '主动添加', files: [cloud] } });
  assert.equal(next.createdSession, false); assert.deepEqual(next.message.files.map(f => f.id), [cloud.id]);
  finish(world, next);
});

test('parent new task keeps explicit attachments without applying preview first-message policy', () => {
  const world = create(fixtures()), a = world.document('local-doc');
  const first = begin(world, null, { currentDocument: a });
  assert(first.createdSession); assert.deepEqual(first.message.files, []);
  assert.equal(first.message.documentContext.id, a.id); finish(world, first);
  const second = begin(world, null, { message: { text: '新任务附件', files: [a, a] } });
  assert.deepEqual(second.message.files.map(f => f.id), [a.id]);
  assert.equal(second.message.documentContext, undefined); finish(world, second);
  assert.equal(world.associated(a.id), 'demo');
});

test('accepted message and current snapshot survive poisoned executor attachment metadata and later edits', () => {
  const world = create(fixtures()); world.join('A', 'local-doc');
  const originalHistory = clone(world.snapshot('demo').messages);
  const accepted = begin(world, null, { owner: 'A', documentId: 'local-doc' });
  const current = world.document('local-doc');
  const updated = world.updateDocument({ ...current, html: '<p>接受后修改</p>' }, current.contentVersion, 'editor');
  assert(updated.accepted); assert.notEqual(accepted.currentDocument.html, updated.doc.html);
  const incoming = clone(accepted.session);
  incoming.messages.at(-1).files = [updated.doc]; incoming.messages.at(-1).documentContext = { id: 'local-sheet' };
  incoming.streaming = false; assert(world.publish(incoming, 'A', 1));
  const stored = world.snapshot('demo'); assert.deepEqual(stored.messages.at(-1).files, []);
  assert.equal(stored.messages.at(-1).documentContext.id, 'local-doc');
  assert.deepEqual(stored.messages.slice(0, originalHistory.length), originalHistory);
  const next = begin(world, null, { owner: 'A', documentId: 'local-doc' });
  assert.equal(next.currentDocument.html, updated.doc.html); assert.equal(next.message.documentContext.contentVersion, 1);
  finish(world, next);
});

test('request position and current file are per-entry while same-name references remain distinct', () => {
  const world = create(fixtures()), a = world.document('local-slides');
  const b = { id: 'same-name-ref', name: a.name, type: 'pptx', sourceKind: 'upload', pages: [{ t: '另一份文件' }] };
  const accepted = begin(world, 'demo', { currentDocument: a, position: { page: 2 }, message: { text: '对照', files: [b, b] } });
  assert.equal(accepted.message.documentContext.position.page, 2);
  assert.equal(accepted.currentDocument.position.page, 2);
  assert.deepEqual(accepted.message.files.map(f => f.id), [b.id]);
  assert(accepted.session.contextFiles.some(f => f.id === a.id));
  assert(accepted.session.contextFiles.some(f => f.id === b.id)); finish(world, accepted);
});
