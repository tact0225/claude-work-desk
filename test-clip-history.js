// クリップボード履歴（clip-history.js）の検査。check.sh から呼ばれる。
// 本物のクリップボードには触らない（回すたびに使っている人のコピーが消えるため）。
const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { createClipHistory, TTL_MS, MAX_ITEMS, SECRET_CLEAR_MS } = require('./clip-history')

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47])
const png = (s) => Buffer.concat([PNG, Buffer.from(s)])
const image = (buf) => ({ isEmpty: () => !buf, getSize: () => ({ width: 4, height: 3 }), toPNG: () => buf, toBitmap: () => buf })
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clip-test-'))
let n = 0

function setup(dir = path.join(root, String(++n)), clock = { t: 1e12 }, cb = {}) {
  const set = (v) => { for (const k of Object.keys(cb)) delete cb[k]; Object.assign(cb, v) }
  const clipboard = {
    has: (f) => (cb.marks || []).includes(f),
    readText: () => cb.text || '',
    availableFormats: () => [...(cb.text ? ['text/plain'] : []), ...(cb.img ? ['image/png'] : [])],
    readBuffer: (f) => (f === 'public.png' && cb.img) || Buffer.alloc(0),
    readImage: () => image(cb.img),
    writeText: (s) => set({ text: s }),
    writeImage: (i) => set({ img: Buffer.concat([i.toPNG(), Buffer.from('re')]) }), // 書き戻すとバイト列が変わる
  }
  const nativeImage = { createFromPath: (p) => image(fs.readFileSync(p)) }
  const h = createClipHistory({ dir, clipboard, nativeImage, recording: true, platform: 'darwin', now: () => clock.t })
  h.load()
  const put = (v) => { set(v); h.tick() }
  const texts = () => h.list().map(i => i.text || i.kind)
  const pngs = () => fs.readdirSync(dir).filter(f => f.endsWith('.png'))
  return { h, dir, clock, cb, put, texts, pngs }
}

try {
  { // 積む・同じ物は増やさず先頭へ・クリックでコピーし直す
    const s = setup()
    s.put({ text: 'a' }); s.put({ text: 'b' }); s.h.tick()
    assert.deepStrictEqual(s.texts(), ['b', 'a'])
    s.put({ text: 'a' })
    assert.deepStrictEqual(s.texts(), ['a', 'b'])
    assert(s.h.copy(s.h.list()[1].id))
    assert.strictEqual(s.cb.text, 'b')
    s.h.tick()
    assert.deepStrictEqual(s.texts(), ['b', 'a'])
  }
  { // 24時間たった物だけが1件ずつ消える（画像はファイルごと）
    const s = setup()
    s.put({ img: png('x') })
    s.clock.t += 1000
    s.put({ text: 'later' })
    s.clock.t += TTL_MS - 1000
    s.h.tick()
    assert.deepStrictEqual(s.texts(), ['later'])
    assert.strictEqual(s.pngs().length, 0)
    s.clock.t += 1000
    s.h.tick(); s.h.tick()
    assert.deepStrictEqual(s.texts(), []) // クリップボードに残っていても積み直さない
  }
  { // 画像: コピーし直しても2件に増えない。文字と両方ある時は文字
    const s = setup()
    s.put({ img: png('x') }); s.put({ text: 'cell', img: png('cell') })
    assert.deepStrictEqual(s.texts(), ['cell', 'image'])
    assert(s.h.copy(s.h.list()[1].id))
    s.h.tick()
    assert.deepStrictEqual(s.texts(), ['image', 'cell'])
    assert.strictEqual(s.pngs().length, 1)
  }
  { // 秘密: 印つきは積まない・短時間で空にされたら消す・時間がたってからの空では消さない
    const s = setup()
    s.put({ text: 'keep' })
    s.put({ text: 'pw', marks: ['org.nspasteboard.ConcealedType'] })
    assert.deepStrictEqual(s.texts(), ['keep'])
    s.put({ text: 'pw2' }); s.clock.t += 60000; s.put({ text: '\0' })
    assert.deepStrictEqual(s.texts(), ['keep'])
    s.put({ text: 'old' }); s.clock.t += SECRET_CLEAR_MS + 1; s.put({})
    assert.deepStrictEqual(s.texts(), ['old', 'keep'])
    s.put({ text: '  \n' })
    assert.deepStrictEqual(s.texts(), ['old', 'keep'])
  }
  { // 再起動をまたいで残る・消した物は再起動でも戻らない・自分だけが読める
    const s = setup()
    s.put({ text: 'a' }); s.put({ text: 'b' })
    s.h.remove(s.h.list()[0].id)
    const again = setup(s.dir, s.clock, s.cb)
    again.h.tick()
    assert.deepStrictEqual(again.texts(), ['a'])
    if (process.platform !== 'win32') assert.strictEqual(fs.statSync(path.join(s.dir, 'index.json')).mode & 0o777, 0o600)
    again.put({ img: png('z') }); again.h.clear()
    assert.deepStrictEqual([again.texts(), again.pngs()], [[], []])
  }
  { // 記録オフ: 積まない・期限切れは続ける・始めた後のコピーから積む
    const s = setup()
    s.put({ text: 'a' })
    s.h.setRecording(false)
    s.put({ text: 'off' })
    assert.deepStrictEqual(s.texts(), ['a'])
    s.h.setRecording(true); s.h.tick()
    assert.deepStrictEqual(s.texts(), ['a'])
    s.put({ text: 'on' })
    assert.deepStrictEqual(s.texts(), ['on', 'a'])
    s.h.setRecording(false); s.clock.t += TTL_MS; s.h.tick()
    assert.deepStrictEqual(s.texts(), [])
    // 指定しなければオフ＝クリップボードに触りもしない（空の clipboard を渡しても落ちない）
    const off = createClipHistory({ dir: path.join(root, 'off'), clipboard: null, nativeImage: null })
    off.load(); off.tick()
    assert.strictEqual(off.isRecording(), false)
  }
  { // 既定の設定はオフのまま（更新しただけの人のコピーを黙って記録しない）
    assert(/^  clipHistory: false,$/m.test(fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8')))
    assert(!('clipHistory' in JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8'))))
  }
  { // 件数の上限
    const s = setup()
    for (let i = 0; i <= MAX_ITEMS; i++) s.put({ text: 'n' + i })
    assert.strictEqual(s.h.list().length, MAX_ITEMS)
    assert.strictEqual(s.texts()[0], 'n' + MAX_ITEMS)
  }
  console.log('  クリップボード履歴 OK（積む・24時間・画像・秘密・再起動・上限・既定オフ）')
} finally {
  fs.rmSync(root, { recursive: true, force: true })
}
