(function (global) {
  'use strict';

  const WB = global.WB;
  const CATEGORIES = ['餐饮', '学习', '交通', '生活', '其他'];

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  function todayStr() {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  function activeExpenses(state) {
    return (state.expenses || []).filter(e => !e.deletedAt).sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  }

  function sum(list) {
    return list.reduce((a, b) => a + (Number(b.amount) || 0), 0);
  }

  function renderExpenses(page, store, storage) {
    const state = store.getState();
    const all = activeExpenses(state);
    const today = todayStr();
    const month = today.slice(0, 7);
    const monthList = all.filter(e => (e.date || '').slice(0, 7) === month);
    const monthSum = sum(monthList);
    const todaySum = sum(all.filter(e => e.date === today));
    const byCat = CATEGORIES.map(c => ({ cat: c, amount: sum(monthList.filter(e => e.category === c)) }))
      .filter(x => x.amount > 0).sort((a, b) => b.amount - a.amount);

    page.innerHTML =
      '<div class="page-head"><h2 class="page-title">记账速记</h2></div>' +
      '<div class="card">' +
      '<div class="field-grid">' +
      '<div class="field"><label>金额</label><input id="exp-amount" type="number" step="0.01" min="0.01" placeholder="0.00"></div>' +
      '<div class="field"><label>分类</label><select id="exp-cat">' + CATEGORIES.map(c => '<option value="' + c + '">' + c + '</option>').join('') + '</select></div>' +
      '<div class="field"><label>日期</label><input id="exp-date" type="date" value="' + today + '"></div>' +
      '</div>' +
      '<div class="field"><label>备注</label><input id="exp-note" placeholder="可选"></div>' +
      '<div class="note-actions"><button type="button" class="btn btn-primary" id="exp-save">记一笔</button></div>' +
      '<p class="msg" id="exp-msg"></p></div>' +
      '<div style="height:16px"></div>' +
      '<div class="card">' +
      '<div class="stat-line"><span>今日支出</span><strong>¥' + todaySum.toFixed(2) + '</strong></div>' +
      '<div class="stat-line"><span>本月支出</span><strong>¥' + monthSum.toFixed(2) + '</strong></div>' +
      '<h3 style="margin:16px 0 8px;font-size:15px">本月分类</h3>' +
      (byCat.length ? byCat.map(x => {
        const pct = monthSum ? Math.round(x.amount / monthSum * 100) : 0;
        return '<div class="cat-row"><span>' + x.cat + '</span><div class="bar"><div style="width:' + pct + '%"></div></div><span>¥' + x.amount.toFixed(2) + ' · ' + pct + '%</span></div>';
      }).join('') : '<p class="muted">本月暂无支出</p>') +
      '</div>' +
      '<div style="height:16px"></div>' +
      '<div class="card"><h3 style="margin:0 0 8px;font-size:15px">流水</h3>' +
      (all.length ? all.map(e =>
        '<div class="task-row" data-id="' + esc(e.id) + '">' +
        '<div class="task-main"><div class="task-title">' + esc(e.category) + ' · ¥' + Number(e.amount).toFixed(2) + '</div>' +
        '<div class="task-meta">' + esc(e.date) + (e.note ? ' · ' + esc(e.note) : '') + '</div></div>' +
        '<button type="button" class="btn btn-quiet btn-danger" data-del="' + esc(e.id) + '">删除</button></div>'
      ).join('') : '<p class="muted">暂无流水</p>') + '</div>';

    page.querySelector('#exp-save').onclick = () => {
      const amount = parseFloat(page.querySelector('#exp-amount').value);
      const category = page.querySelector('#exp-cat').value;
      const date = page.querySelector('#exp-date').value;
      const note = page.querySelector('#exp-note').value.trim();
      const msg = page.querySelector('#exp-msg');
      if (!amount || amount <= 0) { msg.textContent = '金额必须大于 0'; return; }
      if (!date) { msg.textContent = '日期必填'; return; }
      const exp = {
        id: WB.uid(), amount: Math.round(amount * 100) / 100, category, note, date,
        createdAt: new Date().toISOString(), deletedAt: null, mdPath: null
      };
      store.update(st => { st.expenses.push(exp); });
      const mirror = storage && storage.appendMarkdown
        ? storage.appendMarkdown('expenses', exp)
        : Promise.resolve(false);
      renderExpenses(page, store, storage);
      mirror.then(ok => {
        if (!ok) page.querySelector('#exp-msg').textContent = '已保存，但 Markdown 镜像未写入';
      }).catch(e => {
        page.querySelector('#exp-msg').textContent = '镜像写入失败：' + e.message;
      });
    };
    page.querySelectorAll('[data-del]').forEach(b => b.onclick = async () => {
      if (!await WB.confirm('确认删除该笔支出？')) return;
      const id = b.dataset.del;
      store.update(st => {
        const e = st.expenses.find(x => x.id === id);
        if (e) e.deletedAt = new Date().toISOString();
      });
      renderExpenses(page, store, storage);
      WB.toastUndo('支出已删除', () => {
        store.update(st => {
          const e = st.expenses.find(x => x.id === id);
          if (e) e.deletedAt = null;
        });
        renderExpenses(page, store, storage);
      });
    });
  }

  global.WB = global.WB || {};
  global.WB.Expenses = { renderExpenses };
})(window);
