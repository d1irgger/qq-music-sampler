import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { spawn } from 'node:child_process';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(ROOT, 'public');
const HOST = '127.0.0.1';
const PORT = Number(process.env.PORT) || 3218;
const ADDRESS = `http://${HOST}:${PORT}`;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const QQ_HEADERS = { 'User-Agent': UA, Referer: 'https://y.qq.com/', Origin: 'https://y.qq.com' };
const PLAYLIST_TTL_MS = 10 * 60 * 1000;
const VKEY_TTL_MS = 5 * 60 * 1000;

let cookie = '';
let cookieVersion = 0;
const playlistCache = new Map();
let tracksByMid = new Map();
const vkeyCache = new Map();
const pendingVkeys = new Map();

class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
};

const PAGE_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' https://*.qq.com data: blob:",
  "media-src 'self' blob:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join('; ');

const STATIC_FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  '/favicon.svg': ['favicon.svg', 'image/svg+xml'],
};

function sendJson(res, status, data) {
  if (res.headersSent) return;
  const body = JSON.stringify(data);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendError(res, err) {
  if (err instanceof HttpError) {
    sendJson(res, err.status, { error: { code: err.code, message: err.message } });
    return;
  }
  console.error('[server] unexpected error:', err?.message || err);
  sendJson(res, 500, { error: { code: 'INTERNAL', message: '本机服务出现异常，请稍后重试。' } });
}

function normalizeCookie(raw) {
  if (typeof raw !== 'string') throw new HttpError(400, 'BAD_COOKIE', 'Cookie 格式不正确。');
  let value = raw.trim().replace(/^cookie:\s*/i, '').replace(/[\r\n]+/g, '; ').replace(/\s*;\s*/g, '; ').trim();
  if (!value) throw new HttpError(400, 'BAD_COOKIE', 'Cookie 不能为空。');
  if (value.length > 16384) throw new HttpError(400, 'BAD_COOKIE', 'Cookie 太长了，请确认只粘贴了 QQ 音乐请求的 Cookie。');
  if (/[\u0000-\u001f\u007f]/.test(value)) throw new HttpError(400, 'BAD_COOKIE', 'Cookie 含有不可见控制字符，请重新复制。');
  return value;
}

function cookieUin() {
  const match = cookie.match(/(?:^|;\s*)(?:p_)?uin=(?:o)?(\d+)/i);
  return match ? match[1] : '0';
}

function resetSessionCaches() {
  playlistCache.clear();
  vkeyCache.clear();
  pendingVkeys.clear();
}

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 32768) throw new HttpError(413, 'TOO_LARGE', '请求内容过大。');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not object');
    return parsed;
  } catch {
    throw new HttpError(400, 'BAD_JSON', '请求内容不是合法的 JSON。');
  }
}

async function qqFetch(url, options = {}) {
  const headers = { ...QQ_HEADERS, ...(options.headers || {}) };
  if (cookie) headers.Cookie = cookie;
  const controller = new AbortController();
  const timeoutMs = options.timeoutMs || 20000;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, headers, signal: controller.signal });
  } catch (err) {
    if (err?.name === 'AbortError' || err?.name === 'TimeoutError') {
      throw new HttpError(504, 'QQ_TIMEOUT', '连接 QQ 音乐超时，请检查网络后重试。');
    }
    throw new HttpError(502, 'QQ_UNREACHABLE', '无法连接 QQ 音乐，请检查网络后重试。');
  } finally {
    clearTimeout(timer);
  }
}

function parsePlaylistId(raw) {
  const text = String(raw || '').trim();
  if (/^\d{5,}$/.test(text)) return text;
  const match = text.match(/[?&](?:disstid|id)=(\d+)/i) || text.match(/\/playlist\/(\d+)/i);
  if (match) return match[1];
  throw new HttpError(400, 'INVALID_PLAYLIST', '无法识别歌单链接，请粘贴 QQ 音乐歌单的完整链接或纯数字 ID。');
}

function cleanText(value, maxLength = 500) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, maxLength);
}

