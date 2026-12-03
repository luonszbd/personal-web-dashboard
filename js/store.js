(function (global) {
  'use strict';

  const SCHEMA_VERSION = 2;

  function uid() {
    if (global.crypto && typeof global.crypto.randomUUID === 'function') {
      return global.crypto.randomUUID();
    }
    return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }

  function defaultState() {
    return {
      version: SCHEMA_VERSION,
      tasks: [],
      notes: [],
      expenses: [],
      habits: [],
      habitLogs: [],
      projects: [],
      resources: [],
      links: [],
      settings: {
        theme: 'light',
        dataDir: 'E:/dashboard/data',
        vaultDir: 'E:/dashboard/obsidian-vault',
        vaultName: 'obsidian-vault',
        visibleModules: ['overview', 'calendar', 'tasks', 'notes', 'expenses', 'habits', 'projects', 'resources', 'links', 'aihot', 'settings'],
        searchScope: ['tasks', 'notes', 'expenses', 'habits', 'projects', 'resources', 'links'],
        a11y: { keyboard: true, highContrast: false }
      }
    };
  }

  class Store {
    constructor() {
      this.state = defaultState();
      this.listeners = new Set();
      this.storage = null;
      this.saveTimer = null;
      this.saving = false;
      this.lastError = null;
      this._lastSavedJSON = null;
    }

    subscribe(fn) {
      this.listeners.add(fn);
      return () => this.listeners.delete(fn);
    }

    notify() {
      this.listeners.forEach(fn => fn(this.state));
    }

    getState() {
      return this.state;
    }

    setState(next) {
      this.state = next;
      this.notify();
      this.scheduleSave();
    }

    update(mutator, opts) {
      mutator(this.state);
      this.notify();
      if (!opts || !opts.noSave) this.scheduleSave();
    }

    scheduleSave() {
      clearTimeout(this.saveTimer);
      this.saveTimer = setTimeout(() => this.flush(), 300);
    }

    async flush() {
      if (!this.storage || this.saving) return;
      const json = JSON.stringify(this.state);
      if (json === this._lastSavedJSON) return;
      this.saving = true;
      try {
        await this.storage.writeData(this.state);
        this._lastSavedJSON = json;
        this.lastError = null;
      } catch (e) {
        this.lastError = (e && e.message) || String(e);
        this.notify();
      } finally {
        this.saving = false;
      }
    }

    migrate(data) {
      const base = defaultState();
      if (!data || typeof data !== 'object') return base;
      if (data.version > SCHEMA_VERSION) return null;
      const norm = list => (Array.isArray(list) ? list : []).map(item => ({
        deletedAt: null,
        createdAt: new Date().toISOString(),
        ...item
      }));
      const settings = { ...base.settings, ...(data.settings || {}) };
      const visible = Array.isArray(settings.visibleModules) ? settings.visibleModules : base.settings.visibleModules;
      // 老数据没有 P1 模块字段，说明生成于这些模块之前：恢复全部默认显隐。
      // 已有 P1 字段的数据则尊重用户此前的模块显隐选择。
      const legacy = ['habits', 'projects', 'resources', 'links']
        .every(key => !Array.isArray(data[key]));
      const visibleModules = legacy
        ? base.settings.visibleModules.slice()
        : base.settings.visibleModules.filter(id => visible.includes(id));
      // v1 数据没有 AI 热榜模块记录：默认显示（用户隐藏后 v2 不再追加）
      if ((data.version || 1) < 2 && base.settings.visibleModules.includes('aihot')
        && !visibleModules.includes('aihot')) {
        visibleModules.push('aihot');
      }
      settings.visibleModules = visibleModules;
      return {
        version: SCHEMA_VERSION,
        tasks: (global.WB && global.WB.Schedule && global.WB.Schedule.normalizeTasks
          ? global.WB.Schedule.normalizeTasks(norm(data.tasks))
          : norm(data.tasks)).map(t => ({ description: '', endAt: null, projectId: null, ...t })),
        notes: norm(data.notes),
        expenses: norm(data.expenses),
        habits: norm(data.habits),
        habitLogs: norm(data.habitLogs).map(l => ({ habitId: '', date: '', done: false, ...l })),
        projects: norm(data.projects).map(p => ({ stage: '构思', nextStep: '', status: 'active', ...p })),
        resources: norm(data.resources).map(r => ({ tags: [], status: 'unread', ...r })),
        links: norm(data.links).map(l => ({ tags: [], ...l })),
        settings
      };
    }
  }

  global.WB = global.WB || {};
  global.WB.Store = Store;
  global.WB.defaultState = defaultState;
  global.WB.uid = uid;
  global.WB.SCHEMA_VERSION = SCHEMA_VERSION;
})(window);
