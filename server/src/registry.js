// The admin's list of shared scripts. One instance for the whole deployment.

import { DurableObject } from 'cloudflare:workers';

export class Registry extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS scripts (id TEXT PRIMARY KEY, created INTEGER NOT NULL)');
  }

  add(id, created) {
    this.ctx.storage.sql.exec('INSERT OR REPLACE INTO scripts (id, created) VALUES (?, ?)', id, created);
  }

  remove(id) {
    this.ctx.storage.sql.exec('DELETE FROM scripts WHERE id = ?', id);
  }

  list() {
    return this.ctx.storage.sql.exec('SELECT id, created FROM scripts ORDER BY created DESC').toArray();
  }
}
