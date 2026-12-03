(function (global) {
  'use strict';

  const WB = global.WB;
  const STAGES = ['构思', '进行中', '收尾', '已完成'];
  const STATUS = [['active', '进行中'], ['paused', '暂停'], ['done', '已完成']];

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  function activeProjects(state) {
    return (state.projects || []).filter(p => !p.deletedAt);
  }

  function options(items, current) {
    return items.map(([v, label]) => '<option value="' + v + '"' + (v === current ? ' selected' : '') + '>' + label + '</option>').join('');
  }

  function renderProjects(page, store) {
    const state = store.getState();
    const projects = activeProjects(state);
    const tasks = (state.tasks || []).filter(t => !t.deletedAt);

    page.innerHTML =
      '<div class="page-head"><h2 class="page-title">项目追踪</h2><span class="tag">' + projects.length + ' 个项目</span></div>' +
      '<div class="card">' +
      '<div class="field-grid">' +
      '<div class="field"><label>项目名称</label><input id="project-name" maxlength="60" placeholder="如：毕业论文"></div>' +
      '<div class="field"><label>阶段</label><select id="project-stage">' + options(STAGES.map(s => [s, s]), '构思') + '</select></div>' +
      '<div class="field"><label>状态</label><select id="project-status">' + options(STATUS, 'active') + '</select></div>' +
      '</div>' +
      '<div class="field"><label>下一步</label><input id="project-next" maxlength="200" placeholder="可选"></div>' +
      '<div class="note-actions"><button type="button" class="btn btn-primary" id="project-add">新增项目</button></div>' +
      '<p class="msg" id="project-msg"></p></div>' +
      '<div style="height:16px"></div>' +
      '<div class="card"><h3 style="margin:0 0 10px;font-size:15px">项目列表</h3>' +
      (projects.length ? projects.map(p => {
        const count = tasks.filter(t => t.projectId === p.id).length;
        const statusLabel = (STATUS.find(x => x[0] === p.status) || STATUS[0])[1];
        return '<div class="project-card" data-id="' + esc(p.id) + '">' +
          '<div class="project-top"><strong>' + esc(p.name) + '</strong>' +
          '<span class="tag">关联任务 ' + count + '</span>' +
          '<span class="tag">' + esc(statusLabel) + '</span>' +
          '<button type="button" class="btn btn-quiet btn-danger" data-del="' + esc(p.id) + '">删除</button></div>' +
          '<div class="field-grid">' +
          '<div class="field"><label>阶段</label><select data-stage="' + esc(p.id) + '">' + options(STAGES.map(s => [s, s]), p.stage) + '</select></div>' +
          '<div class="field"><label>状态</label><select data-status="' + esc(p.id) + '">' + options(STATUS, p.status) + '</select></div>' +
          '</div>' +
          '<div class="field"><label>下一步</label><input data-next="' + esc(p.id) + '" maxlength="200" value="' + esc(p.nextStep) + '"></div>' +
          '</div>';
      }).join('') : '<p class="muted">暂无项目。</p>') +
      '</div>';

    const nameInput = page.querySelector('#project-name');
    page.querySelector('#project-add').onclick = () => {
      const name = nameInput.value.trim();
      if (!name) { page.querySelector('#project-msg').textContent = '项目名称不能为空'; return; }
      store.update(st => {
        st.projects.push({
          id: WB.uid(), name,
          stage: page.querySelector('#project-stage').value,
          status: page.querySelector('#project-status').value,
          nextStep: page.querySelector('#project-next').value.trim(),
          createdAt: new Date().toISOString(), deletedAt: null
        });
      });
      renderProjects(page, store);
    };
    nameInput.onkeydown = e => {
      if (e.key === 'Enter') { e.preventDefault(); page.querySelector('#project-add').click(); }
    };
    page.querySelectorAll('[data-stage]').forEach(sel => sel.onchange = () => {
      store.update(st => {
        const p = st.projects.find(x => x.id === sel.dataset.stage);
        if (!p) return;
        p.stage = sel.value;
        if (p.stage === '已完成') p.status = 'done';
        else if (p.status === 'done') p.status = 'active';
      });
      renderProjects(page, store);
    });
    page.querySelectorAll('[data-status]').forEach(sel => sel.onchange = () => {
      store.update(st => {
        const p = st.projects.find(x => x.id === sel.dataset.status);
        if (!p) return;
        p.status = sel.value;
        if (p.status === 'done') p.stage = '已完成';
      });
      renderProjects(page, store);
    });
    page.querySelectorAll('[data-next]').forEach(input => input.onchange = () => {
      store.update(st => {
        const p = st.projects.find(x => x.id === input.dataset.next);
        if (p) p.nextStep = input.value.trim();
      });
    });
    page.querySelectorAll('[data-del]').forEach(btn => btn.onclick = async () => {
      if (!await WB.confirm('删除该项目？关联任务不会被删除。')) return;
      const id = btn.dataset.del;
      store.update(st => {
        const p = st.projects.find(x => x.id === id);
        if (p) p.deletedAt = new Date().toISOString();
      });
      renderProjects(page, store);
      WB.toastUndo('项目已删除', () => {
        store.update(st => {
          const p = st.projects.find(x => x.id === id);
          if (p) p.deletedAt = null;
        });
        renderProjects(page, store);
      });
    });
  }

  global.WB = global.WB || {};
  global.WB.Projects = { renderProjects };
})(window);