function parseTrack(item) {
  if (!item || typeof item !== 'object') return null;
  const mid = cleanText(item.mid || item.songmid, 64);
  const name = cleanText(item.name || item.songname || item.title, 300);
  if (!mid || !name) return null;
  const mediaMid = cleanText(item.file?.media_mid || item.media_mid || item.strMediaMid || mid, 64);
  const artists = Array.isArray(item.singer)
    ? item.singer.map((s) => cleanText(s?.name, 120)).filter(Boolean).join(' / ')
    : cleanText(item.singer, 300);
  const albumMidRaw = cleanText(item.album?.mid, 64);
  const tryStartMs = Math.max(0, Number(item.file?.try_begin) || 0);
  const tryEndMs = Math.max(0, Number(item.file?.try_end) || 0);
  return {
    mid,
    mediaMid,
    name,
    artists,
    album: cleanText(item.album?.name || item.albumname, 300),
    albumMid: /^[A-Za-z0-9]+$/.test(albumMidRaw) ? albumMidRaw : '',
    duration: Math.max(0, Number(item.interval) || 0),
    payPlay: Number.isFinite(Number(item.pay?.pay_play)) ? Number(item.pay.pay_play) : null,
    tryStartMs: tryStartMs < tryEndMs ? tryStartMs : 0,
    tryEndMs: tryStartMs < tryEndMs ? tryEndMs : 0,
  };
}

function normalizeCover(raw) {
  try {
    const url = new URL(raw);
    if (url.protocol === 'https:' && (url.hostname === 'qq.com' || url.hostname.endsWith('.qq.com'))) return url.href;
  } catch {}
  return '';
}

async function fetchPlaylist(id) {
  const params = new URLSearchParams({
    type: '1', json: '1', utf8: '1', onlysong: '0', new_format: '1',
    disstid: id, format: 'json', inCharset: 'utf8', outCharset: 'utf-8',
    platform: 'yqq.json', needNewCode: '0',
  });
  const upstream = await qqFetch(`https://c.y.qq.com/qzone/fcg-bin/fcg_ucc_getcdinfo_byids_cp.fcg?${params}`, { timeoutMs: 30000 });
  if (!upstream.ok) throw new HttpError(502, 'PLAYLIST_UPSTREAM', `QQ 音乐歌单接口返回异常（HTTP ${upstream.status}）。`);
  let data;
  try {
    data = await upstream.json();
  } catch {
    throw new HttpError(502, 'PLAYLIST_BAD_RESPONSE', 'QQ 音乐返回的歌单数据无法解析，请稍后重试。');
  }
  const cd = Array.isArray(data?.cdlist) ? data.cdlist[0] : null;
  if (!cd || !Array.isArray(cd.songlist) || !cd.songlist.length) {
    throw new HttpError(404, 'PLAYLIST_UNAVAILABLE', cookie
      ? '没有读到这个歌单。请确认歌单链接正确、仍存在且公开，或更新你的 QQ 音乐 Cookie 后重试。'
      : '没有读到这个歌单。私人歌单需要先在右上角“填入 Cookie”填入 QQ 音乐 Cookie；公开歌单请确认链接和歌单 ID 正确。');
  }
  const songs = cd.songlist.map(parseTrack).filter(Boolean);
  if (!songs.length) throw new HttpError(404, 'PLAYLIST_EMPTY', '这个歌单里没有可播放的歌曲。');
  return {
    id,
    title: cleanText(cd.dissname || cd.title, 200) || `歌单 ${id}`,
    creator: cleanText(cd.nickname || cd.nick, 120),
    cover: normalizeCover(cd.logo),
    songCount: songs.length,
    songs,
  };
}

async function loadPlaylist(raw) {
  const id = parsePlaylistId(raw);
  const key = `${cookieVersion}:${id}`;
  const cached = playlistCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.data;
  const data = await fetchPlaylist(id);
  playlistCache.set(key, { data, expiresAt: Date.now() + PLAYLIST_TTL_MS });
  const next = new Map();
  for (const song of data.songs) next.set(song.mid, song);
  tracksByMid = next;
  return data;
}

