import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import http from 'node:http'
import { test } from 'node:test'
import { buildApp } from './routes.ts'
import { findColors, findFonts, parseHtml, readLink } from './extract.ts'
import { BlockedError, checkUrl, isBlockedIp, safeLookup, safeFetch, type Fetcher } from './fetch.ts'

test('isBlockedIp blocks internal ranges, allows public ones', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '0.0.0.0', '100.64.0.1', '::1', '::', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::127.0.0.1', '192.88.99.1', '64:ff9b:1::1', 'nope'])
    assert.equal(isBlockedIp(ip), true, ip)
  for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111']) assert.equal(isBlockedIp(ip), false, ip)
})

test('checkUrl rejects schemes, ports, credentials and internal hosts', () => {
  for (const url of ['file:///etc/passwd', 'ftp://x.com', 'http://a:b@x.com', 'http://x.com:8080', 'http://127.1', 'http://0x7f000001', 'http://[::1]/', 'http://localhost/', 'http://a.localhost', 'not a url'])
    assert.throws(() => checkUrl(url), url)
  assert.equal(checkUrl('https://example.com/a').hostname, 'example.com')
})

test('safeLookup refuses names that resolve to internal addresses', async () => {
  const err = await new Promise((done) => safeLookup('localhost', { all: true }, (e) => done(e)))
  assert.ok(err instanceof BlockedError)
})

