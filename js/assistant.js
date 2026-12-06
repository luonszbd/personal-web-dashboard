(function (global) {
  'use strict';

  const WB = global.WB;
  const $ = id => document.getElementById(id);
  const CFG = global.WB_CLOUD_CONFIG;
  const SYSTEM = [
    '你是个人工作台的中文助手。只输出一个 JSON 对象，不要输出 Markdown 或解释文字。',
    '格式：{"reply":"给用户的简短回复","actions":[{"type":"...","..."}]}',
    '可用 action：',
    'add_task：{title, description?, startAt?, endAt?, priority?(high|mid|low)}。日期格式 YYYY-MM-DDTHH:mm；未给日期用今天；同一课程同一天同半天合并为一条，上午 08:30-11:30，下午 14:00-17:00。',
    'add_note：{content, tags?}',
    'add_expense：{amount, category?(餐饮|学习|交通|生活|其他), date?, note?}',
    'add_habit：{name}',
    'add_project：{name, stage?(构思|进行中|收尾|已完成), nextStep?, status?(active|paused|done)}',
    'add_resource：{title, url, tags?, status?(unread|reading|read)}',
    'add_link：{title, url, tags?}',
    'update_task：{id?, title?, titleKeyword?, startAt?, patch:{title?, description?, startAt?, endAt?, startTime?, endTime?, priority?, status?}}。按 id / 精确标题 / 关键词匹配单条；startTime/endTime 只改时间、保留原日期。',
    'update_tasks：{filter:{id?, title?, titleKeyword?, keyword?, weekday?(日|一|二|三|四|五|六|0-6), dateFrom?, dateTo?, startAt?}, patch:{...}}。批量修改，字段同 update_task。',
    'delete_task：{id?, title?, titleKeyword?, startAt?, weekday?} 软删除匹配任务；delete_tasks 同字段批量删除。',
    'query：{} 只回答统计，不修改数据。',
    '导入清单时：逐条识别并拆成多个 action；无法判断模块时优先 add_task；不要编造金额、日期、网址；同一课程或同一时段不要重复输出。',
    '新增任务前先判断重复：标题去掉【线下日程】等标签后相同、且开始时间相同，只保留一条。',
    '遇到「每周X持续N周」「之后N周每周X」等重复安排：展开成 N 条 add_task，按 YYYY-MM-DDTHH:mm 算出每一次日期；未给结束时间默认后延 1 小时。',
    '无法执行时 actions 为空并在 reply 中说明原因。'
  ].join('\n');

  let cloud = null;
  let model = null;
  let conversationId = null;
  let history = [];
  let busy = false;
  let controller = null;
  let lastCall = 0;
  let agentMode = false;
  let pollTimer = null;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  function setBusy(v) {
    busy = v;
    if ($('ai-send')) $('ai-send').disabled = v;
    if ($('ai-import')) $('ai-import').disabled = v;
  }

  function appendLog(role, text) {
    const log = $('ai-log');
    const row = document.createElement('div');
    row.className = 'ai-msg ai-' + role;
    row.textContent = (role === 'user' ? '你：' : role === 'error' ? '错误：' : '助手：') + text;
    log.appendChild(row);
    log.scrollTop = log.scrollHeight;
    return row;
  }

  function today() {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  function stateBrief() {
    const s = WB.store.getState();
    const active = list => (list || []).filter(x => !x.deletedAt);
    return '当前日期 ' + today() + '。任务 ' + active(s.tasks).length + ' 条，速记 ' +
      active(s.notes).length + ' 条，记账 ' + active(s.expenses).length + ' 条，习惯 ' +
      active(s.habits).length + ' 个，项目 ' + active(s.projects).length + ' 个，文献 ' +
      active(s.resources).length + ' 条，网址 ' + active(s.links).length + ' 个。';
  }

  async function ensureCloud() {
    if (!CFG || !global.WorkBuddyCloud || !global.WorkBuddyCloud.createWorkBuddyCloud) {
      appendLog('error', '云服务 SDK 未加载，请检查网络后刷新。');
      return false;
    }
    if (cloud) return true;
    try {
      cloud = global.WorkBuddyCloud.createWorkBuddyCloud({
        endpoint: CFG.endpoint,
        oauthRelayBaseUrl: CFG.oauthRelayBaseUrl,
        publishableKey: CFG.publishableKey
      });
      const models = await cloud.llm.models.list();
      model = (models || []).find(m => m.disabled !== true);
      if (!model) {
        appendLog('error', '当前应用没有可用模型。');
        return false;
      }
      return true;
    } catch (e) {
      appendLog('error', '模型服务初始化失败：' + ((e && e.message) || e));
      return false;
    }
  }

  function pad(n) { return String(n).padStart(2, '0'); }

  function normalizeDate(v) {
    if (!v) return null;
    const s = String(v).trim();
    let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (m) return m[1] + '-' + pad(m[2]) + '-' + pad(m[3]);
    m = s.match(/^(\d{1,2})月(\d{1,2})日?/);
    if (m) return new Date().getFullYear() + '-' + pad(m[1]) + '-' + pad(m[2]);
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    return null;
  }

  function normalizeDateTime(v) {
    if (!v) return null;
    const s = String(v).trim();
    let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{2})/);
    if (m) return m[1] + '-' + pad(m[2]) + '-' + pad(m[3]) + 'T' + pad(m[4]) + ':' + m[5];
    m = s.match(/^(\d{1,2})月(\d{1,2})日?[ T]?(\d{1,2}):(\d{2})/);
    if (m) return new Date().getFullYear() + '-' + pad(m[1]) + '-' + pad(m[2]) + 'T' + pad(m[3]) + ':' + m[4];
    if (/^\d{1,2}:\d{2}$/.test(s)) return today() + 'T' + s;
    const rel = s.match(/^(今天|明天)[ T]?(\d{1,2}):(\d{2})/);
    if (rel) {
      const d = new Date();
      if (rel[1] === '明天') d.setDate(d.getDate() + 1);
      return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
        'T' + pad(rel[2]) + ':' + rel[3];
    }
    return null;
  }

  function cnNumber(s) {
    const map = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
    if (/^\d+$/.test(s)) return Number(s);
    if (s === '十') return 10;
    if (s.indexOf('十') >= 0) {
      const [a, b] = s.split('十');
      return (a ? (map[a] || 1) : 1) * 10 + (b ? (map[b] || 0) : 0);
    }
    return map[s] || 0;
  }

  function fallbackRecurring(text) {
    const src = String(text || '');
    const wm = { 日: 0, 天: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6 };
    const w = src.match(/每(?:周|星期)([一二三四五六日天])/);
    if (!w) return null;
    const countMatch = src.match(/([一二三四五六七八九十\d]+)\s*周/);
    const count = Math.max(1, Math.min(12, countMatch ? cnNumber(countMatch[1]) : 4));
    let hour = 9, minute = 0;
    const t = src.match(/(上午|下午)?([0-9]{1,2}|[一二三四五六七八九十]+)[点:：]([0-9]{1,2})?/);
    if (t) {
      hour = /^[0-9]+$/.test(t[2]) ? Number(t[2]) : cnNumber(t[2]);
      minute = t[3] != null ? Number(t[3]) : 0;
      if (t[1] === '下午' && hour < 12) hour += 12;
      if (t[1] === '上午' && hour === 12) hour = 0;
    }
    let title = src.split(/给我添加|帮我添加|添加/).pop().replace(/[。！!?？\s]+$/, '').trim();
    if (!title || title.length > 40) title = '重复任务';
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    const target = wm[w[1]];
    let delta = (target - d.getDay() + 7) % 7;
    if (delta === 0) delta = 7;
    d.setDate(d.getDate() + delta);
    const existing = (WB.store.getState().tasks || []).filter(x => !x.deletedAt);
    const results = [];
    for (let i = 0; i < count; i++) {
      const day = new Date(d);
      day.setDate(d.getDate() + i * 7);
      const startAt = day.getFullYear() + '-' + pad(day.getMonth() + 1) + '-' + pad(day.getDate()) +
        'T' + pad(hour) + ':' + pad(minute);
      const end = new Date(day);
      end.setHours(hour, minute + 60, 0, 0);
      const endAt = end.getFullYear() + '-' + pad(end.getMonth() + 1) + '-' + pad(end.getDate()) +
        'T' + pad(end.getHours()) + ':' + pad(end.getMinutes());
      if (existing.some(x => x.title === title && x.startAt === startAt)) continue;
      const r = executeAction({ type: 'add_task', title, startAt, endAt });
      if (r) results.push(r);
    }
    return results;
  }

  function safeUrl(raw) {
    let u = String(raw || '').trim();
    if (!u) return '';
    if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
    return u;
  }

  function taskDate(t) {
    return normalizeDateTime(t.startAt) || String(t.startAt || '').slice(0, 16);
  }

  function weekdayValue(v) {
    if (v == null) return null;
    if (typeof v === 'number') return v;
    const s = String(v).trim();
    const map = { 日: 0, 天: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6 };
    if (map[s] != null) return map[s];
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }

  function taskWeekday(t) {
    const s = taskDate(t);
    const m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (!m) return null;
    return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getDay();
  }

  function taskMatches(t, q) {
    q = q || {};
    if (q.id && t.id !== q.id) return false;
    if (q.title && t.title !== q.title) return false;
    if (q.titleKeyword && String(t.title || '').indexOf(String(q.titleKeyword)) < 0) return false;
    if (q.keyword && (String(t.title || '') + String(t.description || '')).indexOf(String(q.keyword)) < 0) return false;
    const w = weekdayValue(q.weekday);
    if (w != null && taskWeekday(t) !== w) return false;
    const date = taskDate(t).slice(0, 10);
    if (q.dateFrom && date < String(q.dateFrom)) return false;
    if (q.dateTo && date > String(q.dateTo)) return false;
    if (q.startAt && taskDate(t) !== normalizeDateTime(q.startAt)) return false;
    return true;
  }

  function applyTaskPatch(t, patch) {
    patch = patch || {};
    let changed = false;
    const set = (key, value) => { if (value !== undefined && t[key] !== value) { t[key] = value; changed = true; } };
    if (patch.title !== undefined) set('title', String(patch.title));
    if (patch.description !== undefined) set('description', String(patch.description));
    if (patch.priority !== undefined && ['high', 'mid', 'low'].includes(patch.priority)) set('priority', patch.priority);
    if (patch.status !== undefined && ['open', 'done'].includes(patch.status)) {
      set('status', patch.status);
      set('done', patch.status === 'done');
    }
    if (patch.startAt !== undefined) set('startAt', normalizeDateTime(patch.startAt) || String(patch.startAt));
    if (patch.endAt !== undefined) set('endAt', normalizeDateTime(patch.endAt) || String(patch.endAt));
    const date = taskDate(t).slice(0, 10);
    const time = v => {
      const m = String(v || '').match(/^(\d{1,2}):(\d{2})$/);
      return m ? pad(m[1]) + ':' + m[2] : null;
    };
    const st = time(patch.startTime);
    const en = time(patch.endTime);
    if (st && date) set('startAt', date + 'T' + st);
    if (en && date) set('endAt', date + 'T' + en);
    return changed;
  }

  function normalizeCoreTitle(title) {
    return String(title || '')
      .replace(/【[^】]*】/g, '')
      .replace(/\[[^\]]*\]/g, '')
      .replace(/线下日程|线上日程|线上任务|线下任务/g, '')
      .replace(/[\s·:：,，。.!！?？、_\-]+/g, '')
      .toLowerCase();
  }

  function cleanImportTitle(title) {
    return String(title || '')
      .replace(/【[^】]*】/g, '')
      .replace(/\[[^\]]*\]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function sameTaskTitle(a, b) {
    const x = normalizeCoreTitle(a);
    const y = normalizeCoreTitle(b);
    if (!x || !y) return x === y;
    if (x === y) return true;
    return (x.length >= 6 && y.length >= 6) && (x.indexOf(y) >= 0 || y.indexOf(x) >= 0);
  }

  function findDuplicateTask(candidate) {
    const active = (WB.store.getState().tasks || []).filter(t => !t.deletedAt);
    return active.find(t => {
      if (!sameTaskTitle(t.title, candidate.title)) return false;
      const ts = normalizeDateTime(t.startAt);
      const cs = normalizeDateTime(candidate.startAt);
      if (!ts && !cs) return true;
      if (!ts || !cs) return true; // 一边缺时间，视为同一事项
      return ts === cs;
    }) || null;
  }

  function mergeTaskDescriptions(keep, items) {
    const lines = String(keep.description || '').split('\n').map(s => s.trim()).filter(Boolean);
    items.forEach(t => {
      String(t.description || '').split('\n').forEach(line => {
        const s = line.trim();
        if (s && lines.indexOf(s) < 0) lines.push(s);
      });
    });
    keep.description = lines.join('\n');
  }

  function dedupeTasks() {
    let removed = 0;
    WB.store.update(s => {
      const active = (s.tasks || []).filter(t => !t.deletedAt);
      const groups = new Map();
      active.forEach(t => {
        const k = normalizeCoreTitle(t.title);
        if (!groups.has(k)) groups.set(k, []);
        groups.get(k).push(t);
      });
      groups.forEach(items => {
        if (items.length < 2) return;
        const timed = items.filter(t => normalizeDateTime(t.startAt));
        const untime = items.filter(t => !normalizeDateTime(t.startAt));
        const buckets = new Map();
        timed.forEach(t => {
          const key = normalizeDateTime(t.startAt).slice(0, 16);
          if (!buckets.has(key)) buckets.set(key, []);
          buckets.get(key).push(t);
        });
        if (untime.length) {
          if (buckets.size === 1) buckets.values().next().value.push(...untime);
          else buckets.set('__notime__', untime);
        }
        buckets.forEach(bitems => {
          if (bitems.length < 2) return;
          const tagCount = s => (String(s.title || '').match(/[【\[]/g) || []).length;
          bitems.sort((a, b) => {
            const at = normalizeDateTime(a.startAt) ? 0 : 1;
            const bt = normalizeDateTime(b.startAt) ? 0 : 1;
            return at - bt || tagCount(a) - tagCount(b) ||
              String(b.description || '').length - String(a.description || '').length;
          });
          const keep = bitems[0];
          mergeTaskDescriptions(keep, bitems.slice(1));
          bitems.slice(1).forEach(x => {
            x.deletedAt = new Date().toISOString();
            x.mergeNote = '导入自动去重，与 ' + keep.id + ' 合并';
            removed++;
          });
        });
      });
    });
    return removed;
  }

  function executeAction(a) {
    if (!a || typeof a !== 'object') return '跳过无效动作';
    const now = new Date().toISOString();
    if (a.type === 'add_task') {
      if (!a.title) return '任务缺少标题';
      const title = cleanImportTitle(a.title) || String(a.title).trim();
      const dup = findDuplicateTask({ title, startAt: a.startAt });
      if (dup) {
        const extra = String(a.description || '').split('\n').map(s => s.trim())
          .filter(s => s && String(dup.description || '').indexOf(s) < 0);
        if (extra.length) {
          WB.store.update(s => {
            const t = s.tasks.find(x => x.id === dup.id && !x.deletedAt);
            if (t) {
              t.description = [t.description, ...extra].filter(Boolean).join('\n');
              t.updatedAt = now;
            }
          });
        }
        return '已存在相同任务，跳过：' + dup.title;
      }
      WB.store.update(s => {
        s.tasks.push({
          id: WB.uid(), title,
          description: String(a.description || ''),
          startAt: normalizeDateTime(a.startAt), endAt: normalizeDateTime(a.endAt),
          priority: ['high', 'mid', 'low'].includes(a.priority) ? a.priority : 'mid',
          status: 'open', projectId: null, createdAt: now, deletedAt: null
        });
      });
      return '已添加任务：' + title;
    }
    if (a.type === 'add_note') {
      if (!a.content) return '速记缺少内容';
      WB.store.update(s => {
        s.notes.push({
          id: WB.uid(), content: String(a.content),
          tags: Array.isArray(a.tags) ? a.tags.map(String) : [],
          createdAt: now, deletedAt: null
        });
      });
      if (WB.storage && WB.storage.appendMarkdown) {
        WB.storage.appendMarkdown('notes', { content: String(a.content), tags: Array.isArray(a.tags) ? a.tags : [], createdAt: now });
      }
      return '已添加速记';
    }
    if (a.type === 'add_expense') {
      const amount = Number(a.amount);
      if (!Number.isFinite(amount) || amount <= 0) return '金额无效';
      const cats = ['餐饮', '学习', '交通', '生活', '其他'];
      const exp = {
        id: WB.uid(), amount,
        category: cats.includes(a.category) ? a.category : '其他',
        date: normalizeDate(a.date) || today(),
        note: String(a.note || ''), createdAt: now, deletedAt: null
      };
      WB.store.update(s => { s.expenses.push(exp); });
      if (WB.storage && WB.storage.appendMarkdown) WB.storage.appendMarkdown('expenses', exp);
      return '已记账 ¥' + amount.toFixed(2);
    }
    if (a.type === 'add_habit') {
      if (!a.name) return '习惯缺少名称';
      WB.store.update(s => {
        s.habits.push({ id: WB.uid(), name: String(a.name), createdAt: now, deletedAt: null });
      });
      return '已添加习惯：' + a.name;
    }
    if (a.type === 'add_project') {
      if (!a.name) return '项目缺少名称';
      const stages = ['构思', '进行中', '收尾', '已完成'];
      const statuses = ['active', 'paused', 'done'];
      WB.store.update(s => {
        s.projects.push({
          id: WB.uid(), name: String(a.name),
          stage: stages.includes(a.stage) ? a.stage : '构思',
          status: statuses.includes(a.status) ? a.status : 'active',
          nextStep: String(a.nextStep || ''), createdAt: now, deletedAt: null
        });
      });
      return '已添加项目：' + a.name;
    }
    if (a.type === 'add_resource') {
      if (!a.title || !a.url) return '文献缺少标题或链接';
      const statuses = ['unread', 'reading', 'read'];
      WB.store.update(s => {
        s.resources.push({
          id: WB.uid(), title: String(a.title), url: safeUrl(a.url),
          tags: Array.isArray(a.tags) ? a.tags.map(String) : [],
          status: statuses.includes(a.status) ? a.status : 'unread',
          createdAt: now, deletedAt: null
        });
      });
      return '已添加文献：' + a.title;
    }
    if (a.type === 'add_link') {
      if (!a.title || !a.url) return '网址缺少名称或链接';
      WB.store.update(s => {
        s.links.push({
          id: WB.uid(), title: String(a.title), url: safeUrl(a.url),
          tags: Array.isArray(a.tags) ? a.tags.map(String) : [],
          createdAt: now, deletedAt: null
        });
      });
      return '已添加网址：' + a.title;
    }
    if (a.type === 'update_task' || a.type === 'update_tasks') {
      const q = a.type === 'update_task'
        ? { id: a.id, title: a.title, titleKeyword: a.titleKeyword, startAt: a.startAt }
        : (a.filter || {});
      const patch = a.patch || {};
      let count = 0;
      WB.store.update(s => {
        (s.tasks || []).forEach(t => {
          if (t.deletedAt || !taskMatches(t, q)) return;
          if (applyTaskPatch(t, patch)) count++;
          if (a.type === 'update_task' && count) return;
        });
      });
      return count ? '已修改 ' + count + ' 条任务' : '没有找到匹配的任务';
    }
    if (a.type === 'delete_task' || a.type === 'delete_tasks') {
      const q = a.type === 'delete_task'
        ? { id: a.id, title: a.title, titleKeyword: a.titleKeyword, startAt: a.startAt, weekday: a.weekday }
        : (a.filter || {});
      let count = 0;
      WB.store.update(s => {
        (s.tasks || []).forEach(t => {
          if (t.deletedAt || !taskMatches(t, q)) return;
          t.deletedAt = now;
          count++;
          if (a.type === 'delete_task') return;
        });
      });
      return count ? '已删除 ' + count + ' 条任务' : '没有找到匹配的任务';
    }
    if (a.type === 'query') return null;
    return '不支持的动作：' + String(a.type);
  }

  function parseReply(text) {
    let raw = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
    const start = raw.indexOf('{');
    if (start < 0) throw new Error('模型未返回 JSON');
    // 平衡括号扫描，只取第一个完整 JSON 对象，避免跨多个对象截取
    let depth = 0, inStr = false, escaped = false, end = -1;
    for (let k = start; k < raw.length; k++) {
      const c = raw[k];
      if (escaped) { escaped = false; continue; }
      if (c === '\\') { escaped = true; continue; }
      if (c === '"') { inStr = !inStr; continue; }
      if (inStr) continue;
      if (c === '{') depth++;
      else if (c === '}') { depth--; if (depth === 0) { end = k; break; } }
    }
    if (end < 0) throw new Error('JSON 不完整');
    const obj = JSON.parse(raw.slice(start, end + 1));
    if (!obj || typeof obj !== 'object') throw new Error('返回格式无效');
    return obj;
  }

  function errorMessage(err) {
    const code = err && err.error && err.error.code;
    if (code === 'login_required') return '需要登录才能调用模型。';
    if (code === 'capability_disabled') return 'AI 能力未开启。';
    if (code === 'quota_rate_limited') return '调用过于频繁，请稍后再试。';
    if (code && code.indexOf('quota_') === 0) return '积分或额度不足。';
    if (code && (code.indexOf('gateway_') === 0 || code.indexOf('model_') === 0)) {
      return '模型服务暂时不可用（' + code + '），请重试。';
    }
    return (err && err.message) || String(err);
  }

  async function runChat(prompt, row) {
    if (!await ensureCloud()) return;
    if (Date.now() - lastCall < 1000) { WB.toast('请稍等一秒再发送'); return; }
    lastCall = Date.now();
    if (!conversationId) conversationId = WB.uid();
    history.push({ role: 'user', content: prompt.length > 2000 ? prompt.slice(0, 2000) + '…(已截断)' : prompt });
    if (history.length > 12) history = history.slice(-12);
    controller = new AbortController();
    $('ai-stop').hidden = false;
    let answer = '';
    const line = row || appendLog('assistant', '思考中…');
    try {
      for await (const chunk of cloud.llm.chat.completions.create({
        model: model.id,
        messages: [{ role: 'system', content: SYSTEM + '\n' + stateBrief() }, ...history],
        stream: true,
        temperature: 0.3,
        signal: controller.signal
      })) {
        const delta = chunk.choices && chunk.choices[0] && chunk.choices[0].delta;
        if (delta && delta.content) answer += delta.content;
      }
      const obj = parseReply(answer);
      const results = [];
      for (const a of (Array.isArray(obj.actions) ? obj.actions : [])) {
        const r = executeAction(a);
        if (r) results.push(r);
      }
      line.textContent = '助手：' + String(obj.reply || '') + (results.length ? '\n已完成：' + results.join('；') : '');
      history.push({ role: 'assistant', content: answer.length > 4000 ? answer.slice(0, 4000) + '…' : answer });
    } catch (e) {
      const local = fallbackRecurring(prompt);
      if (local && local.length) {
        line.textContent = '助手：模型暂时不可用，已用本地规则添加：' + local.join('；');
      } else {
        line.textContent = '错误：' + errorMessage(e);
      }
    } finally {
      controller = null;
      $('ai-stop').hidden = true;
    }
  }

  async function sendDirect(text) {
    await runChat(text);
  }

  function loadTesseract() {
    if (global.Tesseract && global.Tesseract.recognize) return Promise.resolve(global.Tesseract);
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';
      s.onload = () => global.Tesseract ? resolve(global.Tesseract) : reject(new Error('OCR 库加载失败'));
      s.onerror = () => reject(new Error('OCR 库加载失败，请检查网络'));
      document.head.appendChild(s);
    });
  }

  function loadXlsx() {
    if (global.XLSX && global.XLSX.read) return Promise.resolve(global.XLSX);
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js';
      s.onload = () => global.XLSX && global.XLSX.read ? resolve(global.XLSX) : reject(new Error('Excel 解析库加载失败'));
      s.onerror = () => reject(new Error('Excel 解析库加载失败，请检查网络'));
      document.head.appendChild(s);
    });
  }

  async function excelToText(file, row) {
    row.textContent = '助手：正在加载 Excel 解析组件…';
    const X = await loadXlsx();
    row.textContent = '助手：正在解析 Excel…';
    const buf = await file.arrayBuffer();
    const wb = X.read(buf, { type: 'array', cellDates: true });
    const parts = [];
    (wb.SheetNames || []).forEach(name => {
      const ws = wb.Sheets[name];
      const csv = X.utils.sheet_to_csv(ws, { blankrows: false, dateNF: 'yyyy-mm-dd hh:mm', raw: false });
      parts.push('【工作表】' + name + '\n' + csv.trim());
    });
    return parts.join('\n\n');
  }

  function readText(file) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(String(fr.result || ''));
      fr.onerror = () => reject(new Error('文件读取失败'));
      fr.readAsText(file, 'utf-8');
    });
  }

  async function fileToText(file, row) {
    const name = String(file.name || '').toLowerCase();
    const isImage = /^image\//.test(file.type) || /\.(png|jpe?g|webp|bmp|gif)$/.test(name);
    if (isImage) {
      if (file.size > 15 * 1024 * 1024) throw new Error('图片不能超过 15 MB');
      row.textContent = '助手：正在加载 OCR 组件…';
      const T = await loadTesseract();
      row.textContent = '助手：正在识别图片文字…';
      const result = await T.recognize(file, 'chi_sim+eng', {
        logger: m => {
          if (m.status === 'recognizing text' && row) {
            row.textContent = '助手：识别中 ' + Math.round(m.progress * 100) + '%';
          }
        }
      });
      return String((result && result.data && result.data.text) || '');
    }
    const isExcel = /\.(xlsx|xls|xlsm)$/.test(name) ||
      /spreadsheet|ms-excel|opendocument.spreadsheet/.test(String(file.type || ''));
    if (isExcel) {
      if (file.size > 20 * 1024 * 1024) throw new Error('Excel 文件不能超过 20 MB');
      return excelToText(file, row);
    }
    if (file.size > 5 * 1024 * 1024) throw new Error('文本文件不能超过 5 MB');
    if (!/\.(txt|md|csv|json)$/.test(name) && !/^text\//.test(file.type)) {
      throw new Error('暂时支持图片、txt、md、csv、json、xlsx、xls、xlsm 文件');
    }
    row.textContent = '助手：正在读取文件…';
    return readText(file);
  }

  async function sendImported(text, source, row) {
    const prompt = [
      '请把下面这份清单/表格解析并添加到工作台。',
      '逐条识别任务、速记、记账、习惯、项目、文献、网址，分别用对应 action。',
      'Excel/CSV 按列标题映射字段；同一课程按同一天同半天合并，不要重复。',
      '清单内容：',
      String(text || '').slice(0, 20000)
    ].join('\n');
    await runChat(prompt, row || appendLog('assistant', '正在分解清单…'));
    const removed = dedupeTasks();
    if (removed) appendLog('assistant', '已自动去重并合并 ' + removed + ' 条重复任务。');
  }

  async function handleFiles(files) {
    const list = Array.from(files || []).filter(Boolean);
    if (!list.length || busy) return;
    open();
    setBusy(true);
    try {
      for (const file of list) {
        appendLog('user', '导入文件：' + file.name);
        const row = appendLog('assistant', '准备读取…');
        try {
          const text = await fileToText(file, row);
          if (!text || !text.trim()) throw new Error('没有识别到文字内容');
          appendLog('user', '识别内容：\n' + text.slice(0, 1200) + (text.length > 1200 ? '\n…' : ''));
          await sendImported(text, file.name, row);
        } catch (e) {
          row.textContent = '错误：' + errorMessage(e);
        }
      }
    } finally {
      setBusy(false);
      $('ai-file').value = '';
    }
  }

  function handleFile(file) {
    return handleFiles(file ? [file] : []);
  }

  function importText(text, name) {
    if (busy || !text) return;
    open();
    setBusy(true);
    appendLog('user', '导入清单：' + (name || '粘贴文本'));
    const row = appendLog('assistant', '正在分解清单…');
    sendImported(text, name || '粘贴文本', row).finally(() => setBusy(false));
  }

  function open() {
    $('ai-modal').hidden = false;
    $('ai-input').focus();
  }

  function close() {
    $('ai-modal').hidden = true;
    clearTimeout(pollTimer);
    if (controller) controller.abort();
  }

  async function sendAgent(text) {
    // 复杂任务也走实时直连，不再等每小时的自动化队列。
    await sendDirect(text);
  }

  async function pollStatus(id) {
    clearTimeout(pollTimer);
    try {
      const res = await fetch('/api/agent/outbox?id=' + encodeURIComponent(id), { cache: 'no-store' });
      const out = await res.json();
      if (out.status === 'done') appendLog('assistant', '任务 ' + id + ' 已完成：' + String(out.result || ''));
      else if (out.status === 'failed') appendLog('error', '任务 ' + id + ' 失败：' + String(out.error || ''));
      else pollTimer = setTimeout(() => pollStatus(id), 5000);
    } catch (e) {
      appendLog('error', '状态查询失败：' + errorMessage(e));
    }
  }

  $('btn-ai').onclick = open;
  $('btn-import').onclick = () => $('ai-file').click();
  $('ai-import').onclick = () => $('ai-file').click();
  $('ai-close').onclick = close;
  $('ai-stop').onclick = () => { if (controller) controller.abort(); };
  $('ai-file').onchange = e => handleFiles(e.target.files);
  $('ai-mode').onclick = () => {
    agentMode = !agentMode;
    $('ai-mode').textContent = agentMode ? '切换到快捷指令' : '切换到复杂任务';
    $('ai-hint').textContent = agentMode
      ? '复杂任务实时执行，结果与快捷指令一致，不再等待每小时自动化。'
      : '直接说指令，或导入图片 / 文本清单，自动拆分到各模块。';
  };
  $('ai-send').onclick = async () => {
    const text = $('ai-input').value.trim();
    if (!text || busy) return;
    setBusy(true);
    appendLog('user', text);
    $('ai-input').value = '';
    try { if (agentMode) await sendAgent(text); else await sendDirect(text); }
    finally { setBusy(false); }
  };
  $('ai-input').onkeydown = e => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); $('ai-send').click(); }
  };
  const dropOverlay = $('drop-overlay');
  const hasFiles = e => {
    const types = e.dataTransfer && e.dataTransfer.types;
    return types && Array.from(types).indexOf('Files') >= 0;
  };
  document.addEventListener('dragover', e => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    if (dropOverlay) dropOverlay.hidden = false;
  });
  document.addEventListener('dragleave', e => {
    if (!e.relatedTarget && dropOverlay) dropOverlay.hidden = true;
  });
  document.addEventListener('drop', e => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    if (dropOverlay) dropOverlay.hidden = true;
    handleFiles(e.dataTransfer.files);
  });
  document.addEventListener('paste', e => {
    const items = e.clipboardData && e.clipboardData.items;
    if (!items) return;
    const files = [];
    Array.from(items).forEach(it => {
      if (it.kind === 'file') {
        const f = it.getAsFile();
        if (f) files.push(f);
      }
    });
    if (files.length) {
      e.preventDefault();
      handleFiles(files);
    }
  });

  WB.Assistant = {
    open, close,
    importFile: () => $('ai-file').click(),
    importText, handleFiles, readTextFromFile: fileToText, dedupeTasks,
    // 控制台查看当前模型：WB.Assistant.modelInfo()（需先打开过 AI 助手）
    modelInfo: () => (model ? { id: model.id, name: model.name, vendor: model.vendor } : null)
  };
})(window);