async function requestVkey(track, filenames) {
  const uin = cookieUin();
  const payload = {
    comm: { uin, format: 'json', ct: 24, cv: 0 },
    req_0: {
      module: 'vkey.GetVkeyServer',
      method: 'CgiGetVkey',
      param: {
        guid: '10000',
        songmid: filenames.map(() => track.mid),
        songtype: filenames.map(() => 0),
        uin,
        loginflag: 1,
        platform: '20',
        filename: filenames,
      },
    },
  };
  const upstream = await qqFetch('https://u.y.qq.com/cgi-bin/musicu.fcg', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json;charset=UTF-8' },
    body: JSON.stringify(payload),
    timeoutMs: 20000,
  });
  if (!upstream.ok) throw new HttpError(502, 'VKEY_UPSTREAM', `QQ 音乐播放授权接口返回异常（HTTP ${upstream.status}）。`);
  let data;
  try {
    data = await upstream.json();
  } catch {
    throw new HttpError(502, 'VKEY_BAD_RESPONSE', 'QQ 音乐返回的播放授权无法解析，请稍后重试。');
  }
  return data?.req_0?.data || null;
}

function pickStream(data, filenames) {
  if (!data) return null;
  const sips = Array.isArray(data.sip) ? data.sip.filter((s) => typeof s === 'string' && /^https?:\/\//.test(s)) : [];
  const base = sips.find((s) => s.startsWith('https://')) || sips[0] || 'https://isure.stream.qqmusic.qq.com/';
  const infos = Array.isArray(data.midurlinfo) ? data.midurlinfo : [];
  for (const filename of filenames) {
    const info = infos.find((i) => i && i.filename === filename && typeof i.purl === 'string' && i.purl.length > 0);
    if (info) return { url: base + info.purl, filename };
  }
  const free = infos.find((i) => i && typeof i.purl === 'string' && i.purl.length > 0);
  if (free) return { url: base + free.purl, filename: free.filename || '' };
  return null;
}

async function getPlayback(track, forceRefresh = false) {
  const key = `${cookieVersion}:${track.mid}`;
  const cached = vkeyCache.get(key);
  if (!forceRefresh && cached && cached.expiresAt > Date.now()) return cached;
  if (pendingVkeys.has(key)) return pendingVkeys.get(key);
  const version = cookieVersion;
  const work = (async () => {
    const preferred = [`M500${track.mediaMid}.mp3`, `C400${track.mediaMid}.m4a`];
    const data = await requestVkey(track, preferred);
    const picked = pickStream(data, preferred);
    if (picked) return cachePlayback(key, picked);
    const fallbackFiles = [`M500${track.mid}.mp3`, `C400${track.mediaMid}.m4a`];
    const fallbackData = await requestVkey(track, fallbackFiles);
    const fallbackPicked = pickStream(fallbackData, fallbackFiles);
    if (fallbackPicked) return cachePlayback(key, fallbackPicked);
    throw noStreamError(data, version);
  })();
  pendingVkeys.set(key, work);
  try {
    return await work;
  } finally {
    pendingVkeys.delete(key);
  }
}

function cachePlayback(key, picked) {
  const info = {
    url: picked.url,
    filename: picked.filename,
    quality: picked.filename.startsWith('M500') ? 'MP3 128kbps' : picked.filename.startsWith('C400') ? 'AAC 96kbps' : '标准音质',
    expiresAt: Date.now() + VKEY_TTL_MS,
  };
  vkeyCache.set(key, info);
  return info;
}

function noStreamError(data, version) {
  const info = Array.isArray(data?.midurlinfo) ? data.midurlinfo[0] : null;
  const detail = info ? `result=${info.result ?? ''} tips=${info.tips || ''}`.trim() : '';
  console.warn('[vkey] no playable URL', detail);
  if (!cookie || version !== cookieVersion) {
    return new HttpError(403, 'LOGIN_REQUIRED', 'QQ 音乐没有向匿名会话提供这首歌的音频。它可能需要登录，请点右上角“填入 Cookie”填入你的 QQ 音乐 Cookie 后重试。');
  }
  return new HttpError(403, 'NO_STREAM', 'QQ 音乐没有返回这首歌的播放地址，可能超出当前会员权益或存在版权限制。可以换一首，或确认 Cookie 未过期。');
}

async function proxyStream(req, res, track) {
  const range = typeof req.headers.range === 'string' && /^bytes=\d*-\d*$/.test(req.headers.range) ? req.headers.range : undefined;
  let upstream;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const info = await getPlayback(track, attempt > 0);
    const headers = {};
    if (range) headers.Range = range;
    try {
      upstream = await qqFetch(info.url, { headers, timeoutMs: 25000 });
    } catch (err) {
      throw err;
    }
    if ((upstream.status === 403 || upstream.status === 410) && attempt === 0) {
      vkeyCache.delete(`${cookieVersion}:${track.mid}`);
      await upstream.body?.cancel().catch(() => {});
      continue;
    }
    break;
  }
  if (!upstream || ![200, 206].includes(upstream.status) || !upstream.body) {
    const status = upstream?.status || 502;
    await upstream?.body?.cancel().catch(() => {});
    throw new HttpError(502, 'STREAM_UPSTREAM', `QQ 音乐音频服务器返回异常（HTTP ${status}），请稍后重试。`);
  }
  const headers = {
    ...SECURITY_HEADERS,
    'Content-Type': upstream.headers.get('content-type') || 'audio/mpeg',
    'Cache-Control': 'no-store',
    'Accept-Ranges': 'bytes',
  };
  for (const name of ['content-length', 'content-range']) {
    const value = upstream.headers.get(name);
    if (value) headers[name.replace(/(^|-)\w/g, (m) => m.toUpperCase())] = value;
  }
  res.writeHead(upstream.status, headers);
  const stream = Readable.fromWeb(upstream.body);
  stream.on('error', () => res.destroy());
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}

