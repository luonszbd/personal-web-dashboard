(function (global) {
  'use strict';

  const WB = global.WB;
  const WEEK = ['日', '一', '二', '三', '四', '五', '六'];

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  function dateStr(d) {
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  function todayStr() {
    return dateStr(new Date());
  }

  function shiftDate(base, delta) {
    const d = new Date(base + 'T00:00:00');
    d.setDate(d.getDate() + delta);
    return dateStr(d);
  }

  function activeHabits(state) {
    return (state.habits || []).filter(h => !h.deletedAt);
  }

  function doneDates(state, habitId) {
    return new Set((state.habitLogs || [])
      .filter(l => l.habitId === habitId && l.done && !l.deletedAt)
      .map(l => l.date));
  }

  function streakDays(state, habitId, today) {
    const done = doneDates(state, habitId);
    let cursor = today;
    let count = 0;
    if (!done.has(cursor)) cursor = shiftDate(cursor, -1);
    while (done.has(cursor)) {
      count++;
      cursor = shiftDate(cursor, -1);
    }
    return count;
  }

  function renderHabits(page, store) {
    const state = store.getState();
    const habits = activeHabits(state);
    const today = todayStr();
    const days = [];
    for (let i = 6; i >= 0; i--) days.push(shiftDate(today, -i));
    const doneToday = habits.filter(h => doneDates(state, h.id).has(today)).length;

    page.innerHTML =
      '<div class="page-head"><h2 class="page-title">习惯打卡</h2>' +
      '<span class="tag">今日 ' + doneToday + '/' + habits.length + '</span></div>' +
      '<div class="card">' +
      '<div class="field"><label>新增习惯</label><input id="habit-name" maxlength="30" placeholder="如：阅读 30 分钟"></div>' +
      '<div class="note-actions"><button type="button" class="btn btn-primary" id="habit-add">添加</button></div>' +
      '<p class="msg" id="habit-msg"></p></div>' +
      '<div style="height:16px"></div>' +
      '<div class="card"><h3 style="margin:0 0 10px;font-size:15px">近 7 日</h3>' +
      (habits.length ? habits.map(h => {
        const done = doneDates(state, h.id);
        const streak = streakDays(state, h.id, today);
        return '<div class="habit-row" data-id="' + esc(h.id) + '">' +
          '<div class="habit-main"><div class="habit-name">' + esc(h.name) + '</div>' +
          '<div class="habit-streak">连续 ' + streak + ' 天</div></div>' +
          '<div class="habit-days">' + days.map(ds => {
            const d = new Date(ds + 'T00:00:00');
            const cls = ['habit-day', done.has(ds) ? 'done' : '', ds === today ? 'today' : ''].filter(Boolean).join(' ');
            return '<button type="button" class="' + cls + '" data-toggle="' + esc(h.id) + ':' + ds + '" ' +
              'title="' + ds + '">' + '<span>周' + WEEK[d.getDay()] + '</span><strong>' + d.getDate() + '</strong>' +
              '<em>' + (done.has(ds) ? '✓' : '·') + '</em></button>';
          }).join('') + '</div>' +
          '<button type="button" class="btn btn-quiet btn-danger" data-del="' + esc(h.id) + '">删除</button>' +
          '</div>';
      }).join('') : '<p class="muted">暂无习惯，先添加一个。</p>') +
      '</div>';

    const input = page.querySelector('#habit-name');
    page.querySelector('#habit-add').onclick = () => {
      const name = input.value.trim();
      if (!name) { page.querySelector('#habit-msg').textContent = '名称不能为空'; return; }
      store.update(st => {
        st.habits.push({
          id: WB.uid(), name,
          createdAt: new Date().toISOString(), deletedAt: null
        });
      });
      renderHabits(page, store);
    };
    input.onkeydown = e => {
      if (e.key === 'Enter') { e.preventDefault(); page.querySelector('#habit-add').click(); }
    };
    page.querySelectorAll('[data-toggle]').forEach(btn => {
      btn.onclick = () => {
        const [habitId, date] = btn.dataset.toggle.split(':');
        store.update(st => {
          const log = st.habitLogs.find(l => l.habitId === habitId && l.date === date && !l.deletedAt);
          if (log) log.done = !log.done;
          else st.habitLogs.push({
            id: WB.uid(), habitId, date, done: true,
            createdAt: new Date().toISOString(), deletedAt: null
          });
        });
        renderHabits(page, store);
      };
    });
    page.querySelectorAll('[data-del]').forEach(btn => btn.onclick = async () => {
      if (!await WB.confirm('删除该习惯？打卡记录会保留但不再显示。')) return;
      const id = btn.dataset.del;
      store.update(st => {
        const h = st.habits.find(x => x.id === id);
        if (h) h.deletedAt = new Date().toISOString();
      });
      renderHabits(page, store);
      WB.toastUndo('习惯已删除', () => {
        store.update(st => {
          const h = st.habits.find(x => x.id === id);
          if (h) h.deletedAt = null;
        });
        renderHabits(page, store);
      });
    });
  }

  global.WB = global.WB || {};
  global.WB.Habits = { renderHabits };
})(window);
