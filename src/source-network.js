import { lookup } from 'node:dns'
import { BlockList, isIP } from 'node:net'
import { Agent } from 'undici'

// The cloud collector uses IPv4. Filter the actual connection lookup, including
// shared address space used by cloud metadata, without a second DNS resolution.
const reserved = new BlockList()
for (const [prefix, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3],
]) reserved.addSubnet(prefix, bits)

export function isReservedIp(ip) {
  return reserved.check(ip, 'ipv4')
}

export function publicLookup(host, options, callback) {
  lookup(host, { family: 4, all: true }, (error, addresses) => {
    if (error) return callback(error)
    const allowed = addresses.filter(({ address }) => !reserved.check(address))
    if (!allowed.length) return callback(Error('采集地址必须解析到公网'))
    if (options.all) return callback(null, allowed)
    callback(null, allowed[0].address, 4)
  })
}

export const publicDispatcher = new Agent({
  connect: { lookup: publicLookup, family: 4, timeout: 20000 },
  connections: 3,
})

export function fetchSource(input, options) {
  const request = { ...options, redirect: 'error' }
  if (process.env.PUBLIC_SOURCES_ONLY === '1') {
    const url = new URL(input)
    if (url.protocol !== 'https:' || url.port || url.username || url.password ||
        isIP(url.hostname) || !/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/.test(url.hostname))
      throw Error('仅允许公开 HTTPS 采集域名')
    request.dispatcher = publicDispatcher
  }
  return fetch(input, request)
}