test('parseHtml reads og tags, title fallback, styles and stylesheets', () => {
  const html = `<html><head><title>Fallback &amp; co</title>
    <meta property="og:title" content="Hello &quot;world&quot;"><meta content='/cover.png' property='og:image'>
    <meta name="theme-color" content="#336699"><link rel="preload stylesheet" href="/a.css"><link rel="icon" href="/i.png">
    <style>body{font-family:"Inter",sans-serif}</style></head><body style="color:#abc"></body></html>`
  const p = parseHtml(html, new URL('https://x.com/page'))
  assert.equal(p.title, 'Hello "world"')
  assert.equal(p.image?.href, 'https://x.com/cover.png')
  assert.equal(p.themeColor, '#336699')
  assert.deepEqual(p.sheets.map(String), ['https://x.com/a.css'])
  assert.match(p.css, /Inter/)
  assert.match(p.css, /#abc/)
  assert.equal(parseHtml('<title> Only\n title </title>', new URL('https://x.com')).title, 'Only title')
})

test('parseHtml decodes common named and valid numeric entities', () => {
  const title = '<title>&laquo;Caf&eacute;&raquo; &mdash; &ldquo;&Eacute;t&eacute;&rdquo;&hellip; &copy;&trade; &#65;&#x1f600; &#65ff; &#x110000; &unknown; &constructor;</title>'
  assert.equal(parseHtml(title, new URL('https://x.com/')).title,
    '«Café» — “Été”… ©™ A😀 &#65ff; &#x110000; &unknown; &constructor;')
})

test('findFonts keeps first family, drops generics and vars, sorts by use', () => {
  const css = `h1{font-family:'Fraunces', serif} p{font-family: Inter, system-ui} a{font-family:Inter} b{font-family: var(--f)} c{font-family:-apple-system, Roboto}`
  assert.deepEqual(findFonts(css), ['Inter', 'Fraunces'])
  assert.deepEqual(findFonts(':root{--f: var(--g); --g: "Mona Sans", sans-serif} body{font-family: var(--f)} p{font-family:var(--nope)}'), ['Mona Sans'])
})

test('findColors normalizes hex and rgb, drops white/black', () => {
  const css = `a{color:#FFF} b{color:#336699} c{background:#369} d{color:rgb(51, 102, 153)} e{color:#11223380} f{color:#000}`
  assert.deepEqual(findColors(css), ['#336699', '#112233'])
})

test('findColors reads declaration values and scales percentage channels', () => {
  const css = '#add-to-cart, #bed:hover { color: rgb(100% 50% 12.5% / 0.8); --accent: #123; } #bed { background: rgb(20%, 40%, 60%) }'
  assert.deepEqual(findColors(css), ['#112233', '#ff8020', '#336699'])
})

const fake =
  (pages: Record<string, { type: string; body: string | Buffer }>): Fetcher =>
  async (url) => {
    const p = pages[url.href]
    if (!p) throw new Error('404')
    return { url, type: p.type, body: typeof p.body === 'string' ? Buffer.from(p.body) : p.body }
  }

test('readLink combines page, stylesheets and cover; reports what is missing', async () => {
  const data = await readLink(
    'https://x.com/',
    fake({
      'https://x.com/': { type: 'text/html', body: '<meta property="og:image" content="/c.png"><link rel=stylesheet href=/s.css><link rel=stylesheet href=/gone.css>' },
      'https://x.com/s.css': { type: 'text/css', body: 'body{font-family:Inter;color:#123456}' },
      'https://x.com/c.png': { type: 'image/png', body: 'png' },
    }),
  )
  assert.deepEqual(data, {
    url: 'https://x.com/',
    title: null,
    image: `data:image/png;base64,${Buffer.from('png').toString('base64')}`,
    fonts: ['Inter'],
    colors: ['#123456'],
    missing: ['title'],
  })
})

test('readLink caps titles and falls back from an oversized redirect URL', async () => {
  const requested = 'https://x.com/'
  const data = await readLink(requested, async () => ({
    url: new URL(requested + 'a'.repeat(2048)),
    type: 'text/html',
    body: Buffer.from('<title>' + 't'.repeat(501) + '</title>'),
  }))
  assert.equal(data.url, requested)
  assert.equal(data.title, 't'.repeat(500))
})

test('readLink decodes HTML headers, early charset declarations, and UTF-8 fallbacks', async () => {
  const url = 'https://x.com/'
  const title = '<title>Café</title>'
  const utf8 = Buffer.from(title)
  const latin1 = Buffer.from(title, 'latin1')
  for (const [type, body] of [
    ['text/html; charset="windows-1252"', Buffer.concat([Buffer.from('<meta charset=utf-8>'), latin1])],
    ['text/html', Buffer.concat([Buffer.from('<meta charset=windows-1252>'), latin1])],
    ['text/html', Buffer.concat([Buffer.from('<meta content="text/html; charset=windows-1252" http-equiv=Content-Type>'), latin1])],
    ['text/html; charset=unknown', Buffer.concat([Buffer.from('<meta charset=windows-1252>'), utf8])],
    ['text/html', Buffer.concat([Buffer.alloc(1024, 32), Buffer.from('<meta charset=windows-1252>'), utf8])],
    ['text/html', utf8],
  ] as const) {
    assert.equal((await readLink(url, fake({ [url]: { type, body } }))).title, 'Café')
  }
})

test('readLink decodes external CSS using its own charset header', async () => {
  const url = 'https://x.com/'
  const data = await readLink(url, fake({
    [url]: { type: 'text/html', body: '<link rel=stylesheet href=/a.css>' },
    'https://x.com/a.css': { type: 'text/css; charset=windows-1252', body: Buffer.from('p{font-family:"Café"}', 'latin1') },
  }))
  assert.deepEqual(data.fonts, ['Café'])
})

test('large HTML can be read through the cap while strict fetches still reject', async (t) => {
  const url = new URL('http://x.test/')
  const body = Buffer.alloc(2_000_001, 32)
  body.write('<title>Large page</title>')
  const stream = (contentLength?: string) => {
    const res = Object.assign(new EventEmitter(), {
      statusCode: 200,
      headers: { 'content-type': 'text/html', 'content-length': contentLength },
      destroy: () => { res.removeAllListeners('data') },
    })
    return res
  }
  for (const length of [String(body.length), undefined]) {
    const get = t.mock.method(http, 'get', (_url: URL, _options: unknown, callback: (res: ReturnType<typeof stream>) => void) => {
      queueMicrotask(() => {
        const res = stream(length)
        callback(res)
        res.emit('data', body.subarray(0, 100))
        res.emit('data', body.subarray(100))
        res.emit('end')
      })
      return new EventEmitter()
    })
    const opts = { maxBytes: 2_000_000, accept: 'text/html', signal: AbortSignal.timeout(1000) }
    try {
      assert.equal((await readLink(url.href)).title, 'Large page')
      assert.deepEqual((await safeFetch(url, { ...opts, truncate: true })).body, body.subarray(0, opts.maxBytes))
      await assert.rejects(safeFetch(url, opts), /too large/)
    } finally {
      get.mock.restore()
    }
  }
})

test('GET /read: 400 for internal URLs, 502 for failures, 429 over the limit', async () => {
  const app = buildApp({ fetcher: fake({ 'https://x.com/': { type: 'text/html', body: '<title>X</title>' } }), readsPerMinute: 3 })
  const get = (url: string) => app.inject({ method: 'GET', url: `/read?url=${encodeURIComponent(url)}` })
  assert.equal((await get('http://169.254.169.254/latest/meta-data')).statusCode, 400)
  assert.equal((await get('https://down.com/')).statusCode, 502)
  const ok = await get('https://x.com/')
  assert.equal(ok.statusCode, 200)
  assert.equal(ok.json().title, 'X')
  assert.equal((await get('https://x.com/')).statusCode, 429)
  assert.equal((await app.inject({ method: 'GET', url: '/read' })).statusCode, 400)
})
