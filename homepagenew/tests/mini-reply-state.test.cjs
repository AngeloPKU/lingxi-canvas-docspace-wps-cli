const { test } = require('node:test');
const assert = require('node:assert/strict');
const M = require('../js/mini-reply-state.js');
const session = (requestId = 'r1', streaming = false, revision = 1) => ({ id: 'S', requestId, streaming, revision,
  messages: streaming ? [{ role: 'user', id: requestId }] : [{ role: 'user', id: requestId },
    { role: 'ai', id: requestId + '-reply', reply: { answer: '回复' } }] });
const start = () => M.sync(M.create('S'), session('r1', true), { autoExpand: true, visible: true });
test('mode values fall back to bar without storage side effects', () => {
  for (const value of [undefined, null, '', 'bogus', 'ICON', 'bar']) assert.equal(M.parseMode(value), 'bar');
  assert.equal(M.parseMode('icon'), 'icon');
});
test('historical reply starts read and collapsed; empty sessions have no entry', () => {
  const state = M.sync(M.create('S'), session());
  assert(state.collapsed); assert.equal(M.status(state), 'normal');
  assert.equal(M.status(M.sync(M.create('E'), { id: 'E', messages: [] })), 'empty');
  assert.equal(M.replyKey({ id: 'H', messages: [{ role: 'ai', reply: {} }] }), 'H:history:0');
});
test('collapsed completion is unread and viewing clears only that completed reply', () => {
  let state = M.collapse(start(), true);
  assert.equal(M.status(state), 'loading');
  state = M.sync(state, session('r1', false, 2), { visible: true });
  assert.equal(M.status(state), 'unread');
  state = M.collapse(state, false, true);
  state = M.collapse(state, true);
  assert.equal(M.status(state), 'normal');
  state = M.sync(state, session('r1', false, 3));
  assert.equal(M.status(state), 'normal');
});
test('visible expanded completion is read; partial viewing does not mark future completion', () => {
  assert.equal(M.status(M.sync(start(), session('r1', false, 2), { visible: true })), 'normal');
  let state = M.collapse(start(), true);
  state = M.collapse(state, false, true);
  state = M.collapse(state, true);
  assert.equal(M.status(M.sync(state, session('r1', false, 2), { visible: true })), 'unread');
});
test('hidden expanded completion remains unread until final content is actually shown', () => {
  let state = M.sync(start(), session('r1', false, 2));
  assert.equal(M.status(state), 'unread');
  assert.equal(M.status(M.view(state, { visible: false })), 'unread');
  assert.equal(M.status(M.view(state)), 'normal');
});
test('new request supersedes unread and delayed snapshots or viewing receipts', () => {
  let state = M.sync(M.collapse(start(), true), session('r1', false, 2));
  state = M.sync(state, session('r2', true, 3), { autoExpand: true });
  assert.equal(M.status(state), 'loading'); assert(!state.unread); assert(!state.collapsed);
  assert.deepEqual(M.sync(state, session('r1', false, 2)), state);
  assert.deepEqual(M.view(state, { replyKey: 'r1-reply' }), state);
  state = M.sync(M.collapse(state, true), session('r2', false, 4));
  assert.equal(M.status(state), 'unread');
  assert.equal(M.status(M.view(state, { replyKey: 'r1-reply' })), 'unread');
});
test('same request streaming preserves collapse and presentation is pure', () => {
  const state = M.collapse(start(), true);
  const next = M.sync(state, session('r1', true, 2), { visible: true, autoExpand: true });
  assert(next.collapsed); assert.equal(M.status(next), 'loading');
  for (const mode of ['bar', 'icon']) { M.parseMode(mode); M.status(next); }
  assert.deepEqual(next, { ...state, revision: 2 });
});
test('viewers are independent and cloud/new session identities do not inherit state', () => {
  const a = M.sync(M.collapse(start(), true), session('r1', false, 2));
  const b = M.sync(M.collapse(start(), true), session('r1', false, 2));
  assert.equal(M.status(M.view(a)), 'normal'); assert.equal(M.status(b), 'unread');
  const cloud = M.sync(b, { id: 'new-tab', messages: [] });
  assert.equal(M.status(cloud), 'empty'); assert(!cloud.unread);
  assert.equal(M.status(M.sync(M.create('S'), session())), 'normal');
});
test('ending without output clears loading; old target acknowledgements never clear newer replies', () => {
  const empty = M.sync(start(), { id: 'S', requestId: 'r1', streaming: false, revision: 2, messages: [] });
  assert.equal(M.status(empty), 'empty');
  const state = M.sync(M.collapse(start(), true), session('r1', false, 2));
  assert.equal(M.status(M.view(state, { sessionId: 'other' })), 'unread');
});

