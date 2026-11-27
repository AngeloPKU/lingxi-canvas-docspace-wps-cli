/* 页面内文件、会话和产物目录。无 DOM / 存储依赖，刷新后由示例重新初始化。 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.WorkspaceState = api;
})(typeof window === 'undefined' ? globalThis : window, function () {
  const copy = (value) => value == null ? value : JSON.parse(JSON.stringify(value));
  const unique = (files) => [...new Map(files.filter(Boolean).map((doc) => [doc.id, doc])).values()];
  const safeName = (text) => String(text || '未命名任务').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 72);
  const content = (doc) => JSON.stringify([doc.type, doc.html, doc.pages, doc.sheets, doc.text]);

  function create(options = {}) {
    const sessions = copy(options.sessions || []);
    const documents = new Map(), origins = new Map(), attachmentSessions = new Map();
    const folders = new Map(), previews = new Map(), requests = new Map(), listeners = new Set();
    let clock = Math.max(Date.now(), ...sessions.map((s) => s.lastSentAt || 0)), serial = 0;
    const id = () => 'S' + Date.now().toString(36) + (++serial).toString(36) + Math.random().toString(36).slice(2, 6);
    const session = (key) => sessions.find((s) => s.id === key) || null;
    const notify = (event) => listeners.forEach((fn) => fn(event));
    const cleanDoc = (doc) => { const result = copy(doc); delete result.cur; delete result.editing; delete result.updating;
      Object.keys(result).filter((key) => key.startsWith('_')).forEach((key) => delete result[key]); return result; };
    const resolve = (doc) => documents.get(doc?.id) || doc;
    function reference(doc) {
      if (doc?.id && !documents.has(doc.id)) documents.set(doc.id, { ...cleanDoc(doc), contentVersion: doc.contentVersion || 0 });
      return doc?.id ? copy(resolve(doc)) : null;
    }
    (options.documents || []).forEach(reference);
    function associated(docId, instanceId) {
      if (documents.get(docId)?.sourceKind !== 'cloud') return origins.get(docId) || attachmentSessions.get(docId) || null;
      const view = previews.get(instanceId);
      return view?.docId === docId && !view.retired ? view.sessionId : null;
    }
    function snapshot(sid) {
      const s = session(sid);
      if (!s) return null;
      return copy({ id: s.id, title: s.title, messages: s.messages, contextFiles: (s.contextFiles || []).map(resolve),
        streaming: !!s.streaming, lastSentAt: s.lastSentAt, revision: s.revision || 0,
        requestId: s.requestId, requestOwner: s.requestOwner, environment: s.environment });
    }
    function catalog() {
      return [...folders.values()].flatMap((folder) => [copy(folder), ...folder.fileIds.map((key) => {
        const doc = documents.get(key);
        return { ...copy(doc), parent: folder.id, time: '今天', order: folder.order, size: doc.size || '演示文件' };
      })]);
    }
    function registerArtifact(sid, doc, silent = false) {
      const s = session(sid);
      if (!s || !doc?.id || doc.type === 'web' || doc.sourceKind === 'upload' || doc.sourceKind === 'cloud' || !['docx', 'xlsx', 'pptx', 'image'].includes(doc.type)) return null;
      const known = documents.get(doc.id);
      if (known?.sourceKind === 'cloud' || known?.sourceKind === 'upload') return copy(known);
      // 历史卡片只引用身份，不能用缓存的旧正文覆盖已编辑文件。
      if (origins.has(doc.id)) return copy(known);
      reference(doc);
      origins.set(doc.id, sid);
      const folderId = s.folderId || 'local-session-' + sid;
      if (!folders.has(sid)) folders.set(sid, { id: folderId, parent: 'local', type: 'folder', sessionId: sid,
        name: s.title, fileIds: [], time: '今天', size: '会话产物', order: s.lastSentAt || 0 });
      const folder = folders.get(sid), current = documents.get(doc.id);
      current.sourceKind = 'local'; current.sourceSessionId = sid;
      current.path = 'C:/Users/KSO/Documents/灵犀产物/' + safeName(folder.name) + ' [' + safeName(sid) + ']/' + current.name;
      if (!folder.fileIds.includes(doc.id)) folder.fileIds.push(doc.id);
      if (!silent) notify({ type: 'catalog', sessionId: sid, doc: copy(current) });
      return copy(current);
    }
    sessions.forEach((s) => {
      s.messages ||= []; s.revision ||= 0; s.streaming = false;
      s.messages.forEach((message, index) => { message.id ||= s.id + '-message-' + (index + 1); });
      s.messages.forEach((m) => { if (m.role === 'ai' && m.reply?.doc) registerArtifact(s.id, m.reply.doc, true); });
    });
    function updateDocument(doc, baseVersion = doc?.contentVersion || 0, owner = 'parent') {
      if (!doc?.id) return { accepted: false, reason: 'missing-document' };
      const current = documents.get(doc.id);
      if (!current) { reference(doc); return { accepted: true, doc: copy(documents.get(doc.id)) }; }
      if (baseVersion !== current.contentVersion) return { accepted: false, reason: 'stale-document', doc: copy(current) };
      if (content(current) === content(doc)) return { accepted: true, doc: copy(current) };
      const next = { ...current, ...cleanDoc(doc), contentVersion: current.contentVersion + 1,
        sourceKind: current.sourceKind, sourceSessionId: current.sourceSessionId, path: current.path };
      documents.set(doc.id, next);
      notify({ type: 'document', owner, doc: copy(next) });
      return { accepted: true, doc: copy(next) };
    }
    function join(instanceId, docId) {
      if (!documents.has(docId)) return null;
      const existing = previews.get(instanceId);
      if (existing && (existing.retired || existing.docId !== docId)) return null;
      if (!existing) previews.set(instanceId, { instanceId, docId, sessionId: associated(docId), retired: false });
      return { doc: copy(documents.get(docId)), session: snapshot(associated(docId, instanceId)) };
    }
    function leave(instanceId) {
      const view = previews.get(instanceId);
      if (!view) return;
      // 关闭结束云文档这次 tab 的关联；原请求的会话和执行身份由 requests 保留。
      if (documents.get(view.docId)?.sourceKind === 'cloud') view.sessionId = null;
      if ([...requests.values()].some((r) => r.active && r.owner === instanceId)) view.retired = true;
      else previews.delete(instanceId);
    }
    function begin(input) {
      const requestId = input.requestId || id(), owner = input.owner || 'parent';
      if (requests.has(requestId)) return { accepted: false, reason: 'duplicate-request' };
      if ([...requests.values()].some((r) => r.active)) return { accepted: false, reason: 'busy' };
      const view = owner === 'parent' ? null : previews.get(owner);
      if (owner !== 'parent' && (!view || view.retired || view.docId !== input.documentId)) return { accepted: false, reason: 'unknown-preview' };
      let sid = input.documentId ? associated(input.documentId, owner) : input.sessionId;
      if (input.documentId && !documents.has(input.documentId)) return { accepted: false, reason: 'missing-document' };
      let s = session(sid);
      const createdSession = !s;
      if (!s) {
        s = { id: id(), title: input.title || '文档任务', messages: [], revision: 0 };
        sessions.unshift(s); sid = s.id;
        if (input.documentId && documents.get(input.documentId).sourceKind !== 'cloud') attachmentSessions.set(input.documentId, sid);
      }
      const message = copy(input.message), files = [...(message.files || [])];
      const currentDocument = view ? copy(documents.get(view.docId)) : input.currentDocument ? reference(input.currentDocument) : null;
      delete message.documentContext;
      if (currentDocument) {
        const position = {};
        if (currentDocument.type === 'pptx') position.page = Math.max(1, Math.floor(Number(input.position?.page) || 1));
        if (currentDocument.type === 'xlsx' && input.position?.sheet) position.sheet = String(input.position.sheet);
        currentDocument.position = position;
        message.documentContext = { id: currentDocument.id, name: currentDocument.name, type: currentDocument.type,
          contentVersion: currentDocument.contentVersion || 0, position };
        if (view && createdSession) files.push(currentDocument);
      }
      message.files = unique(files).map((doc) => reference(doc));
      message.id = requestId; message.role = 'user';
      s.messages.push(message);
      s.contextFiles = unique([...(s.contextFiles || []), ...message.files, currentDocument]).map(resolve);
      s.lastSentAt = clock = Math.max(Date.now(), clock + 1); s.streaming = true;
      s.requestId = requestId; s.requestOwner = owner; s.environment = input.environment || 'local'; s.revision++;
      requests.set(requestId, { id: requestId, sessionId: sid, owner, sequence: 0, active: true,
        message: copy(message), currentDocument: copy(currentDocument) });
      previews.forEach((p) => {
        if (!p.retired && p.docId === input.documentId && (documents.get(p.docId).sourceKind !== 'cloud' || p.instanceId === owner)) p.sessionId = sid;
      });
      notify({ type: 'session', sessionId: sid, owner, snapshot: snapshot(sid) });
      return { accepted: true, session: snapshot(sid), requestId, createdSession,
        message: copy(message), currentDocument: copy(currentDocument) };
    }
    function publish(incoming, owner, sequence) {
      const request = requests.get(incoming?.requestId);
      if (!request?.active || request.owner !== owner || request.sessionId !== incoming.id || sequence <= request.sequence) return false;
      const s = session(incoming.id);
      request.sequence = sequence;
      // canvas、draftFiles 和文件正文不从会话快照恢复。
      s.messages = copy(incoming.messages).map((message) => message.id === request.id ? copy(request.message) : message);
      s.streaming = !!incoming.streaming;
      s.contextFiles = unique([...(s.contextFiles || []), ...(incoming.contextFiles || [])]).map((doc) => reference(resolve(doc)));
      s.messages.forEach((m) => { if (m.role === 'ai' && m.reply?.doc && !m.reply.streaming) registerArtifact(s.id, m.reply.doc); });
      s.revision++;
      if (!s.streaming) request.active = false;
      notify({ type: 'session', sessionId: s.id, owner, snapshot: snapshot(s.id) });
      if (!s.streaming) previews.forEach((p, key) => { if (p.retired && key === owner) previews.delete(key); });
      return true;
    }
    function validateSeeds() {
      const errors = [];
      documents.forEach((doc) => {
        if (doc.sourceKind !== 'local') return;
        const sid = origins.get(doc.id), s = session(sid);
        if (!s?.messages.some((m) => m.reply?.doc?.id === doc.id)) errors.push('缺少来源卡片：' + doc.id);
        if (!folders.get(sid)?.fileIds.includes(doc.id)) errors.push('缺少会话目录：' + doc.id);
      });
      previews.forEach((view) => {
        if (!documents.has(view.docId) || (view.sessionId && !session(view.sessionId))) errors.push('无效预览关联：' + view.instanceId);
      });
      return errors;
    }
    return { sessions, previews, snapshot, associated, join, leave, begin, publish, updateDocument, registerArtifact, catalog, validateSeeds,
      document: (key) => copy(documents.get(key) || null), reference,
      subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
      busy: () => [...requests.values()].some((r) => r.active) };
  }
  return { create };
});
