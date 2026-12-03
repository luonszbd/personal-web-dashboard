(function (global) {
  'use strict';

  const WB = global.WB;
  const STATUS = [['unread', '待读'], ['reading', '在读'], ['read', '已读']];
  const FILTERS = [['all', '全部'], ['unread', '待读'], ['reading', '在读'], ['read', '已读']];
  let statusFilter = 'all';

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  function safeUrl(raw) {
    let u = String(raw || '').trim();
    if (!u) return '';
    if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
    return u;
  }

  function activeResources(state) {
    return (state.resources || []).filter(r => !r.deletedAt);
  }

  function statusLabel(status) {
    return (STATUS.find(x => x[0] === status) || STATUS[0])[1];
  }

  function options(current) {
    return STATUS.map(([v, label]) => '<option value="' + v + '"' + (v === current ? ' selected' : '') + '>' + label + '</option>').join('');
  }

  function renderResources(page, store) {
    const state = store.getState();
    const all = activeResources(state);
    const list = statusFilter === 'all' ? all : all.filter(r => r.status === statusFilter);
    const counts = STATUS.map(([key]) => [key, all.filter(r => r.status === key).length]);

    page.innerHTML =
      '<div class="page-head"><h2 class="page-title">文献资料</h2><span class="tag">' + all.length + ' 条</span></div>' +
      '<div class="card">' +
      '<div class="field"><label>标题</label><input id="res-title" maxlength="120" placeholder="论文 / 文章标题"></div>' +
      '<div class="field"><label>链接</label><input id="res-url" maxlength="500" placeholder="https://..."></div>' +
      '<div class="field-grid">' +
      '<div class="field"><label>标签（逗号分隔）</label><input id="res-tags" maxlength="200" placeholder="如：论文, 辅助驾驶"></div>' +
      '<div class="field"><label>状态</label><select id="res-status">' + options('unread') + '</select></div>' +
      '</div>' +
      '<div class="note-actions"><button type="button" class="btn btn-primary" id="res-add">添加</button></div>' +
      '<p class="msg" id="res-msg"></p></div>' +
      '<div style="height:16px"></div>' +
      '<div class="card">' +
      '<div class="filter-tabs">' + FILTERS.map(([key, label]) => {
        const n = key === 'all' ? all.length : (counts.find(x => x[0] === key) || [])[1];
        return '<button type="button" class="btn ' + (statusFilter === key ? 'btn-primary' : 'btn-quiet') + '" data-filter="' + key + '">' + label + ' ' + n + '</button>';
      }).join('') + '</div>' +
      '<div style="height:10px"></div>' +
      (list.length ? list.map(r =>
        '<div class="resource-row" data-id="' + esc(r.id) + '">' +
        '<div class="resource-main"><a href="' + esc(safeUrl(r.url)) + '" target="_blank" rel="noopener noreferrer">' + esc(r.title) + '</a>' +
        '<div class="resource-meta">' + esc(r.url).slice(0, 100) + '</div>' +
        ((r.tags && r.tags.length) ? '<div class="resource-tags">' + r.tags.map(t => '<span class="tag">#' + esc(t) + '</span>').join(' ') + '</div>' : '') +
        '</div>' +
        '<select data-status="' + esc(r.id) + '">' + options(r.status) + '</select>' +
        '<button type="button" class="btn btn-quiet btn-danger" data-del="' + esc(r.id) + '">删除</button>' +
        '</div>'
      ).join('') : '<p class="muted">暂无文献。</p>') +
      '</div>';

    const titleInput = page.querySelector('#res-title');
    const add = () => {
      const title = titleInput.value.trim();
      const url = safeUrl(page.querySelector('#res-url').value);
      if (!title) { page.querySelector('#res-msg').textContent = '标题不能为空'; return; }
      if (!url) { page.querySelector('#res-msg').textContent = '链接不能为空'; return; }
      const tags = page.querySelector('#res-tags').value.split(/[,，]/).map(s => s.trim()).filter(Boolean);
      store.update(st => {
        st.resources.push({
          id: WB.uid(), title, url, tags,
          status: page.querySelector('#res-status').value,
          createdAt: new Date().toISOString(), deletedAt: null
        });
      });
      renderResources(page, store);
    };
    page.querySelector('#res-add').onclick = add;
    titleInput.onkeydown = e => {
      if (e.key === 'Enter') { e.preventDefault(); add(); }
    };
    page.querySelectorAll('[data-filter]').forEach(btn => btn.onclick = () => {
      statusFilter = btn.dataset.filter;
      renderResources(page, store);
    });
    page.querySelectorAll('[data-status]').forEach(sel => sel.onchange = () => {
      store.update(st => {
        const r = st.resources.find(x => x.id === sel.dataset.status);
        if (r) r.status = sel.value;
      });
      renderResources(page, store);
    });
    page.querySelectorAll('[data-del]').forEach(btn => btn.onclick = async () => {
      if (!await WB.confirm('删除该文献？')) return;
      const id = btn.dataset.del;
      store.update(st => {
        const r = st.resources.find(x => x.id === id);
        if (r) r.deletedAt = new Date().toISOString();
      });
      renderResources(page, store);
      WB.toastUndo('文献已删除', () => {
        store.update(st => {
          const r = st.resources.find(x => x.id === id);
          if (r) r.deletedAt = null;
        });
        renderResources(page, store);
      });
    });
  }

  global.WB = global.WB || {};
  global.WB.Resources = { renderResources };
})(window);