const barSync = (state, snapshot, options = {}) => M.sync(state, snapshot, { mode: 'bar', ...options });
test('bar start preserves both choices and streaming respects the latest manual toggle', () => {
  for (const collapsed of [true, false]) {
    let state = M.collapse(barSync(null, session('history', false)), collapsed);
    state = barSync(state, session('r2', true, 2), { autoExpand: true });
    assert.equal(state.collapsed, collapsed);
    assert(M.presentation(state).bar); assert.equal(M.presentation(state).label, '正在处理中');
    state = M.collapse(state, !collapsed);
    state = barSync(state, session('r2', true, 3), { autoExpand: true });
    assert.equal(state.collapsed, !collapsed);
    state = barSync(state, session('r2', false, 4));
    assert(!state.collapsed); assert.equal(state.revealVersion, 1); assert.equal(state.completionHold, 'r2');
  }
});
test('bar completion remains visible after deactivation and only a new task can reveal again', () => {
  let state = barSync(null, session('r1', true));
  assert(state.collapsed, 'new processing entrance starts collapsed');
  state = barSync(state, session('r1', false, 2));
  state = M.activate(state, false);
  assert(M.presentation(state).body);
  state = M.collapse(state, true);
  state = barSync(state, session('r1', false, 3));
  assert(state.collapsed); assert.equal(state.revealVersion, 1); assert(!M.presentation(state).bar);
  assert.deepEqual(barSync(state, session('r1', true, 4)), state, 'late fragments cannot restart a finished task');
  state = barSync(state, session('r2', true, 4));
  assert(state.collapsed); assert.equal(state.completionHold, null);
  assert.deepEqual(barSync(state, session('r1', false, 5)), state);
  state = barSync(state, session('r2', false, 6));
  assert.equal(state.revealVersion, 2);
  state = M.hide(state);
  state = barSync(state, session('r2', false, 7));
  assert(!state.collapsed); assert.equal(state.completionHold, null); assert.equal(state.revealVersion, 2);
});
test('bar empty activation, hidden precedence and ordinary history deactivation are independent', () => {
  let state = M.activate(barSync(null, { id: 'S', messages: [] }), true);
  assert.deepEqual(M.presentation(state), { bar: true, body: false, icon: false, canExpand: false, label: '最近的对话' });
  assert(!M.presentation(state, { visible: false }).bar);
  assert(!M.presentation(state, { enabled: false }).bar);
  state = M.collapse(M.activate(barSync(null, session()), true), false);
  assert(M.presentation(state).body);
  state = M.activate(state, false);
  assert(!state.collapsed); assert(!M.presentation(state).bar);
  assert(M.presentation(M.activate(state, true)).body);
});
test('history, icon completion, ineligible entrances and failures never replay a bar completion', () => {
  let history = barSync(null, session());
  assert.equal(history.revealVersion, 0); assert(history.collapsed);
  let icon = M.sync(M.collapse(start(), true), session('r1', false, 2));
  icon = barSync(icon, session('r1', false, 3));
  assert(icon.collapsed); assert.equal(icon.revealVersion, 0);
  for (const outcome of ['empty', 'old-history', 'ineligible']) {
    let state = barSync(null, session('r2', true));
    const snapshot = { ...session('r2', false, 2), messages: outcome === 'empty' ? []
      : outcome === 'old-history' ? session('old').messages : session('r2').messages };
    state = barSync(state, snapshot, { eligible: outcome !== 'ineligible' });
    assert.equal(state.revealVersion, 0); assert.equal(state.completionHold, null);
    state = barSync(state, snapshot);
    assert.equal(state.revealVersion, 0);
  }
});
test('bar viewers consume once independently and only actually visible final content is read', () => {
  let a = barSync(null, session('r1', true)), b = barSync(null, session('r1', true));
  a = barSync(a, session('r1', false, 2), { visible: true });
  b = barSync(b, session('r1', false, 2));
  assert.equal(a.revealVersion, 1); assert.equal(b.revealVersion, 1);
  assert.equal(M.status(a), 'normal'); assert.equal(M.status(b), 'unread');
  a = M.collapse(a, true); assert(!b.collapsed);
  assert.equal(M.status(M.view(b)), 'normal');
});
test('session views share choice, isolate identities, seed only once and reset with the runtime', () => {
  const views = M.createBarViews();
  assert.equal(views.read('S').expanded, false);
  const expanded = views.write('S', true, 'op1');
  assert.equal(views.read('S', false).expanded, true);
  assert.equal(views.read('U').expanded, false);
  assert.equal(views.read('seed', true).expanded, true);
  assert.equal(M.createBarViews().read('S').expanded, false);
  let state = M.applyBarView(barSync(null, session()), expanded);
  state = M.activate(state, false); assert(!M.presentation(state).body); assert(!state.collapsed);
  state = M.activate(state, true); assert(M.presentation(state).body);
  state = M.hide(state); assert(!state.collapsed); assert.equal(state.completionHold, null);
  assert.equal(views.read('S').viewRevision, expanded.viewRevision);
});
test('UI versions and operation ids cannot roll back a later user choice or clear unread', () => {
  const views = M.createBarViews();
  views.observe(session('r1', true)); views.observe(session('r1', false, 2));
  const first = views.write('S', true, 'open');
  const second = views.write('S', false, 'close');
  assert.deepEqual(views.write('S', true, 'open'), second);
  let state = { ...barSync(null, session()), unread: true, completionHold: 'r1' };
  state = M.applyBarView(state, second);
  assert(state.collapsed); assert.equal(state.completionHold, null); assert(state.unread);
  assert.deepEqual(M.applyBarView(state, first), state);
  assert.deepEqual(M.applyBarView(state, { ...first, sessionId: 'U' }), state);
});
test('pre-completion UI receipts cannot close a local result awaiting authoritative completion', () => {
  const views = M.createBarViews(); const old = views.read('S');
  let state = barSync(barSync(null, session('r1', true)), session('r1', false, 2));
  assert.deepEqual(M.applyBarView(state, old), state);
  views.observe(session('r1', true)); const completed = views.observe(session('r1', false, 2));
  state = M.applyBarView(state, completed); assert.equal(state.completionHold, 'r1');
  state = M.applyBarView(state, views.write('S', false, 'later-collapse'));
  assert(state.collapsed); assert.equal(state.completionHold, null);
});
test('shared live completion writes once and delayed terminal cannot override a subsequent collapse', () => {
  const views = M.createBarViews();
  assert.equal(views.observe(session()), null, 'history is consumed without expansion');
  assert.equal(views.observe(session('r2', true, 2)), null);
  const completed = views.observe(session('r2', false, 3));
  assert(completed.expanded); assert.equal(completed.completedRequestId, 'r2');
  const closed = views.write('S', false, 'user');
  for (const snapshot of [session('r2', false, 99), session('r2', true, 100), session('r1', false, 101)]) {
    assert.equal(views.observe(snapshot), null);
    assert.deepEqual(views.read('S'), closed);
  }
  let b = barSync(null, session('r2', true, 2));
  b = M.applyBarView(barSync(b, session('r2', false, 3)), closed);
  assert(b.collapsed); assert.equal(b.completionHold, null);
  views.observe(session('r3', true, 102));
  assert(views.observe(session('r3', false, 103)).expanded);
});
test('empty termination and ineligible completion preserve shared and entry choices', () => {
  for (const expanded of [false, true]) {
    const views = M.createBarViews(); views.write('S', expanded);
    let state = M.applyBarView(barSync(null, session('r1', true)), views.read('S'));
    views.observe(session('r1', true));
    const empty = { ...session('r1', false, 2), messages: session('history').messages };
    assert.equal(views.observe(empty), null);
    state = barSync(state, empty);
    assert.equal(state.collapsed, !expanded); assert.equal(state.completionHold, null);
    assert.equal(views.read('S').expanded, expanded);
    views.observe(session('r2', true, 3));
    assert.equal(views.observe(session('r2', false, 4), false), null);
    assert.equal(views.observe(session('r2', false, 5)), null);
    assert.equal(views.read('S').expanded, expanded);
  }
});
