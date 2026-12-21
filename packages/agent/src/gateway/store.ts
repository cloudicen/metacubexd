import { Buffer } from 'node:buffer'
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { ensure } from './policy'

// Separate lock DB: never leave the durable rollback intent inside an open
// transaction. The OS releases the lock even on SIGKILL.
export class Journal {
  private db: DatabaseSync
  private lock: DatabaseSync
  private busy = false
  constructor(
    dir: string,
    private key: Buffer,
  ) {
    ensure(key.length === 32, '缺少存储密钥')
    this.db = new DatabaseSync(join(dir, 'events.db'))
    this.lock = new DatabaseSync(join(dir, 'writer.db'))
    this.db.exec(
      'PRAGMA busy_timeout=3000; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS records (id TEXT PRIMARY KEY,data BLOB NOT NULL)',
    )
  }
  async exclusive<T>(action: () => Promise<T>): Promise<T> {
    ensure(!this.busy, '有操作正在进行')
    this.lock.exec('BEGIN IMMEDIATE')
    this.busy = true
    try {
      return await action()
    } finally {
      this.busy = false
      this.lock.exec('ROLLBACK')
    }
  }
  read<T>(id: string): T | undefined {
    const row = this.db.prepare('SELECT data FROM records WHERE id=?').get(id)
    if (!row) return
    const bytes = Buffer.from(row.data as Uint8Array)
    const cipher = createDecipheriv(
      'aes-256-gcm',
      this.key,
      bytes.subarray(0, 12),
    )
    cipher.setAAD(Buffer.from(id))
    cipher.setAuthTag(bytes.subarray(12, 28))
    return JSON.parse(
      Buffer.concat([
        cipher.update(bytes.subarray(28)),
        cipher.final(),
      ]).toString(),
    ) as T
  }
  write(id: string, value: unknown) {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', this.key, iv)
    cipher.setAAD(Buffer.from(id))
    const data = Buffer.concat([
      cipher.update(JSON.stringify(value)),
      cipher.final(),
    ])
    this.db
      .prepare('INSERT OR REPLACE INTO records (id,data) VALUES (?,?)')
      .run(id, Buffer.concat([iv, cipher.getAuthTag(), data]))
  }
  writeMany(records: Record<string, unknown>) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      for (const [id, value] of Object.entries(records)) this.write(id, value)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }
  close() {
    this.db.close()
    this.lock.close()
  }
}
