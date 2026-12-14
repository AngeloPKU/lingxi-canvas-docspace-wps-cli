const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createState } = require('../js/popover-guard.js');

test('empty and whitespace dismiss immediately; content warns once before discard', () => {
  for (const value of ['', ' \n\t ', '有内容', '第一段\n第二段']) {
    const state = createState(); state.reset(value);
    assert.equal(state.outside(value), value.trim() ? 'warn' : 'discard');
    assert.equal(state.outside(value), 'discard');
  }
});
test('actual edits reset warning; unchanged input and caret-only work do not', () => {
  const state = createState(); state.reset('初稿'); assert.equal(state.outside('初稿'), 'warn');
  assert.equal(state.edit('初稿'), false); assert.equal(state.outside('初稿'), 'discard');
  state.reset('初稿'); state.outside('初稿'); assert.equal(state.edit('修改'), true);
  assert.equal(state.outside('修改'), 'warn'); assert.equal(state.outside('修改'), 'discard');
  state.reset('要求'); state.outside('要求'); state.edit(' \n'); assert.equal(state.outside(' \n'), 'discard');
});
test('reopening and other popovers have independent protection counts', () => {
  const quote = createState(), canvas = createState();
  quote.reset('相同输入'); canvas.reset('相同输入');
  assert.equal(quote.outside('相同输入'), 'warn'); assert.equal(canvas.outside('相同输入'), 'warn');
  quote.reset(); assert.equal(quote.outside('相同输入'), 'warn');
  assert.equal(canvas.outside('相同输入'), 'discard');
});
