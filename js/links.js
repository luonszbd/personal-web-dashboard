(function (global) {
  'use strict';

  const WB = global.WB;
  let editingId = null;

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

  function activeLinks(state) {
    return (state.links || []).filter(l => !l.deletedAt);
  }

  function renderLinks(page, store) {
    const state = store.getState();
    const links = activeLinks(state);
    const editing = editingId ? links.find(l => l.id === editingId) : null;

    page.innerHTML =
      '<div class="page-head"><h2 class="page-title">快捷导航</h2><span class="tag">' + links.length + ' 个站点</span></div>' +
      '<div class="card">' +
      '<div class="field"><label>名称</label><input id="link-title" maxlength="60" placeholder="如：Obsidian 帮助"></div>' +
      '<div class="field"><label>网址</label><input id="link-url" maxlength="500" placeholder="example.com"></div>' +
      '<div class="field"><label>标签（逗号分隔）</label><input id="link-tags" maxlength="200" placeholder="如：工具, 参考"></div>' +
      '<div class="note-actions"><button type="button" class="btn btn-primary" id="link-save">' + (editing ? '更新' : '添加') + '</button>' +
      '<button type="button" class="btn btn-quiet" id="link-cancel"' + (editing ? '' : ' hidden') + '>取消编辑</button></div>' +
      '<p class="msg" id="link-msg"></p></div>' +
      '<div style="height:16px"></div>' +
      '<div class="card"><h3 style="margin:0 0 10px;font-size:15px">常用网址</h3>' +
      (links.length ? '<div class="link-grid">' + links.map(l =>
        '<div class="link-card">' +
        '<div class="link-title"><a href="' + esc(safeUrl(l.url)) + '" target="_blank" rel="noopener noreferrer">' + esc(l.title) + '</a></div>' +
        '<div class="link-url">' + esc(String(safeUrl(l.url)).slice(0, 100)) + '</div>' +
        ((l.tags && l.tags.length) ? '<div class="link-tags">' + l.tags.map(t => '<span class="tag">#' + esc(t) + '</span>').join(' ') + '</div>' : '') +
        '<div class="link-actions"><button type="button" class="btn btn-quiet" data-edit="' + esc(l.id) + '">编辑</button>' +
        '<button type="button" class="btn btn-quiet btn-danger" data-del="' + esc(l.id) + '">删除</button></div>' +
        '</div>'
      ).join('') + '</div>' : '<p class="muted">暂无网址。</p>') +
      '</div>';

    const titleInput = page.querySelector('#link-title');
    const urlInput = page.querySelector('#link-url');
    const tagsInput = page.querySelector('#link-tags');
    if (editing) {
      titleInput.value = editing.title || '';
      urlInput.value = editing.url || '';
      tagsInput.value = (editing.tags || []).join(', ');
    }

    const save = () => {
      const title = titleInput.value.trim();
      const url = safeUrl(urlInput.value);
      if (!title) { page.querySelector('#link-msg').textContent = '名称不能为空'; return; }
      if (!url) { page.querySelector('#link-msg').textContent = '网址不能为空'; return; }
      const tags = tagsInput.value.split(/[,，]/).map(s => s.trim()).filter(Boolean);
      store.update(st => {
        if (editingId) {
          const l = st.links.find(x => x.id === editingId && !x.deletedAt);
          if (l) Object.assign(l, { title, url, tags });
        } else {
          st.links.push({
            id: WB.uid(), title, url, tags,
            createdAt: new Date().toISOString(), deletedAt: null
          });
        }
      });
      editingId = null;
      renderLinks(page, store);
    };
    page.querySelector('#link-save').onclick = save;
    titleInput.onkeydown = e => {
      if (e.key === 'Enter') { e.preventDefault(); save(); }
    };
    page.querySelector('#link-cancel').onclick = () => {
      editingId = null;
      renderLinks(page, store);
    };
    page.querySelectorAll('[data-edit]').forEach(btn => btn.onclick = () => {
      editingId = btn.dataset.edit;
      renderLinks(page, store);
    });
    page.querySelectorAll('[data-del]').forEach(btn => btn.onclick = async () => {
      if (!await WB.confirm('删除该网址？')) return;
      const id = btn.dataset.del;
      store.update(st => {
        const l = st.links.find(x => x.id === id);
        if (l) l.deletedAt = new Date().toISOString();
      });
      if (editingId === id) editingId = null;
      renderLinks(page, store);
      WB.toastUndo('网址已删除', () => {
        store.update(st => {
          const l = st.links.find(x => x.id === id);
          if (l) l.deletedAt = null;
        });
        renderLinks(page, store);
      });
    });
  }

  global.WB = global.WB || {};
  global.WB.Links = { renderLinks };
})(window);
