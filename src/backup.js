import { DatabaseSync, backup } from 'node:sqlite'
import { join } from 'node:path'
import { mkdirSync } from 'node:fs'
const dir = process.env.DATA_DIR || 'data'
const db = new DatabaseSync(join(dir, 'argus.db'), { readOnly: true })
const target = join(dir, 'backups')
mkdirSync(target, { recursive: true })
const path = join(target, 'argus-' + Date.now() + '.db')
await backup(db, path)
db.close()
const copy = new DatabaseSync(path, { readOnly: true })
if (copy.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok')
  throw Error('备份完整性检查失败')
copy.close()
console.log(path)
