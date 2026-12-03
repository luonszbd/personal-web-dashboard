(function (global) {
  'use strict';

  const WB = global.WB;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  function activeNotes(state) {
    return (state.notes || []).filter(n => !n.deletedAt).sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
  }

  function renderNotes(page, store, storage) {
    const state = store.getState();
    const notes = activeNotes(state);
    page.innerHTML =
      '<div class="page-head"><h2 class="page-title">快速速记</h2></div>' +
      '<div class="card">' +
      '<textarea id="note-input" rows="3" maxlength="2000" placeholder="随手记点什么… Ctrl+Enter 保存"></textarea>' +
      '<div class="field" style="margin-top:8px"><label>标签（逗号分隔，可选）</label><input id="note-tags" placeholder="如：想法, 论文"></div>' +
      '<div class="note-actions"><button type="button" class="btn btn-primary" id="note-save">保存</button>' +
      '<button type="button" class="btn btn-quiet" id="note-open">打开当日速记</button></div>' +
      '<p class="msg" id="note-msg"></p></div>' +
      '<div style="height:16px"></div>' +
      '<div class="card"><h3 style="margin:0 0 8px;font-size:15px">时间轴</h3>' +
      (notes.length ? notes.map(n =>
        '<div class="note-row" data-id="' + esc(n.id) + '">' +
        '<div class="note-body">' + esc(n.content) +
        (n.tags && n.tags.length ? '<div class="note-tags">' + n.tags.map(t => '<span class="tag">#' + esc(t) + '</span>').join(' ') + '</div>' : '') +
        '</div><div class="note-meta">' + esc((n.createdAt || '').slice(0, 16).replace('T', ' ')) + '</div>' +
        '<button type="button" class="btn btn-quiet btn-danger" data-del="' + esc(n.id) + '">删除</button></div>'
      ).join('') : '<p class="muted">暂无速记</p>') + '</div>';

    const input = page.querySelector('#note-input');
    const tagsInput = page.querySelector('#note-tags');
    const save = () => {
      const content = input.value.trim();
      if (!content) { page.querySelector('#note-msg').textContent = '内容不能为空'; return; }
      const tags = tagsInput.value.split(/[,，]/).map(s => s.trim()).filter(Boolean);
      const note = {
        id: WB.uid(), content, tags,
        createdAt: new Date().toISOString(),
        deletedAt: null, mdPath: null
      };
      store.update(st => { st.notes.push(note); });
      const mirror = storage && storage.appendMarkdown
        ? storage.appendMarkdown('notes', note)
        : Promise.resolve(false);
      renderNotes(page, store, storage);
      mirror.then(ok => {
        if (!ok) page.querySelector('#note-msg').textContent = '已保存，但 Markdown 镜像未写入';
      }).catch(e => {
        page.querySelector('#note-msg').textContent = '镜像写入失败：' + e.message;
      });
    };
    page.querySelector('#note-save').onclick = save;
    input.onkeydown = e => {
      if (e.ctrlKey && e.key === 'Enter') { e.preventDefault(); save(); }
    };
    page.querySelector('#note-open').onclick = () => {
      const name = encodeURIComponent(store.getState().settings.vaultName || 'obsidian-vault');
      const d = new Date();
      const ym = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
      location.href = 'obsidian://open?vault=' + name + '&file=' + encodeURIComponent('工作台/速记/' + ym);
    };
    page.querySelectorAll('[data-del]').forEach(b => b.onclick = async () => {
      if (!await WB.confirm('确认删除该速记？')) return;
      const id = b.dataset.del;
      store.update(st => {
        const n = st.notes.find(x => x.id === id);
        if (n) n.deletedAt = new Date().toISOString();
      });
      renderNotes(page, store, storage);
      WB.toastUndo('速记已删除', () => {
        store.update(st => {
          const n = st.notes.find(x => x.id === id);
          if (n) n.deletedAt = null;
        });
        renderNotes(page, store, storage);
      });
    });
  }

  global.WB = global.WB || {};
  global.WB.Notes = { renderNotes };
})(window);
