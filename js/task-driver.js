// Task drivers. Universal TaskEnvelope v1: { id, title, notes, status, dueDate }.
// Cloud drivers take an optional fetch (tests, mock data); by default requests pass the HTTP guardrails.
import { apiFetch } from './http-guard.js';
export class TaskDriver {
  async listTasks() { throw new Error('Not implemented'); }
  async createTask(taskEnvelope) { throw new Error('Not implemented'); }
  async completeTask(taskId) { throw new Error('Not implemented'); }
}

export class LocalTaskDriver extends TaskDriver {
  key = '2dev:tasks';
  get q() { try { return JSON.parse(localStorage.getItem(this.key)) || []; } catch { return []; } }
  set q(v) { localStorage.setItem(this.key, JSON.stringify(v)); }
  async listTasks() { return this.q.filter(t => t.status === 'open'); }
  async createTask(t) {
    const task = { id: t.id || `tsk-${Date.now().toString(36)}`, title: t.title, notes: t.notes || '', status: 'open', dueDate: t.dueDate || null };
    this.q = [...this.q, task]; return task;
  }
  async completeTask(id) { this.q = this.q.map(t => t.id === id ? { ...t, status: 'done' } : t); }
}

const dateOnly = s => (s ? String(s).slice(0, 10) : null);

export class GoogleTasksDriver extends TaskDriver {
  constructor(getToken, fetch = apiFetch) { super(); this.getToken = getToken; this.fetch = fetch; }
  async #f(path, opts = {}) {
    const r = await this.fetch('https://tasks.googleapis.com/tasks/v1' + path,
      { ...opts, headers: { Authorization: `Bearer ${await this.getToken()}`, 'Content-Type': 'application/json' } });
    if (!r.ok) throw new Error(`Google Tasks ${r.status}`);
    return r.json();
  }
  async listTasks() {
    const r = await this.#f('/lists/@default/tasks?showCompleted=false');
    return (r.items || []).map(t => ({ id: t.id, title: t.title, notes: t.notes || '', status: 'open', dueDate: dateOnly(t.due) }));
  }
  async createTask(t) {
    const body = { title: t.title, notes: t.notes || '' };
    if (t.dueDate) body.due = `${t.dueDate}T00:00:00.000Z`; // Google keeps the date only
    const r = await this.#f('/lists/@default/tasks', { method: 'POST', body: JSON.stringify(body) });
    return { id: r.id, title: r.title, notes: r.notes || '', status: 'open', dueDate: dateOnly(r.due) };
  }
  async completeTask(id) {
    await this.#f(`/lists/@default/tasks/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ status: 'completed' }) });
  }
}

export class MicrosoftToDoDriver extends TaskDriver {
  constructor(getToken, fetch = apiFetch) { super(); this.getToken = getToken; this.fetch = fetch; }
  async #f(path, opts = {}) {
    const r = await this.fetch('https://graph.microsoft.com/v1.0' + path,
      { ...opts, headers: { Authorization: `Bearer ${await this.getToken()}`, 'Content-Type': 'application/json' } });
    if (!r.ok) throw new Error(`To Do ${r.status}`);
    return r.json();
  }
  async #listId() {
    if (!this.listId) this.listId = (await this.#f('/me/todo/lists')).value[0].id;
    return this.listId;
  }
  async listTasks() {
    const id = await this.#listId();
    const r = await this.#f(`/me/todo/lists/${id}/tasks?$filter=status ne 'completed'`);
    return r.value.map(t => ({ id: t.id, title: t.title, notes: t.body?.content || '', status: 'open', dueDate: dateOnly(t.dueDateTime?.dateTime) }));
  }
  async createTask(t) {
    const id = await this.#listId();
    const body = { title: t.title, body: { content: t.notes || '', contentType: 'text' } };
    if (t.dueDate) body.dueDateTime = { dateTime: `${t.dueDate}T00:00:00`, timeZone: 'UTC' };
    const r = await this.#f(`/me/todo/lists/${id}/tasks`, { method: 'POST', body: JSON.stringify(body) });
    return { id: r.id, title: r.title, notes: t.notes || '', status: 'open', dueDate: t.dueDate || null };
  }
  async completeTask(taskId) {
    const id = await this.#listId();
    await this.#f(`/me/todo/lists/${id}/tasks/${encodeURIComponent(taskId)}`, { method: 'PATCH', body: JSON.stringify({ status: 'completed' }) });
  }
}
