(function (global) {
  'use strict';

  const DB_NAME = 'workbench-handles';
  const DB_VERSION = 1;
  const STORE = 'handles';
  const KEY_VAULT_DIR = 'vaultDir';

  function openDB() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE)) {
          req.result.createObjectStore(STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function idbGet(key) {
    const db = await openDB();
    return new Promise((resolve) => {
      const tx = db.transaction(STORE, 'readonly');
      const req = tx.objectStore(STORE).get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    });
  }

  async function idbSet(key, value) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  function ymd() {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  function splitByMonth(items, dateFn) {
    const map = new Map();
    items.forEach(it => {
      const k = (dateFn(it) || '').slice(0, 7);
      if (!k) return;
      if (!map.has(k)) map.set(k, []);
      map.get(k).push(it);
    });
    return map;
  }

  class Storage {
    constructor() {
      this.mode = 'server';
      this.supported = typeof global.showDirectoryPicker === 'function';
      this.blockReason = null;
      this.dataHandle = null;
      this.vaultHandle = null;
    }

    async restore() {
      try {
        const res = await fetch('/api/state', { cache: 'no-store' });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const payload = await res.json();
        this.mode = 'server';
        return { ok: true, data: payload.data };
      } catch (e) {
        this.mode = 'memory';
        this.blockReason = 'no-server';
        return { ok: false, reason: 'no-server', message: (e && e.message) || String(e) };
      }
    }

    async authorizeDataDir() {
      return { name: 'server', mode: 'server' };
    }

    async authorizeVaultDir() {
      if (this.mode !== 'server') throw new Error('本地服务未连接，无法写入 Markdown 镜像');
      return { name: 'server', mode: 'server' };
    }

    async readData() {
      const r = await this.restore();
      return r.ok ? r.data : null;
    }

    async writeData(state) {
      if (this.mode !== 'server') return false;
      const res = await fetch('/api/state', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(state)
      });
      if (!res.ok) throw new Error('保存失败 HTTP ' + res.status);
      const out = await res.json();
      if (!out.ok) throw new Error(out.error || '保存失败');
      return true;
    }

    async appendMarkdown(kind, item) {
      if (this.mode !== 'server') return false;
      const res = await fetch('/api/mirror/append', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind, item })
      });
      if (!res.ok) throw new Error('镜像写入失败 HTTP ' + res.status);
      const out = await res.json();
      if (!out.ok) throw new Error(out.error || '镜像写入失败');
      return true;
    }

    exportJSON(state) {
      const clean = JSON.parse(JSON.stringify(state));
      clean.settings.dataDir = '';
      clean.settings.vaultDir = '';
      clean.settings.vaultName = '';
      const blob = new Blob([JSON.stringify(clean, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'workbench-' + ymd() + '.json';
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    }

    async importJSON(file) {
      const text = await file.text();
      const data = JSON.parse(text);
      if (!data || typeof data !== 'object') throw new Error('文件不是有效的 JSON 对象');
      return data;
    }

    async rebuildMarkdown(state) {
      if (this.mode !== 'server') return false;
      const res = await fetch('/api/mirror/rebuild', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ state })
      });
      if (!res.ok) throw new Error('镜像重建失败 HTTP ' + res.status);
      const out = await res.json();
      if (!out.ok) throw new Error(out.error || '镜像重建失败');
      return out;
    }

    async mirrorStatus() {
      if (this.mode !== 'server') return null;
      try {
        const res = await fetch('/api/mirror/status', { cache: 'no-store' });
        if (!res.ok) return null;
        const out = await res.json();
        return out.ok ? out.status : null;
      } catch (e) {
        return null;
      }
    }
  }

  global.WB = global.WB || {};
  global.WB.Storage = Storage;
})(window);
