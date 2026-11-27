const { test } = require('node:test');
const assert = require('node:assert/strict');
const { capture, locate, addition, needsNewLine } = require('../js/reply-quotes.js');
const Workspace = require('../js/workspace-state.js');
test('context is separate, bounded by Unicode codepoints, and never splits surrogate pairs', () => {
  const before = '甲😀\n'.repeat(60), text = '被选原文\n第二段', after = 'Ab。 '.repeat(60);
  const quote = capture(before + text + after, before.length, before.length + text.length, { id: 'q' });
  assert.equal(quote.text, text); assert.equal(quote.start, before.length); assert.equal(quote.end, before.length + text.length);
  assert.equal(quote.before, Array.from(before).slice(-120).join('')); assert.equal(Array.from(quote.before).length, 120);
  assert.equal(quote.after, Array.from(after).slice(0, 120).join('')); assert.equal(Array.from(quote.after).length, 120);
  assert(!quote.before.includes(text)); assert(!quote.after.includes(text));
});
test('edges, whole reply, whitespace trimming and short sides preserve exact boundaries', () => {
  const source = '短前文  原文  结尾';
  const quote = capture(source, 3, 9, {}); assert.equal(quote.text, '原文'); assert.equal(quote.before, '短前文  '); assert.equal(quote.after, '  结尾');
  assert.equal(capture('原文后文', 0, 2, {}).before, ''); assert.equal(capture('前文原文', 2, 4, {}).after, '');
  const all = capture('整条回复', 0, 4, {}); assert.equal(all.before, ''); assert.equal(all.after, '');
  assert.equal(capture(' \n ', 0, 3, {}), null);
});
test('repeated text uses exact occurrence and context fallback only when unambiguous', () => {
  const source = '前提甲：采用试点。\n前提乙：采用试点。', start = source.lastIndexOf('采用试点');
  const quote = capture(source, start, start + 4, {}); assert.equal(locate(source, quote).start, start);
  const shifted = '追加的开头\n' + source; assert.equal(locate(shifted, quote).start, start + 6);
  assert.equal(locate('已不存在原文', quote), null);
  assert.equal(locate('相同相同', { text: '相同', start: 10, end: 12, before: '', after: '' }), null);
});
test('seed message identity survives snapshots, clone and reconstruction', () => {
  const seed = { id: 's1', messages: [{ role: 'user', text: '问' }, { role: 'ai', reply: { answer: '答' } }] };
  const workspace = Workspace.create({ sessions: [seed] }); const initial = workspace.snapshot('s1');
  assert(initial.messages.every((m) => m.id)); assert.notEqual(initial.messages[0].id, initial.messages[1].id);
  assert.deepEqual(Workspace.create({ sessions: [initial] }).snapshot('s1').messages.map((m) => m.id), initial.messages.map((m) => m.id));
  assert.equal(seed.messages[0].id, undefined);
});

test('optional annotation produces an independent quote and editable text in final order', () => {
  const quote = capture('前提：被选原文，后文。', 3, 7, { id: 'q1', sessionId: 's1', messageId: 'm1' });
  const note = ' \n说明 <b>原文</b> 😀\n\n第二段要求。\t ', parts = addition(quote, note);
  assert.deepEqual(parts.map((part) => part.t), ['quote', 'text']); assert.notEqual(parts[0].quote, quote);
  assert.deepEqual(parts[0].quote, quote); assert.equal(parts[1].v, note.trim());
  parts[0].quote.text = '其他'; assert.equal(quote.text, '被选原文'); assert(!('note' in quote));
});

test('empty or whitespace-only annotation never supplies a default instruction', () => {
  const quote = { id: 'q', text: '引用全文', before: '前文', after: '后文' };
  for (const note of ['', ' \n\t ', undefined]) assert.deepEqual(addition(quote, note), [{ t: 'quote', quote }]);
});

test('new reference starts a new line unless caret is already on an empty line', () => {
  for (const parts of [[], [{ t: 'text', v: ' \t' }], [{ t: 'text', v: '前文\n  ' }], [{ t: 'quote' }, { t: 'text', v: '\n' }]]) assert.equal(needsNewLine(parts), false);
  for (const parts of [[{ t: 'text', v: '前文' }], [{ t: 'quote' }, { t: 'text', v: ' ' }], [{ t: 'sel' }], [{ t: 'text', v: '前文\n要求' }]]) assert.equal(needsNewLine(parts), true);
});
