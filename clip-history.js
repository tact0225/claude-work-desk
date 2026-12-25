// クリップボードの履歴。コピーされた文字・画像を1件ずつ積み、24時間たった物から消す。
// 置き場は userData/clip-history/（index.json ＋ 画像は <id>.png）。ワークスペースには書かない
// ＝git やクラウド同期に、コピーした中身が乗らないようにするため。
//
// Electron には「クリップボードが変わった」の通知が無いので、main 側で1秒ごとに見る。
// electron を require しない（clipboard 等は引数でもらう）＝node だけでテストできる。
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')

const TTL_MS = 24 * 60 * 60 * 1000
const POLL_MS = 1000
const MAX_ITEMS = 1000
const MAX_TEXT = 2000000 // これより長い文字は積まない（index.json を毎回書き直すため）
const PREVIEW_CHARS = 600
// パスワード管理アプリは、コピーした後しばらくすると自分でクリップボードを空にする
// （Bitwarden は最長5分）。積んでからこの時間内に空になったら秘密とみなし、履歴からも消す。
const SECRET_CLEAR_MS = 6 * 60 * 1000
// 「履歴に残さないで」の印（macOS は nspasteboard.org の取り決め・Windows は OS の取り決め）
const SECRET_FORMATS = {
  darwin: ['org.nspasteboard.ConcealedType', 'org.nspasteboard.TransientType'],
  win32: ['ExcludeClipboardContentFromMonitorProcessing', 'Clipboard Viewer Ignore'],
}
// 生のまま読める画像形式。変化の判定のたびに画像を展開しないで済む
const RAW_IMAGE = { darwin: ['public.png', 'public.tiff'], win32: ['PNG'] }
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47])

const sha = (kind, data) => kind + ':' + crypto.createHash('sha1').update(data).digest('hex')

