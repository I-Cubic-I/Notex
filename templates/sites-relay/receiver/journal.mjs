import { DatabaseSync } from 'node:sqlite';
import { mkdirSync,chmodSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';

// FULL synchronous commits complete before the Socket Mode ACK. A database lease
// prevents two local receiver processes from draining the same inbox.
export class Inbox {
  constructor(path,{now=Date.now,maxPending=10000}={}) {
    this.now=now;this.maxPending=maxPending;this.owner=randomUUID();
    if(path!==':memory:') mkdirSync(dirname(path),{recursive:true,mode:0o700});
    this.db=new DatabaseSync(path);
    try {
      if(path!==':memory:') chmodSync(path,0o600);
      this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=1000;
        CREATE TABLE IF NOT EXISTS binding(id INTEGER PRIMARY KEY CHECK(id=1),identity TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS lease(id INTEGER PRIMARY KEY CHECK(id=1),owner TEXT NOT NULL,expires INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS inbox(id TEXT PRIMARY KEY,payload TEXT,state TEXT NOT NULL DEFAULT 'pending',created INTEGER NOT NULL,updated INTEGER NOT NULL,error TEXT);
        CREATE INDEX IF NOT EXISTS inbox_pending ON inbox(state,created);`);
      const claimed=this.db.prepare(`INSERT INTO lease VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET owner=excluded.owner,expires=excluded.expires WHERE lease.expires<=?`).run(this.owner,now()+90_000,now());
      if(!claimed.changes) throw new Error('receiver_already_running_or_recently_stopped');
    } catch(error) { this.db.close();throw error; }
  }
  bind(identity) {
    this.guard();
    this.db.prepare('INSERT OR IGNORE INTO binding VALUES(1,?)').run(identity);
    if(this.db.prepare('SELECT identity FROM binding WHERE id=1').get().identity!==identity) throw new Error('inbox_belongs_to_another_receiver');
  }
  guard() {
    const row=this.db.prepare('SELECT owner,expires FROM lease WHERE id=1').get();
    if(row?.owner!==this.owner || row.expires<=this.now()) throw new Error('receiver_lease_lost');
  }
  renew() {this.guard();this.db.prepare('UPDATE lease SET expires=? WHERE id=1 AND owner=?').run(this.now()+90_000,this.owner);}
  enqueue(payload) {
    this.guard();
    if(this.db.prepare('SELECT 1 FROM inbox WHERE id=?').get(payload.event_id)) return false;
    if(this.stats().pending>=this.maxPending) throw new Error('receiver_inbox_full');
    this.db.prepare('INSERT INTO inbox(id,payload,created,updated) VALUES(?,?,?,?)').run(payload.event_id,JSON.stringify(payload),this.now(),this.now());
    return true;
  }
  next() {this.guard();const row=this.db.prepare("SELECT id,payload FROM inbox WHERE state='pending' ORDER BY created,rowid LIMIT 1").get();return row?{id:row.id,payload:JSON.parse(row.payload)}:null;}
  delivered(id) {this.guard();this.db.prepare("UPDATE inbox SET state='sent',payload=NULL,updated=? WHERE id=? AND state='pending'").run(this.now(),id);}
  failed(id) {this.guard();this.db.prepare("UPDATE inbox SET state='failed',error='relay_rejected',updated=? WHERE id=? AND state='pending'").run(this.now(),id);}
  stats() { const rows=this.db.prepare('SELECT state,COUNT(*) AS n FROM inbox GROUP BY state').all();return {pending:rows.find(r=>r.state==='pending')?.n||0,failed:rows.find(r=>r.state==='failed')?.n||0}; }
  prune() {this.guard();this.db.prepare("DELETE FROM inbox WHERE state='sent' AND updated<?").run(this.now()-30*86_400_000);}
  close() {try {this.db.prepare('DELETE FROM lease WHERE id=1 AND owner=?').run(this.owner);} finally {this.db.close();}}
}