async function serveStatic(req, res, pathname) {
  const entry = STATIC_FILES[pathname];
  if (!entry) return false;
  const [filename, contentType] = entry;
  let data;
  try {
    data = await fs.promises.readFile(path.join(PUBLIC_DIR, filename));
  } catch {
    throw new HttpError(404, 'NOT_FOUND', '页面资源不存在。');
  }
  const headers = { ...SECURITY_HEADERS, 'Content-Type': contentType, 'Content-Length': data.length, 'Cache-Control': 'no-cache' };
  if (filename === 'index.html') headers['Content-Security-Policy'] = PAGE_CSP;
  res.writeHead(200, headers);
  res.end(req.method === 'HEAD' ? undefined : data);
  return true;
}

function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  return origin === `http://${req.headers.host}`;
}

async function handleApi(req, res, url) {
  const pathname = url.pathname;
  if (pathname === '/api/health' && req.method === 'GET') {
    sendJson(res, 200, { ok: true, service: 'qq-music-sampler', hasCookie: Boolean(cookie) });
    return;
  }
  if (pathname === '/api/shutdown' && req.method === 'POST') {
    if (!sameOrigin(req)) throw new HttpError(403, 'BAD_ORIGIN', '只接受来自本机页面的请求。');
    cookie = '';
    cookieVersion += 1;
    resetSessionCaches();
    res.once('finish', () => setTimeout(() => process.exit(0), 120));
    sendJson(res, 200, { ok: true });
    return;
  }
  if (pathname === '/api/cookie') {
    if (!sameOrigin(req)) throw new HttpError(403, 'BAD_ORIGIN', '只接受来自本机页面的请求。');
    if (req.method === 'POST') {
      const body = await readJsonBody(req);
      cookie = normalizeCookie(body.cookie);
      cookieVersion += 1;
      resetSessionCaches();
      sendJson(res, 200, { hasCookie: true });
      return;
    }
    if (req.method === 'DELETE') {
      cookie = '';
      cookieVersion += 1;
      resetSessionCaches();
      sendJson(res, 200, { hasCookie: false });
      return;
    }
    throw new HttpError(405, 'METHOD_NOT_ALLOWED', '不支持的请求方式。');
  }
  if (pathname === '/api/playlist' && req.method === 'GET') {
    const data = await loadPlaylist(url.searchParams.get('url'));
    sendJson(res, 200, data);
    return;
  }
  const playbackMatch = pathname.match(/^\/api\/playback\/([A-Za-z0-9]+)$/);
  if (playbackMatch && req.method === 'GET') {
    const track = tracksByMid.get(playbackMatch[1]);
    if (!track) throw new HttpError(404, 'UNKNOWN_TRACK', '这首歌不在当前歌单中，请重新载入歌单。');
    const info = await getPlayback(track);
    sendJson(res, 200, { mid: track.mid, quality: info.quality, expiresAt: info.expiresAt });
    return;
  }
  const streamMatch = pathname.match(/^\/api\/stream\/([A-Za-z0-9]+)$/);
  if (streamMatch && (req.method === 'GET' || req.method === 'HEAD')) {
    const track = tracksByMid.get(streamMatch[1]);
    if (!track) throw new HttpError(404, 'UNKNOWN_TRACK', '这首歌不在当前歌单中，请重新载入歌单。');
    if (req.method === 'HEAD') {
      await getPlayback(track);
      res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'audio/mpeg', 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' });
      res.end();
      return;
    }
    await proxyStream(req, res, track);
    return;
  }
  throw new HttpError(404, 'NOT_FOUND', '接口不存在。');
}

