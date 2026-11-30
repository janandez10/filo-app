/** Auto-reconnecting WebSocket with a tiny event bus. */
export class Socket {
  constructor() {
    this.handlers = new Map();
    this.ws = null;
    this.wanted = false;
    this.retry = 0;
    this.outbox = [];
  }

  on(type, fn) {
    if (!this.handlers.has(type)) this.handlers.set(type, new Set());
    this.handlers.get(type).add(fn);
    return () => this.handlers.get(type).delete(fn);
  }

  emit(type, data) {
    this.handlers.get(type)?.forEach((fn) => fn(data));
    this.handlers.get('*')?.forEach((fn) => fn(data));
  }

  connect() {
    this.wanted = true;
    if (this.ws && this.ws.readyState <= 1) return;
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}/ws`);
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
      this.emit('open', {});
      for (const m of this.outbox.splice(0)) ws.send(JSON.stringify(m));
    };
    ws.onmessage = (e) => {
      let msg;
      try { msg = JSON.parse(e.data); } catch { return; }
      this.emit(msg.t, msg);
    };
    ws.onclose = () => {
      this.emit('close', {});
      if (!this.wanted) return;
      const delay = Math.min(10_000, 500 * 2 ** this.retry++);
      setTimeout(() => this.wanted && this.connect(), delay);
    };
  }

  get connected() { return this.ws?.readyState === 1; }

  send(msg) {
    if (this.connected) this.ws.send(JSON.stringify(msg));
    else { this.outbox.push(msg); this.connect(); }
  }

  disconnect() {
    this.wanted = false;
    this.ws?.close();
    this.ws = null;
  }
}

export const socket = new Socket();
