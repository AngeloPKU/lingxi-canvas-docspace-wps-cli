/* Homepage navigation and shared draft. Assets and illustration layers are local Figma exports. */
(function () {
  'use strict';
  const $ = (selector) => document.querySelector(selector);
  const $$ = (selector) => [...document.querySelectorAll(selector)];
  const MODES = {
    home: { title: '你说，灵犀来做', placeholder: '擅长解决更复杂的任务，输入 / 使用技能' },
    image: { title: '让创意看得见', placeholder: '描述画面创意或上传参考图，灵犀帮你生成', label: '创作图片' },
    data: { title: '让数据会说话', placeholder: '上传文件或描述信息搜集需求，灵犀帮你做数据分析', label: '数据分析' },
    ppt: { title: '让演示更专业', placeholder: '描述演示主题或上传素材，灵犀帮你设计', label: '制作PPT' },
    site: { title: '网站开发', placeholder: '描述你想创建的网站，或添加参考资料', label: '网站开发' },
    video: { title: '制作视频', placeholder: '描述视频创意，或添加脚本、图片和片段', label: '制作视频' }
  };
  const CREATION_MODES = ['ppt', 'site', 'video'];
  const CREATION_NAV_STORE = 'lingxi_homepage_creation_nav_secondary';
  let secondaryCreationTabs = true;
  try { secondaryCreationTabs = localStorage.getItem(CREATION_NAV_STORE) !== 'off'; } catch (_) {}
  let creationNav = [], navFocus = null, lastSession = null;
  let mode = 'home', initialized = false, busy = false, canSend = false, callbacks = {}, lastView = 'home';
  let composer, input, origin, navTip, tipAnchor;
  function hideNavTip() {
    if (navTip) navTip.hidden = true;
    tipAnchor?.removeAttribute('aria-describedby'); tipAnchor = null;
  }
  function showNavTip(button, text) {
    if (!button.closest('#primary-nav')) return;
    if (!$('.window').classList.contains('primary-compact')
      && !['extensions', 'timer', 'docs', 'account'].includes(button.dataset.nav)) return;
    hideNavTip(); tipAnchor = button;
    navTip.querySelector('.hp-nav-tip-label').textContent = text;
    const rect = button.getBoundingClientRect(), rail = $('#primary-nav').getBoundingClientRect();
    navTip.style.left = rail.right + 'px'; navTip.style.top = (rect.top + rect.height / 2) + 'px';
    navTip.hidden = false; button.setAttribute('aria-describedby', 'hp-nav-tip-content');
  }
  function setCanSend(value) {
    canSend = !!value;
    const button = $('#hp-home-send');
    if (button) button.disabled = busy || !canSend;
  }
  function setBusy(value) { busy = !!value; setCanSend(canSend); }
  function syncNav(view = lastView, session = lastSession) {
    lastView = view;
    lastSession = view === 'chat' ? session : null;
    $('.window').classList.toggle('docspace-mode', view === 'docspace');
    const creationMode = session?.messages?.find((message) => message.role === 'user')?.creationMode;
    const selected = view === 'docspace' ? 'docs' : view === 'chat' ? (!secondaryCreationTabs && CREATION_MODES.includes(creationMode) ? creationMode : 'home') : CREATION_MODES.includes(mode) ? mode : 'home';
    $$('#primary-nav [data-nav], #menu [data-nav]').forEach((button) => {
      const active = button.dataset.nav === selected || (secondaryCreationTabs && button.dataset.nav === 'home' && CREATION_MODES.includes(selected));
      if (active) button.setAttribute('aria-current', 'page'); else button.removeAttribute('aria-current');
      if (button.classList.contains('hp-secondary-nav-item')) button.classList.toggle('active', active);
    });
    $('#menu [data-menu-id="new"]')?.classList.toggle('active', view === 'home' && (!secondaryCreationTabs || !CREATION_MODES.includes(mode)));
  }
  function beforeMenuRender() {
    if (!initialized) return;
    navFocus = creationNav.find(({ button }) => button === document.activeElement)?.button || null;
    creationNav.forEach(({ button, anchor }) => {
      if (button.parentNode !== anchor.parentNode) anchor.after(button);
      button.classList.remove('menu-item', 'hp-secondary-nav-item', 'active');
    });
  }
  function afterMenuRender(session = lastSession) {
    if (!initialized) return;
    const group = $('#menu .menu-group.first');
    if (secondaryCreationTabs && group) creationNav.forEach(({ button }) => {
      button.classList.add('menu-item', 'hp-secondary-nav-item');
      group.appendChild(button);
    });
    syncNav(lastView, session);
    if (navFocus?.isConnected) navFocus.focus({ preventScroll: true });
    navFocus = null;
  }
  function setCreationNavPlacement(value, persist = false) {
    hideNavTip();
    beforeMenuRender();
    secondaryCreationTabs = !!value;
    $('.window').classList.toggle('secondary-creation-nav', secondaryCreationTabs);
    const control = $('#creation-tabs-secondary-switch');
    control.checked = secondaryCreationTabs;
    control.closest('.kd-switch').classList.toggle('is-checked', secondaryCreationTabs);
    if (persist) try { localStorage.setItem(CREATION_NAV_STORE, secondaryCreationTabs ? 'on' : 'off'); } catch (_) {}
    afterMenuRender();
  }
  function fitCharts() {
    $$('.hp-chart-viewport').forEach((viewport) => {
      const scale = Math.min(1, viewport.clientWidth / 312);
      viewport.style.height = (158 * scale) + 'px';
      const scene = viewport.firstElementChild;
      if (scene) scene.style.transform = 'scale(' + scale + ')';
    });
  }
  function setMode(next) {
    if (!MODES[next]) return;
    mode = next;
    if (!initialized) return;
    const settings = MODES[mode], home = mode === 'home';
    $('#view-home').dataset.mode = mode;
    $('#hp-welcome-text').textContent = settings.title;
    input.placeholder = settings.placeholder;
    $('#home-capabilities').hidden = !home;
    const exit = $('#hp-mode-exit');
    exit.hidden = !['image', 'data'].includes(mode);
    exit.setAttribute('aria-label', '退出' + (settings.label || '当前能力'));
    $('#hp-exit-anchor').hidden = exit.hidden;
    $('#hp-exit-tip').hidden = true;
    $('#hp-exit-tip-label').textContent = '退出' + (settings.label || '当前能力');
    $$('.hp-gallery').forEach((element) => { element.hidden = element.dataset.gallery !== mode; });
    const tag = $('#hp-capability');
    tag.hidden = !settings.label;
    $('#hp-capability-text').textContent = settings.label || '';
    const capabilityIcons = { ppt: '925ebabe3a57cf2f.svg', site: '11a8f57f45786004.svg', video: 'dc437e53cb374467.svg', image: '6937554d9faa22b5.svg', data: '2c941917d1f01cca.svg' };
    $('#hp-capability-icon').src = 'assets/homepage/' + (capabilityIcons[mode] || capabilityIcons.image);
    tag.setAttribute('aria-label', '退出' + (settings.label || '当前模式'));
    $('#hp-image-options').hidden = mode !== 'image';
    $('#hp-data-options').hidden = mode !== 'data';
    if (home) origin.after(composer); else $('#view-home').appendChild(composer);
    syncNav('home');
    requestAnimationFrame(fitCharts);
  }
  function togglePrimary() {
    hideNavTip();
    const root = $('.window'), compact = !root.classList.contains('primary-compact');
    root.classList.toggle('primary-compact', compact);
    const button = $('#hp-primary-toggle');
    button.setAttribute('aria-expanded', String(!compact));
    button.setAttribute('aria-label', compact ? '展开一级导航文字' : '收起一级导航文字');
    requestAnimationFrame(fitCharts);
  }
  function toggleSecondary() {
    if (lastView === 'docspace') return;
    const root = $('.window'), hidden = !root.classList.contains('secondary-hidden');
    root.classList.toggle('secondary-hidden', hidden);
    $('#btn-collapse').setAttribute('aria-expanded', String(!hidden));
    $('#btn-collapse').title = hidden ? '展开任务栏' : '收起任务栏';
    requestAnimationFrame(fitCharts);
  }
  function init(options) {
    callbacks = options;
    creationNav = CREATION_MODES.map((route) => {
      const button = $('#primary-nav [data-nav="' + route + '"]');
      const anchor = document.createComment('Primary navigation: ' + route);
      button.before(anchor);
      return { button, anchor };
    });
    $('#creation-tabs-secondary-switch').addEventListener('change', (event) => setCreationNavPlacement(event.target.checked, true));
    composer = $('#hp-shared-composer'); input = $('#home-input');
    navTip = document.createElement('div'); navTip.className = 'kd-tooltip kd-tooltip-right hp-nav-tooltip'; navTip.hidden = true;
    navTip.innerHTML = '<div class="kd-tooltip-content" id="hp-nav-tip-content" role="tooltip"><span class="hp-nav-tip-label"></span><div class="kd-tooltip-arrow"></div></div>';
    document.body.appendChild(navTip);
    origin = document.createComment('Shared home composer'); composer.before(origin);
    const names = { home: '首页', ppt: 'PPT', site: '网站', video: '视频', extensions: '专家·技能·连接器', timer: '定时任务', channel: '频道', docs: '文档空间', gift: '福利', points: '智点', notifications: '消息', account: '我的' };
    $$('#primary-nav [data-nav]').forEach((button) => {
      const route = button.dataset.nav;
      button.setAttribute('aria-label', route === 'points' ? '智点 1500' : names[route]);
      button.addEventListener('mouseenter', () => showNavTip(button, names[route]));
      button.addEventListener('focus', () => showNavTip(button, names[route]));
      button.addEventListener('mouseleave', hideNavTip); button.addEventListener('blur', hideNavTip);
      button.addEventListener('keydown', (event) => { if (event.key === 'Escape') hideNavTip(); });
      button.addEventListener('click', () => {
        hideNavTip();
        if (['home', 'ppt', 'site', 'video'].includes(route)) callbacks.onMode(route);
        else if (route === 'docs') callbacks.onDocspace();
        else if (route !== 'account') callbacks.toast(names[route] + '暂未接入此 Demo');
      });
    });
    $$('#home-capabilities [data-home-mode]').forEach((button) => {
      button.addEventListener('click', () => callbacks.onMode(button.dataset.homeMode));
    });
    $('#hp-capability').addEventListener('click', () => callbacks.onMode('home'));
    $('#hp-mode-exit').addEventListener('click', () => { callbacks.onMode('home'); $('#home-input').focus(); });
    const modeExit = $('#hp-mode-exit'), exitTip = $('#hp-exit-tip');
    const hideExitTip = () => { exitTip.hidden = true; modeExit.removeAttribute('aria-describedby'); };
    ['mouseenter', 'focus'].forEach(name => modeExit.addEventListener(name, () => { exitTip.hidden = false; modeExit.setAttribute('aria-describedby', 'hp-exit-tip'); }));
    ['mouseleave', 'blur'].forEach(name => modeExit.addEventListener(name, hideExitTip));
    modeExit.addEventListener('keydown', event => { if (event.key === 'Escape') hideExitTip(); });
    $('#hp-primary-toggle').addEventListener('click', togglePrimary);
    $('#btn-collapse').onclick = toggleSecondary;
    $('#hp-home-mic').onclick = () => { input.focus(); callbacks.toast('请在输入框中输入你的需求'); };
    window.initCreationGalleries();
    initialized = true;
    new ResizeObserver(fitCharts).observe($('#view-home'));
    input.addEventListener('input', () => setCanSend(input.value.trim() || !$('#home-attachments').hidden || !$('#home-selection').hidden));
    setMode(mode);
    setCreationNavPlacement(secondaryCreationTabs);
    setCanSend(input.value.trim());
  }
  window.HomepageUI = { init, setMode, getMode: () => mode, onView: syncNav, beforeMenuRender, afterMenuRender, setCanSend, setBusy, toggleSecondary };
})();