const server = http.createServer(async (req, res) => {
  try {
    const host = (req.headers.host || '').toLowerCase();
    if (host !== `${HOST}:${PORT}` && host !== `localhost:${PORT}`) {
      throw new HttpError(403, 'BAD_HOST', '请通过 http://127.0.0.1:' + PORT + ' 访问。');
    }
    const url = new URL(req.url, `http://${host}`);
    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url);
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'METHOD_NOT_ALLOWED', '不支持的请求方式。');
    if (!(await serveStatic(req, res, url.pathname))) throw new HttpError(404, 'NOT_FOUND', '页面不存在。');
  } catch (err) {
    if (res.headersSent) {
      res.destroy();
      return;
    }
    sendError(res, err);
  }
});

function openInBrowser(url) {
  if (process.env.QMS_NO_BROWSER === '1') return;
  if (process.platform === 'win32') {
    // Let the Windows shell hand the URL to the default browser without creating a console window.
    const opener = spawn('explorer.exe', [url], { detached: true, stdio: 'ignore', windowsHide: true });
    opener.on('error', () => {
      try {
        spawn('cmd.exe', ['/d', '/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
      } catch {}
    });
    opener.unref();
    return;
  }
  if (process.platform === 'darwin') spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
  else spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
}

async function isOurServiceRunning() {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      const res = await fetch(`${ADDRESS}/api/health`, { signal: AbortSignal.timeout(1500) });
      if (res.ok) {
        const data = await res.json();
        if (data?.service === 'qq-music-sampler') return true;
      }
    } catch {}
    if (attempt < 4) await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return false;
}

server.on('error', async (err) => {
  if (err.code === 'EADDRINUSE') {
    if (await isOurServiceRunning()) {
      console.log(`歌单试听切片已经在运行：${ADDRESS}`);
      if (process.argv.includes('--open')) openInBrowser(ADDRESS);
      process.exit(0);
    }
    console.error(`端口 ${PORT} 已被其他程序占用。可以关闭占用它的程序，或用环境变量 PORT 指定其他端口后重启（例如先执行 set PORT=3219）。`);
  } else {
    console.error('[server] failed to start:', err.message);
  }
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  console.log(`歌单试听切片已启动：${ADDRESS}`);
  if (process.argv.includes('--open')) openInBrowser(ADDRESS);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
