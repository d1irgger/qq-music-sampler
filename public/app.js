const THIRTY_SECONDS = 30;
const CLIMAX_LENGTHS = [15, 20, 30];
const ANALYSIS_VERSION = 'energy-v1';
const STORE = {
  mode: 'qms.mode',
  climaxLength: 'qms.climaxLength',
  volume: 'qms.volume',
  lastVolume: 'qms.lastVolume',
};

const $ = (id) => document.getElementById(id);
const audio = $('audio');
const entryView = $('entryView');
const playerView = $('playerView');
const playlistInput = $('playlistInput');
const loadForm = $('loadForm');
const loadBtn = $('loadBtn');
const loadBtnLabel = $('loadBtnLabel');
const entryHint = $('entryHint');
const playlistThumb = $('playlistThumb');
const playlistCover = $('playlistCover');
const playlistTitle = $('playlistTitle');
const playlistCreator = $('playlistCreator');
const playlistCount = $('playlistCount');
const trackList = $('trackList');
const queueSub = $('queueSub');
const trackPosition = $('trackPosition');
const trackName = $('trackName');
const trackArtists = $('trackArtists');
const trackAlbum = $('trackAlbum');
const albumArt = $('albumArt');
const albumCover = $('albumCover');
const clipBadge = $('clipBadge');
const modeSwitch = $('modeSwitch');
const segBtns = Array.from(modeSwitch.querySelectorAll('.seg-btn'));
const lengthWrap = $('lengthWrap');
const climaxLengthSelect = $('climaxLength');
const elapsedEl = $('elapsed');
const clipInfoEl = $('clipInfo');
const clipDurationEl = $('clipDuration');
const progressEl = $('progress');
const prevBtn = $('prevBtn');
const nextBtn = $('nextBtn');
const playBtn = $('playBtn');
const volumeBtn = $('volumeBtn');
const volumeSlider = $('volumeSlider');
const volumeValue = $('volumeValue');
const statusBar = $('statusBar');
const playerPanelEl = document.querySelector('.player-panel');
const shortcutsEl = document.querySelector('.shortcuts');
const statusText = $('statusText');
const errorPanel = $('errorPanel');
const errorText = $('errorText');
const errorAccountBtn = $('errorAccountBtn');
const errorRetryBtn = $('errorRetryBtn');
const accountBtn = $('accountBtn');
const accountLabel = $('accountLabel');
const quitBtn = $('quitBtn');
const stoppedScreen = $('stoppedScreen');
const cookieModal = $('cookieModal');
const cookieForm = $('cookieForm');
const cookieInput = $('cookieInput');
const cookieNote = $('cookieNote');
const cookieSaveBtn = $('cookieSaveBtn');
const cookieClearBtn = $('cookieClearBtn');
const toastEl = $('toast');

class AppError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'AppError';
    this.code = code;
  }
}

function loadSetting(key, fallback) {
  try {
    const value = localStorage.getItem(key);
    return value === null ? fallback : value;
  } catch {
    return fallback;
  }
}

function saveSetting(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {}
}

const savedMode = loadSetting(STORE.mode, 'thirty');
const savedLength = Number(loadSetting(STORE.climaxLength, '20'));
const savedVolume = Number(loadSetting(STORE.volume, '80'));
const savedLastVolume = Number(loadSetting(STORE.lastVolume, '80'));
const initialVolume = Number.isFinite(savedVolume) ? Math.max(0, Math.min(100, Math.round(savedVolume))) : 80;

const state = {
  playlist: null,
  index: 0,
  mode: savedMode === 'climax' ? 'climax' : 'thirty',
  climaxLength: CLIMAX_LENGTHS.includes(savedLength) ? savedLength : 20,
  volume: initialVolume,
  lastVolume: Number.isFinite(savedLastVolume) && savedLastVolume > 0 ? Math.max(1, Math.min(100, Math.round(savedLastVolume))) : 80,
  status: 'empty',
  error: null,
  clip: null,
  view: 'entry',
  hasCookie: false,
  shuttingDown: false,
  busyLoad: false,
  lastLoadFailed: false,
  lastPlaylistInput: '',
  playToken: 0,
  playAbort: null,
  rafId: 0,
  objectUrl: null,
  audioContext: null,
  activeRow: null,
  rowButtons: [],
  loadingText: '',
  analysisText: '',
  toastTimer: 0,
  previousFocus: null,
};

/* ------------------------------ general helpers ------------------------------ */

