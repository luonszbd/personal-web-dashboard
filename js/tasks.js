(function (global) {
  'use strict';

  const WB = global.WB;
  const ROW_H = 36;
  const DAYS = ['一', '二', '三', '四', '五', '六', '日'];
  const PRIORITY = { high: '高', mid: '中', low: '低' };

  let weekOffset = 0;
  let listFilter = 'today';
  let expandedDays = new Set();
  let mobileDay = null;
  let suppressClickUntil = 0;
  let dragState = null;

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

  function parseLocal(s) {
    if (!s) return null;
    const d = new Date(s);
    return isNaN(d.getTime()) ? null : d;
  }

  function weekStart(d) {
    const x = new Date(d);
    x.setHours(0, 0, 0, 0);
    const day = (x.getDay() + 6) % 7;
    x.setDate(x.getDate() - day);
    return x;
  }

  function activeTasks(state) {
    return (state.tasks || []).filter(t => !t.deletedAt);
  }

  function byDay(tasks, date) {
    return tasks.filter(t => {
      const d = parseLocal(t.startAt);
      return d && dateStr(d) === date;
    }).sort((a, b) => (a.startAt || '').localeCompare(b.startAt || ''));
  }

  function fmtTime(s) {
    const d = parseLocal(s);
    return d ? String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0') : '';
  }

  function localISO(d) {
    return dateStr(d) + 'T' + String(d.getHours()).padStart(2, '0') + ':' +
      String(d.getMinutes()).padStart(2, '0');
  }

  function taskBlock(t, state) {
    const start = parseLocal(t.startAt);
    const end = parseLocal(t.endAt) || new Date(start.getTime() + 3600000);
    if (!start) return null;
    const dd = dateStr(start);
    const dayIdx = (start.getDay() + 6) % 7;
    const startH = start.getHours() + start.getMinutes() / 60;
    let endH = end.getHours() + end.getMinutes() / 60;
    const crosses = dateStr(end) !== dd;
    if (crosses) endH = 24;
    // 零时长任务保持原位，仅给最小可见高度，不再撑成全天块
    const dur = endH > startH ? endH - startH : 0.25;
    return {
      task: t,
      dayIdx,
      top: startH * ROW_H,
      height: Math.max(18, dur * ROW_H - 2),
      crosses,
      done: t.status === 'done',
      priority: t.priority || 'mid'
    };
  }

  function layoutBlocks(blocks) {
    const groups = new Map();
    const extras = [];
    blocks.forEach(b => {
      const k = b.dayIdx;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(b);
    });
    groups.forEach(list => {
      list.sort((a, b) => a.top - b.top);
      let i = 0;
      while (i < list.length) {
        const cluster = [list[i]];
        let bottom = list[i].top + list[i].height;
        let j = i + 1;
        while (j < list.length && list[j].top < bottom) {
          cluster.push(list[j]);
          bottom = Math.max(bottom, list[j].top + list[j].height);
          j++;
        }
        const visible = (cluster.length > 3 && !cluster[0].expanded) ? cluster.slice(0, 3) : cluster;
        if (visible.length > 1) {
          const w = 100 / visible.length;
          visible.forEach((b, k) => {
            b.leftPct = k * w;
            b.widthPct = w;
          });
        } else {
          visible[0].leftPct = 0;
          visible[0].widthPct = 100;
        }
        if (visible.length < cluster.length) {
          cluster.slice(visible.length).forEach(b => { b.hidden = true; });
          extras.push({
            dayIdx: cluster[0].dayIdx,
            top: Math.min(bottom, 24 * ROW_H - ROW_H),
            height: ROW_H - 2,
            leftPct: 0,
            widthPct: 100,
            moreCount: cluster.length - visible.length
          });
        }
        i = j;
      }
    });
    return blocks.concat(extras);
  }

  function moveTaskTo(store, id, date, hour) {
    const task = store.getState().tasks.find(x => x.id === id && !x.deletedAt);
    if (!task) return;
    const oldStart = parseLocal(task.startAt);
    const oldEnd = parseLocal(task.endAt);
    const duration = (oldStart && oldEnd && oldEnd.getTime() > oldStart.getTime())
      ? oldEnd.getTime() - oldStart.getTime()
      : 3600000;
    const start = new Date(date + 'T' + String(hour).padStart(2, '0') + ':00:00');
    if (isNaN(start.getTime())) return;
    const end = new Date(start.getTime() + duration);
    store.update(st => {
      const t = st.tasks.find(x => x.id === id && !x.deletedAt);
      if (t) {
        t.startAt = localISO(start);
        t.endAt = localISO(end);
      }
    });
  }

  function renderCalendar(page, store) {
    const state = store.getState();
    const base = weekStart(new Date());
    base.setDate(base.getDate() + weekOffset * 7);
    const dates = [];
    for (let i = 0; i < 7; i++) {
      const d = new Date(base);
      d.setDate(base.getDate() + i);
      dates.push(d);
    }
    const today = todayStr();
    if (!mobileDay || !dates.some(d => dateStr(d) === mobileDay)) {
      mobileDay = dates.some(d => dateStr(d) === today) ? today : dateStr(dates[0]);
    }
    const weekFrom = dateStr(dates[0]);
    const weekTo = dateStr(dates[6]);
    // 只渲染当前显示周的任务。不同周的同一星期不能叠进同一列，
    // 否则会出现同一时段重复方块和半宽窄条。
    const tasks = activeTasks(state).filter(t => {
      const d = parseLocal(t.startAt);
      return d && weekFrom <= dateStr(d) && dateStr(d) <= weekTo;
    });
    const seen = new Set();
    const blocks = layoutBlocks(tasks.map(t => taskBlock(t, state)).filter(b => {
      if (!b) return false;
      const key = [b.dayIdx, b.task.startAt, b.task.endAt, b.task.title].join('|');
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }).map(b => {
      b.expanded = expandedDays.has(dateStr(dates[b.dayIdx]));
      return b;
    }));

    let head = '<div class="cal-head"><div></div>';
    dates.forEach(d => {
      const ds = dateStr(d);
      head += '<div class="' + (ds === today ? 'cal-today' : '') + '">' + DAYS[(d.getDay() + 6) % 7] + '<br><span class="cal-date">' + d.getDate() + '</span></div>';
    });
    head += '</div>';

    let cols = '';
    dates.forEach((d, idx) => {
      const list = blocks.filter(b => b.dayIdx === idx);
      const ds = dateStr(d);
      cols += '<div class="cal-col' + (ds === mobileDay ? ' mobile-active' : '') + '" style="grid-column:' + (idx + 2) + '" data-day="' + ds + '">';
      list.forEach(b => {
        if (b.hidden) return;
        if (b.moreCount) {
          cols += '<button type="button" class="cal-more" data-more="' + ds + '" ' +
            'style="top:' + b.top + 'px;height:' + b.height + 'px;left:' + b.leftPct + '%;width:' + b.widthPct + '%">还有 ' + b.moreCount + ' 项</button>';
          return;
        }
        const t = b.task;
        const cls = ['cal-task', 'p-' + b.priority, b.done ? 'done' : ''].filter(Boolean).join(' ');
        cols += '<button type="button" class="' + cls + '" data-id="' + esc(t.id) + '" ' +
          'style="top:' + b.top + 'px;height:' + b.height + 'px;left:' + b.leftPct + '%;width:' + b.widthPct + '%">' +
          '<span class="cal-task-time">' + fmtTime(t.startAt) + (t.endAt ? '–' + fmtTime(t.endAt) : '') + '</span> <span class="cal-task-title">' + esc(t.title) + '</span>' +
          (t.description ? '<span class="cal-task-desc">' + esc(t.description) + '</span>' : '') +
          (b.crosses ? '<span class="cal-cross">跨日</span>' : '') + '</button>';
      });
      cols += '</div>';
    });

    let times = '';
    for (let h = 0; h < 24; h++) {
      times += '<div class="cal-time">' + String(h).padStart(2, '0') + ':00</div>';
    }

    page.innerHTML =
      '<div class="page-head"><h2 class="page-title">日历课表</h2>' +
      '<div class="week-nav"><button type="button" class="btn btn-quiet" id="week-prev">上一周</button>' +
      '<span class="week-label">' + dateStr(dates[0]) + ' ~ ' + dateStr(dates[6]) + '</span>' +
      '<button type="button" class="btn btn-quiet" id="week-next">下一周</button>' +
      '<button type="button" class="btn btn-quiet" id="week-today">本周</button></div></div>' +
      '<div class="cal-mobile-nav"><label for="cal-mobile-day">查看日期</label><select id="cal-mobile-day">' +
      dates.map(d => '<option value="' + dateStr(d) + '"' + (dateStr(d) === mobileDay ? ' selected' : '') + '>' +
        dateStr(d) + ' 周' + DAYS[(d.getDay() + 6) % 7] + '</option>').join('') + '</select></div>' +
      '<div class="cal-wrap"><div class="cal-scroll">' + head +
      '<div class="cal-body">' + times + cols + '</div></div></div>' +
      '<p class="muted" style="margin-top:10px">点击空白时段新建任务；拖拽任务块调整时间；点击任务块编辑。</p>';

    page.querySelector('#week-prev').onclick = () => { weekOffset--; renderCalendar(page, store); };
    page.querySelector('#week-next').onclick = () => { weekOffset++; renderCalendar(page, store); };
    page.querySelector('#week-today').onclick = () => { weekOffset = 0; renderCalendar(page, store); };
    page.querySelector('#cal-mobile-day').onchange = e => { mobileDay = e.target.value; renderCalendar(page, store); };
    page.querySelectorAll('.cal-more').forEach(btn => {
      btn.onclick = e => {
        e.stopPropagation();
        const d = btn.dataset.more;
        if (expandedDays.has(d)) expandedDays.delete(d); else expandedDays.add(d);
        renderCalendar(page, store);
      };
    });

    page.querySelectorAll('.cal-col').forEach(col => {
      col.onclick = e => {
        if (Date.now() < suppressClickUntil) return;
        if (e.target.closest('.cal-task, .cal-more')) return;
        const rect = col.getBoundingClientRect();
        const y = e.clientY - rect.top;
        const hour = Math.max(0, Math.min(23, Math.floor(y / ROW_H)));
        const date = col.dataset.day;
        openForm(store, null, { date, hour }, () => renderCalendar(page, store));
      };
    });
    page.querySelectorAll('.cal-task').forEach(btn => {
      btn.onclick = e => {
        if (Date.now() < suppressClickUntil) return;
        e.stopPropagation();
        const t = state.tasks.find(x => x.id === btn.dataset.id);
        if (t) openForm(store, t, null, () => renderCalendar(page, store));
      };
      btn.onmousedown = e => {
        if (e.button !== 0) return;
        const id = btn.dataset.id;
        dragState = { id, x: e.clientX, y: e.clientY, moved: false };
        const onMove = ev => {
          if (!dragState || dragState.id !== id) return;
          if (Math.hypot(ev.clientX - dragState.x, ev.clientY - dragState.y) > 5) {
            dragState.moved = true;
            btn.classList.add('dragging');
            suppressClickUntil = Date.now() + 300;
          }
        };
        const onUp = ev => {
          document.removeEventListener('mousemove', onMove);
          document.removeEventListener('mouseup', onUp);
          if (!dragState || dragState.id !== id) return;
          const moved = dragState.moved;
          dragState = null;
          btn.classList.remove('dragging');
          if (!moved) return;
          const target = document.elementFromPoint(ev.clientX, ev.clientY);
          const col = target && target.closest ? target.closest('.cal-col') : null;
          if (!col) return;
          const rect = col.getBoundingClientRect();
          const y = ev.clientY - rect.top;
          const hour = Math.max(0, Math.min(23, Math.floor(y / ROW_H)));
          moveTaskTo(store, id, col.dataset.day, hour);
          renderCalendar(page, store);
        };
        document.addEventListener('mousemove', onMove);
        document.addEventListener('mouseup', onUp);
      };
    });
    const scroll = page.querySelector('.cal-scroll');
    const now = new Date();
    if (dateStr(dates[0]) <= today && today <= dateStr(dates[6])) {
      scroll.scrollTop = Math.max(0, now.getHours() * ROW_H - 120);
    } else {
      scroll.scrollTop = 8 * ROW_H;
    }
  }

  function renderTasks(page, store) {
    const state = store.getState();
    const today = todayStr();
    const projectMap = new Map((state.projects || []).filter(p => !p.deletedAt).map(p => [p.id, p.name]));
    let tasks = activeTasks(state);
    if (listFilter === 'today') tasks = tasks.filter(t => {
      const d = dateStr(parseLocal(t.startAt) || new Date(0));
      return d <= today && t.status !== 'done';
    });
    else if (listFilter === 'future') tasks = tasks.filter(t => (t.startAt || '').slice(0, 10) > today && t.status !== 'done');
    else if (listFilter === 'done') tasks = tasks.filter(t => t.status === 'done');
    tasks.sort((a, b) => (a.startAt || '').localeCompare(b.startAt || ''));

    const tabs = [['today', '今日'], ['future', '未来'], ['done', '已完成']]
      .map(([k, n]) => '<button type="button" class="btn ' + (listFilter === k ? 'btn-primary' : 'btn-quiet') + '" data-filter="' + k + '">' + n + '</button>').join('');

    let rows = tasks.length ? tasks.map(t => {
      const p = t.priority || 'mid';
      return '<div class="task-row" data-id="' + esc(t.id) + '">' +
        '<button type="button" class="task-check" data-check="' + esc(t.id) + '">' + (t.status === 'done' ? '撤销' : '完成') + '</button>' +
        '<div class="task-main"><div class="task-title' + (t.status === 'done' ? ' done' : '') + '">' + esc(t.title) + '</div>' +
        '<div class="task-meta">' + esc((t.startAt || '').slice(0, 10)) + ' ' + fmtTime(t.startAt) + (t.endAt ? '–' + fmtTime(t.endAt) : '') + ' · <span class="tag p-' + p + '">' + PRIORITY[p] + '</span>' +
        (t.projectId && projectMap.has(t.projectId) ? ' · <span class="tag">' + esc(projectMap.get(t.projectId)) + '</span>' : '') +
        (t.description ? ' · ' + esc(String(t.description).slice(0, 50)) : '') + '</div></div>' +
        '<button type="button" class="btn btn-quiet" data-edit="' + esc(t.id) + '">编辑</button>' +
        '<button type="button" class="btn btn-quiet btn-danger" data-del="' + esc(t.id) + '">删除</button></div>';
    }).join('') : '<p class="muted">暂无任务</p>';

    page.innerHTML =
      '<div class="page-head"><h2 class="page-title">今日任务</h2><div class="filter-tabs">' + tabs + '</div></div>' +
      '<div class="card">' + rows + '</div>';

    page.querySelectorAll('[data-filter]').forEach(b => b.onclick = () => {
      listFilter = b.dataset.filter;
      renderTasks(page, store);
    });
    page.querySelectorAll('[data-check]').forEach(b => b.onclick = () => {
      store.update(st => {
        const t = st.tasks.find(x => x.id === b.dataset.check);
        if (t) {
          t.status = t.status === 'done' ? 'open' : 'done';
          t.updatedAt = new Date().toISOString();
        }
      });
      renderTasks(page, store);
    });
    page.querySelectorAll('[data-edit]').forEach(b => b.onclick = () => {
      const t = state.tasks.find(x => x.id === b.dataset.edit);
      if (t) openForm(store, t, null, () => renderTasks(page, store));
    });
    page.querySelectorAll('[data-del]').forEach(b => b.onclick = async () => {
      if (!await WB.confirm('确认删除该任务？')) return;
      const id = b.dataset.del;
      store.update(st => {
        const t = st.tasks.find(x => x.id === id);
        if (t) t.deletedAt = new Date().toISOString();
      });
      renderTasks(page, store);
      WB.toastUndo('任务已删除', () => {
        store.update(st => {
          const t = st.tasks.find(x => x.id === id);
          if (t) t.deletedAt = null;
        });
        renderTasks(page, store);
      });
    });
  }

  function openForm(store, task, preset, done) {
    const isEdit = !!task;
    const start = task ? parseLocal(task.startAt) : (() => {
      const d = new Date();
      if (preset && preset.date) {
        const [y, m, dd] = preset.date.split('-').map(Number);
        d.setFullYear(y, m - 1, dd);
      }
      d.setHours(preset && preset.hour != null ? preset.hour : 9, 0, 0, 0);
      return d;
    })();
    const end = task ? parseLocal(task.endAt) : new Date(start.getTime() + 3600000);
    const dateVal = dateStr(start);
    const startVal = String(start.getHours()).padStart(2, '0') + ':' + String(start.getMinutes()).padStart(2, '0');
    const endVal = String(end.getHours()).padStart(2, '0') + ':' + String(end.getMinutes()).padStart(2, '0');
    const active = ['high', 'mid', 'low'].includes(task && task.priority) ? task.priority : 'mid';
    const projects = (store.getState().projects || []).filter(p => !p.deletedAt);

    const overlay = document.createElement('div');
    overlay.className = 'overlay';
    overlay.innerHTML =
      '<div class="modal" role="dialog" aria-modal="true" aria-labelledby="tf-title">' +
      '<h2 id="tf-title">' + (isEdit ? '编辑任务' : '新建任务') + '</h2>' +
      '<div class="field"><label>标题</label><input id="tf-title-input" maxlength="100" value="' + esc(task ? task.title : '') + '"></div>' +
      '<div class="field"><label>详情 / 备注</label><textarea id="tf-desc" rows="3" maxlength="2000">' + esc(task ? task.description : '') + '</textarea></div>' +
      '<div class="field"><label>优先级</label><select id="tf-priority">' +
      ['high', 'mid', 'low'].map(p => '<option value="' + p + '"' + (active === p ? ' selected' : '') + '>' + PRIORITY[p] + '</option>').join('') +
      '</select></div>' +
      '<div class="field"><label>所属项目</label><select id="tf-project"><option value="">无</option>' +
      projects.map(p => '<option value="' + esc(p.id) + '"' + (task && task.projectId === p.id ? ' selected' : '') + '>' + esc(p.name) + '</option>').join('') +
      '</select></div>' +
      '<div class="field-grid"><div class="field"><label>日期</label><input id="tf-date" type="date" value="' + dateVal + '"></div>' +
      '<div class="field"><label>开始</label><input id="tf-start" type="time" value="' + startVal + '"></div>' +
      '<div class="field"><label>结束</label><input id="tf-end" type="time" value="' + endVal + '"></div></div>' +
      '<p class="msg" id="tf-msg"></p>' +
      '<div class="modal-actions"><button type="button" class="btn btn-primary" id="tf-save">保存</button>' +
      '<button type="button" class="btn" id="tf-cancel">取消</button></div></div>';
    document.body.appendChild(overlay);
    overlay.querySelector('#tf-title-input').focus();

    overlay.querySelector('#tf-cancel').onclick = () => overlay.remove();
    overlay.onclick = e => { if (e.target === overlay) overlay.remove(); };
    overlay.querySelector('#tf-save').onclick = () => {
      const title = overlay.querySelector('#tf-title-input').value.trim();
      const desc = overlay.querySelector('#tf-desc').value.trim();
      const date = overlay.querySelector('#tf-date').value;
      const st = overlay.querySelector('#tf-start').value;
      const en = overlay.querySelector('#tf-end').value;
      const msg = overlay.querySelector('#tf-msg');
      if (!title) { msg.textContent = '标题不能为空'; return; }
      if (!date || !st) { msg.textContent = '日期与开始时间必填'; return; }
      const startAt = date + 'T' + st;
      const endAt = en ? date + 'T' + en : null;
      if (endAt && en < st) { msg.textContent = '结束时间不能早于开始时间'; return; }
      store.update(s => {
        if (isEdit) {
          const t = s.tasks.find(x => x.id === task.id);
          if (t) {
            Object.assign(t, {
              title, description: desc,
              priority: overlay.querySelector('#tf-priority').value,
              projectId: overlay.querySelector('#tf-project').value || null,
              startAt, endAt,
              updatedAt: new Date().toISOString()
            });
          }
        } else {
          s.tasks.push({
            id: WB.uid(),
            title,
            description: desc,
            priority: overlay.querySelector('#tf-priority').value,
            projectId: overlay.querySelector('#tf-project').value || null,
            startAt,
            endAt,
            status: 'open',
            createdAt: new Date().toISOString(),
            deletedAt: null
          });
        }
      });
      overlay.remove();
      if (done) done();
    };
  }

  function quickAdd(route, store, refresh) {
    const preset = {};
    if (route === 'calendar') {
      const base = weekStart(new Date());
      base.setDate(base.getDate() + weekOffset * 7);
      preset.date = dateStr(base);
      preset.hour = 9;
    } else if (route === 'tasks') {
      preset.date = todayStr();
      preset.hour = 9;
    }
    openForm(store, null, preset, refresh);
  }

  global.WB = global.WB || {};
  global.WB.Tasks = {
    renderCalendar,
    renderTasks,
    quickAdd,
    openForm
  };
})(window);
