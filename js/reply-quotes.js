/* 回复引用快照与完整对话交互。位置使用 UTF-16，前后文按码点计数。 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ReplyQuotes = api;
})(typeof window === 'undefined' ? globalThis : window, function () {
  const CONTEXT_LENGTH = 120;
  function capture(source, start, end, identity) {
    const raw = source.slice(start, end), text = raw.trim();
    if (!text) return null;
    start += raw.length - raw.trimStart().length;
    end = start + text.length;
    return { ...identity, text, start, end,
      before: Array.from(source.slice(0, start)).slice(-CONTEXT_LENGTH).join(''),
      after: Array.from(source.slice(end)).slice(0, CONTEXT_LENGTH).join('') };
  }
  function locate(source, quote) {
    if (source.slice(quote.start, quote.end) === quote.text) return { start: quote.start, end: quote.end };
    const matches = [];
    for (let at = source.indexOf(quote.text); at >= 0 && quote.text; at = source.indexOf(quote.text, at + 1)) {
      if (source.slice(0, at).endsWith(quote.before) && source.slice(at + quote.text.length).startsWith(quote.after)) matches.push(at);
    }
    return matches.length === 1 ? { start: matches[0], end: matches[0] + quote.text.length } : null;
  }
  function addition(quote, note) {
    const text = String(note || '').trim();
    return [{ t: 'quote', quote: { ...quote } }, ...(text ? [{ t: 'text', v: text }] : [])];
  }
  function needsNewLine(parts) {
    for (let i = parts.length - 1; i >= 0; i--) {
      const part = parts[i]; if (part.t !== 'text') return true;
      const at = part.v.lastIndexOf('\n');
      if (at >= 0) return !!part.v.slice(at + 1).trim();
      if (part.v.trim()) return true;
    }
    return false;
  }
  function normalizeRange(range, feed) {
    if (!feed || range.collapsed) return null;
    const candidates = [];
    for (const answer of feed.querySelectorAll('.ai-block > .answer')) {
      if (!range.intersectsNode(answer)) continue;
      const bounds = answer.ownerDocument.createRange(); bounds.selectNodeContents(answer);
      const clipped = range.cloneRange();
      if (range.compareBoundaryPoints(0, bounds) < 0) clipped.setStart(bounds.startContainer, bounds.startOffset);
      if (range.compareBoundaryPoints(2, bounds) > 0) clipped.setEnd(bounds.endContainer, bounds.endOffset);
      if (!clipped.toString().trim()) continue;
      candidates.push({ answer, range: clipped });
    }
    if (candidates.length !== 1) return null;
    const selected = candidates[0];
    const before = range.cloneRange(); before.setEnd(selected.range.startContainer, selected.range.startOffset);
    const after = range.cloneRange(); after.setStart(selected.range.endContainer, selected.range.endOffset);
    for (const outside of [before, after]) {
      const fragment = outside.cloneContents();
      if (outside.toString().trim() || fragment.querySelector('img,svg,button,input,textarea,iframe,canvas,video,audio,select')) return null;
    }
    return selected;
  }
  function create({ input, getSession, enabled, toast, onLocate, readSegments, renderSegment }) {
    const records = new Map(), clipboard = new Map();
    let pending, caret, caretSession, selecting = false, selectionChanged = false, marks = [], highlightTimer, tipTimer, iconSerial = 0;
    let draft = null, draftMarks = [], composing = false, heldKey = null;
    const node = (tag, cls, text) => {
      const n = document.createElement(tag); n.className = cls;
      if (text !== undefined) n.textContent = text;
      return n;
    };
    const icon = (name) => {
      const host = node('span', 'rq-icon'); host.setAttribute('aria-hidden', 'true');
      const suffix = '-rq-' + ++iconSerial;
      host.innerHTML = DOCSPACE_INLINE_ICONS[name].replace(/\bid="([^"]+)"/g, (_, id) => 'id="' + id + suffix + '"')
        .replace(/url\(#([^\)]+)\)/g, (_, id) => 'url(#' + id + suffix + ')');
      return host;
    };
    // [Button: secondary large] 可见按钮与完整点击热区一致。
    const toolbar = node('div', 'rq-toolbar'); toolbar.id = 'reply-quote-toolbar'; toolbar.hidden = true;
    toolbar.setAttribute('role', 'toolbar'); toolbar.setAttribute('aria-label', '引用历史回复');
    const add = node('button', 'kd-button kd-button-secondary kd-button-lg'); add.type = 'button';
    add.append(icon('quote'), node('span', '', '添加到对话')); toolbar.append(add); document.body.append(toolbar);
    const tip = node('div', 'kd-tooltip-content rq-tip'); tip.id = 'reply-quote-tip'; tip.hidden = true; tip.setAttribute('role', 'tooltip');
    const tipText = node('div', 'rq-tip-text'); tipText.tabIndex = 0; tipText.setAttribute('aria-label', '引用原文全文');
    const tipArrow = node('div', 'kd-tooltip-arrow'); tip.append(tipText, tipArrow); document.body.append(tip);
    // [Popover + Textarea + Button: primary icon large] 可选注释只编辑本次待添加事务。
    const popover = node('div', 'kd-popover-content rq-note-popover'); popover.id = 'reply-quote-popover'; popover.hidden = true;
    popover.setAttribute('role', 'dialog'); popover.setAttribute('aria-modal', 'false'); popover.setAttribute('aria-label', '添加引用注释');
    const field = node('div', 'kd-textarea rq-note-field'), note = node('textarea', 'kd-textarea-inner');
    note.id = 'reply-quote-note'; note.rows = 1; note.spellcheck = false; note.placeholder = '添加注释（可选）'; note.setAttribute('aria-label', note.placeholder); field.append(note);
    const doneWrap = node('div', 'kd-tooltip kd-tooltip-top rq-note-complete'), done = node('button', 'kd-button kd-button-primary kd-button-icon kd-button-lg rq-note-done');
    done.id = 'reply-quote-done'; done.type = 'button'; done.setAttribute('aria-label', '完成添加到对话'); done.append(icon('symbol_tick'));
    const doneHint = node('div', 'kd-tooltip-content', '完成'); doneHint.hidden = true; doneHint.append(node('div', 'kd-tooltip-arrow'));
    doneWrap.append(done, doneHint); popover.append(field, doneWrap); document.body.append(popover);
    done.addEventListener('mouseenter', () => { doneHint.hidden = false; }); done.addEventListener('mouseleave', () => { doneHint.hidden = true; });
    done.addEventListener('focus', () => { doneHint.hidden = false; }); done.addEventListener('blur', () => { doneHint.hidden = true; });
    const guard = PopoverGuard.register({ node: popover, input: note, isOpen: () => !!draft && !popover.hidden, discard: () => finishNote(true) });
    function hideToolbar() { toolbar.hidden = true; pending = null; }
    function finishMouseSelection() {
      if (!selecting) return;
      selecting = false; const changed = selectionChanged; selectionChanged = false;
      if (changed) refresh();
    }
    function hideTip() { clearTimeout(tipTimer); tip.hidden = true; }
    function deferHideTip() { clearTimeout(tipTimer); tipTimer = setTimeout(hideTip, 140); }
    function clearHighlight() {
      clearTimeout(highlightTimer);
      marks.forEach((mark) => { if (mark.isConnected) { const parent = mark.parentNode; mark.replaceWith(...mark.childNodes); parent.normalize(); } });
      marks = [];
    }
    function rememberCaret() {
      if (draft) return;
      const selection = getSelection(); if (!selection?.rangeCount) return;
      const range = selection.getRangeAt(0);
      if (input.contains(range.startContainer) && input.contains(range.endContainer)) {
        caret = range.cloneRange(); caret.collapse(false); caretSession = getSession()?.id;
      }
    }
    function refresh() {
      rememberCaret();
      const selection = getSelection();
      if (draft || selecting || !enabled() || !selection?.rangeCount || selection.isCollapsed) { hideToolbar(); return; }
      const selected = normalizeRange(selection.getRangeAt(0), document.querySelector('#feed'));
      if (!selected) { hideToolbar(); return; }
      const { range, answer } = selected;
      const session = getSession();
      const message = session?.messages.find((m) => m.role === 'ai' && m.id === answer?.parentElement.dataset.messageId);
      if (!answer || !answer.contains(range.endContainer) || !message?.reply || message.reply.streaming || answer.closest('[hidden]')) { hideToolbar(); return; }
      const prefix = range.cloneRange(); prefix.selectNodeContents(answer); prefix.setEnd(range.startContainer, range.startOffset);
      pending = capture(answer.textContent, prefix.toString().length, prefix.toString().length + range.toString().length,
        { id: 'quote-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8), sessionId: session.id,
          messageId: message.id, replyNumber: session.messages.filter((m) => m.role === 'ai').indexOf(message) + 1 });
      if (!pending) { hideToolbar(); return; }
      toolbar.hidden = false;
      const rect = range.getBoundingClientRect();
      toolbar.style.left = Math.max(8, Math.min(rect.left, innerWidth - toolbar.offsetWidth - 8)) + 'px';
      const top = rect.top >= toolbar.offsetHeight + 16 ? rect.top - toolbar.offsetHeight - 8 : rect.bottom + 8;
      toolbar.style.top = Math.max(8, Math.min(top, innerHeight - toolbar.offsetHeight - 8)) + 'px';
    }
    function quoteForPill(pill) { return records.get(pill.dataset.quote) || pill._quote; }
    function makePill(quote, { closable = true } = {}) {
      records.set(quote.id, { ...quote });
      // [Tag: default large] 主操作与删除为两个独立按钮。
      const pill = node('span', 'kd-tag kd-tag--large reply-quote-pill');
      pill.contentEditable = 'false'; pill.dataset.quote = quote.id; pill._quote = { ...quote };
      const open = node('button', 'rq-open'); open.type = 'button'; open.dataset.quoteAction = 'open';
      open.setAttribute('aria-label', '查看原回复：' + quote.text); open.setAttribute('aria-describedby', tip.id);
      open.append(icon('quote'), node('span', 'rq-type', '引用'), node('span', 'rq-preview', quote.text.replace(/\s+/g, ' '))); pill.append(open);
      if (closable) {
        const remove = node('button', 'kd-tag-close'); remove.type = 'button'; remove.dataset.quoteAction = 'remove';
        remove.setAttribute('aria-label', '删除引用'); remove.append(icon('symbol_cross_two')); pill.append(remove);
      }
      return pill;
    }
    function dropDraft() { input.querySelectorAll('.reply-quote-pill').forEach((pill) => pill.remove()); reset(); }
    function clearDraftMarks() {
      draftMarks.forEach((mark) => { if (mark.isConnected) { const parent = mark.parentNode; mark.replaceWith(...mark.childNodes); parent.normalize(); } }); draftMarks = [];
    }
    function reset() { guard.clear(); note.value = ''; draft = null; composing = false; popover.hidden = true; doneHint.hidden = true; clearDraftMarks(); selecting = false; selectionChanged = false; hideToolbar(); hideTip(); caret = null; caretSession = null; clearHighlight(); }
    function paintSource(quote, className) {
      const session = getSession();
      const message = session?.messages.find((m) => m.id === quote.messageId && m.role === 'ai');
      const answer = [...document.querySelectorAll('#feed .ai-block')].find((n) => n.dataset.messageId === quote.messageId)?.querySelector('.answer');
      const match = session?.id === quote.sessionId && message && answer && locate(answer.textContent, quote);
      if (!match) return [];
      const walker = document.createTreeWalker(answer, NodeFilter.SHOW_TEXT), spans = [];
      const painted = [];
      let offset = 0, textNode;
      while ((textNode = walker.nextNode())) {
        const length = textNode.textContent.length;
        const start = Math.max(0, match.start - offset), end = Math.min(length, match.end - offset);
        if (start < end) spans.push({ textNode, start, end }); offset += length;
      }
      spans.reverse().forEach(({ textNode, start, end }) => {
        const selected = textNode.splitText(start); selected.splitText(end - start);
        const mark = node('mark', className); selected.replaceWith(mark); mark.append(selected); painted.unshift(mark);
      });
      return painted;
    }
    function locateQuote(quote) {
      hideToolbar(); hideTip(); clearHighlight(); marks = paintSource(quote, 'reply-source-highlight');
      if (!marks.length) { toast('无法定位这段原文，引用内容已保留'); return; }
      onLocate();
      const scroll = document.querySelector('#chat-scroll'), box = marks[0].getBoundingClientRect(), host = scroll.getBoundingClientRect();
      scroll.scrollTop += box.top - host.top - host.height / 2;
      highlightTimer = setTimeout(clearHighlight, 3000);
    }
    function insertHtml(html, useCaret = false) {
      let range = getSelection()?.rangeCount ? getSelection().getRangeAt(0) : null;
      if (useCaret) range = caretSession === getSession()?.id && caret && input.contains(caret.startContainer) ? caret.cloneRange() : null;
      if (!range || !input.contains(range.startContainer)) { range = document.createRange(); range.selectNodeContents(input); range.collapse(false); }
      input.focus({ preventScroll: true }); const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range);
      document.execCommand('insertHTML', false, html); rememberCaret();
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
    function positionPopover() {
      if (!draft) return;
      if (!draftMarks.length || !draftMarks.every((mark) => mark.isConnected)) { clearDraftMarks(); draftMarks = paintSource(draft.quote, 'reply-draft-highlight'); }
      const first = draftMarks[0], last = draftMarks[draftMarks.length - 1];
      if (first) { const a = first.getBoundingClientRect(), b = last.getBoundingClientRect(); draft.anchor = { left: a.left, top: a.top, bottom: b.bottom }; }
      const anchor = draft.anchor, available = Math.max(32, Math.min(120, innerHeight - 34));
      note.style.height = '22px'; note.style.height = Math.min(available - 10, Math.max(22, note.scrollHeight)) + 'px';
      note.style.overflowY = note.scrollHeight > note.clientHeight ? 'auto' : 'hidden';
      const width = popover.offsetWidth, height = popover.offsetHeight;
      popover.style.left = Math.max(8, Math.min(anchor.left, innerWidth - width - 8)) + 'px';
      const top = anchor.bottom + 8 + height <= innerHeight - 8 ? anchor.bottom + 8 : anchor.top - height - 8;
      popover.style.top = Math.max(8, Math.min(top, innerHeight - height - 8)) + 'px';
    }
    function openNote() {
      if (!pending || draft || pending.sessionId !== getSession()?.id) return;
      const quote = { ...pending }, rect = toolbar.getBoundingClientRect(); clearHighlight(); hideTip();
      draft = { quote, caret: caret?.cloneRange(), caretSession, anchor: { left: rect.left, top: rect.top, bottom: rect.bottom } };
      hideToolbar(); draftMarks = paintSource(quote, 'reply-draft-highlight');
      note.value = ''; composing = false; popover.hidden = false; guard.open(); getSelection()?.removeAllRanges(); positionPopover(); note.focus({ preventScroll: true });
    }
    function finishNote(cancel = false) {
      if (!draft) return false;
      const transaction = draft, value = note.value; draft = null; composing = false; popover.hidden = true; doneHint.hidden = true;
      guard.clear(); note.value = ''; getSelection()?.removeAllRanges();
      clearDraftMarks(); hideToolbar(); hideTip(); selecting = false; selectionChanged = false;
      caret = transaction.caret; caretSession = transaction.caretSession;
      if (transaction.quote.sessionId !== getSession()?.id) { toast('原对话已变化，请重新选择引用'); return true; }
      if (cancel) {
        input.focus({ preventScroll: true }); const range = caret && input.contains(caret.startContainer) ? caret.cloneRange() : document.createRange();
        if (!caret || !input.contains(caret.startContainer)) { range.selectNodeContents(input); range.collapse(false); }
        const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range); rememberCaret(); return true;
      }
      const parts = addition(transaction.quote, value), host = node('div', ''), text = node('span', '', ' ' + (parts[1]?.v || ''));
      const insertion = caret && input.contains(caret.startContainer) ? caret.cloneRange() : document.createRange();
      if (!caret || !input.contains(caret.startContainer)) { insertion.selectNodeContents(input); insertion.collapse(false); }
      const prefix = document.createRange(); prefix.selectNodeContents(input); prefix.setEnd(insertion.startContainer, insertion.startOffset);
      if (needsNewLine(readSegments(prefix.cloneContents()))) host.append(node('br', ''));
      text.dataset.rqInsert = transaction.quote.id; host.append(makePill(parts[0].quote), text); insertHtml(host.innerHTML, true);
      const insertedText = [...input.querySelectorAll('[data-rq-insert]')].find((item) => item.dataset.rqInsert === transaction.quote.id);
      if (insertedText) {
        const range = document.createRange(); range.selectNodeContents(insertedText); range.collapse(false); insertedText.removeAttribute('data-rq-insert');
        const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range); rememberCaret();
      }
      return true;
    }
    add.onmousedown = (event) => event.preventDefault();
    add.onclick = openNote;
    add.onkeydown = (event) => { if (event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); if (!event.repeat) openNote(); heldKey = 'Enter'; } };
    done.onclick = () => finishNote(); note.addEventListener('input', positionPopover);
    note.addEventListener('compositionstart', () => { composing = true; }); note.addEventListener('compositionend', () => { composing = false; positionPopover(); });
    const consume = (event) => { event.preventDefault(); event.stopImmediatePropagation(); };
    document.addEventListener('keydown', (event) => {
      if (heldKey === event.key && event.repeat) { consume(event); return; }
      if (!draft || event.isComposing || composing || event.keyCode === 229) return;
      if (event.key === 'Escape' || event.key === 'Enter' && !event.shiftKey) {
        consume(event); heldKey = event.key; finishNote(event.key === 'Escape');
      }
    }, true);
    document.addEventListener('keyup', (event) => { if (heldKey === event.key) heldKey = null; }, true);
    input.addEventListener('input', () => { rememberCaret(); hideTip(); });
    input.addEventListener('keydown', (event) => {
      if (event.target.closest('[data-quote-action]') && (event.key === 'Enter' || event.key === ' ')) event.stopPropagation();
    }, true);
    document.addEventListener('selectionchange', () => { if (selecting) selectionChanged = true; refresh(); });
    document.addEventListener('mousedown', (event) => {
      if (!toolbar.contains(event.target)) { if (event.button === 0) { selecting = true; selectionChanged = false; } hideToolbar(); }
      if (event.target.closest('.kd-tag-close[data-quote-action]')) event.preventDefault();
    });
    document.addEventListener('mouseup', (event) => {
      if (event.button === 0) finishMouseSelection();
    });
    document.addEventListener('mousemove', (event) => {
      if (selecting && !(event.buttons & 1)) finishMouseSelection();
    });
    window.addEventListener('blur', () => { selecting = false; selectionChanged = false; hideToolbar(); hideTip(); });
    document.addEventListener('click', (event) => {
      const action = event.target.closest('[data-quote-action]'), pill = action?.closest('.reply-quote-pill');
      if (!pill) return;
      const quote = quoteForPill(pill); if (!quote) return;
      event.preventDefault(); event.stopPropagation();
      if (action.dataset.quoteAction === 'open') locateQuote(quote);
      else if (input.contains(pill)) {
        input.focus({ preventScroll: true }); const range = document.createRange(); range.selectNode(pill);
        const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range); document.execCommand('delete');
        hideTip(); input.dispatchEvent(new Event('input', { bubbles: true }));
      }
    });
    const showTip = (event) => {
      if (draft) return;
      const open = event.target.closest('.rq-open'); if (!open) return;
      const quote = quoteForPill(open.parentElement); if (!quote) return;
      clearTimeout(tipTimer); tipText.textContent = quote.text; tipText.scrollTop = 0; tip.hidden = false;
      const rect = open.getBoundingClientRect(), above = rect.top - 16, below = innerHeight - rect.bottom - 16;
      tipText.style.maxHeight = '280px';
      const atTop = tip.offsetHeight <= above || above >= below;
      tip.dataset.placement = atTop ? 'top' : 'bottom';
      tipText.style.maxHeight = Math.max(20, Math.min(280, (atTop ? above : below) - 14)) + 'px';
      const left = Math.max(8, Math.min(rect.left, innerWidth - tip.offsetWidth - 8));
      tip.style.left = left + 'px';
      tip.style.top = Math.max(8, Math.min(atTop ? rect.top - tip.offsetHeight - 8 : rect.bottom + 8, innerHeight - tip.offsetHeight - 8)) + 'px';
      tipArrow.style.left = Math.max(12, Math.min(24, rect.left + rect.width / 2 - left, tip.offsetWidth - 20)) + 'px';
    };
    document.addEventListener('mouseover', showTip); document.addEventListener('focusin', showTip);
    document.addEventListener('mouseout', (event) => {
      const open = event.target.closest('.rq-open');
      if (open && !open.contains(event.relatedTarget) && !tip.contains(event.relatedTarget)) deferHideTip();
    });
    tip.addEventListener('mouseenter', () => clearTimeout(tipTimer)); tip.addEventListener('mouseleave', deferHideTip);
    tip.addEventListener('focusin', () => clearTimeout(tipTimer));
    document.addEventListener('focusout', (event) => {
      if (!tip.contains(event.relatedTarget) && !event.relatedTarget?.closest('.rq-open')) deferHideTip();
    });
    document.addEventListener('keydown', (event) => { if (event.key === 'Escape') { hideToolbar(); hideTip(); } });
    document.addEventListener('scroll', (event) => { if (tip.contains(event.target)) return; hideTip(); if (draft) { if (!popover.contains(event.target)) positionPopover(); return; } if (!toolbar.hidden) refresh(); }, true);
    window.addEventListener('resize', () => { hideToolbar(); hideTip(); if (draft) positionPopover(); });
    ['copy', 'cut'].forEach((type) => input.addEventListener(type, (event) => {
      const selection = getSelection(); if (!selection?.rangeCount || selection.isCollapsed) return;
      const range = selection.getRangeAt(0); if (!input.contains(range.commonAncestorContainer)) return;
      const fragment = range.cloneContents(); if (!fragment.querySelector('.reply-quote-pill')) return;
      const parts = readSegments(fragment), token = 'clipboard-' + Date.now() + Math.random(); clipboard.set(token, parts);
      event.clipboardData.setData('application/x-lingxi-message', token);
      event.clipboardData.setData('text/plain', parts.map((part) => part.t === 'text' ? part.v : part.t === 'quote' ? part.quote.text : part.sel.text).join(''));
      event.preventDefault(); if (type === 'cut') document.execCommand('delete');
    }));
    input.addEventListener('paste', (event) => {
      const token = event.clipboardData.getData('application/x-lingxi-message'), parts = clipboard.get(token);
      if (!parts || parts.some((part) => part.t === 'quote' && part.quote.sessionId !== getSession()?.id)) return;
      event.preventDefault(); const host = document.createElement('div'); parts.forEach((part) => host.append(renderSegment(part))); insertHtml(host.innerHTML);
    });
    return { makePill, quoteForPill, reset, dropDraft, locateQuote, finishPending: () => !!draft && guard.protect(), hasPending: () => !!draft,
      hasDraft: () => !!input.querySelector('.reply-quote-pill') };
  }
  return { CONTEXT_LENGTH, capture, locate, addition, needsNewLine, normalizeRange, create };
});