function formatTime(value, { round = false } = {}) {
  const raw = Number(value);
  const safe = Number.isFinite(raw) && raw > 0 ? raw : 0;
  const whole = round ? Math.round(safe) : Math.floor(safe + 1e-6);
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = whole % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function currentTrack() {
  return state.playlist?.songs?.[state.index] || null;
}

function abortError() {
  const err = new Error('Aborted');
  err.name = 'AbortError';
  return err;
}

function showToast(message) {
  window.clearTimeout(state.toastTimer);
  toastEl.hidden = true;
  void toastEl.offsetWidth;
  toastEl.textContent = message;
  toastEl.hidden = false;
  state.toastTimer = window.setTimeout(() => {
    toastEl.hidden = true;
  }, 3200);
}

async function toAppError(res) {
  let info = null;
  try {
    info = await res.json();
  } catch {}
  const detail = info?.error;
  return new AppError(detail?.code || `HTTP_${res.status}`, detail?.message || `请求失败（HTTP ${res.status}）。`);
}

/* ------------------------------ views and controls ------------------------------ */

function showEntryView() {
  state.view = 'entry';
  playerView.hidden = true;
  entryView.hidden = false;
}

function showPlayerView() {
  state.view = 'player';
  entryView.hidden = true;
  playerView.hidden = false;
  schedulePlayerFit();
}

function setEntryHint(text, kind = '') {
  entryHint.textContent = text;
  if (kind) entryHint.dataset.kind = kind;
  else delete entryHint.dataset.kind;
}

function setEntryLoading(loading) {
  loadBtn.disabled = loading;
  playlistInput.disabled = loading;
  loadBtn.classList.toggle('loading', loading);
  loadBtnLabel.textContent = loading ? '读取中…' : '读取歌单';
}

function updateAccountUI() {
  accountBtn.classList.toggle('connected', state.hasCookie);
  accountLabel.textContent = state.hasCookie ? '已填入 Cookie' : '填入 Cookie';
  accountBtn.title = state.hasCookie ? 'Cookie 已填入并保存在本机内存，点击可更新或清除' : '填入 QQ 音乐 Cookie，解锁需要登录的歌曲';
}

function updateVolumeUI() {
  const volume = state.volume;
  volumeSlider.value = String(volume);
  volumeSlider.style.setProperty('--vol', `${volume}%`);
  volumeSlider.setAttribute('aria-valuetext', `${volume}%`);
  volumeValue.textContent = `${volume}%`;
  volumeBtn.dataset.muted = String(volume === 0);
  volumeBtn.setAttribute('aria-pressed', String(volume === 0));
  volumeBtn.setAttribute('aria-label', volume === 0 ? '取消静音' : '静音');
  volumeBtn.title = volume === 0 ? '恢复音量' : '静音';
}

function setVolume(value) {
  const volume = Math.max(0, Math.min(100, Math.round(Number(value))));
  if (!Number.isFinite(volume)) return;
  state.volume = volume;
  if (volume > 0) state.lastVolume = volume;
  audio.volume = volume / 100;
  updateVolumeUI();
  saveSetting(STORE.volume, String(volume));
  if (volume > 0) saveSetting(STORE.lastVolume, String(volume));
}

function toggleMute() {
  if (state.volume > 0) {
    setVolume(0);
    return;
  }
  const restore = state.lastVolume > 0 ? state.lastVolume : 80;
  setVolume(restore);
}

function updateModeUI() {
  for (const btn of segBtns) {
    const active = btn.dataset.mode === state.mode;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
  }
  lengthWrap.hidden = state.mode !== 'climax';
  climaxLengthSelect.value = String(state.climaxLength);
  clipBadge.textContent = state.mode === 'climax' ? '高潮' : '30 秒';
}

function renderIdleTimeline() {
  const track = currentTrack();
  const busy = state.status === 'loading' || state.status === 'analyzing';
  const thirtyTotal = Math.min(THIRTY_SECONDS, Math.max(0.1, track?.duration || THIRTY_SECONDS));
  let total;
  if (state.mode === 'thirty') {
    total = thirtyTotal;
    clipInfoEl.textContent = `原曲 0:00–${formatTime(total, { round: true })}`;
  } else {
    total = Math.min(state.climaxLength, Math.max(0.1, track?.duration || state.climaxLength));
    clipInfoEl.textContent = busy ? '正在定位高潮…' : '原曲位置：等待分析';
  }
  elapsedEl.textContent = formatTime(0);
  clipDurationEl.textContent = formatTime(total, { round: true });
  progressEl.max = String(total);
  progressEl.value = '0';
  progressEl.style.setProperty('--pct', '0%');
}

function renderClipTimeline(clip, elapsed = 0) {
  const total = Math.max(0.1, clip.end - clip.start);
  clipInfoEl.textContent = `原曲 ${formatTime(clip.start, { round: true })}–${formatTime(clip.end, { round: true })}`;
  clipDurationEl.textContent = formatTime(total, { round: true });
  progressEl.max = String(total);
  updateProgress(elapsed, total);
}

function updateProgress(elapsed, total) {
  const safe = Math.max(0, Math.min(total, elapsed));
  elapsedEl.textContent = formatTime(safe);
  progressEl.value = safe.toFixed(2);
  progressEl.setAttribute('aria-valuetext', `${formatTime(safe)} / ${formatTime(total, { round: true })}`);
  const pct = total > 0 ? Math.max(0, Math.min(100, (safe / total) * 100)) : 0;
  progressEl.style.setProperty('--pct', `${pct.toFixed(2)}%`);
}

function updateTransportUI() {
  const status = state.status;
  playBtn.dataset.state = status;
  const busy = status === 'loading' || status === 'analyzing';
  playBtn.setAttribute('aria-label', status === 'playing' ? '暂停' : busy ? '取消加载' : status === 'paused' ? '继续播放' : '播放');
  playBtn.title = status === 'playing' ? '暂停（空格）' : busy ? '取消加载' : '播放（空格）';
  const count = state.playlist?.songs?.length || 0;
  prevBtn.disabled = !state.playlist || state.index <= 0;
  nextBtn.disabled = !state.playlist || state.index >= count - 1;
  progressEl.disabled = !(state.clip && (status === 'playing' || status === 'paused'));

  statusBar.classList.toggle('busy', busy);
  statusBar.hidden = status === 'error';
  shortcutsEl.hidden = status === 'error';
  const messages = {
    empty: '准备就绪',
    ready: '准备就绪 · 按空格或点击播放开始',
    loading: state.loadingText || '正在缓冲音频…',
    analyzing: state.analysisText || '正在分析整首歌曲，定位高潮片段…',
    playing: '正在试听 · 播完自动切到下一首',
    paused: '已暂停 · 按空格继续',
    ended: '歌单已经播完 · 点击任意歌曲可以重播',
    error: '',
  };
  statusText.textContent = messages[status] ?? '';

  const showError = status === 'error' && Boolean(state.error);
  errorPanel.hidden = !showError;
  if (showError) {
    errorText.textContent = state.error.message;
    errorAccountBtn.textContent = state.hasCookie ? '更新 Cookie' : '填入 Cookie';
  }
  playerPanelEl.classList.toggle('has-error', showError);
  schedulePlayerFit();
}

const FIT_CLASSES = ['fit-tight', 'fit-tighter', 'fit-mini'];
let fitRaf = 0;

function playerContentOverflows() {
  const style = getComputedStyle(playerPanelEl);
  const limit = playerPanelEl.getBoundingClientRect().bottom - parseFloat(style.borderBottomWidth || '0');
  for (const child of playerPanelEl.children) {
    if (child.hidden) continue;
    const childStyle = getComputedStyle(child);
    if (childStyle.display === 'none' || childStyle.position === 'absolute' || childStyle.position === 'fixed') continue;
    if (child.getBoundingClientRect().bottom > limit + 0.5) return true;
  }
  return false;
}

function fitPlayerPanel() {
  playerPanelEl.classList.remove(...FIT_CLASSES);
  playerPanelEl.scrollTop = 0;
  if (state.view !== 'player' || playerPanelEl.clientHeight <= 0) return;
  for (const cls of FIT_CLASSES) {
    if (!playerContentOverflows()) break;
    playerPanelEl.classList.add(cls);
  }
  playerPanelEl.scrollTop = 0;
}

function schedulePlayerFit() {
  if (fitRaf) return;
  fitRaf = window.requestAnimationFrame(() => {
    fitRaf = 0;
    fitPlayerPanel();
  });
}

/* ------------------------------ playlist and queue ------------------------------ */

function setPlaylistCover(data) {
  if (!data.cover) {
    playlistThumb.classList.add('no-cover');
    playlistCover.hidden = true;
    playlistCover.removeAttribute('src');
    return;
  }
  playlistThumb.classList.add('no-cover');
  playlistCover.hidden = false;
  playlistCover.onload = () => playlistThumb.classList.remove('no-cover');
  playlistCover.onerror = () => playlistThumb.classList.add('no-cover');
  playlistCover.src = data.cover;
  if (playlistCover.complete && playlistCover.naturalWidth > 0) playlistThumb.classList.remove('no-cover');
}

function renderPlaylist() {
  const data = state.playlist;
  playlistTitle.textContent = data.title;
  playlistCreator.textContent = data.creator || 'QQ 音乐用户';
  playlistCount.textContent = `${data.songCount} 首`;
  setPlaylistCover(data);

  trackList.replaceChildren();
  state.rowButtons = [];
  state.activeRow = null;
  const fragment = document.createDocumentFragment();
  data.songs.forEach((song, index) => {
    const item = document.createElement('li');
    item.className = 'track-item';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'track-row';
    btn.dataset.index = String(index);
    const idx = document.createElement('span');
    idx.className = 'row-index';
    idx.textContent = String(index + 1).padStart(2, '0');
    const main = document.createElement('span');
    main.className = 'row-main';
    const name = document.createElement('span');
    name.className = 'row-name';
    name.textContent = song.name;
    const artist = document.createElement('span');
    artist.className = 'row-artist';
    artist.textContent = song.artists || '未知歌手';
    main.append(name, artist);
    const duration = document.createElement('span');
    duration.className = 'row-duration';
    duration.textContent = song.duration > 0 ? formatTime(song.duration, { round: true }) : '--:--';
    btn.append(idx, main, duration);
    item.append(btn);
    fragment.append(item);
    state.rowButtons.push(btn);
  });
  trackList.append(fragment);
}

function setAlbumCover(track) {
  if (!track.albumMid) {
    albumArt.classList.add('no-cover');
    albumCover.hidden = true;
    albumCover.dataset.mid = '';
    delete albumCover.dataset.url;
    albumCover.removeAttribute('src');
    return;
  }
  const url = `https://y.qq.com/music/photo_new/T002R300x300M000${encodeURIComponent(track.albumMid)}.jpg?max_age=2592000`;
  if (albumCover.dataset.url === url && albumCover.complete && albumCover.naturalWidth > 0) {
    albumArt.classList.remove('no-cover');
    return;
  }
  albumArt.classList.add('no-cover');
  albumCover.hidden = false;
  albumCover.dataset.mid = track.mid;
  albumCover.dataset.url = url;
  albumCover.src = url;
  if (albumCover.complete && albumCover.naturalWidth > 0) albumArt.classList.remove('no-cover');
}

function scrollActiveIntoView(behavior = 'smooth') {
  const row = state.rowButtons[state.index];
  if (!row || state.view !== 'player') return;
  const viewHeight = trackList.clientHeight;
  if (viewHeight <= 0) return;
  const viewTop = trackList.scrollTop;
  const listRect = trackList.getBoundingClientRect();
  const rowRect = row.getBoundingClientRect();
  const rowTop = rowRect.top - listRect.top + viewTop;
  const rowBottom = rowTop + rowRect.height;
  const pad = 10;
  let target = null;
  if (rowTop < viewTop + pad) target = Math.max(0, rowTop - pad);
  else if (rowBottom > viewTop + viewHeight - pad) target = Math.min(trackList.scrollHeight - viewHeight, rowBottom - viewHeight + pad);
  if (target !== null) trackList.scrollTo({ top: target, behavior });
}

function updateTrackUI(scrollBehavior = 'smooth') {
  const track = currentTrack();
  if (!track) return;
  trackPosition.textContent = `第 ${state.index + 1} 首 / 共 ${state.playlist.songCount} 首`;
  trackName.textContent = track.name;
  trackArtists.textContent = track.artists || '未知歌手';
  trackAlbum.textContent = track.album ? `专辑 · ${track.album}` : '';
  queueSub.textContent = `共 ${state.playlist.songCount} 首 · 当前第 ${state.index + 1} 首`;
  setAlbumCover(track);

  if (state.activeRow) {
    state.activeRow.classList.remove('active');
    state.activeRow.removeAttribute('aria-current');
  }
  const row = state.rowButtons[state.index];
  if (row) {
    row.classList.add('active');
    row.setAttribute('aria-current', 'true');
    state.activeRow = row;
  }
  renderIdleTimeline();
  updateTransportUI();
  scrollActiveIntoView(scrollBehavior);
}

/* ------------------------------ playback lifecycle ------------------------------ */

function cancelRaf() {
  if (state.rafId) {
    cancelAnimationFrame(state.rafId);
    state.rafId = 0;
  }
}

function startRaf() {
  cancelRaf();
  const loop = () => {
    state.rafId = 0;
    if (state.status !== 'playing') return;
    handleTick();
    if (state.status === 'playing') state.rafId = requestAnimationFrame(loop);
  };
  state.rafId = requestAnimationFrame(loop);
}

function revokeObjectUrl() {
  if (state.objectUrl) {
    URL.revokeObjectURL(state.objectUrl);
    state.objectUrl = null;
  }
}

function invalidatePlayback() {
  state.playToken += 1;
  if (state.playAbort) {
    state.playAbort.abort();
    state.playAbort = null;
  }
  cancelRaf();
  audio.pause();
  audio.removeAttribute('src');
  audio.load();
  revokeObjectUrl();
  state.clip = null;
}

function beginAttempt() {
  invalidatePlayback();
  const controller = new AbortController();
  state.playAbort = controller;
  state.status = 'loading';
  state.error = null;
  state.clip = null;
  state.loadingText = '正在获取播放地址…';
  state.analysisText = '正在分析整首歌曲，定位高潮片段…';
  return { token: state.playToken, signal: controller.signal };
}

function isCurrent(token, signal) {
  return token === state.playToken && !signal.aborted;
}

function handleTick() {
  if (state.status !== 'playing' || !state.clip) return;
  const total = Math.max(0.1, state.clip.end - state.clip.start);
  const now = Number.isFinite(audio.currentTime) ? audio.currentTime : state.clip.start;
  const elapsed = Math.max(0, Math.min(total, now - state.clip.start));
  if (audio.ended || now >= state.clip.end - 0.03 || elapsed >= total - 0.03) {
    finishClip();
    return;
  }
  updateProgress(elapsed, total);
}

function finishClip() {
  if (state.status !== 'playing') return;
  cancelRaf();
  const songs = state.playlist?.songs || [];
  if (state.index < songs.length - 1) {
    state.index += 1;
    updateTrackUI('smooth');
    void playCurrent();
    return;
  }
  if (state.clip) updateProgress(state.clip.end - state.clip.start, state.clip.end - state.clip.start);
  audio.pause();
  state.status = 'ended';
  updateTransportUI();
}

function waitForMetadata(signal) {
  return new Promise((resolve, reject) => {
    if (audio.readyState >= 1) {
      resolve();
      return;
    }
    const cleanup = () => {
      audio.removeEventListener('loadedmetadata', onMeta);
      audio.removeEventListener('error', onErr);
      signal.removeEventListener('abort', onAbort);
    };
    const onMeta = () => {
      cleanup();
      resolve();
    };
    const onErr = () => {
      cleanup();
      reject(new AppError('AUDIO_ERROR', '这首歌的音频加载失败，请点击重试或换一首。'));
    };
    const onAbort = () => {
      cleanup();
      reject(abortError());
    };
    audio.addEventListener('loadedmetadata', onMeta);
    audio.addEventListener('error', onErr);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function requestPlayback(mid, signal) {
  let res;
  try {
    res = await fetch(`/api/playback/${encodeURIComponent(mid)}`, { signal });
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    throw new AppError('LOCAL_SERVER', '连接本机试听服务失败，请确认启动窗口仍在运行，然后重试。');
  }
  if (!res.ok) throw await toAppError(res);
  return res.json();
}

async function fetchAudioBlob(mid, signal) {
  let res;
  try {
    res = await fetch(`/api/stream/${encodeURIComponent(mid)}`, { signal });
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    throw new AppError('LOCAL_SERVER', '下载音频失败，连接本机试听服务中断，请重试。');
  }
  if (!res.ok) throw await toAppError(res);
  return res.blob();
}

function getAudioContext() {
  if (!state.audioContext) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) throw new AppError('NO_AUDIO', '当前浏览器不支持音频分析，请改用新版 Edge 或 Chrome，或切到 30 秒模式。');
    state.audioContext = new Ctx();
  }
  return state.audioContext;
}

function nextPaint() {
  return new Promise((resolve) => window.setTimeout(resolve, 20));
}

function handlePlaybackError(err) {
  cancelRaf();
  if (err?.name === 'NotAllowedError') {
    state.status = 'paused';
    state.error = null;
    updateTransportUI();
    showToast('浏览器阻止了自动播放，请点击播放键继续');
    return;
  }
  let appErr = err instanceof AppError ? err : null;
  if (!appErr) {
    if (err?.name === 'NotSupportedError') {
      appErr = new AppError('AUDIO_UNSUPPORTED', '浏览器无法播放这首歌的音频，试试 30 秒模式或换一首。');
    } else {
      const raw = typeof err?.message === 'string' ? err.message : '';
      const friendly = raw && !/failed to fetch|load failed|networkerror/i.test(raw) ? raw : '播放失败，请稍后重试。';
      appErr = new AppError('PLAY_FAILED', friendly);
    }
  }
  state.status = 'error';
  state.error = { code: appErr.code, message: appErr.message };
  state.clip = null;
  renderIdleTimeline();
  updateTransportUI();
  if (getComputedStyle(playerView).overflowY === 'auto') {
    window.requestAnimationFrame(() => {
      fitPlayerPanel();
      errorPanel.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    });
  } else {
    schedulePlayerFit();
  }
}

async function playCurrent() {
  if (!state.playlist) return;
  const track = currentTrack();
  if (!track) return;
  const { token, signal } = beginAttempt();
  renderIdleTimeline();
  updateTransportUI();

  try {
    let clip;
    let srcUrl = '';
    if (state.mode === 'thirty') {
      const end = Math.min(THIRTY_SECONDS, Math.max(0.1, track.duration || THIRTY_SECONDS));
      clip = { mode: 'thirty', start: 0, end };
      await requestPlayback(track.mid, signal);
      if (!isCurrent(token, signal)) return;
      srcUrl = `/api/stream/${encodeURIComponent(track.mid)}`;
    } else {
      const length = state.climaxLength;
      const cached = readAnalysis(track, length);
      let result = cached;
      if (cached) {
        await requestPlayback(track.mid, signal);
        if (!isCurrent(token, signal)) return;
        srcUrl = `/api/stream/${encodeURIComponent(track.mid)}`;
      } else {
        state.status = 'analyzing';
        state.analysisText = '正在向 QQ 音乐获取音频…';
        updateTransportUI();
        await requestPlayback(track.mid, signal);
        if (!isCurrent(token, signal)) return;

        state.analysisText = '正在下载完整音频，准备分析高潮…';
        updateTransportUI();
        const blob = await fetchAudioBlob(track.mid, signal);
        if (!isCurrent(token, signal)) return;

        state.analysisText = '正在解码音频…';
        updateTransportUI();
        await nextPaint();
        if (!isCurrent(token, signal)) return;

        let buffer;
        try {
          const ctx = getAudioContext();
          const arrayBuffer = await blob.arrayBuffer();
          buffer = await ctx.decodeAudioData(arrayBuffer);
        } catch (err) {
          if (err?.name === 'AbortError') throw err;
          throw new AppError('DECODE_FAILED', '这首歌的音频无法在浏览器中解码，暂时不能自动定位高潮。可以切到 30 秒模式或换一首。');
        }
        if (!isCurrent(token, signal)) return;

        state.analysisText = '正在听完整首歌，定位最像高潮的段落…';
        updateTransportUI();
        await nextPaint();
        if (!isCurrent(token, signal)) return;

        result = analyzeAudioBuffer(buffer, length);
        if (!isCurrent(token, signal)) return;
        writeAnalysis(track, length, result);
        const objectUrl = URL.createObjectURL(blob);
        state.objectUrl = objectUrl;
        srcUrl = objectUrl;
      }
      const duration = Math.max(0, Number(track.duration) || result.duration || length);
      const maxStart = Math.max(0, duration - length);
      const start = Math.max(0, Math.min(result.start, maxStart));
      clip = { mode: 'climax', start, end: Math.min(duration, start + length) };
    }

    if (!isCurrent(token, signal)) return;
    state.clip = clip;
    state.error = null;
    state.status = 'loading';
    state.loadingText = '正在缓冲音频…';
    renderClipTimeline(clip, 0);
    updateTransportUI();

    audio.src = srcUrl;
    audio.load();
    if (clip.start > 0) {
      await waitForMetadata(signal);
      if (!isCurrent(token, signal)) return;
      audio.currentTime = clip.start;
    }
    await audio.play();
    if (!isCurrent(token, signal)) return;
    state.status = 'playing';
    state.error = null;
    updateTransportUI();
    startRaf();
  } catch (err) {
    if (!isCurrent(token, signal) || err?.name === 'AbortError') return;
    handlePlaybackError(err);
  }
}

async function togglePlay() {
  if (state.view !== 'player' || !state.playlist) return;
  const status = state.status;
  if (status === 'playing') {
    audio.pause();
    state.status = 'paused';
    cancelRaf();
    updateTransportUI();
    return;
  }
  if (status === 'loading' || status === 'analyzing') {
    invalidatePlayback();
    state.status = 'ready';
    state.error = null;
    updateTransportUI();
    renderIdleTimeline();
    return;
  }
  if (status === 'paused' && state.clip && audio.src) {
    const token = state.playToken;
    try {
      await audio.play();
      if (token !== state.playToken) return;
      state.status = 'playing';
      state.error = null;
      updateTransportUI();
      startRaf();
    } catch (err) {
      if (token !== state.playToken) return;
      handlePlaybackError(err);
    }
    return;
  }
  await playCurrent();
}

function selectTrack(index) {
  if (!state.playlist) return;
  if (!Number.isInteger(index) || index < 0 || index >= state.playlist.songs.length) return;
  state.index = index;
  state.error = null;
  updateTrackUI('smooth');
  void playCurrent();
}

function goNext() {
  if (!state.playlist || state.index >= state.playlist.songs.length - 1) return;
  selectTrack(state.index + 1);
}

function goPrev() {
  if (!state.playlist || state.index <= 0) return;
  selectTrack(state.index - 1);
}

function setMode(mode) {
  if (!['thirty', 'climax'].includes(mode) || state.mode === mode) return;
  state.mode = mode;
  saveSetting(STORE.mode, mode);
  updateModeUI();
  if (state.view === 'player' && state.playlist && !['ready', 'empty'].includes(state.status)) {
    void playCurrent();
  } else {
    renderIdleTimeline();
    updateTransportUI();
  }
}

function onClimaxLengthChange() {
  const value = Number(climaxLengthSelect.value);
  if (!CLIMAX_LENGTHS.includes(value) || value === state.climaxLength) return;
  state.climaxLength = value;
  saveSetting(STORE.climaxLength, String(value));
  if (state.view === 'player' && state.playlist && !['ready', 'empty'].includes(state.status)) {
    void playCurrent();
  } else {
    renderIdleTimeline();
    updateTransportUI();
  }
}

/* ------------------------------ climax analysis ------------------------------ */

function analysisKey(track, length) {
  return `qms.analysis.${ANALYSIS_VERSION}.${track.mid}.${length}`;
}

function readAnalysis(track, length) {
  try {
    const raw = localStorage.getItem(analysisKey(track, length));
    if (!raw) return null;
    const data = JSON.parse(raw);
    if (!data || data.version !== ANALYSIS_VERSION) return null;
    if (!Number.isFinite(data.start) || data.start < 0) return null;
    if (!Number.isFinite(data.duration) || data.duration <= 0.5) return null;
    const maxStart = Math.max(0, data.duration - length);
    if (data.start > maxStart + 0.25) return null;
    return { start: Math.min(data.start, maxStart), duration: data.duration, score: data.score };
  } catch {
    return null;
  }
}

function writeAnalysis(track, length, result) {
  try {
    localStorage.setItem(analysisKey(track, length), JSON.stringify({
      version: ANALYSIS_VERSION,
      start: result.start,
      duration: result.duration,
      score: result.score,
    }));
  } catch {}
}

function percentile(values, ratio) {
  const sorted = Array.from(values).sort((a, b) => a - b);
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * ratio))] || 0;
}

