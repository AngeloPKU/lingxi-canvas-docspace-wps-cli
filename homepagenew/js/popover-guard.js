/* 浮层外点保护：状态与输入、来源和显式提交动作分离。 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PopoverGuard = api;
})(typeof window === 'undefined' ? globalThis : window, function () {
  function createState() {
    let value = '', warned = false;
    const edit = (next) => { next = String(next || ''); const changed = next !== value; if (changed) warned = false; value = next; return changed; };
    return {
      reset(next = '') { value = String(next); warned = false; },
      edit,
      outside(next) { edit(next); if (!value.trim() || warned) return 'discard'; warned = true; return 'warn'; }
    };
  }
  function hubFor(win) {
    let host = win;
    try { if (win.top.document) host = win.top; } catch (_) { /* 文件预览通过消息协调外点。 */ }
    if (!host.__lingxiPopoverGuard) host.__lingxiPopoverGuard = createHub(host);
    const hub = host.__lingxiPopoverGuard; hub.bind(win); return hub;
  }
  function createHub(host) {
    const controls = [], documents = new WeakSet(), remoteControls = new WeakMap();
    const channel = 'lingxi-popover-guard';
    let gesture = null, gestureTimer, foreignOwner = false, scheduled = false, isolated = false;
    try { isolated = host.parent !== host && !host.parent.document; } catch (_) { isolated = true; }
    function visible(control) {
      if (!control.isOpen() || !control.node.isConnected || !control.node.getClientRects().length) return false;
      let win = control.node.ownerDocument.defaultView;
      try { while (win.frameElement) { if (!win.frameElement.getClientRects().length) return false; win = win.parent; } } catch (_) { /* 本页可见性已检查。 */ }
      return true;
    }
    const active = () => [...controls].reverse().find(visible);
    function changed() {
      if (scheduled) return; scheduled = true;
      Promise.resolve().then(() => {
        scheduled = false; const current = active();
        if (isolated) host.parent.postMessage({ channel, type: 'state', open: !!current }, '*');
        else {
          const owner = current?.remoteWindow || current?.node.ownerDocument.defaultView;
          host.document.querySelectorAll('iframe').forEach((frame) => frame.contentWindow.postMessage({ channel, type: 'owner', other: !!current && frame.contentWindow !== owner }, '*'));
        }
      });
    }
    // file:// 预览使用独立的不透明来源，通过消息传递开关状态，不传递输入内容。
    host.addEventListener('message', (event) => {
      const data = event.data; if (!data || data.channel !== channel) return;
      if (isolated && event.source === host.parent) {
        if (data.type === 'owner') foreignOwner = !!data.other;
        else if (data.type === 'outside') outside(active());
        return;
      }
      const frame = [...host.document.querySelectorAll('iframe')].find((node) => node.contentWindow === event.source);
      if (!frame || !frame.src || new URL(frame.src).pathname !== new URL('index.html', host.location.href).pathname) return;
      if (data.type === 'state') {
        let control = remoteControls.get(event.source);
        if (!control) {
          control = { node: frame, remoteWindow: event.source, open: false, isOpen() { return this.open; }, protect() { this.remoteWindow.postMessage({ channel, type: 'outside' }, '*'); } };
          remoteControls.set(event.source, control); controls.push(control);
        }
        control.open = !!data.open;
        if (control.open) { controls.splice(controls.indexOf(control), 1); controls.push(control); }
        changed();
      } else if (data.type === 'outside') outside(active());
    });
    const consume = (event) => { event.preventDefault(); event.stopImmediatePropagation(); };
    function outside(control) { if (!control) return false; control.protect(); return true; }
    function start(event) {
      clearTimeout(gestureTimer); const control = active();
      gesture = { blocked: foreignOwner || !!control && !control.node.contains(event.target), finished: false };
      if (gesture.blocked) {
        consume(event);
        if (foreignOwner) host.parent.postMessage({ channel, type: 'outside' }, '*');
        else outside(control);
      }
      gestureTimer = setTimeout(() => { gesture = null; }, 1500);
    }
    function handle(event) {
      if (event.type === 'pointerdown') { start(event); return; }
      if (event.type === 'mousedown') { if (!gesture) start(event); else if (gesture.blocked) consume(event); return; }
      if (event.type === 'click') {
        // 键盘或程序产生的独立 click 不属于上一个指针手势。
        if (!gesture || event.detail === 0 && gesture.finished) start(event);
        if (gesture?.blocked) consume(event);
        if (gesture) gesture.finished = true;
        return;
      }
      if (gesture?.blocked) consume(event);
      if (event.type === 'pointercancel') { clearTimeout(gestureTimer); gesture = null; }
    }
    function bind(win) {
      let doc; try { doc = win.document; } catch (_) { return; }
      if (!doc || documents.has(doc)) return; documents.add(doc);
      ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'pointercancel', 'dblclick', 'contextmenu'].forEach((type) => doc.addEventListener(type, handle, true));
      doc.addEventListener('keydown', () => { gesture = null; clearTimeout(gestureTimer); }, true);
      const bindFrames = () => doc.querySelectorAll('iframe').forEach((frame) => {
        if (!frame.__popoverGuardBound) { frame.__popoverGuardBound = true; frame.addEventListener('load', () => bind(frame.contentWindow)); }
        bind(frame.contentWindow);
      });
      if (doc.documentElement) { new win.MutationObserver(bindFrames).observe(doc.documentElement, { childList: true, subtree: true }); bindFrames(); }
    }
    if (isolated) changed();
    return { bind, changed, add(control) { controls.push(control); }, promote(control) { controls.splice(controls.indexOf(control), 1); controls.push(control); changed(); }, protect: () => outside(active()), hasPending: () => !!active() };
  }
  function register({ node, input, isOpen, discard }) {
    const hub = hubFor(node.ownerDocument.defaultView), state = createState(); let timer;
    function stopShake() { clearTimeout(timer); node.classList.remove('popover-guard-shake'); }
    function clear() { state.reset(); stopShake(); delete node.dataset.popoverWarning; hub.changed(); }
    const control = { node, isOpen,
      protect() {
        if (!isOpen()) return false;
        if (state.outside(input.value) === 'discard') { clear(); discard(); }
        else {
          node.dataset.popoverWarning = 'true'; stopShake(); void node.offsetWidth;
          node.classList.add('popover-guard-shake'); timer = setTimeout(stopShake, 280);
        }
        return true;
      }
    };
    input.addEventListener('input', () => { if (state.edit(input.value)) { delete node.dataset.popoverWarning; stopShake(); } });
    hub.add(control);
    return { open() { clear(); state.reset(input.value); hub.promote(control); }, clear, protect: () => control.protect() };
  }
  function protect() { return hubFor(window).protect(); }
  function hasPending() { return hubFor(window).hasPending(); }
  return { createState, register, protect, hasPending };
});