// recording=false の間はクリップボードを一切読まない（積んである物の期限切れだけは続ける）
function createClipHistory({ dir, clipboard, nativeImage, onChange, recording = false, platform = process.platform, now = Date.now }) {
  const indexPath = path.join(dir, 'index.json')
  const imagePath = (id) => path.join(dir, id + '.png')
  let items = [] // 新しい順。{ id, kind, ts, sig, text? | w,h }
  // 最後に見たクリップボードの指紋。保存しておく＝手で消した物・期限切れの物が
  // クリップボードに残っていても、再起動した時に積み直さない
  let lastSig = ''
  let lastAdded = null // { id, at } この起動で最後に新しく積んだ物
  let timer = null
  let lastError = ''

  function load() {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    try {
      const saved = JSON.parse(fs.readFileSync(indexPath, 'utf8'))
      if (typeof saved.lastSig === 'string') lastSig = saved.lastSig
      // id はファイル名になるので形を確かめる
      items = (Array.isArray(saved.items) ? saved.items : []).filter(i => i && /^[a-f0-9]{16}$/.test(i.id) &&
        Number.isFinite(i.ts) && (i.kind === 'image' ? fs.existsSync(imagePath(i.id)) : typeof i.text === 'string'))
    } catch (e) { /* 初回 */ }
    // 途中で落ちて一覧から外れた画像も、24時間を超えて残さない
    for (const name of fs.readdirSync(dir)) {
      if (!name.endsWith('.png') || items.some(i => name === i.id + '.png')) continue
      const p = path.join(dir, name)
      try { if (now() - fs.statSync(p).mtimeMs >= TTL_MS) fs.unlinkSync(p) } catch (e) { /* 次の起動で */ }
    }
  }

  function save() {
    try {
      const tmp = indexPath + '.tmp'
      fs.writeFileSync(tmp, JSON.stringify({ lastSig, items }), { mode: 0o600 })
      fs.renameSync(tmp, indexPath)
    } catch (err) { console.warn('[clip] 保存に失敗:', err.message) }
  }

  function changed() { save(); if (onChange) onChange() }

  function dropWhere(test) {
    const gone = items.filter(test)
    if (!gone.length) return false
    items = items.filter(i => !gone.includes(i))
    for (const i of gone) if (i.kind === 'image') { try { fs.unlinkSync(imagePath(i.id)) } catch (e) { /* 既に無い */ } }
    return true
  }

  function isSecret() {
    return (SECRET_FORMATS[platform] || []).some(f => { try { return clipboard.has(f) } catch (e) { return false } })
  }

  // 今のクリップボード。{ kind: 'text' | 'image' | 'empty' | 'skip', sig, ... }
  function read() {
    if (isSecret()) return { kind: 'skip', sig: 'secret' }
    // ⚠ 文字を先に見る。Excel のセルは文字と画像の両方を載せてくるが、欲しいのは文字の方
    const raw = clipboard.readText()
    const text = raw.replace(/\0/g, '') // 空にする代わりに NUL 1文字を書くアプリがある
    if (text) {
      const kind = text.trim() && text.length <= MAX_TEXT ? 'text' : 'skip'
      return { kind, sig: sha('t', text), text }
    }
    if (raw || !clipboard.availableFormats().length) return { kind: 'empty', sig: '' }
    for (const f of RAW_IMAGE[platform] || []) {
      let buf = null
      try { buf = clipboard.readBuffer(f) } catch (e) { /* 次の形式へ */ }
      if (buf && buf.length) return { kind: 'image', sig: sha('i', buf), buf }
    }
    const img = clipboard.readImage()
    if (img.isEmpty()) return { kind: 'skip', sig: 'other' }
    return { kind: 'image', sig: sha('i', img.toBitmap()), img }
  }

  function add(cur) {
    const known = items.find(i => i.sig === cur.sig)
    if (known) { // 同じ物をもう一度コピーした＝増やさず先頭へ。24時間も数え直す
      known.ts = now()
      items = [known, ...items.filter(i => i !== known)]
      return
    }
    const item = { id: crypto.randomBytes(8).toString('hex'), kind: cur.kind, ts: now(), sig: cur.sig }
    if (cur.kind === 'text') item.text = cur.text
    else {
      const img = cur.img || clipboard.readImage()
      if (img.isEmpty()) return
      const size = img.getSize()
      item.w = size.width
      item.h = size.height
      const png = cur.buf && cur.buf.subarray(0, 4).equals(PNG_MAGIC) ? cur.buf : img.toPNG()
      fs.writeFileSync(imagePath(item.id), png, { mode: 0o600 })
    }
    items.unshift(item)
    lastAdded = { id: item.id, at: item.ts }
    if (items.length > MAX_ITEMS) { const over = items.slice(MAX_ITEMS); dropWhere(i => over.includes(i)) }
  }

  function tick() {
    let dirty = dropWhere(i => now() - i.ts >= TTL_MS)
    if (recording) try {
      const cur = read()
      if (cur.sig !== lastSig) {
        if (cur.kind === 'empty' && lastAdded && now() - lastAdded.at <= SECRET_CLEAR_MS) {
          const { id } = lastAdded
          // 直前までクリップボードにあった物だけを消す（間に別の物をコピーしていたら触らない）
          dropWhere(i => i.id === id && i.sig === lastSig)
        }
        if (cur.kind === 'text' || cur.kind === 'image') add(cur)
        lastSig = cur.sig
        dirty = true
      }
      lastError = ''
    } catch (err) {
      // 1秒ごとに来るので、同じ失敗は1回だけ出す
      if (err.message !== lastError) console.warn('[clip] 読み取りに失敗:', err.message)
      lastError = err.message
    }
    if (dirty) changed()
  }

  function start() {
    load()
    tick()
    timer = setInterval(tick, POLL_MS)
  }
  function stop() { clearInterval(timer); timer = null }

  function setRecording(on) {
    if (on && !recording) {
      // 積むのは「始めた後」のコピーから。押す前にコピーしてあった物は拾わない
      try { lastSig = read().sig } catch (e) { /* 次の tick に任せる */ }
      lastAdded = null
    }
    recording = !!on
    changed()
  }
  const isRecording = () => recording

  function list() {
    return items.map(i => i.kind === 'image'
      ? { id: i.id, kind: i.kind, ts: i.ts, expires: i.ts + TTL_MS, w: i.w, h: i.h, file: imagePath(i.id) }
      : { id: i.id, kind: i.kind, ts: i.ts, expires: i.ts + TTL_MS, text: i.text.slice(0, PREVIEW_CHARS), chars: i.text.length })
  }

  function copy(id) {
    const item = items.find(i => i.id === id)
    if (!item) return false
    if (item.kind === 'text') clipboard.writeText(item.text)
    else {
      const img = nativeImage.createFromPath(imagePath(id))
      if (img.isEmpty()) return false
      clipboard.writeImage(img)
    }
    // ⚠ 画像は書き戻すと圧縮し直されて指紋が変わる。今の指紋を覚え直さないと、
    //    次の tick が「新しい画像」とみなして同じ物をもう1件積む
    const cur = read()
    if (cur.kind === item.kind) item.sig = lastSig = cur.sig
    item.ts = now()
    items = [item, ...items.filter(i => i !== item)]
    changed()
    return true
  }

  function remove(id) { if (dropWhere(i => i.id === id)) changed() }
  function clear() { if (dropWhere(() => true)) changed() }

  return { start, stop, setRecording, isRecording, tick, load, list, copy, remove, clear }
}

module.exports = { createClipHistory, TTL_MS, MAX_ITEMS, MAX_TEXT, SECRET_CLEAR_MS }