// Rough chorus finder: a sustained window that is both loud and bright (dense with
// cymbals / vocals / instruments). The result is an estimate, not a published chorus mark.
function analyzeAudioBuffer(buffer, windowSeconds) {
  const duration = buffer.duration;
  const length = Math.min(windowSeconds, duration);
  if (!(duration > 0.5)) return { start: 0, end: duration, score: 0, duration };

  const hopSeconds = 0.1;
  const sampleRate = buffer.sampleRate;
  const frameSize = Math.max(1, Math.round(sampleRate * hopSeconds));
  const frameCount = Math.floor(buffer.length / frameSize);
  if (duration <= length + 1.5 || frameCount < 6) {
    return { start: 0, end: duration, score: 0, duration };
  }

  const channels = Math.min(2, buffer.numberOfChannels);
  const channelData = [];
  for (let c = 0; c < channels; c += 1) channelData.push(buffer.getChannelData(c));
  const power = new Float32Array(frameCount);
  const brightness = new Float32Array(frameCount);

  for (let frame = 0; frame < frameCount; frame += 1) {
    const start = frame * frameSize;
    const end = start + frameSize;
    let energy = 0;
    let high = 0;
    let previous = 0;
    for (let i = start; i < end; i += 1) {
      let sample = 0;
      for (let c = 0; c < channels; c += 1) sample += channelData[c][i];
      sample /= channels;
      energy += sample * sample;
      if (i > start) {
        const diff = sample - previous;
        high += diff * diff;
      }
      previous = sample;
    }
    power[frame] = energy / frameSize;
    brightness[frame] = high / frameSize;
  }

  const powerRef = Math.max(percentile(power, 0.94), 1e-9);
  const brightRef = Math.max(percentile(brightness, 0.94), 1e-9);
  const rawScore = new Float32Array(frameCount);
  for (let i = 0; i < frameCount; i += 1) {
    const energyScore = Math.min(1.8, power[i] / powerRef);
    const brightScore = Math.min(1.8, brightness[i] / brightRef);
    rawScore[i] = energyScore * 0.8 + brightScore * 0.2;
  }

  const smoothFrames = Math.max(1, Math.round(0.5 / hopSeconds));
  const score = new Float32Array(frameCount);
  let running = 0;
  for (let i = 0; i < frameCount; i += 1) {
    running += rawScore[i];
    if (i >= smoothFrames) running -= rawScore[i - smoothFrames];
    score[i] = running / Math.min(i + 1, smoothFrames);
  }

  const windowFrames = Math.min(frameCount, Math.max(1, Math.round(length / hopSeconds)));
  const prefix = new Float64Array(frameCount + 1);
  for (let i = 0; i < frameCount; i += 1) prefix[i + 1] = prefix[i] + score[i];
  let bestStartFrame = 0;
  let bestScore = -Infinity;
  for (let start = 0; start + windowFrames <= frameCount; start += 1) {
    const avg = (prefix[start + windowFrames] - prefix[start]) / windowFrames;
    if (avg > bestScore + 1e-9) {
      bestScore = avg;
      bestStartFrame = start;
    }
  }

  const maxStart = Math.max(0, duration - length);
  let start = Math.min(bestStartFrame * hopSeconds, maxStart);
  start = Math.round(start * 10) / 10;
  start = Math.max(0, Math.min(start, maxStart));
  const end = Math.min(duration, start + length);
  return { start, end, score: Number.isFinite(bestScore) ? bestScore : 0, duration };
}

