(function (global) {
  'use strict';

  const WB = global.WB;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  function safeUrl(raw) {
    const u = String(raw || '').trim();
    return /^https?:\/\//i.test(u) ? u : '';
  }

  const CAT_CLS = { '大模型': 'p-high', 'AI产品': 'p-mid', '行业动态': 'p-low' };

  function renderAiHot(page, store) {
    page.innerHTML =
      '<div class="page-head"><h2 class="page-title">AI 热榜</h2>' +
      '<div class="week-nav" id="ah-nav"></div></div>' +
      '<div id="ah-body"><p class="muted">读取中…</p></div>';

    fetch('/api/ai-hot', { cache: 'no-store' })
      .then(r => r.json())
      .then(out => {
        const dates = out.dates || [];
        const nav = page.querySelector('#ah-nav');
        nav.innerHTML = dates.length
          ? dates.map(d => '<button type="button" class="btn ' + (d === out.date ? 'btn-primary' : 'btn-quiet') + '" data-ah-date="' + d + '">' + d + '</button>').join('')
          : '';
        nav.querySelectorAll('[data-ah-date]').forEach(b => b.onclick = () => renderAiHotDay(page, b.dataset.ahDate));
        renderAiHotDay(page, out.date || '', out.record);
      })
      .catch(() => {
        page.querySelector('#ah-body').innerHTML = '<p class="muted">AI 热榜服务不可用（本地服务未运行）。</p>';
      });
  }

  function renderAiHotDay(page, day, record) {
    const body = page.querySelector('#ah-body');
    if (!body) return;
    const paint = rec => {
      if (!rec || !rec.items || !rec.items.length) {
        body.innerHTML = '<div class="card"><p class="muted">' +
          (rec && rec.error ? '检索失败：' + esc(rec.error) : '该日暂无榜单数据。') + '</p>' +
          '<p class="muted" style="font-size:12px">热榜于每天早上 8:00 自动检索前一天的十大热门。</p></div>';
        return;
      }
      const items = rec.items;
      const catCount = {};
      items.forEach(i => { const c = i.category || '行业动态'; catCount[c] = (catCount[c] || 0) + 1; });
      body.innerHTML =
        '<div class="card">' +
        '<div class="sum-overview">' +
          '<span>榜单日期 ' + esc(rec.date || day) + '</span>' +
          '<span>共 ' + items.length + ' 条</span>' +
          Object.keys(catCount).map(c => '<span>' + esc(c) + ' ' + catCount[c] + '</span>').join('') +
          (rec.fetchedAt ? '<span class="muted">检索于 ' + esc(String(rec.fetchedAt).slice(0, 16).replace('T', ' ')) + '</span>' : '') +
        '</div>' +
        '<ol class="aihot-list">' +
        items.map(i => {
          const cat = i.category || '行业动态';
          const cls = CAT_CLS[cat] || 'p-mid';
          const srcs = (i.sources || []).map(s => {
            const u = safeUrl(s.url);
            return u ? '<a href="' + esc(u) + '" target="_blank" rel="noopener noreferrer">' + esc(s.name || '来源') + '</a>' : esc(s.name || '');
          }).filter(Boolean).join(' · ');
          return '<li class="aihot-item">' +
            '<span class="aihot-rank">' + (i.rank || 0) + '</span>' +
            '<div class="aihot-main">' +
            '<div class="aihot-title">' + esc(i.title || '') + ' <span class="tag ' + cls + '">' + esc(cat) + '</span></div>' +
            (i.summary ? '<div class="aihot-summary">' + esc(i.summary) + '</div>' : '') +
            (srcs ? '<div class="aihot-src">来源：' + srcs + '</div>' : '') +
            '</div></li>';
        }).join('') +
        '</ol></div>';
    };
    if (record !== undefined) { paint(record); return; }
    fetch('/api/ai-hot?date=' + encodeURIComponent(day), { cache: 'no-store' })
      .then(r => r.json())
      .then(out => paint(out.record))
      .catch(() => { body.innerHTML = '<p class="muted">读取失败。</p>'; });
  }

  global.WB = global.WB || {};
  global.WB.AiHot = { renderAiHot };
})(window);
