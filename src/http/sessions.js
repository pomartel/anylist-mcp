import session from "express-session";

// Single-process login/consent sessions. OAuth tokens live separately in SQLite.
export class LoginStore extends session.Store {
  #entries = new Map();
  get(id, done) {
    const value = this.#entries.get(id);
    if (value?.expires <= Date.now()) this.#entries.delete(id);
    done(null, this.#entries.has(id) ? JSON.parse(value.data) : null);
  }
  set(id, value, done) {
    this.#entries.delete(id);
    if (this.#entries.size >= 256) this.#entries.delete(this.#entries.keys().next().value);
    this.#entries.set(id, { expires: Number(new Date(value.cookie.expires)), data: JSON.stringify(value) });
    done?.();
  }
  destroy(id, done) {
    this.#entries.delete(id);
    done?.();
  }
  sweep() {
    for (const [id, value] of this.#entries) if (value.expires <= Date.now()) this.#entries.delete(id);
  }
}

export class Transports extends Map {
  constructor(limit = 64, idleMs = 30 * 60_000) {
    super();
    this.limit = limit;
    this.idleMs = idleMs;
    this.pending = 0;
  }
  reserve() {
    if (this.size + this.pending >= this.limit) {
      const oldest = [...this].filter(([, entry]) => !entry.active)
        .sort((a, b) => a[1].last - b[1].last)[0];
      if (!oldest) return false;
      this.close(oldest[0]);
    }
    this.pending++;
    return true;
  }
  close(id) {
    const entry = this.get(id);
    this.delete(id);
    void entry.server.close().catch(() => console.error("MCP session close failed"));
  }
  sweep() {
    for (const [id, entry] of this) {
      if (!entry.active && Date.now() - entry.last >= this.idleMs) this.close(id);
    }
  }
  track(entry, res) {
    entry.active++;
    const finish = () => {
      entry.active--;
      entry.last = Date.now();
    };
    if (res.destroyed || res.writableFinished) finish();
    else res.once("close", finish);
  }
}