/* ------------------------------ playlist loading ------------------------------ */

async function loadPlaylist(raw) {
  if (state.busyLoad) return;
  const value = String(raw ?? playlistInput.value).trim();
  if (!value) {
    showEntryView();
    setEntryHint('请先粘贴 QQ 音乐歌单链接或 ID。', 'error');
    playlistInput.focus();
    return;
  }

  showEntryView();
  invalidatePlayback();
  state.playlist = null;
  state.index = 0;
  state.status = 'empty';
  state.error = null;
  state.clip = null;
  state.lastLoadFailed = false;
  state.busyLoad = true;
  setEntryLoading(true);
  setEntryHint('正在读取歌单，曲目多时可能需要几秒…', 'loading');

  try {
    let res;
    try {
      res = await fetch(`/api/playlist?url=${encodeURIComponent(value)}`);
    } catch {
      throw new AppError('LOCAL_SERVER', '连接本机试听服务失败，请确认启动窗口仍在运行，然后重试。');
    }
    if (!res.ok) throw await toAppError(res);
    const data = await res.json();
    if (!data || !Array.isArray(data.songs) || !data.songs.length) {
      throw new AppError('BAD_PLAYLIST', '歌单数据不完整，请稍后重试。');
    }
    state.playlist = data;
    state.index = 0;
    state.status = 'ready';
    state.error = null;
    state.clip = null;
    state.lastPlaylistInput = value;
    state.lastLoadFailed = false;
    setEntryHint('', '');
    renderPlaylist();
    updateModeUI();
    updateTrackUI('auto');
    renderIdleTimeline();
    showPlayerView();
    updateTransportUI();
    scrollActiveIntoView('auto');
  } catch (err) {
    state.lastLoadFailed = true;
    state.status = 'empty';
    showEntryView();
    setEntryHint(err?.message || '读取歌单失败，请稍后重试。', 'error');
  } finally {
    state.busyLoad = false;
    setEntryLoading(false);
  }
}

