import { password } from './password.js'

const headers = {}
if (password) headers.Authorization = 'Basic ' + Buffer.from('argus:' + password + '1').toString('base64')
const response = await fetch('http://127.0.0.1:' + (process.env.PORT || 4317) + '/api/health', {
  headers,
  redirect: 'error',
  signal: AbortSignal.timeout(6000),
})
if (!response.ok || !(await response.json()).ok) process.exitCode = 1
