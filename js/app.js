(function () {
  'use strict';

  const WB = window.WB;
  const $ = id => document.getElementById(id);
  const store = new WB.Store();
  const storage = new WB.Storage();
  // 供页内 AI 助手复用同一状态实例与提示通道
  WB.store = store;
  WB.storage = storage;
  WB.toast = toast;

  // 启动过场：数据就绪即淡出；最少展示 900ms 防闪烁，4s 兜底防卡死
  // ---- 启动过场：点击进入；时长/音效在此调整 ----
  const SPLASH = {
    exitMs: 900,     // 转场时长（ms）
    sound: true,     // 进入音效（WebAudio 合成，无外部资源）
    minShowMs: 1200  // 最短展示，防误触秒进
  };
  window.WB = window.WB || {};
  window.WB.splash = SPLASH;
  document.body.classList.add('splash-lock');

  const splashT0 = Date.now();
  let splashDismissed = false;

  function playEnterSound() {
    if (!SPLASH.sound) return;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      const ctx = new AC();
      const t0 = ctx.currentTime;
      // 海浪式掠过：噪声 + 带通扫频
      const len = Math.floor(ctx.sampleRate * 1.25);
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const ch = buf.getChannelData(0);
      for (let i = 0; i < len; i++) ch[i] = (Math.random() * 2 - 1) * (1 - i / len);
      const noise = ctx.createBufferSource();
      noise.buffer = buf;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass'; bp.Q = 1.15;
      bp.frequency.setValueAtTime(260, t0);
      bp.frequency.exponentialRampToValueAtTime(2400, t0 + 0.42);
      bp.frequency.exponentialRampToValueAtTime(300, t0 + 1.15);
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(0.0001, t0);
      ng.gain.exponentialRampToValueAtTime(0.26, t0 + 0.13);
      ng.gain.exponentialRampToValueAtTime(0.0001, t0 + 1.2);
      noise.connect(bp); bp.connect(ng); ng.connect(ctx.destination);
      noise.start(t0); noise.stop(t0 + 1.3);
      // 海风铃：三个递衰正弦
      [523.25, 783.99, 1046.5].forEach((f, i) => {
        const o = ctx.createOscillator();
        o.type = 'sine'; o.frequency.value = f;
        const og = ctx.createGain();
        const at = t0 + 0.16 + i * 0.07;
        og.gain.setValueAtTime(0.0001, at);
        og.gain.exponentialRampToValueAtTime(0.2 / (i + 1), at + 0.05);
        og.gain.exponentialRampToValueAtTime(0.0001, at + 1.5 + i * 0.12);
        o.connect(og); og.connect(ctx.destination);
        o.start(at); o.stop(at + 1.8 + i * 0.12);
      });
      setTimeout(() => { ctx.close().catch(() => {}); }, 2800);
    } catch (e) { /* 静默失败，不影响进入 */ }
  }

  function dismissSplash() {
    if (splashDismissed) return;
    const elapsed = Date.now() - splashT0;
    if (elapsed < SPLASH.minShowMs) {
      setTimeout(dismissSplash, SPLASH.minShowMs - elapsed);
      return;
    }
    splashDismissed = true;
    const el = $('splash');
    document.body.classList.remove('splash-lock');
    if (!el) return;
    playEnterSound();
    el.style.setProperty('--splash-exit', SPLASH.exitMs + 'ms');
    el.classList.add('is-leaving');
    const app = $('app');
    if (app && !app.hidden) app.classList.add('app-in');
    setTimeout(() => el.remove(), SPLASH.exitMs + 120);
  }
  const splashEl = $('splash');
  if (splashEl) splashEl.addEventListener('click', dismissSplash);

  const MODULES = [
    { id: 'overview', name: '总览' },
    { id: 'calendar', name: '日历课表' },
    { id: 'tasks', name: '今日任务' },
    { id: 'notes', name: '快速速记' },
    { id: 'expenses', name: '记账速记' },
    { id: 'habits', name: '习惯打卡' },
    { id: 'projects', name: '项目追踪' },
    { id: 'resources', name: '文献资料' },
    { id: 'links', name: '快捷导航' },
    { id: 'aihot', name: 'AI 热榜' },
    { id: 'settings', name: '设置' }
  ];

  const PLACEHOLDERS = {
    calendar: '日历课表将在第 3 步实现',
    tasks: '今日任务列表将在第 3 步实现',
    notes: '快速速记将在第 4 步实现',
    expenses: '记账速记将在第 4 步实现'
  };

  let currentRoute = 'overview';

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  function toast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.className = 'toast';
    el.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { el.hidden = true; }, 2600);
  }

  function toastUndo(msg, undoFn) {
    const el = $('toast');
    el.className = 'toast toast-undo';
    el.innerHTML = '';
    const span = document.createElement('span');
    span.textContent = msg;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = '撤销';
    btn.onclick = () => {
      clearTimeout(toast._t);
      el.hidden = true;
      undoFn();
    };
    el.appendChild(span);
    el.appendChild(btn);
    el.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { el.hidden = true; }, 5000);
  }
  WB.toastUndo = toastUndo;

  function askConfirm(message) {
    return new Promise(resolve => {
      const box = $('confirm-modal');
      $('confirm-msg').textContent = message;
      box.hidden = false;
      const onKey = e => { if (e.key === 'Escape') finish(false); };
      const finish = value => {
        document.removeEventListener('keydown', onKey);
        $('confirm-ok').onclick = null;
        $('confirm-cancel').onclick = null;
        box.hidden = true;
        resolve(value);
      };
      $('confirm-ok').onclick = () => finish(true);
      $('confirm-cancel').onclick = () => finish(false);
      document.addEventListener('keydown', onKey);
      $('confirm-ok').focus();
    });
  }
  WB.confirm = askConfirm;

  function openSearch() {
    const box = $('search-modal');
    box.hidden = false;
    const input = $('search-input');
    input.value = '';
    renderSearchResults('');
    input.focus();
  }

  function closeSearch() {
    $('search-modal').hidden = true;
  }

  function renderSearchResults(query) {
    const s = store.getState();
    const scope = s.settings.searchScope || [];
    const q = query.trim().toLowerCase();
    const results = [];
    if (scope.includes('tasks')) {
      active(s.tasks).forEach(t => {
        const hay = (String(t.title || '') + ' ' + String(t.description || '')).toLowerCase();
        if (!q || hay.includes(q)) results.push({ kind: '任务', text: t.title, detail: (t.startAt || '').slice(0, 16).replace('T', ' '), route: 'calendar' });
      });
    }
    if (scope.includes('notes')) {
      active(s.notes).forEach(n => {
        const hay = (String(n.content || '') + ' ' + (n.tags || []).join(' ')).toLowerCase();
        if (!q || hay.includes(q)) results.push({ kind: '速记', text: n.content, detail: (n.createdAt || '').slice(0, 16).replace('T', ' '), route: 'notes' });
      });
    }
    if (scope.includes('expenses')) {
      active(s.expenses).forEach(e => {
        const hay = (String(e.category || '') + ' ' + String(e.note || '') + ' ' + e.amount).toLowerCase();
        if (!q || hay.includes(q)) results.push({ kind: '记账', text: e.category + ' ¥' + Number(e.amount).toFixed(2), detail: e.date + (e.note ? ' · ' + e.note : ''), route: 'expenses' });
      });
    }
    if (scope.includes('habits')) {
      active(s.habits).forEach(h => {
        const hay = (String(h.name || '') + ' ' + String(h.note || '')).toLowerCase();
        if (!q || hay.includes(q)) results.push({ kind: '习惯', text: h.name, detail: h.note || '习惯打卡', route: 'habits' });
      });
    }
    if (scope.includes('projects')) {
      active(s.projects).forEach(p => {
        const hay = (String(p.name || '') + ' ' + String(p.note || '')).toLowerCase();
        if (!q || hay.includes(q)) results.push({ kind: '项目', text: p.name, detail: p.status || p.note || '项目追踪', route: 'projects' });
      });
    }
    if (scope.includes('resources')) {
      active(s.resources).forEach(r => {
        const hay = (String(r.title || '') + ' ' + String(r.note || '') + ' ' + String(r.tags || '')).toLowerCase();
        if (!q || hay.includes(q)) results.push({ kind: '文献', text: r.title, detail: r.note || '文献资料', route: 'resources' });
      });
    }
    if (scope.includes('links')) {
      active(s.links).forEach(l => {
        const hay = (String(l.title || '') + ' ' + String(l.url || '') + ' ' + String(l.note || '')).toLowerCase();
        if (!q || hay.includes(q)) results.push({ kind: '导航', text: l.title, detail: l.url || '快捷导航', route: 'links' });
      });
    }
    $('search-results').innerHTML = results.length
      ? results.slice(0, 50).map(r =>
          '<div class="search-result" data-goto="' + r.route + '"><strong>[' + r.kind + ']</strong> ' +
          esc(String(r.text).slice(0, 80)) + '<small>' + esc(r.detail) + '</small></div>'
        ).join('')
      : '<p class="muted">无匹配结果</p>';
    $('search-results').querySelectorAll('[data-goto]').forEach(el => el.onclick = () => {
      closeSearch();
      location.hash = '#/' + el.dataset.goto;
    });
  }

  function todayStr() {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  // ===== 命令面板（Ctrl+K） =====
  const PALETTE_COMMANDS = [
    { label: '总览', hint: '模块', run: () => { location.hash = '#/overview'; } },
    { label: '日历课表', hint: '模块', run: () => { location.hash = '#/calendar'; } },
    { label: '今日任务', hint: '模块', run: () => { location.hash = '#/tasks'; } },
    { label: '快速速记', hint: '模块', run: () => { location.hash = '#/notes'; } },
    { label: '记账速记', hint: '模块', run: () => { location.hash = '#/expenses'; } },
    { label: '习惯打卡', hint: '模块', run: () => { location.hash = '#/habits'; } },
    { label: '项目追踪', hint: '模块', run: () => { location.hash = '#/projects'; } },
    { label: '文献资料', hint: '模块', run: () => { location.hash = '#/resources'; } },
    { label: '快捷导航', hint: '模块', run: () => { location.hash = '#/links'; } },
    { label: '设置', hint: '模块', run: () => { location.hash = '#/settings'; } },
    { label: '新建任务', hint: '操作', run: () => WB.Tasks.quickAdd(currentRoute, store, () => render()) },
    { label: '新建速记', hint: '操作', run: () => { location.hash = '#/notes'; setTimeout(() => $('page').querySelector('#note-input')?.focus(), 80); } },
    { label: '记一笔', hint: '操作', run: () => { location.hash = '#/expenses'; setTimeout(() => $('page').querySelector('#exp-amount')?.focus(), 80); } },
    { label: 'AI 助手', hint: '操作', run: () => WB.Assistant && WB.Assistant.open() },
    { label: '全局搜索', hint: '操作', run: openSearch },
    { label: '切换主题', hint: '操作', run: () => {
      const cur = store.getState().settings.theme || 'light';
      store.update(st => { st.settings.theme = cur === 'light' ? 'dark' : 'light'; });
      render();
    } },
    { label: '导出数据', hint: '操作', run: () => { storage.exportJSON(store.getState()); toast('已导出 JSON'); } }
  ];
  let paletteIndex = 0;

  function openPalette() {
    $('palette-modal').hidden = false;
    const input = $('palette-input');
    input.value = '';
    paletteIndex = 0;
    renderPalette('');
    input.focus();
  }

  function closePalette() {
    $('palette-modal').hidden = true;
  }

  function paletteMatches(q) {
    const s = q.trim().toLowerCase();
    return PALETTE_COMMANDS.filter(c => !s || c.label.toLowerCase().includes(s) || c.hint.includes(s));
  }

  function renderPalette(q) {
    const list = paletteMatches(q);
    if (paletteIndex >= list.length) paletteIndex = 0;
    $('palette-list').innerHTML = list.length
      ? list.map((c, i) =>
          '<div class="palette-item' + (i === paletteIndex ? ' active' : '') + '" data-idx="' + i + '" role="option">' +
          esc(c.label) + '<span class="pi-hint">' + esc(c.hint) + '</span></div>'
        ).join('')
      : '<div class="palette-empty">无匹配命令</div>';
    $('palette-list').querySelectorAll('.palette-item').forEach(el => {
      el.onclick = () => { closePalette(); list[Number(el.dataset.idx)].run(); };
    });
  }

  function paletteKey(e) {
    const list = paletteMatches($('palette-input').value);
    if (e.key === 'ArrowDown') { e.preventDefault(); paletteIndex = Math.min(paletteIndex + 1, list.length - 1); renderPalette($('palette-input').value); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); paletteIndex = Math.max(paletteIndex - 1, 0); renderPalette($('palette-input').value); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      if (list[paletteIndex]) { closePalette(); list[paletteIndex].run(); }
    } else if (e.key === 'Escape') closePalette();
  }

  function sum(list, key) {
    return list.reduce((a, b) => a + (Number(b[key]) || 0), 0);
  }

  function active(list) {
    return (list || []).filter(x => !x.deletedAt);
  }

  function getRoute() {
    const h = (location.hash || '').replace(/^#\/?/, '').split('?')[0];
    return MODULES.some(m => m.id === h) ? h : 'overview';
  }

  function renderNav() {
    const visible = store.getState().settings.visibleModules;
    $('nav').innerHTML = MODULES.map(m => {
      const on = visible.includes(m.id);
      const cls = [currentRoute === m.id ? 'active' : '', on ? '' : 'disabled'].filter(Boolean).join(' ');
      return '<a href="' + (on ? '#/' + m.id : '#') + '" class="' + cls + '" data-route="' + m.id + '">' + m.name + '</a>';
    }).join('');
  }

  function renderTopbar() {
    const s = store.getState();
    const d = new Date();
    const week = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][d.getDay()];
    $('today').textContent = d.getFullYear() + '年' + (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + week;
    $('summary').textContent = '待办 ' + active(s.tasks).filter(t => t.status !== 'done').length + ' 项';
    document.documentElement.setAttribute('data-theme', s.settings.theme || 'light');
    const st = $('storage-state');
    st.textContent = storage.mode === 'server'
      ? '本地服务模式：自动保存'
      : (storage.blockReason === 'sandbox' ? '预览模式：不支持目录授权' : '内存模式：请导出备份');
  }

  function renderOverview() {
    const s = store.getState();
    const tasks = active(s.tasks).filter(t => t.status !== 'done');
    const notes = active(s.notes).slice().sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
    const expenses = active(s.expenses);
    const today = todayStr();
    const month = today.slice(0, 7);
    const monthList = expenses.filter(e => String(e.date).slice(0, 7) === month);
    const todaySum = sum(expenses.filter(e => e.date === today), 'amount');
    const monthSum = sum(monthList, 'amount');
    const todayTasks = tasks.filter(t => (t.startAt || '').slice(0, 10) <= today)
      .sort((a, b) => (a.startAt || '').localeCompare(b.startAt || ''));
    const cats = ['餐饮', '学习', '交通', '生活', '其他']
      .map(c => ({ c, v: sum(monthList.filter(e => e.category === c), 'amount') }))
      .filter(x => x.v > 0).sort((a, b) => b.v - a.v);
    // 7 日支出趋势
    const days7 = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      const ds = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
      days7.push({ ds, label: (d.getMonth() + 1) + '/' + d.getDate(), v: sum(expenses.filter(e => e.date === ds), 'amount') });
    }
    const maxV = Math.max(...days7.map(x => x.v), 1);
    const chartW = 420, chartH = 90, barGap = 8;
    const barW = (chartW - barGap * 8) / 7;
    const trendSvg = '<svg viewBox="0 -14 ' + chartW + ' ' + (chartH + 42) + '" role="img" aria-label="近7日支出趋势">' +
      days7.map((x, i) => {
        const h = x.v > 0 ? Math.max(3, x.v / maxV * chartH) : 2;
        const bx = barGap + i * (barW + barGap);
        const by = chartH - h;
        return '<rect class="trend-bar" x="' + bx + '" y="' + by + '" width="' + barW + '" height="' + h + '" rx="3"><title>' + x.label + ' ¥' + x.v.toFixed(2) + '</title></rect>' +
          (x.v > 0 ? '<text class="trend-value" x="' + (bx + barW / 2) + '" y="' + (by - 4) + '" text-anchor="middle">' + x.v.toFixed(0) + '</text>' : '') +
          '<text class="trend-label" x="' + (bx + barW / 2) + '" y="' + (chartH + 16) + '" text-anchor="middle">' + x.label + '</text>';
      }).join('') +
      '<line class="trend-grid" x1="0" y1="' + chartH + '" x2="' + chartW + '" y2="' + chartH + '"/></svg>';
    $('page').innerHTML =
      '<h2 class="page-title">总览</h2>' +
      '<div class="grid grid-3">' +
        '<div class="metric"><div class="label">待办</div><div class="value">' + tasks.length + '</div></div>' +
        '<div class="metric"><div class="label">速记</div><div class="value">' + notes.length + '</div></div>' +
        '<div class="metric"><div class="label">支出</div><div class="value big">¥' + todaySum.toFixed(2) + '</div>' +
          '<div class="label">今日支出</div><div class="row"><span class="muted">本月支出 ¥' + monthSum.toFixed(2) + '</span></div></div>' +
      '</div>' +
      '<div style="height:18px"></div>' +
      '<div class="card trend-card"><h3 style="margin:0 0 8px;font-size:15px">近 7 日支出趋势</h3>' + trendSvg + '</div>' +
      '<div style="height:14px"></div>' +
      '<div class="card aihot-card" id="ah-ov-card">' +
        '<div class="card-head">' +
          '<h3 style="margin:0;font-size:15px">AI 热榜</h3>' +
          '<div class="card-head-actions">' +
            '<button type="button" class="btn btn-quiet" id="ah-ov-refresh">刷新</button>' +
            '<a class="btn btn-quiet" href="#/aihot">完整榜单</a>' +
          '</div>' +
        '</div>' +
        '<div id="ah-ov-body"><p class="muted">读取中…</p></div>' +
      '</div>' +
      '<div style="height:14px"></div>' +
      '<div class="card"><h3 style="margin:0 0 8px;font-size:15px">今日任务' + (todayTasks.length ? ' · ' + todayTasks.length + ' 项' : '') + '</h3>' +
        (todayTasks.length ? todayTasks.slice(0, 5).map(t => {
          const overdue = (t.startAt || '').slice(0, 10) < today;
          return '<div class="row"><span>' + (overdue ? '<span class="tag p-high">逾期</span> ' : '') + esc(t.title) + '</span>' +
            '<span class="tag p-' + (t.priority || 'mid') + '">' + esc(t.priority === 'high' ? '高' : t.priority === 'low' ? '低' : '中') + '</span></div>';
        }).join('') : '<p class="muted">暂无任务</p>') +
      '</div>' +
      '<div style="height:14px"></div>' +
      '<div class="card"><h3 style="margin:0 0 8px;font-size:15px">最近速记</h3>' +
        (notes.length ? notes.slice(0, 3).map(n => '<div class="row"><span>' + esc(String(n.content).slice(0, 60)) + '</span><span class="muted">' + esc((n.createdAt || '').slice(11, 16)) + '</span></div>').join('')
          : '<p class="muted">暂无速记</p>') +
      '</div>' +
      '<div style="height:14px"></div>' +
      '<div class="card"><h3 style="margin:0 0 8px;font-size:15px">支出摘要</h3>' +
        (cats.length ? cats.map(x => '<div class="cat-row"><span>' + x.c + '</span><div class="bar"><div style="width:' + (monthSum ? Math.round(x.v / monthSum * 100) : 0) + '%"></div></div>' +
          '<span>¥' + x.v.toFixed(2) + '</span></div>').join('') : '<p class="muted">本月暂无支出</p>') +
      '</div>' +
      '<div style="height:14px"></div>' +
      '<div class="card sum-card" id="sum-card"><h3 style="margin:0 0 8px;font-size:15px">今日总结</h3>' +
        '<div id="sum-body"><p class="muted">读取中…</p></div></div>';
    loadAiHotCard();
    loadSummaryCard();
  }

  function ahEsc(s) {
    return esc(s);
  }

  function ahSafeUrl(raw) {
    const u = String(raw || '').trim();
    return /^https?:\/\//i.test(u) ? u : '';
  }

  const AH_CAT_CLS = { '大模型': 'p-high', 'AI产品': 'p-mid', '行业动态': 'p-low' };

  function loadAiHotCard() {
    const body = $('ah-ov-body');
    if (!body) return;
    const refreshBtn = $('ah-ov-refresh');
    if (refreshBtn) refreshBtn.onclick = () => loadAiHotCard();
    fetch('/api/ai-hot', { cache: 'no-store' })
      .then(r => r.json())
      .then(out => {
        const rec = out && out.record;
        const items = (rec && rec.items) || [];
        if (!items.length) {
          body.innerHTML = '<p class="muted">' +
            (rec && rec.error ? '检索失败：' + ahEsc(rec.error) : '暂无榜单。热榜每天 08:00 自动抓取前一日十大热门。') +
            '</p>';
          return;
        }
        const top = items.slice(0, 5);
        body.innerHTML =
          '<div class="sum-overview" style="margin-bottom:8px">' +
            '<span>榜单日期 ' + ahEsc(rec.date || out.date || '') + '</span>' +
            '<span>共 ' + items.length + ' 条</span>' +
          '</div>' +
          '<ol class="aihot-list aihot-list-compact">' +
          top.map(i => {
            const cat = i.category || '行业动态';
            const cls = AH_CAT_CLS[cat] || 'p-mid';
            const srcs = (i.sources || []).map(s => {
              const u = ahSafeUrl(s.url);
              return u
                ? '<a href="' + ahEsc(u) + '" target="_blank" rel="noopener noreferrer">' + ahEsc(s.name || '来源') + '</a>'
                : ahEsc(s.name || '');
            }).filter(Boolean).join(' · ');
            return '<li class="aihot-item">' +
              '<span class="aihot-rank">' + (i.rank || 0) + '</span>' +
              '<div class="aihot-main">' +
                '<div class="aihot-title">' + ahEsc(i.title || '') +
                  ' <span class="tag ' + cls + '">' + ahEsc(cat) + '</span></div>' +
                (i.summary ? '<div class="aihot-summary">' + ahEsc(i.summary) + '</div>' : '') +
                (srcs ? '<div class="aihot-src">来源：' + srcs + '</div>' : '') +
              '</div></li>';
          }).join('') +
          '</ol>' +
          '<div style="margin-top:10px"><a class="btn btn-quiet" href="#/aihot">查看全部 ' + items.length + ' 条 →</a></div>';
      })
      .catch(() => {
        body.innerHTML = '<p class="muted">AI 热榜服务不可用（本地服务未运行）。</p>';
      });
  }

  function sumItem(text) {
    return '<li>' + esc(String(text)) + '</li>';
  }

  function loadSummaryCard() {
    const body = $('sum-body');
    if (!body) return;
    fetch('/api/summary/today', { cache: 'no-store' })
      .then(r => r.json())
      .then(out => {
        const rec = out && out.record;
        if (!rec) {
          body.innerHTML = '<p class="muted">今日总结将于 22:00 自动生成。</p>' +
            '<button type="button" class="btn btn-primary" id="sum-run">立即生成</button>';
          $('sum-run').onclick = runSummaryNow;
          return;
        }
        const c = rec.counts || {};
        const det = (title, inner) => inner
          ? '<details class="sum-sec"><summary>' + title + '</summary><ul>' + inner + '</ul></details>'
          : '';
        body.innerHTML =
          '<div class="sum-overview">' +
            '<span>任务 新增 ' + (c.tasksNew || 0) + ' · 完成 ' + (c.tasksDone || 0) + ' · 日程 ' + (c.scheduled || 0) + '</span>' +
            '<span>速记 ' + (c.notes || 0) + ' 条</span>' +
            '<span>支出 ¥' + Number(c.expenseToday || 0).toFixed(2) + ' <span class="muted">本月 ¥' + Number(c.expenseMonth || 0).toFixed(2) + '</span></span>' +
          '</div>' +
          det('任务与日程', [].concat(
            (rec.scheduled || []).map(x => '【日程】' + x),
            (rec.tasksNew || []).map(x => '【新增】' + x),
            (rec.tasksDone || []).map(x => '【完成】' + x),
            (rec.tasksChanged || []).map(x => '【变动】' + x)
          ).map(sumItem).join('')) +
          det('速记笔记', (rec.notes || []).map(n =>
            sumItem((n.time ? n.time + ' ' : '') + n.content + ((n.tags && n.tags.length) ? ' ' + n.tags.map(t => '#' + t).join(' ') : ''))
          ).join('')) +
          det('记账支出', (rec.expenses || []).map(e =>
            sumItem((e.time ? e.time + ' ' : '') + e.category + ' ¥' + Number(e.amount).toFixed(2) + (e.note ? ' · ' + e.note : ''))
          ).join('') + ((rec.catTotals && Object.keys(rec.catTotals).length)
            ? '<li class="muted">分类小计：' + esc(Object.keys(rec.catTotals).map(k => k + ' ¥' + Number(rec.catTotals[k]).toFixed(2)).join('；')) + '</li>'
            : '')) +
          det('时间线一览', (rec.timeline || []).map(x =>
            sumItem(x.time + ' [' + x.kind + '] ' + x.text)
          ).join('')) +
          '<p class="muted sum-meta">生成于 ' + esc(rec.generatedAt || '') +
          ' · 文档已写入 Obsidian（工作台/总结/）</p>' +
          '<button type="button" class="btn btn-quiet" id="sum-run">重新生成</button>';
        $('sum-run').onclick = runSummaryNow;
      })
      .catch(() => {
        body.innerHTML = '<p class="muted">总结服务不可用（本地服务未运行）。</p>';
      });
  }

  function runSummaryNow() {
    const btn = $('sum-run');
    if (btn) { btn.disabled = true; btn.textContent = '生成中…'; }
    fetch('/api/summary/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    })
      .then(r => r.json())
      .then(out => {
        if (out && out.ok) { toast('今日总结已生成'); loadSummaryCard(); }
        else {
          toast('生成失败：' + ((out && out.error) || '未知错误'));
          if (btn) { btn.disabled = false; btn.textContent = '立即生成'; }
        }
      })
      .catch(e => {
        toast('生成失败：' + e.message);
        if (btn) { btn.disabled = false; btn.textContent = '立即生成'; }
      });
  }

  function renderSettings() {
    const state = store.getState();
    const s = state.settings;
    const deleted = {
      tasks: (state.tasks || []).filter(x => x.deletedAt),
      notes: (state.notes || []).filter(x => x.deletedAt),
      expenses: (state.expenses || []).filter(x => x.deletedAt),
      habits: (state.habits || []).filter(x => x.deletedAt),
      projects: (state.projects || []).filter(x => x.deletedAt),
      resources: (state.resources || []).filter(x => x.deletedAt),
      links: (state.links || []).filter(x => x.deletedAt)
    };
    const delCount = Object.values(deleted).reduce((a, l) => a + l.length, 0);
    $('page').innerHTML =
      '<h2 class="page-title">设置</h2>' +
      '<div class="card">' +
        '<h3 style="margin:0 0 10px;font-size:15px">外观</h3>' +
        '<div class="field"><label>主题</label><select id="set-theme"><option value="light"' + (s.theme === 'light' ? ' selected' : '') + '>明亮</option><option value="dark"' + (s.theme === 'dark' ? ' selected' : '') + '>暗色</option></select></div>' +
        '<h3 style="margin:18px 0 10px;font-size:15px">模块显隐</h3>' +
        '<div class="check-list">' + MODULES.map(m =>
          '<label class="check-item"><input type="checkbox" data-module="' + m.id + '"' + (s.visibleModules.includes(m.id) ? ' checked' : '') + '> ' + m.name + '</label>'
        ).join('') + '</div>' +
        '<h3 style="margin:18px 0 10px;font-size:15px">搜索范围</h3>' +
        '<div class="check-list">' + [['tasks','任务'],['notes','速记'],['expenses','记账'],['habits','习惯'],['projects','项目'],['resources','文献'],['links','导航']].map(([k,n]) =>
          '<label class="check-item"><input type="checkbox" data-scope="' + k + '"' + ((s.searchScope || []).includes(k) ? ' checked' : '') + '> ' + n + '</label>'
        ).join('') + '</div>' +
      '</div>' +
      '<div style="height:14px"></div>' +
      '<div class="card">' +
        '<h3 style="margin:0 0 10px;font-size:15px">Obsidian</h3>' +
        '<div class="field"><label>库名称（用于跳转）</label><input id="set-vaultname" value="' + esc(s.vaultName) + '"></div>' +
        '<div class="row"><span>Markdown 镜像</span><span id="set-mirror-status" class="muted">读取中…</span></div>' +
        '<div class="row"><span>重建 Markdown 镜像</span><button id="set-rebuild" class="btn" type="button">重建</button></div>' +
        '<p class="muted" style="font-size:12px;margin:8px 0 0">速记与记账自动写入 E:/dashboard/obsidian-vault/工作台/；data.json 仍是唯一事实源。</p>' +
      '</div>' +
      '<div style="height:14px"></div>' +
      '<div class="card">' +
        '<h3 style="margin:0 0 10px;font-size:15px">数据管理</h3>' +
        '<div class="row"><span>导出 JSON</span><button id="set-export" class="btn" type="button">导出</button></div>' +
        '<div class="row"><span>导入 JSON</span><button id="set-import" class="btn" type="button">选择文件</button></div>' +
        '<div class="row"><span>回收站（' + delCount + ' 项）</span><button id="set-trash" class="btn" type="button">查看</button></div>' +
        '<div class="row"><span>清空所有数据</span><button id="set-clear" class="btn btn-danger" type="button">清空</button></div>' +
      '</div>' +
      '<div id="trash-panel" class="card" style="margin-top:14px" hidden></div>';

    $('set-theme').onchange = e => store.update(st => { st.settings.theme = e.target.value; });
    $('set-vaultname').onchange = e => store.update(st => { st.settings.vaultName = e.target.value; });
    $('page').querySelectorAll('[data-module]').forEach(cb => cb.onchange = () => {
      store.update(st => {
        st.settings.visibleModules = MODULES.filter(m => $('page').querySelector('[data-module="' + m.id + '"]').checked).map(m => m.id);
      });
    });
    $('page').querySelectorAll('[data-scope]').forEach(cb => cb.onchange = () => {
      store.update(st => {
        st.settings.searchScope = [['tasks','任务'],['notes','速记'],['expenses','记账'],['habits','习惯'],['projects','项目'],['resources','文献'],['links','导航']]
          .filter(([k]) => $('page').querySelector('[data-scope="' + k + '"]').checked).map(([k]) => k);
      });
    });
    async function refreshMirrorStatus() {
      const el = $('set-mirror-status');
      if (!el) return;
      const st = storage.mirrorStatus ? await storage.mirrorStatus() : null;
      el.textContent = st
        ? st.vaultDir + ' · 速记 ' + st.notes + ' 个月 / 记账 ' + st.expenses + ' 个月'
        : '不可用（未连接本地服务）';
    }
    refreshMirrorStatus();
    $('set-export').onclick = () => { storage.exportJSON(store.getState()); toast('已导出 JSON'); };
    $('set-import').onclick = () => $('file-input').click();
    $('set-rebuild').onclick = async () => {
      if (!await askConfirm('将覆盖 vault 中对应 Markdown 文件，确认重建？')) return;
      try {
        const r = await storage.rebuildMarkdown(store.getState());
        toast(r ? '镜像已重建：速记 ' + r.notes + ' 个月 / 记账 ' + r.expenses + ' 个月' : '镜像不可用');
        refreshMirrorStatus();
      } catch (e) { toast('重建失败：' + e.message); }
    };
    $('set-trash').onclick = () => {
      const panel = $('trash-panel');
      panel.hidden = !panel.hidden;
      if (panel.hidden) return;
      const sections = [
        ['任务', deleted.tasks, 'tasks'],
        ['速记', deleted.notes, 'notes'],
        ['记账', deleted.expenses, 'expenses'],
        ['习惯', deleted.habits, 'habits'],
        ['项目', deleted.projects, 'projects'],
        ['文献', deleted.resources, 'resources'],
        ['导航', deleted.links, 'links']
      ];
      panel.innerHTML = '<h3 style="margin:0 0 10px;font-size:15px">回收站</h3>' +
        sections.map(([name, list, key]) =>
          '<div style="margin-bottom:12px"><strong>' + name + '（' + list.length + '）</strong>' +
          (list.length ? list.map(x =>
            '<div class="row"><span>' + esc(String(x.title || x.content || x.name || (x.category + ' ¥' + Number(x.amount).toFixed(2))).slice(0, 50)) + '</span>' +
            '<span><button type="button" class="btn btn-quiet" data-restore="' + key + ':' + esc(x.id) + '">恢复</button>' +
            '<button type="button" class="btn btn-quiet btn-danger" data-purge="' + key + ':' + esc(x.id) + '">彻底删除</button></span></div>'
          ).join('') : '<div class="muted">无</div>') + '</div>'
        ).join('');
      panel.querySelectorAll('[data-restore]').forEach(b => b.onclick = () => {
        const [key, id] = b.dataset.restore.split(':');
        store.update(st => { const x = st[key].find(y => y.id === id); if (x) x.deletedAt = null; });
        renderSettings();
      });
      panel.querySelectorAll('[data-purge]').forEach(b => b.onclick = async () => {
        if (!await askConfirm('彻底删除？不可恢复。')) return;
        const [key, id] = b.dataset.purge.split(':');
        store.update(st => { st[key] = st[key].filter(y => y.id !== id); });
        renderSettings();
      });
    };
    $('set-clear').onclick = async () => {
      if (!await askConfirm('确认清空所有数据？此操作不可撤销。')) return;
      store.setState(WB.defaultState());
      toast('数据已清空');
    };
  }

  function render() {
    currentRoute = getRoute();
    renderNav();
    renderTopbar();
    if (currentRoute === 'overview') renderOverview();
    else if (currentRoute === 'settings') renderSettings();
    else if (currentRoute === 'calendar') WB.Tasks.renderCalendar($('page'), store);
    else if (currentRoute === 'tasks') WB.Tasks.renderTasks($('page'), store);
    else if (currentRoute === 'notes') WB.Notes.renderNotes($('page'), store, storage);
    else if (currentRoute === 'expenses') WB.Expenses.renderExpenses($('page'), store, storage);
    else if (currentRoute === 'habits') WB.Habits.renderHabits($('page'), store);
    else if (currentRoute === 'projects') WB.Projects.renderProjects($('page'), store);
    else if (currentRoute === 'resources') WB.Resources.renderResources($('page'), store);
    else if (currentRoute === 'links') WB.Links.renderLinks($('page'), store);
    else if (currentRoute === 'aihot') WB.AiHot.renderAiHot($('page'), store);
    else $('page').innerHTML = '<h2 class="page-title">' + MODULES.find(m => m.id === currentRoute).name + '</h2>' +
      '<div class="placeholder card">' + PLACEHOLDERS[currentRoute] + '</div>';
  }

  async function boot() {
    store.storage = storage;
    store.subscribe(() => { renderTopbar(); renderNav(); });
    const r = await storage.restore();
    if (r.ok) {
      try {
        const data = r.data;
        if (data) {
          const migrated = store.migrate(data);
          if (migrated) {
            store.setState(migrated);
          } else toast('数据由更新版本创建，已按只读方式加载');
        } else {
          // 首次启动：服务端还没有数据文件，使用默认空状态进入应用。
          store.setState(WB.defaultState());
        }
      } catch (e) {
        toast('读取失败：' + e.message);
      }
      start();
      return;
    }
    if (r.reason === 'denied' || storage.blockReason) {
      start();
      toast(storage.blockReason === 'sandbox'
        ? '预览模式：数据暂存内存，可导出备份'
        : '内存模式：数据暂存，请及时导出备份');
      return;
    }
    $('onboarding').hidden = false;
    showTip();
  }

  function showTip() {
    const reason = storage.blockReason;
    const tip = $('onb-tip');
    if (!reason) { tip.hidden = true; return; }
    if (reason === 'sandbox') {
      tip.innerHTML = '当前预览环境禁止选择本地目录。请点「先体验」查看界面；如需真实文件读写，用 Edge/Chrome 直接打开 <code>E:/dashboard/index.html</code>。';
    } else if (reason === 'unsupported') {
      tip.innerHTML = '当前浏览器不支持本地目录授权（需 Chrome / Edge）。可用「先体验」查看界面，数据请先导出备份。';
    } else if (reason === 'insecure') {
      tip.innerHTML = '当前非安全上下文，无法授权本地目录。请用 Edge/Chrome 直接打开文件。';
    }
    tip.hidden = false;
  }

  function start() {
    $('onboarding').hidden = true;
    $('app').hidden = false;
    render();
    if (splashDismissed) $('app').classList.add('app-in');
  }

  $('onb-authorize').onclick = async () => {
    try {
      await storage.authorizeDataDir();
      store.scheduleSave();
      start();
      toast('数据目录已授权');
    } catch (e) { $('onb-msg').textContent = '授权失败：' + e.message; }
  };
  $('onb-import').onclick = () => $('file-input').click();
  $('onb-demo').onclick = () => { start(); toast('内存模式：请及时导出备份'); };

  $('file-input').onchange = async e => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      const data = await storage.importJSON(f);
      const migrated = store.migrate(data);
      if (!migrated) throw new Error('数据版本高于当前应用');
      store.setState(migrated);
      if (storage.mode === 'server') store.scheduleSave();
      start();
      toast('导入成功');
    } catch (err) { toast('导入失败：' + err.message); }
    e.target.value = '';
  };

  $('btn-obsidian').onclick = async () => {
    let st = {};
    try {
      const res = await fetch('/api/obsidian/status', { cache: 'no-store' });
      st = await res.json();
    } catch (_) { /* 状态查询失败时退回按名称跳转 */ }
    if (st.registered) {
      const name = encodeURIComponent(st.vaultName || store.getState().settings.vaultName || 'obsidian-vault');
      location.href = 'obsidian://open?vault=' + name;
    } else {
      toast('请先把 ' + (st.path || 'E:/dashboard/obsidian-vault') + ' 添加为 Obsidian 库，正在打开库管理…');
      location.href = 'obsidian://choose-vault';
    }
  };
  $('btn-quick').onclick = () => {
    if (currentRoute === 'calendar' || currentRoute === 'tasks') {
      WB.Tasks.quickAdd(currentRoute, store, () => render());
    } else if (currentRoute === 'notes') {
      $('page').querySelector('#note-input')?.focus();
    } else if (currentRoute === 'expenses') {
      $('page').querySelector('#exp-amount')?.focus();
    } else if (currentRoute === 'habits') {
      $('page').querySelector('#habit-name')?.focus();
    } else if (currentRoute === 'projects') {
      $('page').querySelector('#project-name')?.focus();
    } else if (currentRoute === 'resources') {
      $('page').querySelector('#res-title')?.focus();
    } else if (currentRoute === 'links') {
      $('page').querySelector('#link-title')?.focus();
    } else WB.Tasks.quickAdd('overview', store, () => render());
  };
  $('btn-search').onclick = openSearch;
  $('search-input').oninput = e => renderSearchResults(e.target.value);
  $('search-close').onclick = closeSearch;
  $('search-modal').onclick = e => { if (e.target.id === 'search-modal') closeSearch(); };
  $('palette-input').oninput = e => { paletteIndex = 0; renderPalette(e.target.value); };
  $('palette-input').onkeydown = paletteKey;
  $('palette-modal').onclick = e => { if (e.target.id === 'palette-modal') closePalette(); };
  document.addEventListener('keydown', e => {
    if (!splashDismissed) {
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') {
        e.preventDefault();
        dismissSplash();
      }
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      $('palette-modal').hidden ? openPalette() : closePalette();
      return;
    }
    if (e.key === 'Escape') {
      if (!$('palette-modal').hidden) closePalette();
      if (!$('search-modal').hidden) closeSearch();
    }
  });

  window.addEventListener('hashchange', render);
  boot();
})();