/* ------------------------------ account / cookie modal ------------------------------ */

async function refreshSession() {
  try {
    const res = await fetch('/api/health');
    if (!res.ok) throw new Error('health');
    const data = await res.json();
    state.hasCookie = Boolean(data.hasCookie);
    updateAccountUI();
  } catch {
    accountLabel.textContent = '服务未连接';
    accountBtn.classList.remove('connected');
  }
}

function openCookieModal() {
  state.previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  cookieInput.value = '';
  cookieNote.textContent = '';
  cookieNote.classList.remove('ok');
  cookieClearBtn.hidden = !state.hasCookie;
  cookieClearBtn.disabled = false;
  cookieInput.placeholder = state.hasCookie ? '已保存在内存中。粘贴新的 Cookie 可替换' : 'uin=...; qqmusic_key=...; ...';
  cookieModal.hidden = false;
  document.body.classList.add('modal-open');
  window.requestAnimationFrame(() => cookieInput.focus());
}

function closeCookieModal() {
  if (cookieModal.hidden) return;
  cookieModal.hidden = true;
  document.body.classList.remove('modal-open');
  cookieInput.value = '';
  cookieNote.textContent = '';
  cookieNote.classList.remove('ok');
  if (state.previousFocus && document.contains(state.previousFocus)) {
    state.previousFocus.focus();
  }
}

