// Chat-system connectors. Contract: start(onInbound), send(threadId, text), stop().
// onInbound({ threadId, from, text }) is called for every customer message.
// Network connectors take an optional fetch (tests, mock data); by default requests pass the HTTP guardrails.
import { apiFetch } from './http-guard.js';
export class ChatConnector {
  start(onInbound) { throw new Error('Not implemented'); }
  async send(threadId, text) { throw new Error('Not implemented'); }
  stop() {}
}

// Test/demo connector: inject() plays the role of an incoming customer message.
export class SimulatedConnector extends ChatConnector {
  sent = [];
  start(onInbound) { this.onInbound = onInbound; }
  inject(text, from = 'Customer') { this.onInbound?.({ threadId: 'sim', from, text }); }
  async send(threadId, text) { this.sent.push({ threadId, text }); }
}

// Telegram Bot API (browser-callable, long-poll getUpdates). Token comes from @BotFather.
export class TelegramConnector extends ChatConnector {
  constructor(token, fetch = apiFetch) { super(); this.token = token; this.fetch = fetch; this.offset = 0; this.running = false; }
  get base() { return `https://api.telegram.org/bot${this.token}`; }
  start(onInbound) {
    this.running = true;
    const loop = async () => {
      while (this.running) {
        try {
          const r = await (await this.fetch(`${this.base}/getUpdates?timeout=25&offset=${this.offset}`)).json();
          for (const u of r.result || []) {
            this.offset = u.update_id + 1;
            const m = u.message;
            if (m?.text) onInbound({ threadId: String(m.chat.id), from: m.from?.first_name || 'Customer', text: m.text });
          }
        } catch { await new Promise(r => setTimeout(r, 3000)); }
      }
    };
    loop();
  }
  async send(threadId, text) {
    const r = await this.fetch(`${this.base}/sendMessage`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chat_id: threadId, text }) });
    if (!r.ok) throw new Error(`Telegram ${r.status}`);
  }
  stop() { this.running = false; }
}

// Generic HTTP bridge for any other chat system (Slack/WhatsApp/Intercom via your own relay).
// GET pollUrl -> [{ threadId, from, text }]; POST sendUrl { threadId, text }.
export class HttpPollConnector extends ChatConnector {
  constructor({ pollUrl, sendUrl, intervalMs = 5000, fetch = apiFetch }) { super(); Object.assign(this, { pollUrl, sendUrl, intervalMs, fetch }); }
  start(onInbound) {
    this.timer = setInterval(async () => {
      try { for (const m of await (await this.fetch(this.pollUrl)).json()) onInbound(m); } catch { /* retry next tick */ }
    }, this.intervalMs);
  }
  async send(threadId, text) {
    const r = await this.fetch(this.sendUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ threadId, text }) });
    if (!r.ok) throw new Error(`Bridge ${r.status}`);
  }
  stop() { clearInterval(this.timer); }
}
