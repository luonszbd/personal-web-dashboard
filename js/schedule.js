(function (global) {
  'use strict';

  // 课程节次时间基准。上午 1-4 节按用户确认的 08:30-11:30；
  // 下午 5-8 节暂按 14:00-17:00，若学校实际时间不同只需改这里。
  const BLOCKS = {
    am: { start: '08:30', end: '11:30' },
    pm: { start: '14:00', end: '17:00' }
  };

  function courseBase(title) {
    return String(title || '').split('·', 1)[0].trim();
  }

  function roomsOf(title) {
    const raw = String(title || '');
    const tail = raw.indexOf('·') >= 0 ? raw.slice(raw.indexOf('·') + 1) : '';
    return tail.split('/').map(s => s.trim()).filter(Boolean);
  }

  function periodBlock(description) {
    const re = /节次[：:]\s*([1-8])\s*-\s*([1-8])/g;
    const text = String(description || '');
    let m;
    while ((m = re.exec(text))) {
      const first = Number(m[1]);
      if (first >= 1 && first <= 4) return 'am';
      if (first >= 5 && first <= 8) return 'pm';
    }
    return null;
  }

  function isCourseTask(t) {
    if (!t || t.deletedAt) return false;
    const id = String(t.id || '');
    const desc = String(t.description || '');
    return (id.indexOf('course-') === 0 || id.indexOf('course_merged') === 0) &&
      desc.indexOf('节次') >= 0 && periodBlock(desc);
  }

  function mergeDescriptions(items) {
    const fields = new Map();
    const plain = [];
    const pushPlain = s => { if (s && plain.indexOf(s) < 0) plain.push(s); };

    items.forEach(t => {
      String(t.description || '').split('\n').forEach(line => {
        const s = line.trim();
        // 去掉前几轮合并留下的标题行，只保留原始课程明细。
        if (!s || /^(同一课程共|同一时段共)/.test(s)) return;
        if (s.indexOf('｜') < 0) { pushPlain(s); return; }
        s.split('｜').forEach(seg => {
          const raw = seg.trim();
          const week = raw.match(/^星期([一二三四五六日])$/);
          if (week) {
            if (!fields.has('星期')) fields.set('星期', []);
            if (fields.get('星期').indexOf(week[1]) < 0) fields.get('星期').push(week[1]);
            return;
          }
          const i = raw.indexOf('：');
          if (i < 0) { pushPlain(raw); return; }
          const k = raw.slice(0, i).trim();
          const v = raw.slice(i + 1).trim();
          if (!k || !v) return;
          if (!fields.has(k)) fields.set(k, []);
          const vals = fields.get(k);
          if (vals.indexOf(v) < 0) vals.push(v);
        });
      });
    });

    const parts = [];
    fields.forEach((vals, k) => {
      if (k === '节次') vals.sort((a, b) => a.localeCompare(b, 'zh-CN', { numeric: true }));
      parts.push(k + '：' + vals.join('、'));
    });
    return plain.concat(parts).join('\n');
  }

  function normalizeTasks(tasks) {
    const list = Array.isArray(tasks) ? tasks : [];
    const groups = new Map();
    const result = [];
    const order = [];

    list.forEach((t, idx) => {
      if (!isCourseTask(t)) { result.push(t); return; }
      const block = periodBlock(t.description);
      const date = String(t.startAt || '').slice(0, 10);
      if (!date) { result.push(t); return; }
      const base = courseBase(t.title);
      const key = date + '|' + block + '|' + base;
      if (!groups.has(key)) {
        const bucket = [];
        groups.set(key, bucket);
        order.push({ key, idx, bucket });
      }
      groups.get(key).push(t);
    });

    order.forEach(o => {
      const items = o.bucket;
      const first = items[0];
      const block = BLOCKS[periodBlock(first.description)];
      const date = String(first.startAt || '').slice(0, 10);
      const base = courseBase(first.title);
      const rooms = [];
      items.forEach(t => roomsOf(t.title).forEach(r => { if (rooms.indexOf(r) < 0) rooms.push(r); }));
      rooms.sort();
      const open = items.some(t => t.status !== 'done');
      const created = items.map(t => t.createdAt).filter(Boolean).sort()[0] || new Date().toISOString();
      result.push({
        ...first,
        id: 'course-' + date + '-' + (periodBlock(first.description) === 'am' ? 'am' : 'pm'),
        title: base + (rooms.length ? ' · ' + rooms.join(' / ') : ''),
        description: mergeDescriptions(items),
        startAt: date + 'T' + block.start,
        endAt: date + 'T' + block.end,
        status: open ? 'open' : 'done',
        createdAt: created,
        deletedAt: null
      });
    });

    // 稳定排序：按开始时间排，相同时保持插入顺序（合并对象不在原 list 中，indexOf 会失效）
    result.sort((a, b) => String(a.startAt || '').localeCompare(String(b.startAt || '')));
    return result;
  }

  global.WB = global.WB || {};
  global.WB.Schedule = { BLOCKS, normalizeTasks };
})(window);