function shakeModal() {
  cookieForm.classList.remove('shake');
  void cookieForm.offsetWidth;
  cookieForm.classList.add('shake');
}

async function saveCookie(event) {
  event.preventDefault();
  const value = cookieInput.value.trim();
  if (!value) {
    cookieNote.textContent = state.hasCookie ? '内存中已有 Cookie。粘贴新的值可以替换它。' : '请先粘贴 Cookie 值。';
    cookieNote.classList.remove('ok');
    shakeModal();
    cookieInput.focus();
    return;
  }
  cookieSaveBtn.disabled = true;
  cookieSaveBtn.textContent = '保存中…';
  try {
    let res;
    try {
      res = await fetch('/api/cookie', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cookie: value }),
      });
    } catch {
      throw new AppError('LOCAL_SERVER', '连接本机服务失败，请确认启动窗口仍在运行。');
    }
    if (!res.ok) throw await toAppError(res);
    state.hasCookie = true;
    updateAccountUI();
    closeCookieModal();
    showToast('Cookie 已填入，仅保存在本机内存');
    afterCredentialsChanged();
  } catch (err) {
    cookieNote.textContent = err?.message || '保存失败，请重试。';
    cookieNote.classList.remove('ok');
    shakeModal();
  } finally {
    cookieSaveBtn.disabled = false;
    cookieSaveBtn.textContent = '保存';
  }
}

