(function (global) {
  'use strict';

  const WB = global.WB;
  const $ = id => document.getElementById(id);
  const CFG = global.WB_CLOUD_CONFIG;
  const SYSTEM = [
    '你是个人工作台的中文助手。只输出一个 JSON 对象，不要输出 Markdown 或解释文字。',
    '格式：{"reply":"给用户的简短回复","actions":[{"type":"...","..."}]}',
    '可用 action：',
    'add_task：{title, description?, startAt?, endAt?, priority?(high|mid|low)}',
    'add_note：{content, tags?}',
    'add_expense：{amount, category?(餐饮|学习|交通|生活|其他), date?, note?}',
    'query：{} 只回答统计，不修改数据。',
    '无法执行时 actions 为空并在 reply 中说明原因。不要编造未给出的金额或日期。'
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
      active(s.notes).length + ' 条，记账 ' + active(s.expenses).length + ' 条。';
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

  function executeAction(a) {
    if (!a || typeof a !== 'object') return '跳过无效动作';
    const st = WB.store.getState();
    const now = new Date().toISOString();
    if (a.type === 'add_task') {
      if (!a.title) return '任务缺少标题';
      WB.store.update(s => {
        s.tasks.push({
          id: WB.uid(), title: String(a.title), description: String(a.description || ''),
          startAt: a.startAt || null, endAt: a.endAt || null,
          priority: ['high', 'mid', 'low'].includes(a.priority) ? a.priority : 'mid',
          done: false, projectId: null, createdAt: now, deletedAt: null
        });
      });
      return '已添加任务：' + a.title;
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
        date: /^\d{4}-\d{2}-\d{2}$/.test(a.date) ? a.date : today(),
        note: String(a.note || ''), createdAt: now, deletedAt: null
      };
      WB.store.update(s => { s.expenses.push(exp); });
      if (WB.storage && WB.storage.appendMarkdown) WB.storage.appendMarkdown('expenses', exp);
      return '已记账 ¥' + amount.toFixed(2);
    }
    if (a.type === 'query') return null;
    void st;
    return '不支持的动作：' + String(a.type);
  }

  function parseReply(text) {
    let raw = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
    const i = raw.indexOf('{');
    const j = raw.lastIndexOf('}');
    if (i < 0 || j <= i) throw new Error('模型未返回 JSON');
    const obj = JSON.parse(raw.slice(i, j + 1));
    if (!obj || typeof obj !== 'object') throw new Error('返回格式无效');
    return obj;
  }

  function errorMessage(err) {
    const code = err && err.error && err.error.code;
    if (code === 'login_required') return '需要登录才能调用模型。';
    if (code === 'capability_disabled') return 'AI 能力未开启。';
    if (code === 'quota_rate_limited') return '调用过于频繁，请稍后再试。';
    if (code && code.indexOf('quota_') === 0) return '积分或额度不足。';
    if (code && (code.indexOf('gateway_') === 0 || code.indexOf('model_') === 0)) return '模型服务暂时不可用，请重试。';
    return (err && err.message) || String(err);
  }

  async function sendDirect(text) {
    if (!await ensureCloud()) return;
    if (Date.now() - lastCall < 1000) { WB.toast('请稍等一秒再发送'); return; }
    lastCall = Date.now();
    if (!conversationId) conversationId = WB.uid();
    history.push({ role: 'user', content: text });
    if (history.length > 12) history = history.slice(-12);
    controller = new AbortController();
    $('ai-stop').hidden = false;
    let answer = '';
    const row = appendLog('assistant', '思考中…');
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
      row.textContent = '助手：' + String(obj.reply || '') + (results.length ? '\n已完成：' + results.join('；') : '');
      history.push({ role: 'assistant', content: answer });
    } catch (e) {
      row.textContent = '错误：' + errorMessage(e);
    } finally {
      controller = null;
      $('ai-stop').hidden = true;
    }
  }

  async function sendAgent(text) {
    try {
      const res = await fetch('/api/agent/inbox', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: text })
      });
      const out = await res.json();
      if (!out.ok) throw new Error(out.error || '提交失败');
      appendLog('assistant', '已提交给 WorkBuddy，任务号 ' + out.id + '。自动化每小时处理一次，可稍后点「查询状态」。');
      pollStatus(out.id);
    } catch (e) {
      appendLog('error', '提交失败：' + errorMessage(e));
    }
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

  function open() {
    $('ai-modal').hidden = false;
    $('ai-input').focus();
  }

  function close() {
    $('ai-modal').hidden = true;
    clearTimeout(pollTimer);
    if (controller) controller.abort();
  }

  $('btn-ai').onclick = open;
  $('ai-close').onclick = close;
  $('ai-stop').onclick = () => { if (controller) controller.abort(); };
  $('ai-mode').onclick = () => {
    agentMode = !agentMode;
    $('ai-mode').textContent = agentMode ? '切换到快捷指令' : '切换到复杂任务';
    $('ai-hint').textContent = agentMode
      ? '复杂任务交给 WorkBuddy 自动化异步执行，结果会回写到对话。'
      : '直接说指令即可增删改任务、速记、记账，或查询统计。';
  };
  $('ai-send').onclick = async () => {
    const text = $('ai-input').value.trim();
    if (!text) return;
    if (busy) return;
    busy = true;
    $('ai-send').disabled = true;
    appendLog('user', text);
    $('ai-input').value = '';
    try { if (agentMode) await sendAgent(text); else await sendDirect(text); }
    finally { busy = false; $('ai-send').disabled = false; }
  };
  $('ai-input').onkeydown = e => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); $('ai-send').click(); }
  };

  WB.Assistant = { open, close };
})(window);
