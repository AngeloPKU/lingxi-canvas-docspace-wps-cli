/* mini 最近回复入口：纯运行时状态，不写入会话消息或浏览器存储。 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.MiniReplyState = api;
})(typeof window === 'undefined' ? globalThis : window, function () {
  const parseMode = (value) => value === 'icon' ? 'icon' : 'bar';
  const create = (sessionId) => ({ sessionId, initialized: false, requestId: null, revision: -1,
    completedReplyKey: null, collapsed: true, unread: false, processing: false, hasReply: false,
    active: false, completionHold: null, handledRequests: [], revealVersion: 0 });
  function replyKey(session) {
    const messages = session?.messages || [];
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (m.role === 'ai' && m.reply && !m.reply.streaming) return m.id || session.id + ':history:' + i;
    }
    return null;
  }
  function hasResult(session) {
    const message = (session.messages || []).find((m) => m.id === session.requestId + '-reply' && m.reply && !m.reply.streaming);
    const r = message?.reply;
    return !!r && !!(r.answer?.trim() || r.doc || r.urlDoc || r.steps?.length || r.stepsHead);
  }
  // 顶层页面持有唯一实例；UI 记忆不进入正式会话或持久存储。
  function createBarViews() {
    const views = new Map(), operations = new Set(), requests = new Map();
    function read(sessionId, expanded = false) {
      if (!views.has(sessionId)) views.set(sessionId, { sessionId, expanded, viewRevision: 0, completedRequestId: null });
      return { ...views.get(sessionId) };
    }
    function write(sessionId, expanded, operationId) {
      if (operationId && operations.has(operationId)) return read(sessionId);
      if (operationId) operations.add(operationId);
      const prior = read(sessionId);
      const next = { ...prior, expanded: !!expanded, viewRevision: prior.viewRevision + 1 };
      views.set(sessionId, next); return { ...next };
    }
    function observe(session, eligible = true) {
      const prior = requests.get(session.id);
      if (prior && session.revision != null && session.revision < prior.revision) return null;
      if (!session.requestId) return null;
      const handled = prior?.handled || new Set();
      if (handled.has(session.requestId)) return null;
      const liveCompletion = prior?.requestId === session.requestId && prior.streaming;
      requests.set(session.id, { requestId: session.requestId, streaming: !!session.streaming,
        revision: session.revision ?? prior?.revision ?? -1, handled });
      if (session.streaming) return null;
      handled.add(session.requestId);
      if (!liveCompletion || !eligible || !hasResult(session)) return null;
      const next = { ...write(session.id, true), completedRequestId: session.requestId };
      views.set(session.id, next); return { ...next };
    }
    return { read, write, observe };
  }
  function applyBarView(state, view) {
    if (!state || view?.sessionId !== state.sessionId || view.viewRevision < (state.viewRevision ?? -1)) return state;
    // 本地终态先于顶层确认时，上一轮的读回执不能结束本轮完成保留展示。
    if (state.completionHold && view.completedRequestId !== state.completionHold) return state;
    return { ...state, collapsed: !view.expanded, viewRevision: view.viewRevision,
      completionHold: view.expanded ? state.completionHold : null };
  }
  function sync(previous, session, { visible = false, autoExpand = false, mode = 'icon', eligible = true } = {}) {
    let state = previous?.sessionId === session.id ? previous : create(session.id);
    if (session.revision != null && session.revision < state.revision) return state;
    // 已结束任务的迟到片段及旧任务不能重新成为当前任务。
    if (session.requestId && state.handledRequests.includes(session.requestId)
      && (session.streaming || session.requestId !== state.requestId)) return state;
    const first = !state.initialized;
    const nextRequest = !!session.requestId && session.requestId !== state.requestId;
    const processing = !!session.streaming, key = processing ? null : replyKey(session);
    let collapsed = mode === 'bar' ? state.collapsed
      : first ? !processing : nextRequest && autoExpand ? false : state.collapsed;
    let completionHold = nextRequest ? null : state.completionHold;
    let revealVersion = state.revealVersion;
    const handledRequests = [...state.handledRequests];
    const terminal = !processing && !!session.requestId && !handledRequests.includes(session.requestId);
    const validResult = hasResult(session);
    if (terminal) {
      handledRequests.push(session.requestId);
      if (mode === 'bar' && !validResult) completionHold = null;
      if (!first && state.requestId === session.requestId && state.processing && validResult && mode === 'bar' && eligible) {
        collapsed = false; completionHold = session.requestId; revealVersion++;
      }
    }
    let unread = nextRequest ? false : state.unread;
    if (!processing && key && key !== state.completedReplyKey) unread = first ? false : !(visible && !collapsed);
    if (!key && !processing) unread = false;
    return { ...state, initialized: true, requestId: session.requestId || null,
      revision: session.revision ?? state.revision, processing, hasReply: !!key,
      completedReplyKey: key || state.completedReplyKey, collapsed, unread,
      completionHold, handledRequests, revealVersion };
  }
  function collapse(state, collapsed, viewed = false) {
    return { ...state, collapsed, completionHold: collapsed ? null : state.completionHold,
      unread: !collapsed && viewed && !state.processing ? false : state.unread };
  }
  function activate(state, active) {
    return { ...state, active };
  }
  function hide(state) { return { ...state, active: false, completionHold: null }; }
  function presentation(state, { mode = 'bar', enabled = true, visible = true } = {}) {
    const valid = !!state && (state.processing || state.hasReply);
    const shown = enabled && visible;
    const bar = shown && mode === 'bar' && !!(state?.processing || state?.completionHold || state?.active);
    const body = shown && valid && !state.collapsed && (mode === 'icon' || bar);
    return { bar, body, icon: shown && mode === 'icon' && valid && state.collapsed,
      canExpand: valid, label: state?.processing ? '正在处理中' : '最近的对话' };
  }
  function view(state, { visible = true, sessionId = state.sessionId, replyKey: key = state.completedReplyKey } = {}) {
    return visible && !state.processing && state.sessionId === sessionId && state.completedReplyKey === key
      ? { ...state, unread: false } : state;
  }
  const status = (state) => !state || (!state.processing && !state.hasReply) ? 'empty'
    : state.processing ? 'loading' : state.unread ? 'unread' : 'normal';
  return { parseMode, create, replyKey, createBarViews, applyBarView, sync, collapse, activate, hide, presentation, view, status };
});