async function clearCookie() {
  cookieClearBtn.disabled = true;
  cookieNote.classList.remove('ok');
  try {
    let res;
    try {
      res = await fetch('/api/cookie', { method: 'DELETE' });
    } catch {
      throw new AppError('LOCAL_SERVER', '连接本机服务失败，请确认启动窗口仍在运行。');
    }
    if (!res.ok) throw await toAppError(res);
    state.hasCookie = false;
    updateAccountUI();
    if (state.status === 'error' && state.error?.code === 'NO_STREAM') {
      state.error = { code: 'LOGIN_REQUIRED', message: 'QQ 音乐没有向匿名会话提供这首歌的音频。它可能需要登录，请点右上角“填入 Cookie”填入你的 QQ 音乐 Cookie 后重试。' };
      updateTransportUI();
    }
    closeCookieModal();
    showToast('已清除 Cookie，本机内存中不再保留');
  } catch (err) {
    cookieNote.textContent = err?.message || '清除失败，请重试。';
    cookieClearBtn.disabled = false;
  }
}

function afterCredentialsChanged() {
  if (state.view === 'entry' && state.lastLoadFailed && !state.busyLoad) {
    void loadPlaylist(playlistInput.value);
  } else if (state.view === 'player' && state.status === 'error') {
    void playCurrent();
  }
}

