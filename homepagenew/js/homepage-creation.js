/* Filtering applies only to local example libraries. It never sends a request. */
(function () {
  'use strict';
  window.initCreationGalleries = function () {
    document.querySelectorAll('.hp-creation-gallery').forEach((gallery) => {
      const mode = gallery.dataset.gallery;
      const states = { category: '全部', mine: false, query: '' };
      const cards = [...gallery.querySelectorAll('.hp-creation-card')];
      const empty = document.createElement('p');
      empty.className = 'hp-creation-empty'; empty.hidden = true;
      gallery.querySelector('.hp-creation-content').lastElementChild.appendChild(empty);
      const groups = {
        ppt: ['商务汇报','品牌提案','商务汇报','品牌提案','作品展示','商务汇报','作品展示','教育培训','品牌提案','商务汇报','作品展示','教育培训'],
        site: ['品牌','作品集','落地页','作品集','效率工具','电商','品牌','电商','落地页','教育','作品集','效率工具'],
        video: ['素材剪辑','营销','AI 短剧','素材剪辑','AI 短片','营销','营销','素材剪辑','AI 短片','营销','AI 短剧','AI 短片']
      };
      const videoOrder = ['浪尖之下','一滴之间','天黑前的约定','山路追风','在霓虹亮起时','光落在瓶身','午后三点的衣橱','泳道之间','雾起山林','今天的第一杯','晚餐前的五分钟','静默的轮廓'];
      cards.forEach((card, i) => {
        card.dataset.category = groups[mode][mode === 'video' ? videoOrder.indexOf(card.dataset.caseTitle) : i];
        if (mode === 'video') card.style.setProperty('--hp-video-ratio', '236.667/' + [192,312,212,236,316,276,192,296,212,220,216,252][videoOrder.indexOf(card.dataset.caseTitle)]);
      });
      function filter() {
        let found = 0;
        cards.forEach((card) => {
          const match = !states.mine && (['全部','全部模板'].includes(states.category) || card.dataset.category === states.category)
            && card.dataset.caseTitle.toLowerCase().includes(states.query.toLowerCase());
          card.hidden = !match; if (match) found++;
        });
        empty.hidden = found > 0;
        empty.textContent = states.mine ? '暂无自定义模板' : '没有找到匹配的案例';
      }
      gallery.querySelectorAll('.hp-creation-filter').forEach((button) => {
        button.parentElement.classList.add('hp-creation-filters');
        button.addEventListener('click', () => {
          const label = button.dataset.category;
          if (['精选模板','我的模板'].includes(label)) states.mine = label === '我的模板'; else states.category = label;
          [...button.parentElement.children].filter(n => n.matches('.hp-creation-filter')).forEach(n => n.setAttribute('aria-pressed', String(n === button)));
          filter();
        });
      });
      gallery.querySelector('.hp-case-search')?.addEventListener('input', event => { states.query = event.target.value.trim(); filter(); });
      gallery.querySelector('[data-creation-start="upload"]')?.addEventListener('click', () => {
        document.querySelector('#home-plus').click();
        document.querySelector('[data-tool="upload"]')?.click();
      });
      gallery.querySelector('[data-creation-start="browse"]')?.addEventListener('click', () => {
        gallery.querySelector('.hp-creation-filters')?.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      });
    });
  };
})();
