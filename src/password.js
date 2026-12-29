import { readFileSync } from 'node:fs'

export const password = process.env.ARGUS_PASSWORD_FILE
  ? readFileSync(process.env.ARGUS_PASSWORD_FILE, 'utf8').trimEnd()
  : process.env.ARGUS_PASSWORD