async function shutdownService() {
  if (state.shuttingDown) return;
  if (!window.confirm('退出本地试听服务？退出后需要重新启动才能继续使用。')) return;
  state.shuttingDown = true;
  quitBtn.disabled = true;
  try {
    let res;
    try {
      res = await fetch('/api/shutdown', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    } catch {
      throw new AppError('LOCAL_SERVER', '连接本机服务失败，服务可能已经退出。');
    }
    if (!res.ok) throw await toAppError(res);
    invalidatePlayback();
    if (!cookieModal.hidden) closeCookieModal();
    stoppedScreen.hidden = false;
    document.body.classList.add('modal-open');
  } catch (err) {
    state.shuttingDown = false;
    quitBtn.disabled = false;
    showToast(err?.message || '退出服务失败，请重试。');
  }
}

/* ------------------------------ event wiring ------------------------------ */

function bindEvents() {
  loadForm.addEventListener('submit', (event) => {
    event.preventDefault();
    void loadPlaylist(playlistInput.value);
  });
  $('changePlaylistBtn').addEventListener('click', () => {
    invalidatePlayback();
    state.status = state.playlist ? 'ready' : 'empty';
    state.error = null;
    updateTransportUI();
    showEntryView();
    playlistInput.value = state.lastPlaylistInput || '';
    setEntryHint(state.playlist ? `当前歌单「${state.playlist.title}」共 ${state.playlist.songCount} 首。粘贴其他歌单链接即可更换。` : '', '');
    playlistInput.focus();
    playlistInput.select();
  });

  trackList.addEventListener('click', (event) => {
    const btn = event.target.closest?.('button.track-row');
    if (!btn) return;
    selectTrack(Number(btn.dataset.index));
  });

  segBtns.forEach((btn) => btn.addEventListener('click', () => setMode(btn.dataset.mode)));
  climaxLengthSelect.addEventListener('change', onClimaxLengthChange);
  prevBtn.addEventListener('click', goPrev);
  nextBtn.addEventListener('click', goNext);
  playBtn.addEventListener('click', () => void togglePlay());
  errorAccountBtn.addEventListener('click', openCookieModal);
  errorRetryBtn.addEventListener('click', () => void playCurrent());
  accountBtn.addEventListener('click', openCookieModal);
  quitBtn.addEventListener('click', () => void shutdownService());
  volumeBtn.addEventListener('click', toggleMute);
  volumeSlider.addEventListener('input', () => setVolume(volumeSlider.value));

  progressEl.addEventListener('input', () => {
    if (!state.clip || !['playing', 'paused'].includes(state.status)) return;
    const total = Math.max(0.1, state.clip.end - state.clip.start);
    const offset = Math.max(0, Math.min(total, Number(progressEl.value) || 0));
    try {
      audio.currentTime = state.clip.start + offset;
    } catch {}
    updateProgress(offset, total);
  });

  audio.addEventListener('timeupdate', handleTick);
  audio.addEventListener('ended', handleTick);
  audio.addEventListener('error', () => {
    if (['playing', 'paused'].includes(state.status) && audio.error) {
      handlePlaybackError(new AppError('AUDIO_ERROR', '音频播放中断，请点击重试或换一首。'));
    }
  });
  albumCover.addEventListener('load', () => {
    const current = currentTrack();
    if (current && albumCover.dataset.mid === current.mid && albumCover.naturalWidth > 0) {
      albumArt.classList.remove('no-cover');
    }
  });
  albumCover.addEventListener('error', () => {
    albumArt.classList.add('no-cover');
  });

  if ('ResizeObserver' in window) new ResizeObserver(schedulePlayerFit).observe(playerPanelEl);
  window.addEventListener('resize', schedulePlayerFit);

  cookieInput.addEventListener('input', () => {
    if (cookieNote.textContent) cookieNote.textContent = '';
  });
  cookieForm.addEventListener('submit', saveCookie);
  cookieClearBtn.addEventListener('click', () => void clearCookie());
  document.querySelectorAll('[data-close]').forEach((el) => el.addEventListener('click', closeCookieModal));

  document.addEventListener('keydown', (event) => {
    if (!cookieModal.hidden) {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeCookieModal();
      } else if (event.key === 'Tab') {
        const focusables = Array.from(cookieForm.querySelectorAll('button, input, [tabindex]:not([tabindex="-1"])')).filter((el) => !el.hidden && !el.disabled);
        if (!focusables.length) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey || event.repeat) return;
    const target = event.target;
    if (target instanceof HTMLElement && (target.matches('input, textarea, select') || target.isContentEditable)) return;
    if (state.view !== 'player' || !state.playlist) return;
    if (event.code === 'Space') {
      event.preventDefault();
      void togglePlay();
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      goNext();
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      goPrev();
    } else if (event.code === 'KeyM') {
      event.preventDefault();
      setMode(state.mode === 'thirty' ? 'climax' : 'thirty');
    }
  });
}

async function init() {
  try {
    localStorage.removeItem('qms.lastPlaylist');
  } catch {}
  audio.volume = state.volume / 100;
  updateVolumeUI();
  updateModeUI();
  updateAccountUI();
  bindEvents();
  void refreshSession();
  playlistInput.value = '';
}

void init();
