/* =========================================================
   Pegboard Studio — Shorts Production Pipeline Frontend
   100% wired to real FastAPI endpoints (no mock data).
   ========================================================= */

const SESSION_KEY = 'shorts_studio_session_v3';
const ROUTE_KEY = 'shorts_studio_route_v1';
const UI_STATE_KEY = 'shorts_studio_ui_state_v1';
const EP_PAGE_SIZE = 10;

const PIPELINE_STAGES = [
  'Concept',
  'Scripted',
  'Prompts Generated',
  'Media Ready',
  'Ready for Assembly',
  'Scheduled for Release'
];

const state = {
  currentUser: null,
  currentRoute: localStorage.getItem(ROUTE_KEY) || 'overview',
  overview: null,
  overviewSelectedEpId: null,
  overviewActiveKpi: 'files',
  syncingFolders: false,
  episodes: [],
  epTrackerFilter: 'all',
  epTrackerSearch: '',
  epTrackerPage: 1,
  expandedTrackerEpIds: new Set(),
  toggledTrackerEpIds: new Set(),
  trackerStoryboards: {},
  renderVersions: {},
  musicVersions: {},
  prompts: [],
  promptFilters: {
    status: 'pending',
    type: 'all',
    episodeId: 'all',
    search: '',
    expandedTool: null
  },
  promptPage: 1,
  expandedEpisodeIds: new Set(),
  toggledEpisodeIds: new Set(),
  expandedPromptIds: new Set(),
  justPeggedIds: new Set(),
  lastZipReceipt: null,
  lastAssemblyResult: {},
  assemblingEpId: null,
  assemblyProgress: {},
  remixingEpId: null,
  channelLogo: { has_logo: false, filename: null, logo_url: null, version: null },
  activeModal: null,
  pendingRequests: 0,
  loaderMessages: [],
  scripts: [],
  scriptSearch: '',
  scriptCategoryFilter: 'all',
  activeScriptId: null,
  scriptEditMode: false,
  dirtyScripts: {},
  hookResults: {},
  hookBreakdownOpen: false,
  lintExpanded: false,
  titleLintResults: {},
  titleLintInputs: {},
  calendar: { cycle: '', cadence: 'Mon · Wed · Fri', optimal_slot: '18:00', scheduled_count: 0, unscheduled_count: 0, episodes: [] },
  calViewDate: null,
  calSelectedEpId: null,
  calSelectedDate: null,
  calExpandedTool: null,
  calTargetTime: '18:00',
  calDragEpId: null,
  calFreshIds: new Set(),
  calMonthAnim: false,
  trends: {
    items: [],
    watchlist: { channels: [], queries: [], region: 'IN', min_multiple: 2.0, alert_min_multiple: 2.5, auto_scan_hours: 0, display_limit: 20, email_alerts: true },
    capabilities: { yt_dlp_available: false, youtube_api_configured: false, gemini_api_configured: false },
    last_scan_at: null,
    last_scan_note: '',
    seen_count: 0,
    subtab: 'feed',
    filterSource: 'all',
    sortBy: 'shorts_top',
    minMult: 0,
    displayLimit: 20,
    search: '',
    expandedTool: null,
    scanning: false,
    lastAdapt: null
  },
  aiChats: {},
  aiPendingDrafts: {},
  aiSending: {},
  publishLog: [],
  routeSeq: 0,
  swrMode: 'network',
  lastPublishLiveSyncAt: 0,
  settings: {
    voice_markdown: '',
    voice_saved: '',
    system_status: { ffmpeg: false, yt_dlp: false, whisper: false }
  },
  notifStatus: { configured: false, smtp_server: '', smtp_port: 587, configured_email_masked: '' },
  lastExportBundle: null,
  toastTimer: null
};

const _apiGetCache = new Map();
let _badgeRefreshTimer = null;

function _invalidateApiCache() {
  _apiGetCache.clear();
}

function _cloneCachedJson(rawText, data) {
  if (typeof rawText === 'string' && rawText.length) {
    try { return JSON.parse(rawText); } catch {}
  }
  return data;
}

/* =========================================================
   UTILITIES & SVG ICONS
   ========================================================= */

function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeAttr(str) {
  return escapeHtml(str).replace(/`/g, '&#96;');
}

function resolveAssetUrl(filePath) {
  if (!filePath) return '';
  const raw = String(filePath).replace(/\\/g, '/');
  if (raw.startsWith('http://') || raw.startsWith('https://')) {
    return raw;
  }
  const clean = raw.replace(/^\/+/, '');
  const mapped = clean.startsWith('episodes/')
    ? clean.replace(/^episodes\//, 'episodes-media/')
    : clean;
  return '/' + mapped.split('/').map((seg) => encodeURIComponent(seg)).join('/');
}

function levelRatioToGain(ratio) {
  const r = Math.max(0, Number(ratio || 0));
  if (r <= 0.001) return 0;
  if (r <= 1.0) return Number(Math.pow(r, 1.65).toFixed(4));
  return Number((1.0 + (r - 1.0) * 1.35).toFixed(4));
}

function typeIconHtml(type) {
  const t = String(type || '').toLowerCase();
  if (t === 'video') {
    return '<svg class="ticon" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="6" width="13" height="12" rx="1.5" /><path d="M16 10l5-3v10l-5-3Z" /></svg>';
  }
  if (t === 'voice') {
    return '<svg class="ticon" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 10v4M9 7v10M13 4v16M17 8v8M21 11v2" /></svg>';
  }
  return '<svg class="ticon" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="1.5" /><circle cx="8.5" cy="10" r="1.5" /><path d="M4 17l5-5 4 4 3-3 5 4" /></svg>';
}

function typeLabel(type) {
  const t = String(type || '').toLowerCase();
  if (t === 'video') return 'Video';
  if (t === 'voice') return 'Voice';
  if (t === 'image') return 'Image';
  return type ? String(type) : 'Asset';
}

function bandInfo(score) {
  const n = Number(score || 0);
  if (n >= 72) return { label: 'Strong', cls: '', note: 'Strong contrast & curiosity gap inside the opening seconds.' };
  if (n >= 55) return { label: 'Workable', cls: 'mid', note: 'Solid premise; apply the weakest-link fix below to cross 72.' };
  return { label: 'Weak', cls: 'low', note: 'Tighten the spoken hook before extracting prompts.' };
}

function stageIndexForEpisode(ep) {
  const raw = String(ep?.stage || '').toLowerCase();
  if (raw.includes('scheduled') || raw.includes('published')) return 5;
  if (raw.includes('assembly') || raw.includes('assembled')) return 4;
  if (raw.includes('media ready') || raw.includes('fulfilled')) return 3;
  if (raw.includes('prompt')) return 2;
  if (raw.includes('script')) return 1;
  if (ep?.status === 'scheduled' || ep?.status === 'published') return 5;
  if (ep?.status === 'in-assembly') return 4;
  if ((ep?.total_prompts || 0) > 0 && ep?.fulfilled_prompts >= ep?.total_prompts) return 3;
  if ((ep?.total_prompts || 0) > 0) return 2;
  return 1;
}

function showToast(message, type = 'auto') {
  const stack = document.getElementById('toast-stack');
  if (!stack) return;
  const text = String(message || '').trim();
  if (!text) return;

  let resolvedType = type;
  if (resolvedType === 'auto') {
    const low = text.toLowerCase();
    if (/(failed|error|unable|blocked|missing|invalid|could not|cannot)/.test(low)) resolvedType = 'error';
    else if (/(please |select |attach |first|skipped|warning|wait)/.test(low)) resolvedType = 'warn';
    else if (/(applied|saved|attached|removed|updated|done|reset|copied|created|deleted|switched|synced|ready)/.test(low)) resolvedType = 'success';
    else resolvedType = 'info';
  }

  const icons = { success: '✓', error: '!', warn: '!', info: 'i' };
  const item = document.createElement('div');
  item.className = `toast-item is-${resolvedType}`;
  item.setAttribute('role', resolvedType === 'error' ? 'alert' : 'status');

  const iconEl = document.createElement('span');
  iconEl.className = 'toast-icon';
  iconEl.textContent = icons[resolvedType] || 'i';

  const bodyEl = document.createElement('div');
  bodyEl.className = 'toast-body';
  bodyEl.textContent = text;

  const closeEl = document.createElement('button');
  closeEl.type = 'button';
  closeEl.className = 'toast-close';
  closeEl.setAttribute('aria-label', 'Dismiss notification');
  closeEl.textContent = '×';

  let timerId = null;
  const dismiss = () => {
    clearTimeout(timerId);
    if (!item.isConnected || item.classList.contains('is-leaving')) return;
    item.classList.add('is-leaving');
    setTimeout(() => item.remove(), 190);
  };
  closeEl.addEventListener('click', dismiss);

  item.appendChild(iconEl);
  item.appendChild(bodyEl);
  item.appendChild(closeEl);
  stack.appendChild(item);

  while (stack.children.length > 4) {
    stack.firstElementChild?.remove();
  }
  timerId = setTimeout(dismiss, resolvedType === 'error' ? 5000 : 3800);
}

function _setStudioMusicControlsEnabled(hasMusic) {
  const hint = hasMusic ? '' : 'Add audio track first';
  const ids = [
    'ed-music-vol',
    'ed-music-vol-pct',
    'ed-music-start',
    'ed-music-end',
    'ed-music-fade',
    'ed-music-start-set',
    'ed-music-end-set',
  ];
  for (const id of ids) {
    const el = document.getElementById(id);
    if (!el) continue;
    el.disabled = !hasMusic;
    if (hasMusic) {
      if (id === 'ed-music-vol-pct') el.title = 'Exact music %';
      else if (id === 'ed-music-start-set' || id === 'ed-music-end-set') el.title = 'Use current audio track time';
      else el.removeAttribute('title');
    } else {
      el.title = hint;
    }
  }
  document.querySelectorAll('.studio-music-quick-btn').forEach((btn) => {
    btn.disabled = !hasMusic;
    if (hasMusic) btn.removeAttribute('title');
    else btn.title = hint;
  });
  for (const wrapId of ['studio-music-vol-field', 'studio-music-quick-row', 'studio-music-cut-section']) {
    const wrap = document.getElementById(wrapId);
    if (!wrap) continue;
    wrap.classList.toggle('is-disabled-group', !hasMusic);
    if (hasMusic) wrap.removeAttribute('title');
    else wrap.title = hint;
  }
}

function _execCopyTextareaFallback(val) {
  const activeBefore = document.activeElement;
  const ta = document.createElement('textarea');
  ta.value = val;
  ta.setAttribute('aria-hidden', 'true');
  ta.style.cssText = 'position:fixed;top:0;left:0;width:2px;height:2px;padding:0;border:0;outline:none;box-shadow:none;background:transparent;opacity:0.01;font-size:16px;';
  document.body.appendChild(ta);
  let ok = false;
  try {
    ta.focus({ preventScroll: true });
    ta.select();
    ta.setSelectionRange(0, val.length);
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  } finally {
    ta.remove();
    if (activeBefore && typeof activeBefore.focus === 'function') {
      try { activeBefore.focus({ preventScroll: true }); } catch {}
    }
  }
  return Boolean(ok);
}

async function copyText(text, label) {
  const val = String(text ?? '');
  if (!val.trim()) {
    showToast(`Nothing to copy for ${label || 'item'}`, 'error');
    return false;
  }
  let syncedOk = false;
  if (!window.isSecureContext || !navigator.clipboard?.writeText) {
    syncedOk = _execCopyTextareaFallback(val);
    if (syncedOk) {
      showToast(`${label || 'Text'} copied to clipboard`);
      return true;
    }
  }
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(val);
      showToast(`${label || 'Text'} copied to clipboard`);
      return true;
    }
  } catch {
    // Fall back to viewport textarea selection copy
  }
  if (!syncedOk && _execCopyTextareaFallback(val)) {
    showToast(`${label || 'Text'} copied to clipboard`);
    return true;
  }
  showToast('Clipboard blocked in this view — open in Chrome/Edge or press Ctrl+C', 'error');
  return false;
}

let _activeLoaders = [];

function beginLoader(label = 'Loading...') {
  const token = { id: `${Date.now()}_${Math.random()}`, label: label || 'Loading...' };
  _activeLoaders.push(token);
  const bar = document.getElementById('global-loader-bar');
  const pill = document.getElementById('global-loader-pill');
  const txt = document.getElementById('global-loader-text');
  if (bar) bar.classList.remove('hidden');
  if (pill) pill.classList.remove('hidden');
  if (txt) txt.textContent = token.label;
  return token.id;
}

function endLoader(tokenId) {
  _activeLoaders = _activeLoaders.filter((x) => x.id !== tokenId);
  const bar = document.getElementById('global-loader-bar');
  const pill = document.getElementById('global-loader-pill');
  const txt = document.getElementById('global-loader-text');
  if (_activeLoaders.length === 0) {
    if (bar) bar.classList.add('hidden');
    if (pill) pill.classList.add('hidden');
  } else if (txt) {
    txt.textContent = _activeLoaders[_activeLoaders.length - 1].label;
  }
}

function saveUiState() {
  try {
    const payload = {
      currentRoute: state.currentRoute,
      epTrackerFilter: state.epTrackerFilter,
      epTrackerSearch: state.epTrackerSearch,
      epTrackerPage: state.epTrackerPage,
      expandedTrackerEpIds: Array.from(state.expandedTrackerEpIds),
      toggledTrackerEpIds: Array.from(state.toggledTrackerEpIds),
      promptFilters: state.promptFilters,
      promptPage: state.promptPage,
      expandedEpisodeIds: Array.from(state.expandedEpisodeIds),
      toggledEpisodeIds: Array.from(state.toggledEpisodeIds),
      expandedPromptIds: Array.from(state.expandedPromptIds),
      activeScriptId: state.activeScriptId,
      scriptEditMode: state.scriptEditMode,
      scriptSearch: state.scriptSearch,
      scriptCategoryFilter: state.scriptCategoryFilter,
      trends: {
        subtab: state.trends.subtab,
        filterSource: state.trends.filterSource,
        sortBy: state.trends.sortBy,
        minMult: state.trends.minMult,
        displayLimit: state.trends.displayLimit,
        search: state.trends.search
      },
      activeModal: state.activeModal
    };
    localStorage.setItem(UI_STATE_KEY, JSON.stringify(payload));
  } catch {}
}

function loadUiState() {
  try {
    const raw = localStorage.getItem(UI_STATE_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (!saved || typeof saved !== 'object') return;
    if (saved.currentRoute) state.currentRoute = saved.currentRoute;
    if (saved.epTrackerFilter) state.epTrackerFilter = saved.epTrackerFilter;
    if (typeof saved.epTrackerSearch === 'string') state.epTrackerSearch = saved.epTrackerSearch;
    if (Number(saved.epTrackerPage) >= 1) state.epTrackerPage = Number(saved.epTrackerPage);
    if (Array.isArray(saved.expandedTrackerEpIds)) state.expandedTrackerEpIds = new Set(saved.expandedTrackerEpIds);
    if (Array.isArray(saved.toggledTrackerEpIds)) state.toggledTrackerEpIds = new Set(saved.toggledTrackerEpIds);
    if (saved.promptFilters && typeof saved.promptFilters === 'object') {
      state.promptFilters = { ...state.promptFilters, ...saved.promptFilters };
    }
    if (Number(saved.promptPage) >= 1) state.promptPage = Number(saved.promptPage);
    if (Array.isArray(saved.expandedEpisodeIds)) state.expandedEpisodeIds = new Set(saved.expandedEpisodeIds);
    if (Array.isArray(saved.toggledEpisodeIds)) state.toggledEpisodeIds = new Set(saved.toggledEpisodeIds);
    if (Array.isArray(saved.expandedPromptIds)) state.expandedPromptIds = new Set(saved.expandedPromptIds);
    if (saved.activeScriptId) state.activeScriptId = saved.activeScriptId;
    if (typeof saved.scriptEditMode === 'boolean') state.scriptEditMode = saved.scriptEditMode;
    if (typeof saved.scriptSearch === 'string') state.scriptSearch = saved.scriptSearch;
    if (typeof saved.scriptCategoryFilter === 'string') state.scriptCategoryFilter = saved.scriptCategoryFilter;
    if (saved.trends && typeof saved.trends === 'object') {
      state.trends = { ...state.trends, ...saved.trends };
    }
    if (saved.activeModal && typeof saved.activeModal === 'object') {
      state.activeModal = saved.activeModal;
    }
  } catch {}
}

async function restoreActiveModal() {
  const m = state.activeModal;
  if (!m || !m.type) return;
  try {
    if (m.type === 'edit-episode' && m.epId) {
      await openEditEpisodeModal(m.epId, { tab: m.tab || 'studio', subtab: m.subtab || 'video' });
    } else if (m.type === 'storyboard' && m.epId) {
      await openStoryboardModal(m.epId);
    } else if (m.type === 'final-video' && m.epId) {
      await openFinalVideoPreview(m.epId);
    } else if (m.type === 'youtube-upload' && m.epId) {
      await openYoutubeUploadModal(m.epId);
    } else if (m.type === 'assign-date' && m.epId) {
      openAssignDateModal(m.epId);
    } else if (m.type === 'publish-episode' && m.epId) {
      openPublishEpisodeModal(m.epId);
    } else if (m.type === 'adapt-trend' && m.trendId) {
      await openAdaptTrendModal(m.trendId);
    }
  } catch {
    state.activeModal = null;
    saveUiState();
  }
}

async function apiJson(url, options = {}) {
  const { silentLoader = false, loaderLabel = '', forceNetwork = false, ...fetchOpts } = options;
  const method = String(fetchOpts.method || 'GET').toUpperCase();
  const isGet = method === 'GET';

  if (isGet && !forceNetwork && state.swrMode === 'serve_cached' && _apiGetCache.has(url)) {
    const cached = _apiGetCache.get(url);
    return _cloneCachedJson(cached.rawText, cached.data);
  }

  const headers = new Headers(fetchOpts.headers || {});
  if (state.currentUser?.token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${state.currentUser.token}`);
  }
  fetchOpts.headers = headers;
  if (!fetchOpts.credentials) {
    fetchOpts.credentials = 'same-origin';
  }

  let tok = null;
  if (!silentLoader) {
    let label = loaderLabel;
    if (!label) {
      if (url.includes('/edits')) label = 'Applying video & audio edits...';
      else if (url.includes('/music/remix')) label = 'Updating video audio mix...';
      else if (url.includes('/assemble')) label = 'Rendering final MP4...';
      else if (url.includes('/youtube-upload')) label = 'Uploading to YouTube...';
      else if (url.includes('/trends/scan')) label = 'Scanning YouTube trends...';
      else if (url.includes('/adapt')) label = 'Generating AI trend script...';
      else if (url.includes('/ai-generate')) label = 'Rewriting script with Gemini...';
      else label = 'Loading...';
    }
    tok = beginLoader(label);
  }
  try {
    const res = await fetch(url, fetchOpts);
    const contentType = res.headers.get('content-type') || '';
    const isJson = contentType.includes('application/json');
    const rawText = isJson ? await res.text() : '';
    let data = '';
    if (isJson) {
      try { data = rawText ? JSON.parse(rawText) : {}; } catch { data = {}; }
    } else {
      data = await res.text();
    }
    if (res.status === 401 && !url.startsWith('/api/auth/')) {
      _invalidateApiCache();
      _lockStudioOnAuthFailure();
    }
    if (!res.ok) {
      const msg = (data && data.detail) || (data && data.message) || `Request failed (${res.status})`;
      throw new Error(msg);
    }
    if (isGet && isJson) {
      _apiGetCache.set(url, { rawText, data, ts: Date.now() });
    } else if (!isGet) {
      _invalidateApiCache();
    }
    return data;
  } finally {
    if (tok) endLoader(tok);
  }
}

/* =========================================================
   PRELOADER, WELCOME CANVAS & 3D TILT MOTION
   ========================================================= */

function initWelcomeExperience() {
  const root = document.documentElement;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const preloader = document.getElementById('preloader');
  const grid = document.getElementById('plGrid');
  const numEl = document.getElementById('plNum');

  const revealWelcome = () => {
    root.classList.add('live');
  };

  if (!root.classList.contains('seen') && !reduced && preloader && grid && numEl) {
    grid.innerHTML = '';
    const holes = [];
    for (let i = 0; i < 24; i++) {
      const h = document.createElement('span');
      h.className = 'pl-hole' + (i === 23 ? ' last' : '');
      grid.appendChild(h);
      holes.push(h);
    }

    let pct = 0;
    let finished = false;
    let rafId = 0;
    const duration = 1250;
    const start = performance.now();

    const finishPreloader = () => {
      if (finished) return;
      finished = true;
      cancelAnimationFrame(rafId);
      numEl.textContent = '100';
      holes.forEach((h) => h.classList.add('on'));
      sessionStorage.setItem('pegboard-welcome', '1');
      preloader.classList.add('out');
      revealWelcome();
      setTimeout(() => { preloader.hidden = true; }, 650);
    };

    const tick = (now) => {
      if (finished) return;
      const t = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - t, 2.2);
      pct = Math.round(eased * 100);
      numEl.textContent = String(pct);
      const filled = Math.floor((pct / 100) * 24);
      for (let i = 0; i < filled; i++) holes[i].classList.add('on');
      if (t >= 1) {
        setTimeout(finishPreloader, 160);
      } else {
        rafId = requestAnimationFrame(tick);
      }
    };

    rafId = requestAnimationFrame(tick);
    const onKey = (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        finishPreloader();
        window.removeEventListener('keydown', onKey);
      }
    };
    window.addEventListener('keydown', onKey);
  } else {
    if (preloader) preloader.hidden = true;
    revealWelcome();
  }

  initHoleCanvas();
  initStageTilt();
}

const _welcomeCanvasCtrl = {
  bound: false,
  rafId: 0,
  render: null
};

function initHoleCanvas() {
  const canvas = document.getElementById('holes');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (_welcomeCanvasCtrl.bound && _welcomeCanvasCtrl.render) {
    cancelAnimationFrame(_welcomeCanvasCtrl.rafId);
    _welcomeCanvasCtrl.render();
    return;
  }
  _welcomeCanvasCtrl.bound = true;

  let w = 0, h = 0, dpr = 1;
  let mouse = { x: -999, y: -999, active: false };
  const spacing = 46;

  const resize = () => {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    w = window.innerWidth;
    h = window.innerHeight;
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };

  resize();
  window.addEventListener('resize', resize);

  const onMove = (e) => {
    mouse.x = e.clientX;
    mouse.y = e.clientY;
    mouse.active = true;
  };
  const onLeave = () => { mouse.active = false; };
  window.addEventListener('pointermove', onMove, { passive: true });
  window.addEventListener('pointerleave', onLeave);

  const render = () => {
    const authPortal = document.getElementById('auth-portal');
    if (authPortal && authPortal.classList.contains('hidden')) {
      cancelAnimationFrame(_welcomeCanvasCtrl.rafId);
      return;
    }
    ctx.clearRect(0, 0, w, h);
    for (let y = spacing * 0.6; y < h; y += spacing) {
      for (let x = spacing * 0.6; x < w; x += spacing) {
        const dx = x - mouse.x;
        const dy = y - mouse.y;
        const dist = Math.hypot(dx, dy);
        const radius = mouse.active && dist < 130 ? 2.1 + (1 - dist / 130) * 2.1 : 2.0;
        const alpha = mouse.active && dist < 130 ? 0.14 + (1 - dist / 130) * 0.35 : 0.12;
        ctx.beginPath();
        ctx.arc(x, y, radius, 0, Math.PI * 2);
        ctx.fillStyle = mouse.active && dist < 72
          ? `rgba(255, 93, 59, ${alpha})`
          : `rgba(27, 46, 40, ${alpha})`;
        ctx.fill();
      }
    }
    if (!reduced) _welcomeCanvasCtrl.rafId = requestAnimationFrame(render);
  };
  _welcomeCanvasCtrl.render = render;
  render();
}

const _welcomeTiltCtrl = {
  bound: false,
  rafId: 0,
  start: null
};

function initStageTilt() {
  const stage = document.getElementById('welcome-stage');
  const rig = document.getElementById('welcome-rig');
  if (!stage || !rig || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  if (_welcomeTiltCtrl.bound && _welcomeTiltCtrl.start) {
    _welcomeTiltCtrl.start();
    return;
  }
  _welcomeTiltCtrl.bound = true;

  let tx = 0, ty = 0, cx = 0, cy = 0;

  const update = () => {
    const authPortal = document.getElementById('auth-portal');
    if (authPortal && authPortal.classList.contains('hidden')) {
      cancelAnimationFrame(_welcomeTiltCtrl.rafId);
      return;
    }
    cx += (tx - cx) * 0.08;
    cy += (ty - cy) * 0.08;
    rig.style.transform = `rotateX(${(-10 + cy * 7).toFixed(2)}deg) rotateY(${(-14 + cx * 9).toFixed(2)}deg)`;
    _welcomeTiltCtrl.rafId = requestAnimationFrame(update);
  };

  window.addEventListener('pointermove', (e) => {
    tx = (e.clientX / window.innerWidth - 0.5) * 2;
    ty = (e.clientY / window.innerHeight - 0.5) * 2;
  }, { passive: true });

  _welcomeTiltCtrl.start = () => {
    cancelAnimationFrame(_welcomeTiltCtrl.rafId);
    _welcomeTiltCtrl.rafId = requestAnimationFrame(update);
  };
  _welcomeTiltCtrl.start();
}

function runHandoffRipple(onComplete) {
  const handoff = document.getElementById('handoff');
  const grid = document.getElementById('handoff-grid');
  const statusTxt = document.getElementById('handoff-status-text');
  const barFill = document.getElementById('handoff-bar-fill');
  const stage = document.getElementById('welcome-stage');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!handoff || !grid || reduced) {
    onComplete();
    return;
  }

  if (stage) stage.classList.add('flat');
  const cellStep = 84;
  const cols = Math.ceil(window.innerWidth / cellStep) + 1;
  const rows = Math.ceil(window.innerHeight / cellStep) + 1;
  grid.style.gridTemplateColumns = `repeat(${cols}, 72px)`;
  grid.style.gap = '12px';
  handoff.classList.remove('fill', 'fade-out');
  grid.innerHTML = '';
  if (statusTxt) statusTxt.textContent = 'Unlocking YT Shorts Studio...';
  if (barFill) barFill.style.width = '0%';

  const centerR = (rows - 1) / 2;
  const centerC = (cols - 1) / 2;
  const maxDist = Math.max(1, Math.hypot(centerR, centerC));
  const frag = document.createDocumentFragment();
  let maxDelay = 0;

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const dot = document.createElement('span');
      dot.className = 'hp';
      const dist = Math.hypot(r - centerR, c - centerC);
      const delay = Math.round((dist / maxDist) * 680);
      if (delay > maxDelay) maxDelay = delay;
      dot.style.setProperty('--d', `${delay}ms`);
      frag.appendChild(dot);
    }
  }

  grid.appendChild(frag);
  handoff.classList.add('on');

  requestAnimationFrame(() => {
    if (barFill) barFill.style.width = '68%';
  });

  setTimeout(() => {
    handoff.classList.add('fill');
  }, 560);

  setTimeout(() => {
    if (statusTxt) statusTxt.textContent = 'Preparing your workspace...';
    if (barFill) barFill.style.width = '100%';
  }, 1050);

  const swapAt = Math.max(1550, maxDelay + 900);
  setTimeout(() => {
    onComplete();
    setTimeout(() => {
      requestAnimationFrame(() => {
        handoff.classList.add('fade-out');
        setTimeout(() => {
          handoff.classList.remove('on', 'fill', 'fade-out');
          grid.innerHTML = '';
          if (barFill) barFill.style.width = '0%';
          if (stage) stage.classList.remove('flat');
        }, 560);
      });
    }, 220);
  }, swapAt);
}

/* =========================================================
   AUTHENTICATION (EMAIL OTP + SECRET CREATOR VAULT)
   ========================================================= */

const _authUiState = {
  mode: 'otp',
  otpCooldownTimer: null,
  resetToken: ''
};

function _clearAuthBanners() {
  document.getElementById('auth-error-banner')?.classList.add('hidden');
  document.getElementById('auth-info-banner')?.classList.add('hidden');
}

function _showAuthError(msg) {
  const errEl = document.getElementById('auth-error-banner');
  const errTxt = document.getElementById('auth-error-text');
  document.getElementById('auth-info-banner')?.classList.add('hidden');
  if (errEl && errTxt) {
    errTxt.textContent = msg || 'Authentication failed.';
    errEl.classList.remove('hidden');
  }
}

function _showAuthInfo(msg) {
  const infoEl = document.getElementById('auth-info-banner');
  const infoTxt = document.getElementById('auth-info-text');
  document.getElementById('auth-error-banner')?.classList.add('hidden');
  if (infoEl && infoTxt) {
    infoTxt.textContent = msg || '';
    infoEl.classList.remove('hidden');
  }
}

function setAuthLoginMode(mode, preserveBanner = false) {
  _authUiState.mode = mode;
  if (!preserveBanner) _clearAuthBanners();

  const otpForm = document.getElementById('otp-login-form');
  const vaultForm = document.getElementById('creator-login-form');
  const resetForm = document.getElementById('reset-pass-form');
  const titleEl = document.getElementById('auth-card-title');
  const subEl = document.getElementById('auth-card-subtitle');
  const badgeEl = document.getElementById('auth-card-badge-text');

  otpForm?.classList.toggle('hidden', mode !== 'otp');
  vaultForm?.classList.toggle('hidden', mode !== 'vault');
  resetForm?.classList.toggle('hidden', mode !== 'reset');

  if (mode === 'vault') {
    if (titleEl) titleEl.textContent = 'Creator Vault';
    if (subEl) subEl.textContent = 'YT Shorts • Private Studio';
    if (badgeEl) badgeEl.textContent = 'Vault';
  } else if (mode === 'reset') {
    if (titleEl) titleEl.textContent = 'Update Passcode';
    if (subEl) subEl.textContent = 'YT Shorts • Vault Recovery';
    if (badgeEl) badgeEl.textContent = 'Reset';
  } else {
    if (titleEl) titleEl.textContent = 'Studio Access';
    if (subEl) subEl.textContent = 'YT Shorts • Email Verification';
    if (badgeEl) badgeEl.textContent = 'Locked';
  }
}

function toggleSecretVaultMode(e) {
  if (e) {
    e.preventDefault();
    e.stopPropagation();
  }
  const nextMode = _authUiState.mode === 'vault' ? 'otp' : 'vault';
  setAuthLoginMode(nextMode);
  if (nextMode === 'vault') {
    setTimeout(() => document.getElementById('auth-input-username')?.focus(), 40);
  } else {
    setTimeout(() => document.getElementById('auth-otp-email')?.focus(), 40);
  }
}

function _startOtpCooldown(seconds = 25) {
  const btn = document.getElementById('auth-btn-send-otp');
  if (!btn) return;
  clearInterval(_authUiState.otpCooldownTimer);
  let left = seconds;
  btn.disabled = true;
  btn.textContent = `Resend (${left}s)`;
  _authUiState.otpCooldownTimer = setInterval(() => {
    left -= 1;
    if (left <= 0) {
      clearInterval(_authUiState.otpCooldownTimer);
      btn.disabled = false;
      btn.textContent = 'Resend OTP';
    } else {
      btn.textContent = `Resend (${left}s)`;
    }
  }, 1000);
}

async function requestLoginOtp() {
  const emailEl = document.getElementById('auth-otp-email');
  const sendBtn = document.getElementById('auth-btn-send-otp');
  const email = (emailEl?.value || '').trim();
  if (!email) {
    _showAuthError('Enter your registered email first.');
    emailEl?.focus();
    return;
  }
  _clearAuthBanners();
  if (sendBtn) {
    sendBtn.disabled = true;
    sendBtn.textContent = 'Sending...';
  }
  try {
    const res = await apiJson('/api/auth/otp/request', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email })
    });
    _showAuthInfo(res.message || '6-digit OTP sent to your email.');
    _startOtpCooldown(25);
    setTimeout(() => document.getElementById('auth-otp-code')?.focus(), 50);
  } catch (err) {
    _showAuthError(err.message || 'Could not send OTP.');
    if (sendBtn) {
      sendBtn.disabled = false;
      sendBtn.textContent = 'Send OTP';
    }
  }
}

async function handleOtpLogin(e) {
  e.preventDefault();
  const email = (document.getElementById('auth-otp-email')?.value || '').trim();
  const otp = (document.getElementById('auth-otp-code')?.value || '').trim();
  const btn = document.getElementById('auth-btn-otp-login');

  _clearAuthBanners();
  if (btn) { btn.disabled = true; btn.textContent = 'Verifying...'; }

  try {
    const res = await apiJson('/api/auth/otp/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, otp })
    });
    const session = {
      ...(res.user || { name: 'Studio Producer', role: 'Executive Producer' }),
      token: res.token || ''
    };
    localStorage.setItem(SESSION_KEY, JSON.stringify(session));
    state.currentUser = session;
    runHandoffRipple(() => {
      enterDashboard(session);
    });
  } catch (err) {
    _showAuthError(err.message || 'Invalid or expired OTP.');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Unlock Studio'; }
  }
}

async function handleForgotPasscode() {
  const btn = document.getElementById('auth-btn-forgot');
  _clearAuthBanners();
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Sending link...';
  }
  try {
    const res = await apiJson('/api/auth/forgot-password', {
      method: 'POST'
    });
    _showAuthInfo(res.message || 'Passcode update link sent to your registered email.');
  } catch (err) {
    _showAuthError(err.message || 'Could not send passcode reset email.');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = 'Forgot passcode?';
    }
  }
}

function exitResetPasswordMode() {
  _authUiState.resetToken = '';
  try {
    const cleanUrl = new URL(window.location.href);
    cleanUrl.searchParams.delete('reset_token');
    window.history.replaceState({}, '', cleanUrl.pathname + cleanUrl.search + cleanUrl.hash);
  } catch {}
  setAuthLoginMode('vault');
}

async function handleResetPasswordSubmit(e) {
  e.preventDefault();
  const p1 = (document.getElementById('auth-reset-pass-1')?.value || '').trim();
  const p2 = (document.getElementById('auth-reset-pass-2')?.value || '').trim();
  const btn = document.getElementById('auth-btn-reset-save');

  _clearAuthBanners();
  if (p1.length < 4) {
    _showAuthError('Passcode must be at least 4 characters.');
    return;
  }
  if (p1 !== p2) {
    _showAuthError('Passcodes do not match.');
    return;
  }

  if (btn) { btn.disabled = true; btn.textContent = 'Updating...'; }
  try {
    const res = await apiJson('/api/auth/reset-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: _authUiState.resetToken, new_password: p1 })
    });
    document.getElementById('auth-reset-pass-1').value = '';
    document.getElementById('auth-reset-pass-2').value = '';
    exitResetPasswordMode();
    _showAuthInfo(res.message || 'Passcode updated! Unlock with your new passcode.');
  } catch (err) {
    _showAuthError(err.message || 'Could not update passcode.');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Update Passcode'; }
  }
}

async function initAuthResetLinkCheck() {
  try {
    const params = new URLSearchParams(window.location.search);
    const token = (params.get('reset_token') || '').trim();
    if (!token) return;

    const check = await apiJson(`/api/auth/reset-password/verify?token=${encodeURIComponent(token)}`, { silentLoader: true });
    if (check && check.valid) {
      _authUiState.resetToken = token;
      document.getElementById('dashboard-root')?.classList.add('hidden');
      document.getElementById('auth-portal')?.classList.remove('hidden');
      setAuthLoginMode('reset');
    } else {
      setAuthLoginMode('vault');
      _showAuthError('This passcode reset link has expired or was already used.');
    }
  } catch {}
}

function togglePasswordVisibility() {
  const inp = document.getElementById('auth-input-password');
  if (!inp) return;
  inp.type = inp.type === 'password' ? 'text' : 'password';
}

async function handleCreatorLogin(e) {
  e.preventDefault();
  const userEl = document.getElementById('auth-input-username');
  const passEl = document.getElementById('auth-input-password');
  const btn = document.getElementById('auth-btn-login');

  const username = (userEl?.value || '').trim();
  const password = passEl?.value || '';
  _clearAuthBanners();
  if (btn) { btn.disabled = true; btn.textContent = 'Unlocking...'; }

  try {
    const res = await apiJson('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password })
    });
    const session = {
      ...(res.user || { name: username, role: 'Executive Producer' }),
      token: res.token || ''
    };
    localStorage.setItem(SESSION_KEY, JSON.stringify(session));
    state.currentUser = session;
    runHandoffRipple(() => {
      enterDashboard(session);
    });
  } catch (err) {
    _showAuthError(err.message || 'Invalid studio credentials.');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Unlock Vault'; }
  }
}

async function enterDashboard(user) {
  loadUiState();
  document.getElementById('preloader')?.setAttribute('hidden', 'true');
  document.getElementById('auth-portal')?.classList.add('hidden');
  document.getElementById('dashboard-root')?.classList.remove('hidden');

  const nameEl = document.getElementById('sidebar-user-name');
  const roleEl = document.getElementById('sidebar-user-email');
  if (nameEl) nameEl.textContent = user?.name || 'Studio Producer';
  if (roleEl) roleEl.textContent = user?.role || 'Executive Producer';

  await navigateTo(state.currentRoute, true);
  if (state.currentUser) {
    await restoreActiveModal();
  }
}

let _lockingStudio = false;
function _lockStudioOnAuthFailure() {
  if (_lockingStudio) return;
  _lockingStudio = true;
  try {
    localStorage.removeItem(SESSION_KEY);
    state.currentUser = null;
    closeTopOpenModal(true);
    document.getElementById('dashboard-root')?.classList.add('hidden');
    document.getElementById('auth-portal')?.classList.remove('hidden');
    setAuthLoginMode('otp');
    const passEl = document.getElementById('auth-input-password');
    const otpEl = document.getElementById('auth-otp-code');
    if (passEl) passEl.value = '';
    if (otpEl) otpEl.value = '';
    initHoleCanvas();
    initStageTilt();
    showToast('Session expired — please unlock studio', 'warn');
  } finally {
    setTimeout(() => { _lockingStudio = false; }, 1200);
  }
}

function handleSignOut() {
  fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' }).catch(() => {});
  _invalidateApiCache();
  localStorage.removeItem(SESSION_KEY);
  localStorage.removeItem(UI_STATE_KEY);
  state.currentUser = null;
  state.activeModal = null;
  closeTopOpenModal(true);
  document.getElementById('dashboard-root')?.classList.add('hidden');
  document.getElementById('auth-portal')?.classList.remove('hidden');
  setAuthLoginMode('otp');
  const passEl = document.getElementById('auth-input-password');
  const otpEl = document.getElementById('auth-otp-code');
  if (passEl) passEl.value = '';
  if (otpEl) otpEl.value = '';
  initHoleCanvas();
  initStageTilt();
  showToast('Studio locked');
}

/* =========================================================
   NAVIGATION & MOBILE DRAWER
   ========================================================= */

function toggleMobileNav() {
  const sidebar = document.getElementById('main-sidebar');
  const backdrop = document.getElementById('mobile-nav-backdrop');
  if (!sidebar || !backdrop) return;
  const willOpen = !sidebar.classList.contains('open');
  sidebar.classList.toggle('open', willOpen);
  backdrop.classList.toggle('hidden', !willOpen);
}

function closeMobileNav() {
  document.getElementById('main-sidebar')?.classList.remove('open');
  document.getElementById('mobile-nav-backdrop')?.classList.add('hidden');
}

function scheduleBadgeRefresh(delayMs = 90) {
  clearTimeout(_badgeRefreshTimer);
  _badgeRefreshTimer = setTimeout(() => {
    refreshNavBadges();
  }, delayMs);
}

async function navigateTo(route, skipFocus = false) {
  const validRoutes = [
    'overview',
    'trend-radar',
    'script-viewer',
    'story-studio',
    'prompt-queue',
    'episode-tracker',
    'calendar',
    'publish-log',
    'settings'
  ];
  const target = validRoutes.includes(route) ? route : 'overview';
  state.currentRoute = target;
  localStorage.setItem(ROUTE_KEY, target);
  saveUiState();

  document.querySelectorAll('.nav a[data-nav-id]').forEach((a) => {
    if (a.dataset.navId === target) {
      a.setAttribute('aria-current', 'page');
    } else {
      a.removeAttribute('aria-current');
    }
  });

  await renderCurrentRoute();
  _syncMobileTopActions();
  scheduleBadgeRefresh(80);

  if (!skipFocus) {
    const main = document.getElementById('screen-content');
    if (main) main.focus({ preventScroll: true });
  }
}

async function refreshNavBadges() {
  try {
    const [overview, episodes, trendRes] = await Promise.all([
      apiJson('/api/overview', { silentLoader: true }),
      apiJson('/api/episodes?filter=all', { silentLoader: true }),
      apiJson('/api/trends', { silentLoader: true }).catch(() => null)
    ]);
    state.overview = overview;
    state.episodes = Array.isArray(episodes) ? episodes : [];

    const pBadge = document.getElementById('nav-badge-prompts');
    const eBadge = document.getElementById('nav-badge-episodes');
    const tBadge = document.getElementById('nav-badge-trends');
    const pendingCount = Number(overview?.pending_prompts_count || 0);
    if (pBadge) {
      pBadge.textContent = String(pendingCount);
      pBadge.hidden = pendingCount <= 0;
    }
    if (eBadge) {
      eBadge.textContent = String(state.episodes.length);
      eBadge.hidden = state.episodes.length <= 0;
    }
    if (tBadge && trendRes && Array.isArray(trendRes.items)) {
      const unadapted = trendRes.items.filter((x) => !x.adapted_episode_id && !x.direct_episode_id).length;
      tBadge.textContent = String(unadapted);
      tBadge.hidden = unadapted <= 0;
    }
  } catch {
    // Silent badge refresh failure so active route still renders error cleanly if needed
  }
}

function _routeDependencies(route) {
  switch (route) {
    case 'overview':
      return ['/api/overview'];
    case 'trend-radar':
      return ['/api/trends'];
    case 'script-viewer':
      return ['/api/scripts'];
    case 'story-studio':
      return ['/api/story-studio/series'];
    case 'prompt-queue': {
      const { status, episodeId, search } = state.promptFilters;
      const params = new URLSearchParams();
      if (status) params.set('status', status);
      if (episodeId) params.set('episode_id', episodeId);
      if (search) params.set('search', search);
      return [`/api/prompts?${params.toString()}`, '/api/episodes?filter=all'];
    }
    case 'episode-tracker':
      return [`/api/episodes?filter=${encodeURIComponent(state.epTrackerFilter || 'all')}`];
    case 'calendar':
      return ['/api/calendar'];
    case 'publish-log':
      return ['/api/publish-log?refresh=false', '/api/episodes?filter=all'];
    case 'settings':
      return ['/api/settings', '/api/notifications/status'];
    default:
      return ['/api/overview'];
  }
}

async function _executeRouteRenderer(route, container) {
  switch (route) {
    case 'overview':
      await renderOverview(container);
      break;
    case 'trend-radar':
      await renderTrendRadar(container);
      break;
    case 'prompt-queue':
      await renderPromptQueue(container);
      break;
    case 'episode-tracker':
      await renderEpisodeTracker(container);
      break;
    case 'script-viewer':
      await renderScriptViewer(container);
      break;
    case 'story-studio':
      await renderStoryStudio(container);
      break;
    case 'calendar':
      await renderCalendar(container);
      break;
    case 'publish-log':
      await renderPublishLog(container, false);
      break;
    case 'settings':
      await renderSettings(container);
      break;
    default:
      await renderOverview(container);
  }
}

async function renderCurrentRoute() {
  const container = document.getElementById('screen-content');
  if (!container) return;

  const targetRoute = state.currentRoute;
  const mySeq = ++state.routeSeq;
  const deps = _routeDependencies(targetRoute);
  const allCached = deps.length > 0 && deps.every((u) => _apiGetCache.has(u));

  if (allCached) {
    const prevRawMap = new Map(deps.map((u) => [u, _apiGetCache.get(u)?.rawText || '']));
    state.swrMode = 'serve_cached';
    try {
      await _executeRouteRenderer(targetRoute, container);
      container.dataset.loadedRoute = targetRoute;
    } finally {
      state.swrMode = 'network';
    }

    // Revalidate quietly in background without blocking UI
    Promise.all(
      deps.map((u) => apiJson(u, { silentLoader: true, forceNetwork: true }).catch(() => null))
    ).then(async () => {
      if (state.routeSeq !== mySeq || state.currentRoute !== targetRoute) return;
      const changed = deps.some((u) => (_apiGetCache.get(u)?.rawText || '') !== prevRawMap.get(u));
      if (!changed) return;
      const activeEl = document.activeElement;
      if (document.querySelector('.is-dragging')) return;
      if (activeEl && container.contains(activeEl) && /^(INPUT|TEXTAREA|SELECT)$/.test(activeEl.tagName)) {
        return;
      }
      state.swrMode = 'serve_cached';
      try {
        await _executeRouteRenderer(targetRoute, container);
      } finally {
        state.swrMode = 'network';
      }
    });
    return;
  }

  if (container.dataset.loadedRoute !== targetRoute) {
    container.innerHTML = `<div class="route-loader"><span class="ui-spinner"></span><span>Loading ${escapeHtml(targetRoute.replace('-', ' '))}...</span></div>`;
  }

  try {
    await _executeRouteRenderer(targetRoute, container);
    if (state.routeSeq === mySeq) {
      container.dataset.loadedRoute = targetRoute;
    }
  } catch (err) {
    if (state.routeSeq !== mySeq) return;
    container.innerHTML = `
      <div class="page-head">
        <div>
          <h1>Unable to load view</h1>
          <p class="sub">${escapeHtml(err.message)}</p>
        </div>
        <button type="button" class="btn" onclick="renderCurrentRoute()">Retry</button>
      </div>
    `;
  }
}

/* =========================================================
   SCREEN 1: OVERVIEW
   ========================================================= */

async function renderOverview(container) {
  const overview = await apiJson('/api/overview');
  state.overview = overview;

  const pending = Number(overview.pending_prompts_count || 0);
  const breakdownText = overview.pending_breakdown || 'All queued prompts fulfilled';
  const activeCount = Number(overview.in_progress_count || 0);
  const activeBreakdown = overview.active_breakdown || 'Tracked in workspace data/episodes.json';
  const totalEpisodes = Number(overview.total_episodes_count || activeCount);

  const rawNext = overview.next_scheduled;
  const nextSched = rawNext && typeof rawNext === 'object'
    ? (rawNext.scheduled_date || rawNext.target_day || rawNext.id || 'Scheduled')
    : (rawNext || 'Unscheduled');
  const nextSchedShort = nextSched === 'Unscheduled'
    ? '—'
    : (/^\d{4}-\d{2}-\d{2}/.test(String(nextSched)) ? String(nextSched).slice(5, 10).replace('-', '/') : String(nextSched));
  const nextNote = rawNext && typeof rawNext === 'object'
    ? `${rawNext.id} — ${rawNext.title || ''}`
    : 'Pick a slot in Calendar';
  const activeKpi = ['files', 'videos', 'sched'].includes(state.overviewActiveKpi) ? state.overviewActiveKpi : 'files';
  state.overviewActiveKpi = activeKpi;

  const workbench = Array.isArray(overview.active_workbench) ? overview.active_workbench : [];
  const recentPublished = Array.isArray(overview.recent_published) ? overview.recent_published : [];

  if (!state.overviewSelectedEpId || !workbench.some((e) => e.id === state.overviewSelectedEpId)) {
    state.overviewSelectedEpId = workbench[0]?.id || null;
  }
  const spotEp = workbench.find((e) => e.id === state.overviewSelectedEpId) || workbench[0] || null;

  let spotlightHtml = `
    <div style="padding:var(--s5);">
      <div class="calm" style="padding:0;">
        <div class="pegrow"><i></i><i></i><i></i><i></i><i></i><i></i></div>
        <p><strong>No episode in progress.</strong> Create a new Short to get started.</p>
        <button type="button" class="btn btn-primary btn-small" onclick="openCreateEpisodeModal()">+ New Short</button>
      </div>
    </div>
  `;

  if (spotEp) {
    const curIdx = stageIndexForEpisode(spotEp);
    const total = Number(spotEp.total_prompts || 0);
    const done = Number(spotEp.fulfilled_prompts || 0);
    const isMediaComplete = total > 0 && done >= total;

    let primaryBtnHtml = '';
    if (total === 0) {
      primaryBtnHtml = `<button type="button" class="btn btn-primary btn-small" data-eid="${escapeAttr(spotEp.id)}" onclick="openScriptByEpisode(this.dataset.eid)">Open Script &amp; Create Prompts →</button>`;
    } else if (!isMediaComplete) {
      primaryBtnHtml = `<button type="button" class="btn btn-primary btn-small" data-eid="${escapeAttr(spotEp.id)}" onclick="focusEpisodeInQueue(this.dataset.eid)">Upload Files (${done}/${total}) →</button>`;
    } else if (!spotEp.output_file) {
      primaryBtnHtml = `<button type="button" class="btn btn-primary btn-small" data-eid="${escapeAttr(spotEp.id)}" onclick="openTrackerForEpisode(this.dataset.eid)">Create Final Video →</button>`;
    } else {
      primaryBtnHtml = `<button type="button" class="btn btn-primary btn-small" data-eid="${escapeAttr(spotEp.id)}" onclick="openTrackerForEpisode(this.dataset.eid)">Open Video Studio →</button>`;
    }

    spotlightHtml = `
      <div class="ov-card-head">
        <div>
          <span style="font-size:0.74rem; font-family:var(--font-mono); color:var(--ink-muted); font-weight:700;">${escapeHtml(spotEp.id)}</span>
          <h2 style="font-size:1rem;">${escapeHtml(spotEp.title)}</h2>
        </div>
        <div style="display:flex; align-items:center; gap:8px;">
          ${workbench.length > 1 ? `
            <select aria-label="Switch preview episode" onchange="selectOverviewEpisode(this.value)" style="padding:3px 6px; font-size:0.78rem;">
              ${workbench.map((e) => `<option value="${escapeAttr(e.id)}" ${e.id === spotEp.id ? 'selected' : ''}>${escapeHtml(e.id)}</option>`).join('')}
            </select>
          ` : ''}
          <span class="spec-chip">${escapeHtml(spotEp.stage || 'Active')}</span>
        </div>
      </div>
      <div class="ov-spotlight-body">
        ${spotEp.output_file ? `
          <div class="ov-spotlight-video">
            <video controls playsinline preload="metadata" src="${escapeAttr(resolveAssetUrl(spotEp.output_file))}"></video>
          </div>
        ` : `
          <div style="padding:12px; background:var(--paper-2); border:1px dashed var(--line-strong); border-radius:var(--radius); font-size:0.84rem;">
            <strong>${done} of ${total} media stems ready</strong>
            <div style="color:var(--ink-muted); margin-top:2px;">${escapeHtml(spotEp.topic || spotEp.angle || '')}</div>
          </div>
        `}

        <ol class="strip" aria-label="Spotlight production stage" style="padding:4px 0;">
          ${PIPELINE_STAGES.map((st, idx) => {
            const cls = idx < curIdx ? 'done' : idx === curIdx ? 'current' : '';
            return `<li class="${cls}" style="flex:1 0 46px;"><span class="peg-dot"></span><span class="stage" style="font-size:0.7rem;">${escapeHtml(st.split(' ')[0])}</span></li>`;
          }).join('')}
        </ol>

        <div style="display:flex; flex-direction:column; gap:8px;">
          ${primaryBtnHtml}
          <div style="display:flex; gap:8px; flex-wrap:wrap;">
            ${done > 0 ? `<button type="button" class="btn btn-small" data-eid="${escapeAttr(spotEp.id)}" onclick="openStoryboardModal(this.dataset.eid)">Preview Stems</button>` : ''}
            <button type="button" class="btn btn-small" data-eid="${escapeAttr(spotEp.id)}" onclick="focusEpisodeInQueue(this.dataset.eid)">Queue</button>
            <button type="button" class="btn btn-small" data-eid="${escapeAttr(spotEp.id)}" onclick="openScriptByEpisode(this.dataset.eid)">Script</button>
            <button type="button" class="btn btn-small" data-eid="${escapeAttr(spotEp.id)}" onclick="openAssignDateModal(this.dataset.eid)">Schedule</button>
          </div>
        </div>
      </div>
    `;
  }

  container.innerHTML = `
    <div class="page-head" style="margin-bottom:var(--s4);">
      <div>
        <h1>Home</h1>
        <p class="sub">See what needs files, what is ready to build, and your upcoming schedule.</p>
      </div>
      <div class="head-acts ov-desktop-sync">
        <button type="button" class="btn btn-small" onclick="syncPipelineFromDisk()">Refresh Folders</button>
      </div>
    </div>

    <div class="ov-kpis" id="ov-kpis">
      <div class="ov-kpi" role="button" tabindex="0" data-kpi="files" data-route="prompt-queue" aria-expanded="${activeKpi === 'files' ? 'true' : 'false'}" onclick="handleOverviewKpiClick('files', 'prompt-queue', event)" onkeydown="handleOverviewKpiKey(event, 'files', 'prompt-queue')">
        <div class="ov-kpi-main">
          <div class="k-label"><span class="k-label-full">Files Needed</span><span class="k-label-short">Files</span></div>
          <div class="k-num"><span class="k-num-full">${pending}</span><span class="k-num-short">${pending}</span></div>
          <div class="k-note" title="${escapeAttr(breakdownText)}">${escapeHtml(breakdownText)}</div>
        </div>
        <button type="button" class="k-arrow" onclick="event.stopPropagation(); navigateTo('prompt-queue')">Prompts →</button>
      </div>

      <div class="ov-kpi teal" role="button" tabindex="0" data-kpi="videos" data-route="episode-tracker" aria-expanded="${activeKpi === 'videos' ? 'true' : 'false'}" onclick="handleOverviewKpiClick('videos', 'episode-tracker', event)" onkeydown="handleOverviewKpiKey(event, 'videos', 'episode-tracker')">
        <div class="ov-kpi-main">
          <div class="k-label"><span class="k-label-full">Videos in Progress</span><span class="k-label-short">Videos</span></div>
          <div class="k-num"><span class="k-num-full">${activeCount}</span><span class="k-num-short">${activeCount}</span></div>
          <div class="k-note" title="${escapeAttr(activeBreakdown)}">${escapeHtml(activeBreakdown)}</div>
        </div>
        <button type="button" class="k-arrow" onclick="event.stopPropagation(); navigateTo('episode-tracker')">My Videos →</button>
      </div>

      <div class="ov-kpi coral sm-num" role="button" tabindex="0" data-kpi="sched" data-route="calendar" aria-expanded="${activeKpi === 'sched' ? 'true' : 'false'}" onclick="handleOverviewKpiClick('sched', 'calendar', event)" onkeydown="handleOverviewKpiKey(event, 'sched', 'calendar')">
        <div class="ov-kpi-main">
          <div class="k-label"><span class="k-label-full">Next Scheduled</span><span class="k-label-short">Sched</span></div>
          <div class="k-num"><span class="k-num-full">${escapeHtml(nextSched)}</span><span class="k-num-short">${escapeHtml(nextSchedShort)}</span></div>
          <div class="k-note" title="${escapeAttr(nextNote)}">${escapeHtml(nextNote)}</div>
        </div>
        <button type="button" class="k-arrow" onclick="event.stopPropagation(); navigateTo('calendar')">Schedule →</button>
      </div>
    </div>

    <section class="ov-card ov-preview-solo" aria-label="Episode preview">
      ${spotlightHtml}
    </section>

    ${recentPublished.length ? `
      <div class="home-section-head">
        <h2 style="font-size:1.05rem;">Recently Published (Latest ${Math.min(5, recentPublished.length)})</h2>
        <button type="button" class="link-btn" onclick="navigateTo('publish-log')">Full Publish Log →</button>
      </div>
      <div class="tablewrap">
        <table>
          <thead>
            <tr>
              <th>Date</th>
              <th>Episode</th>
              <th>Platform</th>
              <th>Views</th>
              <th>Watch Time</th>
              <th>Link</th>
            </tr>
          </thead>
          <tbody>
            ${recentPublished.slice(0, 5).map((r) => `
              <tr>
                <td class="mono">${escapeHtml(r.date || r.published_at || '—')}</td>
                <td><strong>${escapeHtml(r.episode_id || '')}</strong> · ${escapeHtml(r.title || '')}</td>
                <td><span class="spec-chip">${escapeHtml(r.platform || 'YouTube Shorts')}</span></td>
                <td>
                  <strong>${escapeHtml(r.views ?? '—')}</strong>
                  ${r.likes ? `<div style="font-size:0.72rem; color:var(--ink-muted);">${escapeHtml(r.likes)} likes</div>` : ''}
                </td>
                <td>
                  <strong>${escapeHtml(r.watch_minutes || r.avg_view_pct || '—')}</strong>
                  ${r.watch_minutes && r.avg_view_pct && r.avg_view_pct !== '—' ? `<div style="font-size:0.72rem; color:var(--ink-muted);">${escapeHtml(r.avg_view_pct)} avg</div>` : ''}
                </td>
                <td>${r.url ? `<a class="link-btn" href="${escapeAttr(r.url)}" target="_blank" rel="noopener">Watch ↗</a>` : '—'}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    ` : ''}
  `;

  if (recentPublished.length > 0 && (Date.now() - state.lastPublishLiveSyncAt) > 120000) {
    state.lastPublishLiveSyncAt = Date.now();
    apiJson('/api/publish-log?refresh=true', { silentLoader: true, forceNetwork: true })
      .then((freshLog) => {
        if (!Array.isArray(freshLog) || state.currentRoute !== 'overview') return;
        const freshTop5 = freshLog.slice(0, 5);
        if (JSON.stringify(freshTop5) !== JSON.stringify(recentPublished.slice(0, 5))) {
          _apiGetCache.delete('/api/overview');
          renderOverview(document.getElementById('screen-content'));
        }
      })
      .catch(() => {});
  }
}

function selectOverviewKpi(kpiKey) {
  state.overviewActiveKpi = kpiKey;
  const row = document.getElementById('ov-kpis');
  if (!row) return;
  row.querySelectorAll('.ov-kpi').forEach((card) => {
    const isMatch = card.dataset.kpi === kpiKey;
    card.setAttribute('aria-expanded', isMatch ? 'true' : 'false');
  });
}

function handleOverviewKpiClick(kpiKey, route, event) {
  if (event && event.target && event.target.closest('.k-arrow')) return;
  if (window.innerWidth > 960) {
    navigateTo(route);
    return;
  }
  const row = document.getElementById('ov-kpis');
  const card = row?.querySelector(`.ov-kpi[data-kpi="${kpiKey}"]`);
  const isExpanded = card ? card.getAttribute('aria-expanded') === 'true' : state.overviewActiveKpi === kpiKey;
  if (!isExpanded) {
    selectOverviewKpi(kpiKey);
    return;
  }
  navigateTo(route);
}

function handleOverviewKpiKey(event, kpiKey, route) {
  if (!event || (event.key !== 'Enter' && event.key !== ' ')) return;
  if (event.target && event.target.closest('.k-arrow')) return;
  event.preventDefault();
  handleOverviewKpiClick(kpiKey, route, event);
}

function selectOverviewEpisode(epId) {
  state.overviewSelectedEpId = epId;
  renderOverview(document.getElementById('screen-content'));
}

function openTrackerForEpisode(epId) {
  state.epTrackerFilter = 'all';
  state.epTrackerSearch = '';
  state.toggledTrackerEpIds.add(epId);
  state.expandedTrackerEpIds.add(epId);
  delete state.trackerStoryboards[epId];
  navigateTo('episode-tracker');
}

async function syncPipelineFromDisk() {
  state.syncingFolders = true;
  _syncMobileTopActions();
  try {
    const res = await apiJson('/api/episodes/sync', { method: 'POST' });
    showToast(`Synced ${res.synced_episodes ?? 0} episode(s) from disk`);
    await refreshNavBadges();
    await renderCurrentRoute();
  } catch (err) {
    showToast(err.message);
  } finally {
    state.syncingFolders = false;
    _syncMobileTopActions();
  }
}

/* =========================================================
   SCREEN 2: VIRAL TREND RADAR (SCANNER + LINK ANALYZER + WATCHLIST)
   ========================================================= */

function _syncMobileTopActions() {
  const bar = document.getElementById('mob-bar-acts');
  const syncWrap = document.getElementById('mob-act-sync');
  const scanWrap = document.getElementById('mob-act-scan');
  const newWrap = document.getElementById('mob-act-new');
  const syncLbl = document.getElementById('mob-sync-lbl');
  const scanLbl = document.getElementById('mob-scan-lbl');
  const newLbl = document.getElementById('mob-new-lbl');
  const syncBtn = document.getElementById('mob-sync-folders-btn');
  const scanBtn = document.getElementById('mob-scan-trends-btn');
  if (!bar || !newWrap) return;

  const onOverview = state.currentRoute === 'overview';
  const onTrends = state.currentRoute === 'trend-radar';
  if (syncWrap) {
    syncWrap.classList.toggle('hidden', !onOverview);
    syncWrap.classList.toggle('is-open', Boolean(onOverview && state.syncingFolders));
  }
  if (scanWrap) {
    scanWrap.classList.toggle('hidden', !onTrends);
    scanWrap.classList.toggle('is-open', Boolean(onTrends && state.trends.scanning));
  }
  bar.classList.remove('has-open');
  newWrap.classList.remove('is-open');

  if (syncLbl) {
    syncLbl.textContent = state.syncingFolders ? 'Syncing...' : 'Refresh';
  }
  if (syncBtn) {
    syncBtn.disabled = Boolean(state.syncingFolders);
  }
  if (scanLbl) {
    scanLbl.textContent = state.trends.scanning ? 'Scanning...' : 'Scan';
  }
  if (scanBtn) {
    scanBtn.disabled = Boolean(state.trends.scanning);
  }
  if (newLbl) {
    newLbl.textContent = onTrends ? 'New' : 'New Short';
  }
}

function handleMobActionClick(kind) {
  if (kind === 'scan') {
    triggerTrendScan();
  } else if (kind === 'sync') {
    syncPipelineFromDisk();
  } else {
    openCreateEpisodeModal();
  }
}

function selectTrendNavTab(subtabName, sourceName = null) {
  state.trends.subtab = subtabName;
  if (sourceName !== null) {
    state.trends.filterSource = sourceName;
  }
  saveUiState();
  renderTrendRadar(document.getElementById('screen-content'), true);
}

let _trOutsideBound = false;
function _bindTrendCompactOutsideClick() {
  if (_trOutsideBound) return;
  _trOutsideBound = true;
  document.addEventListener('pointerdown', (e) => {
    const bar = document.getElementById('tr-compact-bar');
    if (!bar || !state.trends.expandedTool) return;
    if (bar.contains(e.target)) return;
    if (state.trends.expandedTool === 'search' && (state.trends.search || '').trim()) return;
    toggleTrendCompactTool(null);
  });
}

function toggleTrendCompactTool(toolName) {
  const next = (!toolName || state.trends.expandedTool === toolName) ? null : toolName;
  state.trends.expandedTool = next;
  const bar = document.getElementById('tr-compact-bar');
  if (!bar) return;
  bar.classList.toggle('has-active', Boolean(next));
  bar.querySelectorAll('.tr-tool-item[data-tool]').forEach((el) => {
    const isOpen = el.dataset.tool === next;
    el.classList.toggle('is-open', isOpen);
    const chip = el.querySelector('.tr-tool-chip');
    if (chip) chip.setAttribute('aria-expanded', String(isOpen));
  });
  if (next) {
    setTimeout(() => {
      const target = bar.querySelector(`.tr-tool-item[data-tool="${next}"] select, .tr-tool-item[data-tool="${next}"] input`);
      if (target) target.focus({ preventScroll: true });
    }, 60);
  }
}

let trendSearchTimer = null;
function debouncedTrendSearch(val, source = 'mobile') {
  state.trends.search = val;
  if (source === 'mobile') {
    state.trends.expandedTool = 'search';
  }
  clearTimeout(trendSearchTimer);
  trendSearchTimer = setTimeout(async () => {
    await renderTrendRadar(document.getElementById('screen-content'), true);
    const targetId = source === 'desktop' ? 'trend-search-desktop' : 'trend-search-mobile';
    const inp = document.getElementById(targetId) || document.getElementById('trend-search-desktop') || document.getElementById('trend-search-mobile');
    if (inp) {
      inp.focus();
      inp.setSelectionRange(inp.value.length, inp.value.length);
    }
  }, 180);
}

function formatCompactViews(n) {
  const num = Number(n || 0);
  if (!num) return '—';
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(1)}M`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(1)}K`;
  return String(num);
}

function sourceBadgeLabel(src) {
  const map = {
    watchlist_outlier: 'Creator Outlier',
    youtube_most_popular: 'YT Trending',
    niche_search: 'Niche Surge',
    manual_link: 'Analyzed Link',
    manual_idea: 'Manual Concept'
  };
  return map[src] || 'Trend';
}

function isShortTrendItem(item) {
  const dur = Number(item?.duration_sec || 0);
  const url = String(item?.url || '').toLowerCase();
  return (dur > 0 && dur <= 65) || url.includes('/shorts/');
}

async function renderTrendRadar(container, skipFetch = false) {
  if (!skipFetch) {
    const res = await apiJson('/api/trends');
    state.trends.items = Array.isArray(res.items) ? res.items : [];
    state.trends.watchlist = res.watchlist || state.trends.watchlist;
    if (res.watchlist && res.watchlist.display_limit !== undefined) {
      state.trends.displayLimit = Number(res.watchlist.display_limit);
    }
    state.trends.capabilities = res.capabilities || state.trends.capabilities;
    state.trends.last_scan_at = res.last_scan_at || null;
    state.trends.last_scan_note = res.last_scan_note || '';
    state.trends.seen_count = Number(res.seen_count || 0);
  }

  const { items, watchlist, capabilities, seen_count, subtab, filterSource, sortBy, minMult, displayLimit, search, scanning, expandedTool } = state.trends;
  const q = (search || '').trim().toLowerCase();
  const activeTool = expandedTool || (q ? 'search' : null);
  const sortLabelMap = {
    shorts_top: 'Shorts',
    views_desc: 'Views',
    multiple_desc: 'Viral x',
    newest: 'Newest'
  };
  const activeLimit = Number(displayLimit ?? watchlist.display_limit ?? 20);
  const sortChipLabel = sortLabelMap[sortBy || 'shorts_top'] || 'Sort';
  const multChipLabel = minMult > 0 ? `${minMult}x+` : 'Score';
  const limitChipLabel = activeLimit === 0 ? 'All' : `Top ${activeLimit}`;
  const searchChipLabel = q ? `"${q.slice(0, 8)}${q.length > 8 ? '…' : ''}"` : 'Search';
  const activeSourceFilter = ['all', 'youtube_most_popular', 'manual', 'direct_edited'].includes(filterSource)
    ? filterSource
    : 'all';
  const mainFeedItems = items.filter((item) => !item.direct_episode_id);
  const directEditedItems = items.filter((item) => Boolean(item.direct_episode_id));

  const filtered = items.filter((item) => {
    if (activeSourceFilter === 'direct_edited') {
      if (!item.direct_episode_id) return false;
    } else {
      if (item.direct_episode_id) return false;
      if (activeSourceFilter === 'manual' && item.source !== 'manual_link' && item.source !== 'manual_idea') return false;
      if (activeSourceFilter === 'youtube_most_popular' && item.source !== 'youtube_most_popular') return false;
    }
    if (minMult > 0 && Number(item.multiple || 0) < minMult) return false;
    if (q) {
      const hay = `${item.title || ''} ${item.channel || ''} ${item.formula || ''} ${item.audio_cue || ''} ${item.why_it_worked || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  filtered.sort((a, b) => {
    const mode = sortBy || 'shorts_top';
    const av = Number(a.views || 0), bv = Number(b.views || 0);
    const am = Number(a.multiple || 0), bm = Number(b.multiple || 0);
    if (mode === 'views_desc') {
      if (bv !== av) return bv - av;
      return bm - am;
    }
    if (mode === 'multiple_desc') {
      if (bm !== am) return bm - am;
      return bv - av;
    }
    if (mode === 'newest') {
      return String(b.discovered_at || '').localeCompare(String(a.discovered_at || ''));
    }
    // Default 'shorts_top': Shorts first ordered by highest views (110M+ at very top), then Videos by views
    const as = isShortTrendItem(a) ? 0 : 1;
    const bs = isShortTrendItem(b) ? 0 : 1;
    if (as !== bs) return as - bs;
    if (bv !== av) return bv - av;
    return bm - am;
  });

  const shownItems = (activeLimit > 0) ? filtered.slice(0, activeLimit) : filtered;
  const hiddenByLimit = Math.max(0, filtered.length - shownItems.length);

  const spikesCount = items.filter((x) => Number(x.multiple || 0) >= Number(watchlist.alert_min_multiple || 2.5)).length;
  const adaptedCount = items.filter((x) => Boolean(x.adapted_episode_id)).length;

  let bodyHtml = '';
  if (subtab === 'analyze') {
    bodyHtml = `
      <div class="tr-two-col">
        <section class="settings-card">
          <div class="settings-card-head">
            <h2 style="font-size:1.08rem;">Analyze Viral Link or Trend Idea</h2>
            <span class="spec-chip">${capabilities.yt_dlp_available ? 'Auto URL Inspect On' : 'Manual Mode'}</span>
          </div>
          <p class="lead">Paste any YouTube Short, Instagram Reel URL, or describe a viral song/meme format to break it down and generate your own adapted Short script.</p>
          <form id="trend-analyze-form" onsubmit="submitAnalyzeTrend(event)" style="display:flex; flex-direction:column; gap:12px;">
            <div class="field">
              <label for="tr-url-input">Reference URL (YouTube / Instagram / Optional)</label>
              <input type="url" id="tr-url-input" placeholder="https://www.youtube.com/shorts/... or https://www.instagram.com/reel/..." />
            </div>
            <div class="field">
              <label for="tr-title-input">Trend Name / Hook Idea</label>
              <input type="text" id="tr-title-input" placeholder="e.g. Village Batman walking in slow-mo with Sajaan Sajaan vibe" />
            </div>
            <div class="mob-stack-grid" style="display:grid; grid-template-columns:1fr 1fr; gap:12px;">
              <div class="field">
                <label for="tr-audio-input">Trending Song / Audio Cue</label>
                <input type="text" id="tr-audio-input" placeholder="e.g. Sajaan Sajaan remix beat" />
              </div>
              <div class="field">
                <label for="tr-channel-input">Source / Platform</label>
                <input type="text" id="tr-channel-input" placeholder="e.g. Instagram Reels / Creator" />
              </div>
            </div>
            <div class="field">
              <label for="tr-twist-input">What Made It Viral &amp; Your 10% Twist</label>
              <textarea id="tr-twist-input" rows="3" placeholder="e.g. Keep the dramatic village walk silhouette + nostalgic beat drop, reveal a relatable twist at 0:08..."></textarea>
            </div>
            <div style="display:flex; gap:10px; flex-wrap:wrap; align-items:center;">
              <button type="submit" id="btn-analyze-submit" class="btn btn-primary">Analyze &amp; Save to Radar</button>
              <button type="button" id="btn-analyze-adapt-submit" class="btn" onclick="submitAnalyzeTrend(event, true)">Analyze &amp; Adapt Script Immediately →</button>
            </div>
          </form>
        </section>

        <section class="settings-card">
          <div class="settings-card-head">
            <h2 style="font-size:1.05rem;">How the 90/10 Viral Framework Works</h2>
          </div>
          <div class="tr-why">
            <strong>1. Spot Velocity Early:</strong> Watchlist channels are ranked by multiples over their own median views (via <code>swipe.py</code>), so breakout outliers stand out immediately.
          </div>
          <div class="tr-why">
            <strong>2. Keep 90% Proven Structure:</strong> Retain the scroll-stopping first 2 seconds, audio beat timing, and emotional turn that already drove reach.
          </div>
          <div class="tr-why">
            <strong>3. Swap 10% Creative Identity:</strong> Rewrite dialogue through your <code>voice.md</code> profile and drop straight into Script Studio + Prompt Queue.
          </div>
        </section>
      </div>
    `;
  } else if (subtab === 'watchlist') {
    const chList = Array.isArray(watchlist.channels) ? watchlist.channels : [];
    const qList = Array.isArray(watchlist.queries) ? watchlist.queries : [];
    bodyHtml = `
      <div class="tr-two-col">
        <section class="settings-card">
          <div class="settings-card-head">
            <h2 style="font-size:1.08rem;">Monitored Creators &amp; Niche Searches</h2>
            <span class="spec-chip">${chList.length} channels · ${qList.length} queries</span>
          </div>

          <form onsubmit="addWatchlistChannel(event)" style="display:flex; gap:8px; flex-wrap:wrap;">
            <input type="text" id="wl-ch-name" placeholder="Name (e.g. Tingman)" style="flex:1 1 130px; min-width:0;" required />
            <input type="text" id="wl-ch-url" placeholder="YouTube @handle or channel URL" style="flex:2 1 160px; min-width:0;" required />
            <button type="submit" class="btn btn-small btn-primary">+ Channel</button>
          </form>

          <div style="display:flex; flex-direction:column; gap:6px;">
            ${chList.length ? chList.map((ch, idx) => `
              <div class="tr-watch-row">
                <div>
                  <strong>${escapeHtml(ch.name)}</strong>
                  <div style="font-size:0.75rem; color:var(--ink-muted); font-family:var(--font-mono);">${escapeHtml(ch.url)}</div>
                </div>
                <button type="button" class="link-btn" style="color:var(--coral);" onclick="removeWatchlistChannel(${idx})">Remove</button>
              </div>
            `).join('') : '<div style="font-size:0.84rem; color:var(--ink-muted);">No channels monitored yet. Add a YouTube @handle above.</div>'}
          </div>

          <div style="border-top:1px solid var(--line); padding-top:12px; margin-top:4px;">
            <form onsubmit="addWatchlistQuery(event)" style="display:flex; gap:8px; flex-wrap:wrap; margin-bottom:8px;">
              <input type="text" id="wl-query-input" placeholder="Add niche keyword (e.g. hindi song meme shorts)" style="flex:1 1 160px; min-width:0;" required />
              <button type="submit" class="btn btn-small">+ Search Topic</button>
            </form>
            <div style="display:flex; flex-wrap:wrap; gap:6px;">
              ${qList.map((qText, idx) => `
                <span class="spec-chip" style="display:inline-flex; align-items:center; gap:6px;">
                  ${escapeHtml(qText)}
                  <button type="button" style="border:0; background:none; color:var(--coral); font-weight:700; padding:0 2px;" onclick="removeWatchlistQuery(${idx})" title="Remove">×</button>
                </span>
              `).join('')}
            </div>
          </div>
        </section>

        <section class="settings-card">
          <div class="settings-card-head">
            <h2 style="font-size:1.08rem;">Scanner &amp; Gmail Spike Alerts</h2>
          </div>
          <form onsubmit="saveWatchlistSettings(event)" style="display:flex; flex-direction:column; gap:12px;">
            <div class="mob-stack-grid" style="display:grid; grid-template-columns:1fr 1fr; gap:12px;">
              <div class="field">
                <label for="wl-region">YouTube Region</label>
                <select id="wl-region">
                  <option value="IN" ${(watchlist.region || 'IN') === 'IN' ? 'selected' : ''}>India (IN)</option>
                  <option value="US" ${watchlist.region === 'US' ? 'selected' : ''}>United States (US)</option>
                  <option value="GB" ${watchlist.region === 'GB' ? 'selected' : ''}>United Kingdom (GB)</option>
                  <option value="CA" ${watchlist.region === 'CA' ? 'selected' : ''}>Canada (CA)</option>
                  <option value="AU" ${watchlist.region === 'AU' ? 'selected' : ''}>Australia (AU)</option>
                </select>
              </div>
              <div class="field">
                <label for="wl-autoscan">Auto-Scan Schedule</label>
                <select id="wl-autoscan">
                  <option value="0" ${Number(watchlist.auto_scan_hours || 0) === 0 ? 'selected' : ''}>Manual Only</option>
                  <option value="6" ${Number(watchlist.auto_scan_hours) === 6 ? 'selected' : ''}>Every 6 Hours</option>
                  <option value="12" ${Number(watchlist.auto_scan_hours) === 12 ? 'selected' : ''}>Every 12 Hours</option>
                  <option value="24" ${Number(watchlist.auto_scan_hours) === 24 ? 'selected' : ''}>Every 24 Hours</option>
                </select>
              </div>
            </div>
            <div class="mob-stack-grid" style="display:grid; grid-template-columns:1fr 1fr; gap:12px;">
              <div class="field">
                <label for="wl-min-mult">Viral Threshold (x Normal Views)</label>
                <input type="number" id="wl-min-mult" step="0.5" min="1.2" max="20" value="${escapeAttr(watchlist.min_multiple ?? 2.0)}" />
              </div>
              <div class="field">
                <label for="wl-alert-mult">Email Alert Spike (x)</label>
                <input type="number" id="wl-alert-mult" step="0.5" min="1.5" max="50" value="${escapeAttr(watchlist.alert_min_multiple ?? 2.5)}" />
              </div>
            </div>
            <div class="field">
              <label for="wl-display-limit">Max Videos to Show on Screen</label>
              <select id="wl-display-limit">
                <option value="10" ${Number(watchlist.display_limit) === 10 ? 'selected' : ''}>Top 10 Highest Trending</option>
                <option value="20" ${Number(watchlist.display_limit ?? 20) === 20 ? 'selected' : ''}>Top 20 Highest Trending</option>
                <option value="30" ${Number(watchlist.display_limit) === 30 ? 'selected' : ''}>Top 30 Highest Trending</option>
                <option value="50" ${Number(watchlist.display_limit) === 50 ? 'selected' : ''}>Top 50 Highest Trending</option>
                <option value="0" ${Number(watchlist.display_limit ?? 20) === 0 ? 'selected' : ''}>Show All Scanned</option>
              </select>
            </div>
            <label style="display:inline-flex; align-items:center; gap:8px; font-size:0.86rem; font-weight:600; cursor:pointer;">
              <input type="checkbox" id="wl-email-alerts" ${watchlist.email_alerts ? 'checked' : ''} />
              Email me via Gmail SMTP when new breakout spikes appear
            </label>
            <div style="display:flex; gap:10px; align-items:center; flex-wrap:wrap;">
              <button type="submit" class="btn btn-primary btn-small">Save Radar Settings</button>
              <button type="button" class="btn btn-small" onclick="triggerTrendScan()">Save &amp; Scan Now</button>
            </div>
          </form>
        </section>
      </div>
    `;
  }
  const showFeedControls = subtab === 'feed';
  const navBarHtml = `
    <div class="tr-nav-row" id="tr-nav-row" role="tablist" aria-label="Trending ideas views and filters">
      <button type="button" class="tr-nav-pill" data-nav-key="feed:all" role="tab" aria-pressed="${subtab === 'feed' && activeSourceFilter === 'all'}" title="All Trending (${mainFeedItems.length})" onclick="selectTrendNavTab('feed', 'all')">
        <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg>
        <span class="tr-nav-lbl">All (${mainFeedItems.length})</span>
      </button>
      <button type="button" class="tr-nav-pill" data-nav-key="feed:youtube_most_popular" role="tab" aria-pressed="${subtab === 'feed' && activeSourceFilter === 'youtube_most_popular'}" title="YT Trending" onclick="selectTrendNavTab('feed', 'youtube_most_popular')">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2c.5 4-2 6-2 9a4 4 0 0 0 8 0c0-2-1-4-3-6 2 0 5 2.5 5 6.5A7 7 0 1 1 6 12c0-3 2-6 6-10Z"/></svg>
        <span class="tr-nav-lbl">YT Trending</span>
      </button>
      <button type="button" class="tr-nav-pill" data-nav-key="feed:manual" role="tab" aria-pressed="${subtab === 'feed' && activeSourceFilter === 'manual'}" title="Manual Links &amp; Ideas" onclick="selectTrendNavTab('feed', 'manual')">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>
        <span class="tr-nav-lbl">Manual</span>
      </button>
      <button type="button" class="tr-nav-pill" data-nav-key="feed:direct_edited" role="tab" aria-pressed="${subtab === 'feed' && activeSourceFilter === 'direct_edited'}" title="Direct Edit (${directEditedItems.length})" onclick="selectTrendNavTab('feed', 'direct_edited')">
        <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="M10 9l5 3-5 3V9Z"/></svg>
        <span class="tr-nav-lbl">Direct Edit (${directEditedItems.length})</span>
      </button>
      <button type="button" class="tr-nav-pill is-sep" data-nav-key="analyze" role="tab" aria-pressed="${subtab === 'analyze'}" title="Analyze Link / Audio" onclick="selectTrendNavTab('analyze')">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/></svg>
        <span class="tr-nav-lbl">Analyze Link</span>
      </button>
      <button type="button" class="tr-nav-pill" data-nav-key="watchlist" role="tab" aria-pressed="${subtab === 'watchlist'}" title="Channels &amp; Settings" onclick="selectTrendNavTab('watchlist')">
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3h.1a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8v.1a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z"/></svg>
        <span class="tr-nav-lbl">Channels &amp; Settings</span>
      </button>
    </div>
  `;

  if (showFeedControls) {
    bodyHtml = `
      <div class="toolbar">
        <div class="desktop-only-filters">
          <select aria-label="Sort trends" onchange="state.trends.sortBy=this.value; saveUiState(); renderTrendRadar(document.getElementById('screen-content'), true)">
            <option value="shorts_top" ${sortBy === 'shorts_top' ? 'selected' : ''}>Sort: Shorts First (Top Views)</option>
            <option value="views_desc" ${sortBy === 'views_desc' ? 'selected' : ''}>Sort: Highest Views First</option>
            <option value="multiple_desc" ${sortBy === 'multiple_desc' ? 'selected' : ''}>Sort: Viral Score (x)</option>
            <option value="newest" ${sortBy === 'newest' ? 'selected' : ''}>Sort: Newest Added</option>
          </select>
          <select aria-label="Filter by viral score" onchange="state.trends.minMult=Number(this.value); saveUiState(); renderTrendRadar(document.getElementById('screen-content'), true)">
            <option value="0" ${minMult === 0 ? 'selected' : ''}>Any Viral Score</option>
            <option value="2" ${minMult === 2 ? 'selected' : ''}>2.0x+ Breakouts</option>
            <option value="3" ${minMult === 3 ? 'selected' : ''}>3.0x+ Viral Spikes</option>
          </select>
          <select aria-label="Videos to display" onchange="setTrendDisplayLimit(Number(this.value))" title="Choose how many top trending videos appear on dashboard">
            <option value="10" ${activeLimit === 10 ? 'selected' : ''}>Show Top 10</option>
            <option value="20" ${activeLimit === 20 ? 'selected' : ''}>Show Top 20</option>
            <option value="30" ${activeLimit === 30 ? 'selected' : ''}>Show Top 30</option>
            <option value="50" ${activeLimit === 50 ? 'selected' : ''}>Show Top 50</option>
            <option value="0" ${activeLimit === 0 ? 'selected' : ''}>Show All (${filtered.length})</option>
          </select>
          <input type="search" id="trend-search-desktop" placeholder="Search hook, song, creator..." value="${escapeAttr(search)}" oninput="debouncedTrendSearch(this.value, 'desktop')" style="flex:1; min-width:170px;" />
        </div>

        <div class="tr-compact-bar mobile-only-compact ${activeTool ? 'has-active' : ''}" id="tr-compact-bar">
          <div class="tr-tool-item ${activeTool === 'sort' ? 'is-open' : ''} ${(sortBy && sortBy !== 'shorts_top') ? 'has-val' : ''}" data-tool="sort">
            <button type="button" class="tr-tool-chip" aria-expanded="${activeTool === 'sort'}" title="Sort order" onclick="toggleTrendCompactTool('sort')">
              <svg viewBox="0 0 24 24"><path d="M3 6h13M3 12h9M3 18h5M17 8v10M14 15l3 3 3-3"/></svg>
              <span class="tr-tool-lbl">${escapeHtml(sortChipLabel)}</span>
            </button>
            <div class="tr-tool-ctrl">
              <select aria-label="Sort trends" onchange="state.trends.sortBy=this.value; state.trends.expandedTool=null; saveUiState(); renderTrendRadar(document.getElementById('screen-content'), true)">
                <option value="shorts_top" ${sortBy === 'shorts_top' ? 'selected' : ''}>Sort: Shorts First (Top Views)</option>
                <option value="views_desc" ${sortBy === 'views_desc' ? 'selected' : ''}>Sort: Highest Views First</option>
                <option value="multiple_desc" ${sortBy === 'multiple_desc' ? 'selected' : ''}>Sort: Viral Score (x)</option>
                <option value="newest" ${sortBy === 'newest' ? 'selected' : ''}>Sort: Newest Added</option>
              </select>
              <button type="button" class="tr-tool-close" aria-label="Collapse sort" onclick="toggleTrendCompactTool(null)">×</button>
            </div>
          </div>

          <div class="tr-tool-item ${activeTool === 'mult' ? 'is-open' : ''} ${minMult > 0 ? 'has-val' : ''}" data-tool="mult">
            <button type="button" class="tr-tool-chip" aria-expanded="${activeTool === 'mult'}" title="Filter by viral score" onclick="toggleTrendCompactTool('mult')">
              <svg viewBox="0 0 24 24"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>
              <span class="tr-tool-lbl">${escapeHtml(multChipLabel)}</span>
            </button>
            <div class="tr-tool-ctrl">
              <select aria-label="Filter by viral score" onchange="state.trends.minMult=Number(this.value); state.trends.expandedTool=null; saveUiState(); renderTrendRadar(document.getElementById('screen-content'), true)">
                <option value="0" ${minMult === 0 ? 'selected' : ''}>Any Viral Score</option>
                <option value="2" ${minMult === 2 ? 'selected' : ''}>2.0x+ Breakouts</option>
                <option value="3" ${minMult === 3 ? 'selected' : ''}>3.0x+ Viral Spikes</option>
              </select>
              <button type="button" class="tr-tool-close" aria-label="Collapse viral score" onclick="toggleTrendCompactTool(null)">×</button>
            </div>
          </div>

          <div class="tr-tool-item ${activeTool === 'limit' ? 'is-open' : ''}" data-tool="limit">
            <button type="button" class="tr-tool-chip" aria-expanded="${activeTool === 'limit'}" title="Videos to display" onclick="toggleTrendCompactTool('limit')">
              <svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2"/><line x1="7" y1="9" x2="17" y2="9"/><line x1="7" y1="13" x2="14" y2="13"/></svg>
              <span class="tr-tool-lbl">${escapeHtml(limitChipLabel)}</span>
            </button>
            <div class="tr-tool-ctrl">
              <select aria-label="Videos to display" onchange="state.trends.expandedTool=null; setTrendDisplayLimit(Number(this.value))" title="Choose how many top trending videos appear on dashboard">
                <option value="10" ${activeLimit === 10 ? 'selected' : ''}>Show Top 10</option>
                <option value="20" ${activeLimit === 20 ? 'selected' : ''}>Show Top 20</option>
                <option value="30" ${activeLimit === 30 ? 'selected' : ''}>Show Top 30</option>
                <option value="50" ${activeLimit === 50 ? 'selected' : ''}>Show Top 50</option>
                <option value="0" ${activeLimit === 0 ? 'selected' : ''}>Show All (${filtered.length})</option>
              </select>
              <button type="button" class="tr-tool-close" aria-label="Collapse display count" onclick="toggleTrendCompactTool(null)">×</button>
            </div>
          </div>

          <div class="tr-tool-item ${activeTool === 'search' ? 'is-open' : ''} ${q ? 'has-val' : ''}" data-tool="search">
            <button type="button" class="tr-tool-chip" aria-expanded="${activeTool === 'search'}" title="Search trends" onclick="toggleTrendCompactTool('search')">
              <svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
              <span class="tr-tool-lbl">${escapeHtml(searchChipLabel)}</span>
            </button>
            <div class="tr-tool-ctrl">
              <input type="search" id="trend-search-mobile" placeholder="Search hook, song, creator..." value="${escapeAttr(search)}" oninput="debouncedTrendSearch(this.value, 'mobile')" />
              <button type="button" class="tr-tool-close" aria-label="Clear or collapse search" onclick="if((state.trends.search||'').trim()){debouncedTrendSearch('', 'mobile');}else{toggleTrendCompactTool(null);}">×</button>
            </div>
          </div>
        </div>
      </div>

      ${hiddenByLimit > 0 ? `
        <div style="font-size:0.78rem; color:var(--ink-muted); margin-bottom:6px;">
          Showing top <strong>${shownItems.length}</strong> of ${filtered.length} matching videos (focused on highest trending). Change <strong>Show Top</strong> above to view more.
        </div>
      ` : ''}

      ${shownItems.length ? `
        <div class="tr-grid">
          ${shownItems.map((item) => {
            const mult = Number(item.multiple || 1.0);
            const isShort = isShortTrendItem(item);
            const isSpike = mult >= Number(watchlist.alert_min_multiple || 2.5) || Number(item.views || 0) >= 5_000_000;
            const isManual = item.source === 'manual_link' || item.source === 'manual_idea';
            return `
              <article class="tr-card ${isSpike ? 'is-spike' : ''} ${isManual ? 'is-manual' : ''}">
                <div class="tr-card-head">
                  <div style="display:flex; gap:6px; align-items:center; flex-wrap:wrap;">
                    <span class="spec-chip">${escapeHtml(sourceBadgeLabel(item.source))}</span>
                    ${isShort ? `<span class="spec-chip" style="border-color:var(--teal); color:var(--pine);">Short${item.duration_sec ? ` · ${item.duration_sec}s` : ''}</span>` : ''}
                    ${(!isManual || Number(item.views || 0) > 0) ? `<span class="tr-mult">${mult.toFixed(1)}x</span>` : ''}
                  </div>
                  <button type="button" class="link-btn" style="font-size:0.74rem; color:var(--ink-muted);" data-tid="${escapeAttr(item.id)}" onclick="removeTrendItem(this.dataset.tid)" title="Remove from feed">Dismiss</button>
                </div>

                <div class="tr-title">${escapeHtml(item.title)}</div>

                <div class="tr-meta">
                  <span><strong>${escapeHtml(item.channel || 'Source')}</strong></span>
                  ${item.views ? `<span>· ${escapeHtml(formatCompactViews(item.views))} views</span>` : ''}
                  ${item.channel_median && item.channel_median !== item.views ? `<span>(vs ${escapeHtml(formatCompactViews(item.channel_median))} med)</span>` : ''}
                  ${item.duration_sec ? `<span>· ${item.duration_sec}s</span>` : ''}
                </div>

                <div style="display:flex; flex-wrap:wrap; gap:6px;">
                  <span class="spec-chip">Formula: ${escapeHtml(item.formula || 'Hook')}</span>
                  ${item.audio_cue ? `<span class="tr-audio-tag">Audio: ${escapeHtml(item.audio_cue)}</span>` : ''}
                </div>

                <div class="tr-why">${escapeHtml(item.why_it_worked || item.remix_format || '')}</div>

                <div class="tr-foot">
                  <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
                    ${item.url ? `<a class="link-btn" href="${escapeAttr(item.url)}" target="_blank" rel="noopener">Watch ↗</a>` : ''}
                    ${item.direct_episode_id ? `<button type="button" class="link-btn" data-eid="${escapeAttr(item.direct_episode_id)}" onclick="openDirectEpisodeInStudio(this.dataset.eid)">Open ${escapeHtml(item.direct_episode_id)} (Video) →</button>` : ''}
                    ${item.adapted_episode_id ? `<button type="button" class="link-btn" data-eid="${escapeAttr(item.adapted_episode_id)}" onclick="openScriptByEpisode(this.dataset.eid)">Open ${escapeHtml(item.adapted_episode_id)} →</button>` : ''}
                  </div>
                  <div class="tr-foot-acts">
                    ${item.direct_episode_id ? `
                      <button type="button" class="btn btn-teal btn-small" data-eid="${escapeAttr(item.direct_episode_id)}" onclick="openDirectEpisodeInStudio(this.dataset.eid)">
                        Open Editor (${escapeHtml(item.direct_episode_id)}) →
                      </button>
                    ` : `
                      <button type="button" class="btn btn-small" data-tid="${escapeAttr(item.id)}" onclick="startDirectEditFromTrend(this.dataset.tid, this)">
                        Direct Edit
                      </button>
                    `}
                    <button type="button" class="btn btn-primary btn-small" data-tid="${escapeAttr(item.id)}" onclick="openAdaptTrendModal(this.dataset.tid)">
                      ${item.adapted_episode_id ? 'Write Another Version' : 'Turn Into Script →'}
                    </button>
                  </div>
                </div>
              </article>
            `;
          }).join('')}
        </div>
      ` : `
        <div class="panel" style="margin-top:var(--s4);">
          <div class="calm">
            <div class="pegrow"><i></i><i></i><i></i><i></i><i></i><i></i></div>
            <p>${activeSourceFilter === 'direct_edited'
              ? '<strong>No Direct Edited videos yet.</strong> Click <strong>Direct Edit</strong> on any video in All to edit it directly without AI.'
              : `<strong>${mainFeedItems.length ? 'No trends match the active filters.' : 'Trend Radar is ready to scan.'}</strong> Run a live scan of YouTube Trending + your Watchlist creators, or paste any Instagram/YouTube viral link to reverse-engineer it.`}</p>
            <div class="acts">
              ${activeSourceFilter === 'direct_edited'
                ? `<button type="button" class="btn btn-primary" onclick="state.trends.filterSource='all'; saveUiState(); renderTrendRadar(document.getElementById('screen-content'), true)">Browse All Videos</button>`
                : `<button type="button" class="btn btn-primary" ${scanning ? 'disabled' : ''} onclick="triggerTrendScan()">${scanning ? 'Scanning...' : 'Scan Trends Now'}</button>
                   <button type="button" class="btn" onclick="state.trends.subtab='analyze'; renderTrendRadar(document.getElementById('screen-content'), true)">+ Analyze Link / Song Idea</button>`}
            </div>
          </div>
        </div>
      `}
    `;
  }

  const existingShell = container.querySelector('#tr-radar-shell');
  const headActsHtml = `
    ${seen_count > 0 ? `<button type="button" class="btn btn-small" onclick="clearSeenTrends()" title="Allow previously shown videos to appear again on next scan">Reset Seen (${seen_count})</button>` : ''}
    <button type="button" class="btn btn-primary btn-small trend-desktop-scan" id="btn-scan-trends" ${scanning ? 'disabled' : ''} onclick="triggerTrendScan()">
      ${scanning ? 'Scanning Live...' : 'Scan New Trends'}
    </button>
  `;

  if (existingShell) {
    const actsEl = container.querySelector('#tr-head-acts');
    if (actsEl) actsEl.innerHTML = headActsHtml;
    const navRow = container.querySelector('#tr-nav-row');
    if (navRow) {
      const activeKey = subtab === 'feed' ? `feed:${activeSourceFilter}` : subtab;
      navRow.querySelectorAll('.tr-nav-pill[data-nav-key]').forEach((btn) => {
        const key = btn.dataset.navKey;
        btn.setAttribute('aria-pressed', String(key === activeKey));
        const lbl = btn.querySelector('.tr-nav-lbl');
        if (lbl && key === 'feed:all') lbl.textContent = `All (${mainFeedItems.length})`;
        if (lbl && key === 'feed:direct_edited') lbl.textContent = `Direct Edit (${directEditedItems.length})`;
      });
    }
    const bodyEl = container.querySelector('#tr-radar-body');
    if (bodyEl) bodyEl.innerHTML = bodyHtml;
  } else {
    container.innerHTML = `
      <div id="tr-radar-shell">
        <div class="cal-top-strip">
          <div>
            <h1>Trending Ideas</h1>
          </div>
          <div class="head-acts" id="tr-head-acts">
            ${headActsHtml}
          </div>
        </div>
        ${navBarHtml}
        <div id="tr-radar-body">${bodyHtml}</div>
      </div>
    `;
  }
  _bindTrendCompactOutsideClick();
  _syncMobileTopActions();
}

async function setTrendDisplayLimit(val) {
  const num = Number(val);
  state.trends.displayLimit = Number.isFinite(num) ? num : 20;
  saveUiState();
  await renderTrendRadar(document.getElementById('screen-content'), true);
  try {
    state.trends.watchlist = await apiJson('/api/trends/watchlist', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ display_limit: state.trends.displayLimit }),
      silentLoader: true
    });
  } catch {}
}

async function clearSeenTrends() {
  try {
    const res = await apiJson('/api/trends/clear-seen', { method: 'POST' });
    state.trends.seen_count = 0;
    showToast(`Cleared ${res.cleared_count || 0} seen video(s) — next scan can show all trends again`);
    await renderTrendRadar(document.getElementById('screen-content'), true);
  } catch (err) {
    showToast(err.message);
  }
}

async function triggerTrendScan() {
  state.trends.scanning = true;
  if (state.currentRoute === 'trend-radar') {
    await renderTrendRadar(document.getElementById('screen-content'), true);
  }
  try {
    showToast('Scanning YouTube Trending & watchlist for unseen videos...');
    const res = await apiJson('/api/trends/scan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ include_popular: true })
    });
    state.trends.items = res.items || [];
    state.trends.last_scan_at = res.last_scan_at || '';
    const alertMsg = res.email_alert?.status === 'success' ? ' · Spike alert emailed!' : '';
    const skipMsg = res.skipped_repeats ? ` (${res.skipped_repeats} already-seen skipped)` : '';
    showToast(`Scan done: ${res.added_count || 0} fresh video(s)${skipMsg}${alertMsg}`);
  } catch (err) {
    showToast(`Scan issue: ${err.message}`);
  } finally {
    state.trends.scanning = false;
    await refreshNavBadges();
    if (state.currentRoute === 'trend-radar') {
      await renderTrendRadar(document.getElementById('screen-content'), false);
    }
  }
}

async function submitAnalyzeTrend(e, openAdaptRightAfter = false) {
  if (e && e.preventDefault) e.preventDefault();
  const form = document.getElementById('trend-analyze-form');
  if (form && !form.reportValidity()) return;

  const btnSave = document.getElementById('btn-analyze-submit');
  const btnAdapt = document.getElementById('btn-analyze-adapt-submit');
  if (btnSave) { btnSave.disabled = true; btnSave.classList.add('is-loading'); }
  if (btnAdapt) { btnAdapt.disabled = true; btnAdapt.classList.add('is-loading'); }

  const payload = {
    url: document.getElementById('tr-url-input')?.value.trim() || '',
    title: document.getElementById('tr-title-input')?.value.trim() || '',
    audio_cue: document.getElementById('tr-audio-input')?.value.trim() || '',
    channel: document.getElementById('tr-channel-input')?.value.trim() || '',
    twist_idea: document.getElementById('tr-twist-input')?.value.trim() || '',
    fetch_metadata: true
  };
  try {
    showToast('Analyzing trend structure...');
    const res = await apiJson('/api/trends/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    showToast(res.meta_note || 'Saved trend to Breakout Feed');
    state.trends.subtab = 'feed';
    await refreshNavBadges();
    await renderTrendRadar(document.getElementById('screen-content'), false);
    if (openAdaptRightAfter && res.item?.id) {
      openAdaptTrendModal(res.item.id);
    }
  } catch (err) {
    showToast(err.message);
  } finally {
    if (btnSave) { btnSave.disabled = false; btnSave.classList.remove('is-loading'); }
    if (btnAdapt) { btnAdapt.disabled = false; btnAdapt.classList.remove('is-loading'); }
  }
}

async function removeTrendItem(trendId) {
  try {
    await apiJson(`/api/trends/${encodeURIComponent(trendId)}`, { method: 'DELETE' });
    state.trends.items = state.trends.items.filter((x) => x.id !== trendId);
    showToast('Trend dismissed');
    await refreshNavBadges();
    await renderTrendRadar(document.getElementById('screen-content'), true);
  } catch (err) {
    showToast(err.message);
  }
}

async function startDirectEditFromTrend(trendId, btnEl) {
  if (!trendId) return;
  const origLabel = btnEl ? btnEl.textContent : 'Direct Edit';
  if (btnEl) {
    btnEl.disabled = true;
    btnEl.classList.add('is-loading');
    btnEl.textContent = 'Fetching Video...';
  }
  try {
    showToast('Creating Direct Edit project & fetching video...');
    const res = await apiJson(`/api/trends/${encodeURIComponent(trendId)}/direct-edit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    });
    const ep = res?.episode;
    if (!ep || !ep.id) {
      throw new Error('Could not create Direct Edit episode');
    }
    _invalidateApiCache();
    delete state.trackerStoryboards[ep.id];
    const [eps] = await Promise.all([
      apiJson('/api/episodes?filter=all', { forceNetwork: true }).catch(() => state.episodes),
      refreshNavBadges()
    ]);
    if (Array.isArray(eps)) state.episodes = eps;
    const tr = (state.trends.items || []).find((x) => x.id === trendId);
    if (tr) tr.direct_episode_id = ep.id;

    state.expandedTrackerEpIds.add(ep.id);
    state.toggledTrackerEpIds.add(ep.id);
    await navigateTo('episode-tracker');
    await openEditEpisodeModal(ep.id, {
      tab: 'studio',
      subtab: 'video',
      fetchError: res.downloaded ? '' : (res.download_error || '')
    });
    if (res.downloaded) {
      showToast(`${ep.id} loaded! Trim, swap song, or add your channel logo.`);
    } else {
      showToast(res.download_error || `${ep.id} created — upload your MP4 clip in the editor to start.`, 'error');
    }
  } catch (err) {
    showToast(`Direct Edit failed: ${err.message}`);
  } finally {
    if (btnEl) {
      btnEl.disabled = false;
      btnEl.classList.remove('is-loading');
      btnEl.textContent = origLabel;
    }
  }
}

async function openDirectEpisodeInStudio(epId) {
  if (!epId) return;
  _invalidateApiCache();
  try {
    const eps = await apiJson('/api/episodes?filter=all', { forceNetwork: true });
    if (Array.isArray(eps)) state.episodes = eps;
  } catch {}
  state.expandedTrackerEpIds.add(epId);
  state.toggledTrackerEpIds.add(epId);
  await navigateTo('episode-tracker');
  await openEditEpisodeModal(epId, { tab: 'studio', subtab: 'video' });
}

async function addWatchlistChannel(e) {
  e.preventDefault();
  const name = document.getElementById('wl-ch-name').value.trim();
  let url = document.getElementById('wl-ch-url').value.trim();
  if (!name || !url) return;
  if (url.startsWith('@')) url = `https://www.youtube.com/${url}`;
  const wl = state.trends.watchlist;
  const nextChannels = [...(wl.channels || []), { id: `ch_${Date.now()}`, name, url, category: 'Watchlist' }];
  try {
    state.trends.watchlist = await apiJson('/api/trends/watchlist', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channels: nextChannels })
    });
    showToast(`Added ${name} to Watchlist`);
    await renderTrendRadar(document.getElementById('screen-content'), true);
  } catch (err) {
    showToast(err.message);
  }
}

async function removeWatchlistChannel(idx) {
  const nextChannels = [...(state.trends.watchlist.channels || [])];
  nextChannels.splice(idx, 1);
  try {
    state.trends.watchlist = await apiJson('/api/trends/watchlist', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channels: nextChannels })
    });
    await renderTrendRadar(document.getElementById('screen-content'), true);
  } catch (err) {
    showToast(err.message);
  }
}

async function addWatchlistQuery(e) {
  e.preventDefault();
  const q = document.getElementById('wl-query-input').value.trim();
  if (!q) return;
  const nextQueries = [...(state.trends.watchlist.queries || []), q];
  try {
    state.trends.watchlist = await apiJson('/api/trends/watchlist', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ queries: nextQueries })
    });
    showToast(`Added search '${q}'`);
    await renderTrendRadar(document.getElementById('screen-content'), true);
  } catch (err) {
    showToast(err.message);
  }
}

async function removeWatchlistQuery(idx) {
  const nextQueries = [...(state.trends.watchlist.queries || [])];
  nextQueries.splice(idx, 1);
  try {
    state.trends.watchlist = await apiJson('/api/trends/watchlist', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ queries: nextQueries })
    });
    await renderTrendRadar(document.getElementById('screen-content'), true);
  } catch (err) {
    showToast(err.message);
  }
}

async function saveWatchlistSettings(e) {
  e.preventDefault();
  const payload = {
    region: document.getElementById('wl-region')?.value || 'IN',
    auto_scan_hours: Number(document.getElementById('wl-autoscan')?.value || 0),
    min_multiple: Number(document.getElementById('wl-min-mult')?.value || 2.0),
    alert_min_multiple: Number(document.getElementById('wl-alert-mult')?.value || 2.5),
    display_limit: Number(document.getElementById('wl-display-limit')?.value ?? 20),
    email_alerts: Boolean(document.getElementById('wl-email-alerts')?.checked)
  };
  try {
    state.trends.watchlist = await apiJson('/api/trends/watchlist', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    state.trends.displayLimit = Number(state.trends.watchlist.display_limit ?? 20);
    saveUiState();
    showToast('Saved Trend Radar & display limit settings');
  } catch (err) {
    showToast(err.message);
  }
}

async function openAdaptTrendModal(trendId) {
  const item = state.trends.items.find((x) => x.id === trendId);
  document.getElementById('adapt-trend-id').value = trendId;
  document.getElementById('adapt-modal-sub').textContent = item
    ? `${item.title} · ${item.formula || ''} · ${item.audio_cue || ''}`
    : trendId;
  document.getElementById('adapt-twist-input').value = item?.notes || '';
  document.getElementById('adapt-script-preview').value = 'Generating adapted script...';
  document.getElementById('adapt-engine-note').textContent = '';
  document.getElementById('adapt-trend-modal').classList.remove('hidden');
  state.activeModal = { type: 'adapt-trend', trendId };
  saveUiState();
  await previewAdaptedTrendScript();
}

function closeAdaptTrendModal() {
  document.getElementById('adapt-trend-modal').classList.add('hidden');
  state.activeModal = null;
  saveUiState();
}

async function previewAdaptedTrendScript() {
  const trendId = document.getElementById('adapt-trend-id').value;
  const twist = document.getElementById('adapt-twist-input').value.trim();
  const dur = document.getElementById('adapt-duration-select')?.value || '45s';
  const btn = document.getElementById('btn-adapt-generate');
  if (btn) { btn.disabled = true; btn.classList.add('is-loading'); btn.textContent = 'Writing...'; }
  try {
    const res = await apiJson(`/api/trends/${encodeURIComponent(trendId)}/adapt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ creator_twist: twist, use_gemini: true, target_duration: dur })
    });
    state.trends.lastAdapt = res;
    document.getElementById('adapt-script-preview').value = res.draft?.script_markdown || '';
    document.getElementById('adapt-engine-note').textContent = res.ai_note || '';
  } catch (err) {
    showToast(err.message);
  } finally {
    if (btn) { btn.disabled = false; btn.classList.remove('is-loading'); btn.textContent = 'Rewrite Script'; }
  }
}

function copyAdaptedGeminiPrompt() {
  const p = state.trends.lastAdapt?.gemini_prompt;
  if (!p) {
    showToast('Generate preview first to copy prompt.');
    return;
  }
  copyText(p, 'Gemini Prompt');
}

async function confirmCreateEpisodeFromTrend() {
  const trendId = document.getElementById('adapt-trend-id').value;
  const twist = document.getElementById('adapt-twist-input').value.trim();
  const dur = document.getElementById('adapt-duration-select')?.value || '45s';
  const autoExtract = Boolean(document.getElementById('adapt-auto-extract')?.checked);
  const editedScript = document.getElementById('adapt-script-preview').value;
  const btn = document.getElementById('btn-adapt-create');
  if (btn) { btn.disabled = true; btn.textContent = 'Creating...'; }

  try {
    const res = await apiJson(`/api/trends/${encodeURIComponent(trendId)}/create-episode`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        creator_twist: twist,
        auto_extract: autoExtract,
        target_duration: dur,
        script_override: editedScript.trim() || null
      })
    });
    const ep = res.episode;
    if (ep) {
      state.activeScriptId = ep.id;
      if (autoExtract) {
        state.promptFilters.episodeId = ep.id;
        state.promptFilters.status = 'pending';
        state.toggledEpisodeIds.add(ep.id);
        state.expandedEpisodeIds.add(ep.id);
      }
    }
    closeAdaptTrendModal();
    showToast(`Created ${ep.id} (${ep.title}) from trend!`);
    await refreshNavBadges();
    navigateTo(autoExtract ? 'prompt-queue' : 'script-viewer');
  } catch (err) {
    showToast(err.message);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Create Episode from Trend →'; }
  }
}

/* =========================================================
   SCREEN 2B: PROMPT QUEUE (100+ EPISODE SCALABLE ARCHITECTURE)
   ========================================================= */

function groupPromptsByEpisode(prompts) {
  const map = new Map();
  for (const p of prompts) {
    const epId = p.episode_id || 'unknown';
    if (!map.has(epId)) {
      map.set(epId, {
        episode_id: epId,
        episode_label: p.episode_label || `${p.episode_number || epId} — ${p.episode_title || 'Untitled'}`,
        episode_stage: p.episode_stage || 'Prompts Generated',
        episode_fulfilled_count: p.episode_fulfilled_count ?? 0,
        episode_total_count: p.episode_total_count ?? 0,
        items: [],
        scenesMap: new Map()
      });
    }
    const group = map.get(epId);
    group.items.push(p);

    const scKey = String(p.scene_number || p.scene || '1');
    if (!group.scenesMap.has(scKey)) {
      group.scenesMap.set(scKey, {
        scene_number: p.scene_number || scKey,
        scene_title: p.scene || `Scene ${scKey}`,
        items: []
      });
    }
    group.scenesMap.get(scKey).items.push(p);
  }
  return Array.from(map.values());
}

async function renderPromptQueue(container, partialOnly = false) {
  const { status, type, episodeId, search, expandedTool } = state.promptFilters;
  const params = new URLSearchParams();
  if (status) params.set('status', status);
  if (episodeId) params.set('episode_id', episodeId);
  if (search) params.set('search', search);

  const [prompts, episodes] = await Promise.all([
    apiJson(`/api/prompts?${params.toString()}`),
    apiJson('/api/episodes?filter=all')
  ]);

  state.episodes = Array.isArray(episodes) ? episodes : [];
  const scopePrompts = Array.isArray(prompts) ? prompts : [];

  // Accurate type counts across the active episode + status scope
  const cntAll = scopePrompts.length;
  const cntImg = scopePrompts.filter((p) => p.type === 'image').length;
  const cntVid = scopePrompts.filter((p) => p.type === 'video').length;
  const cntVoice = scopePrompts.filter((p) => p.type === 'voice').length;

  const filtered = type === 'all'
    ? scopePrompts
    : scopePrompts.filter((p) => p.type === type);

  state.prompts = filtered;
  const groups = groupPromptsByEpisode(filtered);

  const totalPages = Math.max(1, Math.ceil(groups.length / EP_PAGE_SIZE));
  if (state.promptPage > totalPages) state.promptPage = totalPages;
  if (state.promptPage < 1) state.promptPage = 1;

  const startIdx = (state.promptPage - 1) * EP_PAGE_SIZE;
  const pagedGroups = groups.slice(startIdx, startIdx + EP_PAGE_SIZE);

  // Auto-expand once on first visit when only 1 episode group is visible
  if (pagedGroups.length === 1) {
    const onlyId = pagedGroups[0].episode_id;
    if (!state.toggledEpisodeIds.has(onlyId)) {
      state.toggledEpisodeIds.add(onlyId);
      state.expandedEpisodeIds.add(onlyId);
    }
  }

  const epSelectOptions = [`<option value="all" ${episodeId === 'all' ? 'selected' : ''}>All episodes (${state.episodes.length})</option>`]
    .concat(state.episodes.map((ep) => `<option value="${escapeAttr(ep.id)}" ${episodeId === ep.id ? 'selected' : ''}>${escapeHtml(ep.id)} — ${escapeHtml(ep.title)}</option>`))
    .join('');

  const receiptHtml = state.lastZipReceipt ? `
    <div class="receipt" style="margin: var(--s3) 0;">
      <div class="receipt-head">
        <strong>Auto-upload receipt: ${state.lastZipReceipt.fulfilled_count || 0} fulfilled, ${state.lastZipReceipt.unmatched_count || 0} unmatched</strong>
        <div style="display:flex; gap:12px; align-items:center; flex-wrap:wrap;">
          ${(state.lastZipReceipt.fulfilled_count || 0) > 0 ? `<button type="button" class="btn btn-primary btn-small" onclick="navigateTo('episode-tracker')">Next: Preview &amp; Assemble →</button>` : ''}
          <button type="button" class="link-btn" onclick="dismissZipReceipt()">Dismiss</button>
        </div>
      </div>
      ${(state.lastZipReceipt.matched_items || []).map((m) => `
        <div class="rrow">
          <span class="file">${escapeHtml(m.filename)}</span>
          <span class="where">Matched ${escapeHtml(m.prompt_id)} (${escapeHtml(m.scene)} · ${escapeHtml(m.type)})</span>
        </div>
      `).join('')}
      ${(state.lastZipReceipt.unmatched_files || []).map((f) => `
        <div class="rrow miss">
          <span class="file">${escapeHtml(f)}</span>
          <span class="where">No matching pending prompt filename found</span>
        </div>
      `).join('')}
    </div>
  ` : '';

  const selectedEpObj = episodeId !== 'all' ? state.episodes.find((e) => e.id === episodeId) : null;
  const hasFulfilledInScope = selectedEpObj
    ? Number(selectedEpObj.fulfilled_prompts || 0) > 0
    : state.episodes.some((e) => Number(e.fulfilled_prompts || 0) > 0);

  const chevSvg = '<svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';

  const groupsHtml = pagedGroups.map((grp) => {
    const isOpen = state.expandedEpisodeIds.has(grp.episode_id);
    const grpTotal = grp.episode_total_count || grp.items.length;
    const grpDone = grp.episode_fulfilled_count || grp.items.filter((x) => x.status === 'fulfilled').length;
    const pct = grpTotal ? Math.round((grpDone / grpTotal) * 100) : 0;
    const isComplete = grpTotal > 0 && grpDone >= grpTotal;

    const cImg = grp.items.filter((x) => x.type === 'image').length;
    const cVid = grp.items.filter((x) => x.type === 'video').length;
    const cVoice = grp.items.filter((x) => x.type === 'voice').length;
    const scenes = Array.from(grp.scenesMap.values());

    return `
      <section id="queue-ep-${escapeAttr(grp.episode_id)}" class="ep-group ${isComplete ? 'is-complete' : ''}">
        <button type="button" class="ep-group-head" aria-expanded="${isOpen}" data-eid="${escapeAttr(grp.episode_id)}" onclick="toggleEpisodeGroup(this.dataset.eid)">
          <div>
            <div class="ep-title-row">
              <h2>${escapeHtml(grp.episode_label)}</h2>
              <span class="spec-chip">${escapeHtml(grp.episode_stage)}</span>
            </div>
            <div class="ep-sub">${scenes.length} scene(s) · ${cImg} image · ${cVid} video · ${cVoice} voice</div>
          </div>
          <div class="ep-right">
            <div class="ep-prog">
              <div class="ep-prog-text">
                <span>${grpDone} of ${grpTotal} fulfilled</span>
                <span>${pct}%</span>
              </div>
              <div class="ep-prog-bar"><span style="width:${pct}%"></span></div>
            </div>
            <span style="display:inline-flex; align-items:center; gap:6px; font-size:0.82rem; font-weight:600; color:var(--ink-muted);" data-ep-toggle-lbl="${escapeAttr(grp.episode_id)}">
              <span>${isOpen ? 'Collapse' : 'Expand'}</span>
              ${chevSvg}
            </span>
          </div>
        </button>

        <div class="acc-panel ${isOpen ? 'open' : ''}" data-ep-panel="${escapeAttr(grp.episode_id)}">
          <div class="acc-inner">
            <div class="ep-body">
              ${scenes.map((sc) => {
                const scDone = sc.items.filter((x) => x.status === 'fulfilled').length;
                return `
                  <div class="scene-group">
                    <div class="scene-head">
                      <strong>${escapeHtml(sc.scene_title)}</strong>
                      <span>${scDone} of ${sc.items.length} fulfilled</span>
                    </div>
                    <div>
                      ${sc.items.map((p) => renderPromptAccordionRow(p, chevSvg)).join('')}
                    </div>
                  </div>
                `;
              }).join('')}

              ${renderAiRefinerPanel(grp.episode_id, 'queue')}

              <div class="ep-group-bar-foot">
                <div style="display:flex; gap:12px; align-items:center;">
                  <button type="button" class="link-btn" data-eid="${escapeAttr(grp.episode_id)}" onclick="toggleEpisodePromptDetails(this.dataset.eid, true)">Open all prompts</button>
                  <button type="button" class="link-btn" data-eid="${escapeAttr(grp.episode_id)}" onclick="toggleEpisodePromptDetails(this.dataset.eid, false)">Close all prompts</button>
                </div>
                ${grpDone > 0 ? `
                  <button type="button" class="btn btn-small ${isComplete ? 'btn-primary' : ''}" data-eid="${escapeAttr(grp.episode_id)}" onclick="openTrackerForEpisode(this.dataset.eid)">
                    ${isComplete ? 'Create Final Video →' : 'Open My Videos →'}
                  </button>
                ` : ''}
              </div>
            </div>
          </div>
        </div>
      </section>
    `;
  }).join('');

  const pagerHtml = groups.length > EP_PAGE_SIZE ? `
    <div class="pager">
      <span>Showing episodes ${startIdx + 1}–${Math.min(startIdx + EP_PAGE_SIZE, groups.length)} of ${groups.length} (${filtered.length} prompts)</span>
      <div style="display:flex; gap:8px;">
        <button type="button" class="btn btn-small" ${state.promptPage <= 1 ? 'disabled' : ''} onclick="setPromptPage(${state.promptPage - 1})">Previous</button>
        <span style="align-self:center; font-weight:600;">Page ${state.promptPage} / ${totalPages}</span>
        <button type="button" class="btn btn-small" ${state.promptPage >= totalPages ? 'disabled' : ''} onclick="setPromptPage(${state.promptPage + 1})">Next</button>
      </div>
    </div>
  ` : '';

  const mediaChipLabel = type === 'image'
    ? `Image (${cntImg})`
    : type === 'video'
      ? `Video (${cntVid})`
      : type === 'voice'
        ? `Voice (${cntVoice})`
        : `All Media (${cntAll})`;
  const epChipLabel = episodeId === 'all' ? `Episodes (${state.episodes.length})` : episodeId;
  const pqSearchLabel = search ? search : 'Search';
  const activeTool = expandedTool || null;

  const pqNavHtml = `
    <div class="tr-nav-row pq-nav-row" id="pq-nav-row" role="tablist" aria-label="Prompt status filter">
      <button type="button" class="tr-nav-pill" data-pq-status="pending" aria-pressed="${status === 'pending'}" onclick="setPromptStatusFilter('pending')">
        <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15 14"/></svg>
        <span class="tr-nav-lbl">Needed</span>
      </button>
      <button type="button" class="tr-nav-pill" data-pq-status="fulfilled" aria-pressed="${status === 'fulfilled'}" onclick="setPromptStatusFilter('fulfilled')">
        <svg viewBox="0 0 24 24"><polyline points="20 6 9 17 4 12"/></svg>
        <span class="tr-nav-lbl">Done</span>
      </button>
      <button type="button" class="tr-nav-pill" data-pq-status="all" aria-pressed="${status === 'all'}" onclick="setPromptStatusFilter('all')">
        <svg viewBox="0 0 24 24"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>
        <span class="tr-nav-lbl">All</span>
      </button>
    </div>
  `;

  const pqFiltersHtml = `
    <div class="desktop-only-filters pq-desktop-filters">
      <select aria-label="Filter by media type" onchange="setPromptTypeFilter(this.value)">
        <option value="all" ${type === 'all' ? 'selected' : ''}>All Media (${cntAll})</option>
        <option value="image" ${type === 'image' ? 'selected' : ''}>Image (${cntImg})</option>
        <option value="video" ${type === 'video' ? 'selected' : ''}>Video (${cntVid})</option>
        <option value="voice" ${type === 'voice' ? 'selected' : ''}>Voice (${cntVoice})</option>
      </select>

      <select aria-label="Jump to episode" onchange="setPromptEpisodeFilter(this.value)" style="max-width:250px;">
        ${epSelectOptions}
      </select>

      <input type="search" id="prompt-search-desktop" placeholder="Search scene or prompt..." value="${escapeAttr(search)}" oninput="debouncedPromptSearch(this.value, 'desktop')" style="flex:1; min-width:160px;" />

      ${pagedGroups.length > 1 ? `
        <button type="button" class="btn btn-small" onclick="toggleAllVisibleEpisodes(${pagedGroups.every((g) => state.expandedEpisodeIds.has(g.episode_id)) ? 'false' : 'true'})">
          ${pagedGroups.every((g) => state.expandedEpisodeIds.has(g.episode_id)) ? 'Collapse Page' : 'Expand Page'}
        </button>
      ` : ''}
    </div>

    <div class="tr-compact-bar mobile-only-compact ${activeTool ? 'has-active' : ''}" id="pq-compact-bar">
      <div class="tr-tool-item ${activeTool === 'media' ? 'is-open' : ''} ${type !== 'all' ? 'has-val' : ''}" data-tool="media">
        <button type="button" class="tr-tool-chip" aria-expanded="${activeTool === 'media'}" title="Filter by media type" onclick="togglePromptCompactTool('media')">
          <svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="8.5" cy="10.5" r="1.5"/><path d="M21 16l-5-5-4 4-3-3-6 5"/></svg>
          <span class="tr-tool-lbl">${escapeHtml(mediaChipLabel)}</span>
        </button>
        <div class="tr-tool-ctrl">
          <select aria-label="Filter by media type" onchange="setPromptTypeFilter(this.value)">
            <option value="all" ${type === 'all' ? 'selected' : ''}>All Media (${cntAll})</option>
            <option value="image" ${type === 'image' ? 'selected' : ''}>Image (${cntImg})</option>
            <option value="video" ${type === 'video' ? 'selected' : ''}>Video (${cntVid})</option>
            <option value="voice" ${type === 'voice' ? 'selected' : ''}>Voice (${cntVoice})</option>
          </select>
          <button type="button" class="tr-tool-close" aria-label="Collapse media filter" onclick="togglePromptCompactTool(null)">×</button>
        </div>
      </div>

      <div class="tr-tool-item ${activeTool === 'episode' ? 'is-open' : ''} ${episodeId !== 'all' ? 'has-val' : ''}" data-tool="episode">
        <button type="button" class="tr-tool-chip" aria-expanded="${activeTool === 'episode'}" title="Jump to episode" onclick="togglePromptCompactTool('episode')">
          <svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2"/><line x1="7" y1="9" x2="17" y2="9"/><line x1="7" y1="13" x2="14" y2="13"/></svg>
          <span class="tr-tool-lbl">${escapeHtml(epChipLabel)}</span>
        </button>
        <div class="tr-tool-ctrl">
          <select aria-label="Jump to episode" onchange="setPromptEpisodeFilter(this.value)">
            ${epSelectOptions}
          </select>
          <button type="button" class="tr-tool-close" aria-label="Collapse episode filter" onclick="togglePromptCompactTool(null)">×</button>
        </div>
      </div>

      <div class="tr-tool-item ${activeTool === 'search' ? 'is-open' : ''} ${search ? 'has-val' : ''}" data-tool="search">
        <button type="button" class="tr-tool-chip" aria-expanded="${activeTool === 'search'}" title="Search scene or prompt" onclick="togglePromptCompactTool('search')">
          <svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
          <span class="tr-tool-lbl">${escapeHtml(pqSearchLabel)}</span>
        </button>
        <div class="tr-tool-ctrl">
          <input type="search" id="prompt-search-mobile" placeholder="Search scene or prompt..." value="${escapeAttr(search)}" oninput="debouncedPromptSearch(this.value, 'mobile')" />
          <button type="button" class="tr-tool-close" aria-label="Clear or collapse search" onclick="if((state.promptFilters.search||'').trim()){debouncedPromptSearch('', 'mobile');}else{togglePromptCompactTool(null);}">×</button>
        </div>
      </div>
    </div>
  `;

  const pqBodyHtml = `
    <div class="drop" id="queue-zip-drop" role="button" tabindex="0"
      onclick="document.getElementById('inline-bulk-files').click()"
      onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();document.getElementById('inline-bulk-files').click();}"
      ondragover="event.preventDefault(); this.classList.add('is-over')"
      ondragleave="this.classList.remove('is-over')"
      ondrop="handleInlineZipDrop(event)">
      <div>
        <strong>Tap or drop media files (images, videos, voice) or a .zip</strong>
        <p>Auto-assigns each file straight to its matching scene &amp; episode (e.g. <code>ep_141_s1_img.png</code>, <code>ep_2_is1_img.jpg</code>, <code>s1_video.mp4</code>).</p>
      </div>
      <span class="btn btn-small btn-primary">Select Files / Zip</span>
      <input type="file" id="inline-bulk-files" multiple accept="image/*,video/*,audio/*,.zip,.mp3,.wav,.m4a,.aac,.ogg" class="hidden" onclick="event.stopPropagation()" onchange="if(this.files?.length) uploadBulkFilesDirectly(Array.from(this.files), state.promptFilters.episodeId)" />
    </div>

    ${receiptHtml}

    ${groups.length ? `
      <div class="ep-stack">
        ${groupsHtml}
      </div>
      ${pagerHtml}
    ` : `
      <div class="panel">
        <div class="calm">
          <div class="pegrow"><i class="on"></i><i class="on"></i><i class="on"></i><i class="on"></i><i class="on"></i><i class="on"></i></div>
          ${status === 'pending' && hasFulfilledInScope ? `
            <p><strong>All pending prompts are fulfilled!</strong> Review uploaded media or assemble the final 9:16 Short.</p>
            <div class="acts">
              <button type="button" class="btn btn-primary" onclick="navigateTo('episode-tracker')">Preview &amp; Assemble →</button>
              <button type="button" class="btn" onclick="setPromptStatusFilter('all')">View Fulfilled Prompts</button>
            </div>
          ` : `
            <p><strong>No prompts match the current filter.</strong> Switch to "All" or extract prompts from a script in Script Studio.</p>
            <div class="acts">
              ${status !== 'all' ? `<button type="button" class="btn" onclick="setPromptStatusFilter('all')">Show all prompts</button>` : ''}
              <button type="button" class="btn btn-primary" onclick="navigateTo('script-viewer')">Open Script Studio</button>
            </div>
          `}
        </div>
      </div>
    `}
  `;

  const existingShell = partialOnly ? container.querySelector('#pq-shell') : null;
  const existingFilterSlot = existingShell?.querySelector('#pq-filter-slot');
  const existingBody = existingShell?.querySelector('#pq-body');
  const existingNav = existingShell?.querySelector('#pq-nav-row');

  if (existingShell && existingFilterSlot && existingBody && existingNav) {
    existingNav.querySelectorAll('.tr-nav-pill').forEach((btn) => {
      const isActive = btn.dataset.pqStatus === status;
      btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    });
    existingFilterSlot.innerHTML = pqFiltersHtml;
    existingBody.innerHTML = pqBodyHtml;
  } else {
    container.innerHTML = `
      <div class="page-head">
        <div>
          <h1>Prompts &amp; Files</h1>
          <p class="sub">Copy prompts into Gemini or Flow, then select your images, videos, or voice files (or a .zip) to match them automatically.</p>
        </div>
        <div class="head-acts pq-head-acts">
          <button type="button" class="btn btn-small" onclick="openBulkUploadModal(state.promptFilters.episodeId)">Upload Multiple Files</button>
          <button type="button" class="btn btn-small" onclick="navigateTo('script-viewer')">Scripts &amp; AI</button>
          <button type="button" class="btn btn-small" onclick="navigateTo('episode-tracker')">My Videos →</button>
        </div>
      </div>

      <div id="pq-shell">
        <div class="toolbar pq-toolbar-shell">
          ${pqNavHtml}
          <div id="pq-filter-slot" class="pq-filter-slot">${pqFiltersHtml}</div>
        </div>
        <div id="pq-body">${pqBodyHtml}</div>
      </div>
    `;
  }

  _bindPromptCompactOutsideClick();

  if (state.justPeggedIds.size) {
    setTimeout(() => { state.justPeggedIds.clear(); }, 900);
  }
}

function renderPromptAccordionRow(p, chevSvg) {
  const isDone = p.status === 'fulfilled';
  const isExpanded = state.expandedPromptIds.has(p.id);
  const isPegging = state.justPeggedIds.has(p.id);
  const pegIndex = Array.from(state.justPeggedIds).indexOf(p.id);
  const pegDelay = pegIndex >= 0 ? Math.min(pegIndex * 65, 650) : 0;

  const toolLower = String(p.target_tool || '').toLowerCase();
  const modelStr = String(p.model || '');
  const specs = (Array.isArray(p.specs) ? p.specs : []).filter((s) => {
    const low = String(s).toLowerCase();
    return s && !low.startsWith('tool:') && (!modelStr || !low.includes(modelStr.toLowerCase()));
  });

  const mediaUrl = isDone && p.file_path ? resolveAssetUrl(p.file_path) : '';
  let inlineMediaHtml = '';
  if (mediaUrl) {
    if (p.type === 'image') {
      inlineMediaHtml = `<div class="qmedia-preview"><img src="${escapeAttr(mediaUrl)}" alt="${escapeAttr(p.scene || 'Image preview')}" loading="lazy" /></div>`;
    } else if (p.type === 'video') {
      inlineMediaHtml = `<div class="qmedia-preview"><video controls playsinline preload="metadata" src="${escapeAttr(mediaUrl)}"></video></div>`;
    } else if (p.type === 'voice') {
      inlineMediaHtml = `<div class="qmedia-preview"><audio controls preload="metadata" src="${escapeAttr(mediaUrl)}"></audio></div>`;
    }
  }

  const chevron = chevSvg || '<svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';

  const rawExpected = String(p.expected_filename || p.id || '');
  const cleanFileName = rawExpected.replace(/(?:\.(?:png|jpe?g|webp|mp4|mov|webm|mkv|wav|mp3|m4a|aac|ogg))+$/i, '');
  const defaultFmtMap = { image: '.png', video: '.mp4', voice: '.wav' };
  const expectedFmt = p.expected_format || defaultFmtMap[p.type] || '';

  return `
    <div class="qrow ${isDone ? 'is-done' : ''} ${isPegging ? 'is-pegging' : ''}" style="--d:${pegDelay}ms">
      <button type="button" class="qrow-summary" aria-expanded="${isExpanded}" data-pid="${escapeAttr(p.id)}" onclick="togglePromptAccordion(this.dataset.pid)">
        <span class="hole" aria-hidden="true"></span>
        <span class="qrow-main">
          <span class="step-pill">${p.step_number || '?'}/${p.episode_total_steps || '?'}</span>
          <span class="qtype">${typeIconHtml(p.type)}${escapeHtml(typeLabel(p.type))}</span>
          <span style="font-weight:600; font-size:0.9rem;">${escapeHtml(p.scene)}</span>
          <span class="qname-wrap">
            <span class="qname-stem">${escapeHtml(cleanFileName)}</span>
            ${expectedFmt ? `<span class="fmt-pill" title="Save/upload in ${escapeAttr(expectedFmt)} format">${escapeHtml(expectedFmt)}</span>` : ''}
          </span>
        </span>
        <span style="display:flex; align-items:center; gap:8px;">
          <span class="qstatus-pill">${isDone ? 'Done' : 'Waiting'}</span>
          ${chevron}
        </span>
      </button>

      <div class="acc-panel ${isExpanded ? 'open' : ''}" data-prompt-panel="${escapeAttr(p.id)}">
        <div class="acc-inner">
          <div class="qrow-detail">
            <div class="qdetail-meta">
              <span><strong>Tool:</strong> ${escapeHtml(modelStr || p.target_tool || (toolLower || 'Gemini / Flow'))}</span>
              <span class="qdetail-file">
                <span style="color:var(--ink-muted);">Save as:</span>
                <code class="qname-stem">${escapeHtml(cleanFileName)}</code>
                <button type="button" class="link-btn" data-copy="${escapeAttr(cleanFileName)}" onclick="copyText(this.dataset.copy, 'File name')">Copy name</button>
              </span>
            </div>

            <div class="qprompt-box">${escapeHtml(p.prompt_text || '')}</div>
            ${inlineMediaHtml}

            <div class="qdetail-foot">
              <div class="chips-row">
                ${specs.map((s) => `<span class="spec-chip">${escapeHtml(s)}</span>`).join('')}
                ${p.fulfilled_file ? `<span class="spec-chip" style="border-color:var(--teal);">Uploaded: ${escapeHtml(p.fulfilled_file)}</span>` : ''}
              </div>
              <div style="display:flex; gap:8px; flex-wrap:wrap;">
                ${p.type === 'voice'
                  ? `<button type="button" class="btn btn-small" data-pid="${escapeAttr(p.id)}" onclick="copyVoiceLineById(this.dataset.pid)">Copy Spoken Line</button>`
                  : `<button type="button" class="btn btn-small" data-pid="${escapeAttr(p.id)}" onclick="copyPromptById(this.dataset.pid)">Copy Prompt</button>`
                }
                <button type="button" class="btn btn-small ${isDone ? '' : 'btn-primary'}" data-pid="${escapeAttr(p.id)}" onclick="openUploadModalById(this.dataset.pid)">
                  ${isDone ? 'Replace File' : 'Upload File'}
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  `;
}

let _pqOutsideBound = false;
function _bindPromptCompactOutsideClick() {
  if (_pqOutsideBound) return;
  _pqOutsideBound = true;
  document.addEventListener('pointerdown', (e) => {
    const bar = document.getElementById('pq-compact-bar');
    if (!bar || !state.promptFilters.expandedTool) return;
    if (bar.contains(e.target)) return;
    if (state.promptFilters.expandedTool === 'search' && (state.promptFilters.search || '').trim()) return;
    togglePromptCompactTool(null);
  });
}

function togglePromptCompactTool(toolName) {
  const next = (!toolName || state.promptFilters.expandedTool === toolName) ? null : toolName;
  state.promptFilters.expandedTool = next;
  const bar = document.getElementById('pq-compact-bar');
  if (!bar) return;
  bar.classList.toggle('has-active', Boolean(next));
  bar.querySelectorAll('.tr-tool-item[data-tool]').forEach((el) => {
    const isOpen = el.dataset.tool === next;
    el.classList.toggle('is-open', isOpen);
    const chip = el.querySelector('.tr-tool-chip');
    if (chip) chip.setAttribute('aria-expanded', String(isOpen));
  });
  if (next) {
    setTimeout(() => {
      const target = bar.querySelector(`.tr-tool-item[data-tool="${next}"] select, .tr-tool-item[data-tool="${next}"] input`);
      if (target) target.focus({ preventScroll: true });
    }, 60);
  }
}

let promptSearchTimer = null;
function debouncedPromptSearch(val, source = 'mobile') {
  state.promptFilters.search = val;
  if (source === 'mobile') {
    state.promptFilters.expandedTool = 'search';
  }
  state.promptPage = 1;
  clearTimeout(promptSearchTimer);
  promptSearchTimer = setTimeout(async () => {
    await renderPromptQueue(document.getElementById('screen-content'), true);
    const targetId = source === 'desktop' ? 'prompt-search-desktop' : 'prompt-search-mobile';
    const inp = document.getElementById(targetId) || document.getElementById('prompt-search-desktop') || document.getElementById('prompt-search-mobile');
    if (inp) {
      inp.focus();
      inp.setSelectionRange(inp.value.length, inp.value.length);
    }
  }, 220);
}

function setPromptStatusFilter(val) {
  state.promptFilters.status = val;
  state.promptPage = 1;
  saveUiState();
  renderPromptQueue(document.getElementById('screen-content'), true);
}

function setPromptTypeFilter(val) {
  state.promptFilters.type = val;
  state.promptFilters.expandedTool = null;
  state.promptPage = 1;
  saveUiState();
  renderPromptQueue(document.getElementById('screen-content'), true);
}

function setPromptEpisodeFilter(val) {
  state.promptFilters.episodeId = val;
  state.promptFilters.expandedTool = null;
  state.promptPage = 1;
  if (val !== 'all') {
    state.toggledEpisodeIds.add(val);
    state.expandedEpisodeIds.add(val);
  }
  saveUiState();
  renderPromptQueue(document.getElementById('screen-content'), true);
}

function setPromptPage(page) {
  state.promptPage = page;
  saveUiState();
  renderPromptQueue(document.getElementById('screen-content'), true);
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function toggleEpisodeGroup(epId) {
  state.toggledEpisodeIds.add(epId);
  const willOpen = !state.expandedEpisodeIds.has(epId);
  if (willOpen) {
    state.expandedEpisodeIds.add(epId);
  } else {
    state.expandedEpisodeIds.delete(epId);
  }
  saveUiState();
  // Smooth in-place toggle without rebuilding the DOM
  const panel = document.querySelector(`[data-ep-panel="${CSS.escape(epId)}"]`);
  const btn = document.querySelector(`.ep-group-head[data-eid="${CSS.escape(epId)}"]`);
  const lbl = document.querySelector(`[data-ep-toggle-lbl="${CSS.escape(epId)}"] span`);
  if (panel && btn) {
    panel.classList.toggle('open', willOpen);
    btn.setAttribute('aria-expanded', String(willOpen));
    if (lbl) lbl.textContent = willOpen ? 'Collapse' : 'Expand';
    return;
  }
  renderPromptQueue(document.getElementById('screen-content'));
}

function toggleAllVisibleEpisodes(expand) {
  const groups = groupPromptsByEpisode(state.prompts);
  const startIdx = (state.promptPage - 1) * EP_PAGE_SIZE;
  const paged = groups.slice(startIdx, startIdx + EP_PAGE_SIZE);
  for (const g of paged) {
    state.toggledEpisodeIds.add(g.episode_id);
    if (expand) state.expandedEpisodeIds.add(g.episode_id);
    else state.expandedEpisodeIds.delete(g.episode_id);
    const panel = document.querySelector(`[data-ep-panel="${CSS.escape(g.episode_id)}"]`);
    const btn = document.querySelector(`.ep-group-head[data-eid="${CSS.escape(g.episode_id)}"]`);
    const lbl = document.querySelector(`[data-ep-toggle-lbl="${CSS.escape(g.episode_id)}"] span`);
    if (panel && btn) {
      panel.classList.toggle('open', expand);
      btn.setAttribute('aria-expanded', String(expand));
      if (lbl) lbl.textContent = expand ? 'Collapse' : 'Expand';
    }
  }
}

function togglePromptAccordion(promptId) {
  const willOpen = !state.expandedPromptIds.has(promptId);
  if (willOpen) {
    state.expandedPromptIds.add(promptId);
  } else {
    state.expandedPromptIds.delete(promptId);
  }
  // Smooth in-place toggle without rebuilding the DOM
  const panel = document.querySelector(`[data-prompt-panel="${CSS.escape(promptId)}"]`);
  const btn = document.querySelector(`.qrow-summary[data-pid="${CSS.escape(promptId)}"]`);
  if (panel && btn) {
    panel.classList.toggle('open', willOpen);
    btn.setAttribute('aria-expanded', String(willOpen));
    return;
  }
  renderPromptQueue(document.getElementById('screen-content'));
}

function toggleEpisodePromptDetails(epId, expand) {
  const epPrompts = state.prompts.filter((p) => p.episode_id === epId);
  for (const p of epPrompts) {
    if (expand) state.expandedPromptIds.add(p.id);
    else state.expandedPromptIds.delete(p.id);
    const panel = document.querySelector(`[data-prompt-panel="${CSS.escape(p.id)}"]`);
    const btn = document.querySelector(`.qrow-summary[data-pid="${CSS.escape(p.id)}"]`);
    if (panel && btn) {
      panel.classList.toggle('open', expand);
      btn.setAttribute('aria-expanded', String(expand));
    }
  }
}

function copyPromptById(promptId) {
  const p = state.prompts.find((x) => x.id === promptId);
  if (p) copyText(p.prompt_text || '', 'Prompt');
}

function copyVoiceLineById(promptId) {
  const p = state.prompts.find((x) => x.id === promptId);
  if (!p) return;
  const raw = String(p.prompt_text || '');
  const spoken = raw
    .split(/\n\s*\[Delivery Cues:/i)[0]
    .trim()
    .replace(/^["“]+|["”]+$/g, '')
    .trim();
  copyText(spoken || raw, 'Spoken line');
}

function focusEpisodeInQueue(epId) {
  state.promptFilters.episodeId = epId;
  state.promptFilters.status = 'all';
  state.expandedEpisodeIds.add(epId);
  navigateTo('prompt-queue');
}

function openTrackerForEpisode(epId) {
  state.epTrackerFilter = 'all';
  state.epTrackerSearch = '';
  state.toggledTrackerEpIds.add(epId);
  state.expandedTrackerEpIds.add(epId);
  delete state.trackerStoryboards[epId];
  navigateTo('episode-tracker');
}

function dismissZipReceipt() {
  state.lastZipReceipt = null;
  renderPromptQueue(document.getElementById('screen-content'));
}

function handleInlineZipDrop(e) {
  e.preventDefault();
  e.currentTarget.classList.remove('is-over');
  const files = Array.from(e.dataTransfer?.files || []);
  if (files.length) uploadBulkFilesDirectly(files, state.promptFilters.episodeId);
}

async function uploadBulkFilesDirectly(fileList, episodeId = 'all') {
  const files = Array.from(fileList || []).filter(Boolean);
  if (!files.length) return;

  if (files.length === 1 && files[0].name.toLowerCase().endsWith('.zip')) {
    return uploadZipDirectly(files[0], episodeId);
  }

  const formData = new FormData();
  for (const f of files) {
    formData.append('files', f);
  }
  if (episodeId && episodeId !== 'all') formData.append('episode_id', episodeId);

  try {
    showToast(`Auto-matching ${files.length} file(s)...`);
    const res = await apiJson('/api/prompts/bulk-upload-files', {
      method: 'POST',
      body: formData,
      loaderLabel: `Auto-assigning ${files.length} file(s)...`
    });
    state.lastZipReceipt = res;
    state.justPeggedIds = new Set((res.matched_items || []).map((m) => m.prompt_id));
    if ((res.fulfilled_count || 0) > 0 && state.promptFilters.status === 'pending') {
      state.promptFilters.status = 'all';
    }
    if (Array.isArray(res.affected_episodes)) {
      res.affected_episodes.forEach((epId) => {
        state.toggledEpisodeIds.add(epId);
        state.expandedEpisodeIds.add(epId);
      });
    }
    showToast(`Auto-fulfilled ${res.fulfilled_count || 0} prompt(s) from ${files.length} file(s)`);
    await refreshNavBadges();
    await renderCurrentRoute();
  } catch (err) {
    showToast(err.message);
  }
}

async function uploadZipDirectly(file, episodeId = 'all') {
  const formData = new FormData();
  formData.append('file', file);
  if (episodeId && episodeId !== 'all') formData.append('episode_id', episodeId);

  try {
    showToast(`Unpacking ${file.name}...`);
    const res = await apiJson('/api/prompts/bulk-upload-zip', {
      method: 'POST',
      body: formData
    });
    state.lastZipReceipt = res;
    state.justPeggedIds = new Set((res.matched_items || []).map((m) => m.prompt_id));
    if ((res.fulfilled_count || 0) > 0 && state.promptFilters.status === 'pending') {
      state.promptFilters.status = 'all';
    }
    if (Array.isArray(res.affected_episodes)) {
      res.affected_episodes.forEach((epId) => {
        state.toggledEpisodeIds.add(epId);
        state.expandedEpisodeIds.add(epId);
      });
    }
    showToast(`Fulfilled ${res.fulfilled_count || 0} prompt(s) from ${file.name}`);
    await refreshNavBadges();
    await renderCurrentRoute();
  } catch (err) {
    showToast(err.message);
  }
}

/* =========================================================
   SCREEN 3: EPISODE TRACKER
   ========================================================= */

async function renderEpisodeTracker(container) {
  const filter = state.epTrackerFilter || 'all';
  const episodes = await apiJson(`/api/episodes?filter=${encodeURIComponent(filter)}`);
  state.episodes = Array.isArray(episodes) ? episodes : [];

  try {
    const activeAsm = sessionStorage.getItem('yt_active_assemble_ep');
    if (activeAsm && state.assemblingEpId !== activeAsm && !_assemblyPollState[activeAsm]) {
      _resumeAssemblyIfActive(activeAsm);
    }
  } catch {}

  const searchQ = (state.epTrackerSearch || '').trim().toLowerCase();
  const filtered = searchQ
    ? state.episodes.filter((ep) =>
        `${ep.id} ${ep.title} ${ep.stage} ${ep.scheduled_date || ''}`.toLowerCase().includes(searchQ)
      )
    : state.episodes;

  const totalPages = Math.max(1, Math.ceil(filtered.length / EP_PAGE_SIZE));
  if (state.epTrackerPage > totalPages) state.epTrackerPage = totalPages;
  if (state.epTrackerPage < 1) state.epTrackerPage = 1;
  const start = (state.epTrackerPage - 1) * EP_PAGE_SIZE;
  const pageEps = filtered.slice(start, start + EP_PAGE_SIZE);

  // Auto-open once if only 1 episode exists in view
  if (pageEps.length === 1) {
    const onlyId = pageEps[0].id;
    if (!state.toggledTrackerEpIds.has(onlyId)) {
      state.toggledTrackerEpIds.add(onlyId);
      state.expandedTrackerEpIds.add(onlyId);
    }
  }

  // Prefetch storyboards silently for expanded episodes without flashing global loader
  const needFetch = pageEps.filter((ep) => state.expandedTrackerEpIds.has(ep.id) && !state.trackerStoryboards[ep.id]);
  if (needFetch.length) {
    Promise.all(
      needFetch.map((ep) =>
        apiJson(`/api/episodes/${encodeURIComponent(ep.id)}/storyboard`, { silentLoader: true })
          .then((sb) => { state.trackerStoryboards[ep.id] = sb; })
          .catch(() => { state.trackerStoryboards[ep.id] = { scenes: [] }; })
      )
    ).then(() => {
      if (state.currentRoute === 'episode-tracker') renderEpisodeTracker(document.getElementById('screen-content'));
    });
  }

  const listHtml = pageEps.map((ep) => {
    const isOpen = state.expandedTrackerEpIds.has(ep.id);
    const curIdx = stageIndexForEpisode(ep);
    const total = Number(ep.total_prompts || 0);
    const done = Number(ep.fulfilled_prompts || 0);
    const pct = total ? Math.round((done / total) * 100) : (ep.output_file ? 100 : 0);
    const allFulfilled = total > 0 && done >= total;
    const isComplete = allFulfilled || Boolean(ep.output_file);
    const isAssembling = state.assemblingEpId === ep.id;
    const asmRes = state.lastAssemblyResult[ep.id];
    const sb = state.trackerStoryboards[ep.id];

    let asmBannerHtml = '';
    if (asmRes) {
      if (asmRes.status === 'error') {
        asmBannerHtml = `
          <div class="vault-err" style="margin-top:var(--s3);">
            <div><strong>Assembly Error:</strong> ${escapeHtml(asmRes.message || 'Unknown error')}</div>
            ${asmRes.error_detail ? `<div style="margin-top:4px; font-family:var(--font-mono); font-size:0.78rem; font-weight:400;">${escapeHtml(asmRes.error_detail)}</div>` : ''}
          </div>
        `;
      } else {
        asmBannerHtml = `
          <div class="notice" style="margin-top:var(--s3);">
            <div class="msg">${escapeHtml(asmRes.message || 'Assembly updated')}</div>
            ${asmRes.output_file ? `<button type="button" class="btn btn-small btn-teal" data-eid="${escapeAttr(ep.id)}" onclick="openFinalVideoPreview(this.dataset.eid)">Fullscreen Player</button>` : ''}
          </div>
        `;
      }
    }

    const vidVer = state.renderVersions[ep.id] || ep.output_version || sb?.output_version || '1';
    const vidUrl = ep.output_file ? `${resolveAssetUrl(ep.output_file)}?t=${encodeURIComponent(vidVer)}` : '';
    const musicVer = state.musicVersions[ep.id] || sb?.music_version || '1';
    const musicUrl = sb?.music_file ? `${resolveAssetUrl(sb.music_file)}?t=${encodeURIComponent(musicVer)}` : '';
    const epEdits = sb?.video_edits || ep.video_edits || {};
    const voiceVol = Number(epEdits.voice_volume ?? 1.0);
    const musicVol = Number(sb?.music_volume ?? ep.music_volume ?? 0.22);
    const voicePct = Math.round(voiceVol * 100);
    const musicPct = Math.round(musicVol * 100);
    const activeEditTags = [];
    if (Math.abs(Number(epEdits.zoom ?? 1.0) - 1.0) > 0.01) activeEditTags.push(`Zoom ${Number(epEdits.zoom).toFixed(2)}x`);
    if (Math.abs(Number(epEdits.speed ?? 1.0) - 1.0) > 0.01) activeEditTags.push(`Speed ${Number(epEdits.speed).toFixed(2)}x`);
    if (epEdits.color_preset && epEdits.color_preset !== 'none') activeEditTags.push(`Look: ${epEdits.color_preset}`);
    if (epEdits.motion_effect && epEdits.motion_effect !== 'none') activeEditTags.push(`Motion FX`);
    if (epEdits.voice_effect && epEdits.voice_effect !== 'none') activeEditTags.push(`Voice: ${epEdits.voice_effect}`);
    if (Number(epEdits.trim_start || 0) > 0.01 || epEdits.trim_end != null) activeEditTags.push(`Video Cut`);
    if (Number(epEdits.music_start || 0) > 0.01 || epEdits.music_end != null) activeEditTags.push(`Audio Cut`);
    if (epEdits.logo_enabled) activeEditTags.push(`Channel Logo`);

    const bodyHtml = isOpen ? `
      <div class="ep-body" style="background:var(--paper); padding:var(--s4) var(--s5);">
        <ol class="strip" aria-label="Production stages">
          ${PIPELINE_STAGES.map((st, idx) => {
            const cls = idx < curIdx ? 'done' : idx === curIdx ? 'current' : '';
            return `<li class="${cls}"><span class="peg-dot"></span><span class="stage">${escapeHtml(st)}</span></li>`;
          }).join('')}
        </ol>

        <div class="tracker-workbench">
          <div class="tracker-video-box">
            ${state.assemblingEpId === ep.id ? (() => {
              const prog = state.assemblyProgress[ep.id] || { displayPct: 1, targetPct: 1, stage: 'Preparing scenes...' };
              const pctVal = Math.max(1, Math.min(100, Math.round(prog.displayPct || 1)));
              const dashOffset = (125.66 * (1 - pctVal / 100)).toFixed(2);
              return `
                <div class="stage-loader is-pct-loader">
                  <div class="pct-ring-wrap">
                    <svg class="pct-ring-svg" viewBox="0 0 48 48" aria-hidden="true">
                      <circle class="pct-ring-track" cx="24" cy="24" r="20" />
                      <circle id="ep-render-ring-${escapeAttr(ep.id)}" class="pct-ring-fill" cx="24" cy="24" r="20" style="stroke-dashoffset:${dashOffset}" />
                    </svg>
                    <span id="ep-render-pct-${escapeAttr(ep.id)}" class="pct-ring-value">${pctVal}%</span>
                  </div>
                  <span id="ep-render-stage-${escapeAttr(ep.id)}" class="stage-loader-title">${escapeHtml(prog.stage || 'Creating video...')}</span>
                  <div class="stage-loader-bar"><span id="ep-render-bar-${escapeAttr(ep.id)}" style="width:${pctVal}%"></span></div>
                  <span class="stage-loader-meta">Building your MP4...</span>
                </div>
              `;
            })() : (state.remixingEpId === ep.id ? `
              <div class="stage-loader">
                <span class="ui-spinner"></span>
                <span>Updating audio mix...</span>
              </div>
            ` : '')}
            ${vidUrl ? `
              <video id="ep-video-player-${escapeAttr(ep.id)}" controls playsinline preload="metadata" src="${escapeAttr(vidUrl)}" onerror="onTrackerVideoLoadError('${escapeAttr(ep.id)}', this)"></video>
              <div style="width:100%; padding:8px 10px; background:var(--pine); color:var(--paper); display:flex; justify-content:space-between; align-items:center; font-size:0.76rem;">
                <span>final_render.mp4</span>
                <a href="${escapeAttr(resolveAssetUrl(ep.output_file))}" download="final_render.mp4" style="color:var(--teal); font-weight:700; text-decoration:none;">Download MP4</a>
              </div>
            ` : `
              <div class="tracker-video-empty">
                <strong>No Final Render Yet</strong>
                <span>Upload scene media in Prompt Queue, then click Assemble Final Cut to preview your 9:16 edit right here.</span>
              </div>
            `}
          </div>

          <div class="tracker-side">
            <div class="tracker-meta-box">
              <div><strong>Topic:</strong> ${escapeHtml(ep.topic || ep.title)}</div>
              <div style="color:var(--ink-muted);"><strong>Angle:</strong> ${escapeHtml(ep.angle || '—')}</div>
              <div style="display:flex; gap:8px; flex-wrap:wrap; margin-top:4px;">
                <span class="spec-chip">Duration: ${escapeHtml(ep.target_duration || '45s')}</span>
                ${ep.score ? `<span class="spec-chip">Hook Score: ${escapeHtml(ep.score)}/100</span>` : ''}
                ${ep.scheduled_date ? `<span class="spec-chip">Scheduled: ${escapeHtml(ep.scheduled_date)}</span>` : ''}
                ${activeEditTags.map((t) => `<span class="spec-chip" style="border-color:var(--teal); color:var(--pine);">${escapeHtml(t)}</span>`).join('')}
              </div>
            </div>

            <div class="tracker-music-bar">
              <div class="tracker-music-top">
                <div class="music-info">
                  <strong>Audio Mix &amp; Backing Track ${sb?.music_name ? `· ${escapeHtml(sb.music_name)}` : ''}</strong>
                  <span id="ep-music-sub-${escapeAttr(ep.id)}" style="font-size:0.76rem; color:var(--ink-muted);">
                    Voice: ${voicePct}%${sb?.music_file ? ` · Music: ${musicPct}% (auto-loops &amp; fades)` : ' · No BGM attached'}
                    ${ep.output_file ? ' · Synced with video' : ''}
                  </span>
                </div>
                <div class="music-acts">
                  ${sb?.music_file ? `
                    <button type="button" class="btn btn-small" onclick="clearEpisodeMusic('${escapeAttr(ep.id)}')">Remove</button>
                  ` : ''}
                  <label class="btn btn-small" style="margin:0; cursor:pointer;">
                    ${sb?.music_file ? 'Replace Track' : 'Attach Audio'}
                    <input type="file" accept=".mp3,.wav,.m4a,.aac,.ogg" class="hidden" onchange="if(this.files[0]) uploadEpisodeMusic('${escapeAttr(ep.id)}', this.files[0])" />
                  </label>
                </div>
              </div>

              <div class="tracker-audio-sliders">
                <label class="tracker-audio-slider-row">
                  <span class="tracker-audio-slider-head">
                    <span>Voiceover Level</span>
                    <span id="ep-card-voice-pct-${escapeAttr(ep.id)}">${voicePct}%</span>
                  </span>
                  <input
                    id="ep-card-voice-slider-${escapeAttr(ep.id)}"
                    type="range" min="0" max="1.6" step="0.01" value="${voiceVol}"
                    oninput="previewCardAudioSliders('${escapeAttr(ep.id)}')"
                    onchange="applyCardAudioLevels('${escapeAttr(ep.id)}')"
                  />
                </label>
                <label class="tracker-audio-slider-row ${sb?.music_file ? '' : 'is-disabled-group'}" ${sb?.music_file ? '' : 'title="Add audio track first"'}>
                  <span class="tracker-audio-slider-head">
                    <span>Music Track Level</span>
                    <span id="ep-card-music-pct-${escapeAttr(ep.id)}">${musicPct}%</span>
                  </span>
                  <input
                    id="ep-card-music-slider-${escapeAttr(ep.id)}"
                    type="range" min="0" max="1.0" step="0.01" value="${musicVol}"
                    ${sb?.music_file ? '' : 'disabled title="Add audio track first"'}
                    oninput="previewCardAudioSliders('${escapeAttr(ep.id)}')"
                    onchange="applyCardAudioLevels('${escapeAttr(ep.id)}')"
                  />
                </label>
              </div>

              ${musicUrl ? `
                <audio
                  id="ep-music-player-${escapeAttr(ep.id)}"
                  class="tracker-music-player"
                  controls
                  preload="metadata"
                  data-vol="${musicVol}"
                  onloadedmetadata="this.volume=Math.max(0.0,Math.min(1,levelRatioToGain(Number(this.dataset.vol??0.22))))"
                  onplay="this.volume=Math.max(0.0,Math.min(1,levelRatioToGain(Number(this.dataset.vol??0.22))))"
                  src="${escapeAttr(musicUrl)}"
                ></audio>
              ` : ''}
            </div>
          </div>
        </div>

        ${asmBannerHtml}

        <div class="ep-actions">
          <div style="display:flex; gap:12px; flex-wrap:wrap; align-items:center;">
            ${ep.direct_edit ? `
              <button type="button" class="btn btn-small" data-eid="${escapeAttr(ep.id)}" onclick="openEditEpisodeModal(this.dataset.eid)">Edit Video, Logo &amp; Music</button>
            ` : `
              <button type="button" class="btn btn-small" data-eid="${escapeAttr(ep.id)}" onclick="openStoryboardModal(this.dataset.eid)">Preview All Files</button>
              <button type="button" class="link-btn" data-eid="${escapeAttr(ep.id)}" onclick="focusEpisodeInQueue(this.dataset.eid)">Prompts &amp; Files</button>
              <button type="button" class="link-btn" data-eid="${escapeAttr(ep.id)}" onclick="openScriptByEpisode(this.dataset.eid)">Edit Script</button>
              <button type="button" class="link-btn" data-eid="${escapeAttr(ep.id)}" onclick="openBulkUploadModal(this.dataset.eid)">Upload Files</button>
              <button type="button" class="link-btn" data-eid="${escapeAttr(ep.id)}" onclick="openEditEpisodeModal(this.dataset.eid)">Edit Video / Audio</button>
            `}
            <button type="button" class="link-btn" data-eid="${escapeAttr(ep.id)}" onclick="openAssignDateModal(this.dataset.eid)">Schedule</button>
            <button type="button" class="link-btn" data-eid="${escapeAttr(ep.id)}" onclick="openPublishEpisodeModal(this.dataset.eid)">Mark Published</button>
            <button type="button" class="link-btn" style="color:var(--coral);" data-eid="${escapeAttr(ep.id)}" onclick="deleteEpisodeById(this.dataset.eid)">Delete</button>
          </div>
          <div style="display:flex; gap:8px; flex-wrap:wrap; align-items:center;">
            ${allFulfilled || (ep.direct_edit && ep.output_file)
              ? `<button type="button" class="btn btn-primary btn-small" ${isAssembling ? 'disabled' : ''} data-eid="${escapeAttr(ep.id)}" onclick="triggerEpisodeAssembly(this.dataset.eid)">${isAssembling ? 'Creating Video...' : (ep.output_file ? 'Rebuild Final Video' : 'Create Final Video')}</button>`
              : (done > 0
                  ? `<button type="button" class="btn btn-small" ${isAssembling ? 'disabled' : ''} data-eid="${escapeAttr(ep.id)}" onclick="triggerEpisodeAssembly(this.dataset.eid)">${isAssembling ? 'Creating Video...' : `Build with Available (${done}/${total})`}</button>`
                  : (ep.direct_edit
                      ? `<button type="button" class="btn btn-small" data-eid="${escapeAttr(ep.id)}" onclick="openEditEpisodeModal(this.dataset.eid)">Upload Clip in Editor</button>`
                      : `<span style="font-size:0.8rem; color:var(--ink-muted);">Upload scene images, videos &amp; voice files to create video</span>`))
            }
            ${ep.output_file ? `
              <button type="button" class="btn btn-teal btn-small" data-eid="${escapeAttr(ep.id)}" onclick="openYoutubeUploadModal(this.dataset.eid)">Upload to YouTube →</button>
            ` : ''}
            ${ep.youtube_url ? `<a class="link-btn" href="${escapeAttr(ep.youtube_url)}" target="_blank" rel="noopener">YouTube ↗</a>` : ''}
          </div>
        </div>
      </div>
    ` : '';

    return `
      <section id="tracker-ep-${escapeAttr(ep.id)}" class="ep-group ${isComplete ? 'is-complete' : ''}">
        <button type="button" class="ep-group-head" aria-expanded="${isOpen}" data-eid="${escapeAttr(ep.id)}" onclick="toggleTrackerEpisode(this.dataset.eid)">
          <div>
            <div class="ep-title-row">
              <h2><span class="code">${escapeHtml(ep.id)}</span>${escapeHtml(ep.title)}</h2>
              <span class="spec-chip">${escapeHtml(ep.stage || 'Draft')}</span>
              ${ep.story_part_number ? `<span class="spec-chip">Part ${escapeHtml(ep.story_part_number)}</span>` : ''}
              ${ep.category ? `<span class="spec-chip">${escapeHtml(ep.category)}</span>` : ''}
              ${ep.direct_edit ? `<span class="spec-chip">Direct Edit</span>` : ''}
              ${ep.output_file ? `<span class="spec-chip" style="border-color:var(--teal);">MP4 Ready</span>` : (ep.video_purged ? `<span class="spec-chip">Script Saved</span>` : '')}
            </div>
            <div class="ep-sub">${ep.scheduled_date ? `Scheduled ${escapeHtml(ep.scheduled_date)} · ` : ''}${escapeHtml(ep.target_duration || '45s')} target</div>
          </div>
          <div class="ep-right">
            <div class="ep-prog">
              <div class="ep-prog-text">
                <span>${ep.direct_edit ? (ep.output_file ? 'Direct Clip Ready' : 'Upload Clip to Edit') : `${done} of ${total} fulfilled`}</span>
                <span>${pct}%</span>
              </div>
              <div class="ep-prog-bar"><span style="width:${pct}%"></span></div>
            </div>
            <span class="btn btn-small">${isOpen ? 'Collapse' : 'Open Preview'}</span>
          </div>
        </button>
        ${bodyHtml}
      </section>
    `;
  }).join('');

  container.innerHTML = `
    <div class="page-head">
      <div>
        <h1>My Videos</h1>
        <p class="sub">Track every video from script and file uploads to final video build and YouTube publish.</p>
      </div>
      <div class="head-acts">
        <button type="button" class="btn" onclick="syncPipelineFromDisk()">Refresh Folders</button>
        <button type="button" class="btn btn-primary" onclick="openCreateEpisodeModal()">+ New Video / Short</button>
      </div>
    </div>

    <div class="toolbar">
      <div class="seg" role="group" aria-label="Episode stage filter">
        <button type="button" aria-pressed="${filter === 'all'}" onclick="setTrackerFilter('all')">All</button>
        <button type="button" aria-pressed="${filter === 'media-pending'}" onclick="setTrackerFilter('media-pending')">Needs Files</button>
        <button type="button" aria-pressed="${filter === 'in-assembly'}" onclick="setTrackerFilter('in-assembly')">Ready to Build</button>
        <button type="button" aria-pressed="${filter === 'ready'}" onclick="setTrackerFilter('ready')">Scheduled / Ready</button>
        <button type="button" aria-pressed="${filter === 'published'}" onclick="setTrackerFilter('published')">Published</button>
      </div>
      <input type="search" id="tracker-search-input" placeholder="Search video by ID or title..." value="${escapeAttr(state.epTrackerSearch)}" oninput="debouncedTrackerSearch(this.value)" style="flex:1; min-width:190px;" />
    </div>

    <div class="ep-stack">
      ${pageEps.length ? listHtml : `
        <div class="panel">
          <div class="calm">
            <div class="pegrow"><i></i><i></i><i></i><i></i><i></i><i></i></div>
            <p><strong>No episodes match this filter.</strong></p>
            <div class="acts">
              ${filter !== 'all' || state.epTrackerSearch ? `<button type="button" class="btn" onclick="state.epTrackerSearch=''; setTrackerFilter('all')">Reset filters</button>` : ''}
              <button type="button" class="btn btn-primary" onclick="openCreateEpisodeModal()">+ New Short</button>
            </div>
          </div>
        </div>
      `}
    </div>

    ${filtered.length > EP_PAGE_SIZE ? `
      <div class="pager">
        <span>Showing ${start + 1}–${Math.min(start + EP_PAGE_SIZE, filtered.length)} of ${filtered.length} episodes</span>
        <div style="display:flex; gap:8px;">
          <button type="button" class="btn btn-small" ${state.epTrackerPage <= 1 ? 'disabled' : ''} onclick="state.epTrackerPage--; saveUiState(); renderEpisodeTracker(document.getElementById('screen-content'))">Previous</button>
          <button type="button" class="btn btn-small" ${state.epTrackerPage >= totalPages ? 'disabled' : ''} onclick="state.epTrackerPage++; saveUiState(); renderEpisodeTracker(document.getElementById('screen-content'))">Next</button>
        </div>
      </div>
    ` : ''}
  `;
}

let trackerSearchTimer = null;
function debouncedTrackerSearch(val) {
  state.epTrackerSearch = val;
  state.epTrackerPage = 1;
  clearTimeout(trackerSearchTimer);
  trackerSearchTimer = setTimeout(async () => {
    await renderEpisodeTracker(document.getElementById('screen-content'));
    const inp = document.getElementById('tracker-search-input');
    if (inp) {
      inp.focus();
      inp.setSelectionRange(inp.value.length, inp.value.length);
    }
  }, 180);
}

function setTrackerFilter(val) {
  state.epTrackerFilter = val;
  state.epTrackerPage = 1;
  saveUiState();
  renderEpisodeTracker(document.getElementById('screen-content'));
}

function toggleTrackerEpisode(epId) {
  state.toggledTrackerEpIds.add(epId);
  if (state.expandedTrackerEpIds.has(epId)) {
    state.expandedTrackerEpIds.delete(epId);
  } else {
    state.expandedTrackerEpIds.add(epId);
    delete state.trackerStoryboards[epId];
  }
  saveUiState();
  renderEpisodeTracker(document.getElementById('screen-content'));
}

const _assemblyPollState = {};

function _clearAssemblyPoll(epId) {
  const entry = _assemblyPollState[epId];
  if (!entry) return;
  clearInterval(entry.animId);
  clearInterval(entry.pollId);
  delete _assemblyPollState[epId];
}

function _patchAssemblyDom(epId) {
  const prog = state.assemblyProgress[epId];
  if (!prog) return;

  const pctVal = Math.max(1, Math.min(100, Math.round(prog.displayPct || 1)));
  const stageEl = document.getElementById(`ep-render-stage-${epId}`);
  if (stageEl && prog.stage) stageEl.textContent = prog.stage;

  const pctEl = document.getElementById(`ep-render-pct-${epId}`);
  if (pctEl) pctEl.textContent = `${pctVal}%`;

  const barEl = document.getElementById(`ep-render-bar-${epId}`);
  if (barEl) barEl.style.width = `${pctVal}%`;

  const ringEl = document.getElementById(`ep-render-ring-${epId}`);
  if (ringEl) ringEl.style.strokeDashoffset = (125.66 * (1 - pctVal / 100)).toFixed(2);
}

function _tickAssemblyDisplayPct(epId) {
  const prog = state.assemblyProgress[epId];
  if (!prog) return;
  const target = Math.max(1, Math.min(100, Number(prog.targetPct || 1)));
  const current = Number(prog.displayPct || 1);
  if (current < target) {
    const step = target >= 100 ? Math.max(2, Math.ceil((target - current) / 3)) : 1;
    prog.displayPct = Math.min(target, current + step);
  } else {
    prog.displayPct = Math.max(1, target);
  }
  _patchAssemblyDom(epId);
}

async function _finalizeAssemblyJob(epId, job) {
  const res = (job && job.result) ? job.result : (job || {});
  if (res.status === 'ready' || res.output_file) {
    const curProg = state.assemblyProgress[epId] || { displayPct: 95 };
    curProg.targetPct = 100;
    curProg.stage = 'Video ready!';
    state.assemblyProgress[epId] = curProg;
    while ((state.assemblyProgress[epId]?.displayPct || 0) < 100) {
      _tickAssemblyDisplayPct(epId);
      await new Promise((r) => setTimeout(r, 35));
    }
    await new Promise((r) => setTimeout(r, 180));
  }

  _clearAssemblyPoll(epId);
  try { sessionStorage.removeItem('yt_active_assemble_ep'); } catch {}

  state.assemblingEpId = null;
  delete state.assemblyProgress[epId];
  _invalidateApiCache();
  delete state.trackerStoryboards[epId];

  if (res.status === 'ready' || res.output_file) {
    state.lastAssemblyResult[epId] = res;
    state.renderVersions[epId] = res.output_version || Date.now();
    showToast(res.message || `Final video ready for ${epId}!`, 'success');
  } else if (res.status === 'pending_media') {
    state.lastAssemblyResult[epId] = res;
    showToast(res.message || 'Upload scene visuals first.', 'warn');
  } else if (res.status === 'error') {
    state.lastAssemblyResult[epId] = res;
    showToast(res.error_detail || res.message || `Assembly failed for ${epId}`, 'error');
  }

  await Promise.all([
    refreshNavBadges(),
    apiJson(`/api/episodes/${encodeURIComponent(epId)}/storyboard`, { silentLoader: true, forceNetwork: true })
      .then((sb) => { state.trackerStoryboards[epId] = sb; })
      .catch(() => {})
  ]);

  if (state.currentRoute === 'episode-tracker') {
    state.toggledTrackerEpIds.add(epId);
    state.expandedTrackerEpIds.add(epId);
    await renderEpisodeTracker(document.getElementById('screen-content'));
  } else {
    await renderCurrentRoute();
  }
}

function _startAssemblyPolling(epId) {
  _clearAssemblyPoll(epId);
  let finalizing = false;
  const pollOnce = async () => {
    if (finalizing) return;
    try {
      const job = await apiJson(`/api/episodes/${encodeURIComponent(epId)}/assemble/status`, {
        silentLoader: true,
        forceNetwork: true
      });
      if (!job) return;
      if (job.status === 'running') {
        const cur = state.assemblyProgress[epId] || { displayPct: 1, targetPct: 1, stage: 'Preparing scenes...' };
        const serverPct = Math.max(1, Math.min(99, Number(job.pct || 1)));
        cur.targetPct = Math.max(cur.targetPct || 1, serverPct);
        if (job.stage) cur.stage = job.stage;
        state.assemblyProgress[epId] = cur;
        _patchAssemblyDom(epId);
        return;
      }
      finalizing = true;
      await _finalizeAssemblyJob(epId, job);
    } catch {
      // Transient network hiccup; keep polling cleanly
    }
  };

  _assemblyPollState[epId] = {
    animId: setInterval(() => _tickAssemblyDisplayPct(epId), 75),
    pollId: setInterval(pollOnce, 450)
  };
  pollOnce();
}

async function _resumeAssemblyIfActive(epId) {
  try {
    const job = await apiJson(`/api/episodes/${encodeURIComponent(epId)}/assemble/status`, {
      silentLoader: true,
      forceNetwork: true
    });
    if (job && job.status === 'running') {
      const pct = Math.max(1, Math.min(99, Number(job.pct || 1)));
      state.assemblingEpId = epId;
      state.toggledTrackerEpIds.add(epId);
      state.expandedTrackerEpIds.add(epId);
      state.assemblyProgress[epId] = {
        displayPct: pct,
        targetPct: pct,
        stage: job.stage || 'Creating video...'
      };
      await renderEpisodeTracker(document.getElementById('screen-content'));
      _startAssemblyPolling(epId);
    } else {
      sessionStorage.removeItem('yt_active_assemble_ep');
    }
  } catch {}
}

async function triggerEpisodeAssembly(epId) {
  if (state.assemblingEpId === epId) return;
  state.assemblingEpId = epId;
  state.toggledTrackerEpIds.add(epId);
  state.expandedTrackerEpIds.add(epId);
  state.assemblyProgress[epId] = {
    displayPct: 1,
    targetPct: 1,
    stage: 'Inspecting scene files...'
  };
  delete state.lastAssemblyResult[epId];
  try { sessionStorage.setItem('yt_active_assemble_ep', epId); } catch {}
  await renderCurrentRoute();

  try {
    const initJob = await apiJson(`/api/episodes/${encodeURIComponent(epId)}/assemble`, {
      method: 'POST',
      silentLoader: true
    });
    if (initJob && initJob.status !== 'running' && initJob.status !== 'idle') {
      await _finalizeAssemblyJob(epId, initJob);
      return;
    }
    if (initJob) {
      const p = Math.max(1, Math.min(99, Number(initJob.pct || 1)));
      state.assemblyProgress[epId] = {
        displayPct: 1,
        targetPct: p,
        stage: initJob.stage || 'Inspecting scene files...'
      };
      _patchAssemblyDom(epId);
    }
    _startAssemblyPolling(epId);
  } catch (err) {
    _clearAssemblyPoll(epId);
    try { sessionStorage.removeItem('yt_active_assemble_ep'); } catch {}
    state.assemblingEpId = null;
    delete state.assemblyProgress[epId];
    state.lastAssemblyResult[epId] = { status: 'error', message: err.message };
    showToast(`Assembly blocked: ${err.message}`, 'error');
    await refreshNavBadges();
    await renderCurrentRoute();
  }
}

function onTrackerVideoLoadError(epId, vidEl) {
  const box = vidEl?.closest('.tracker-video-box');
  if (!box || box.querySelector('.tracker-video-empty')) return;
  box.innerHTML = `
    <div class="tracker-video-empty">
      <strong>Clip File Not Available</strong>
      <span>This rendered clip is no longer on the server (e.g. Render restarted). Open the editor to re-fetch or upload the clip.</span>
      <button type="button" class="btn btn-primary btn-small" style="margin-top:8px;" onclick="openEditEpisodeModal('${escapeAttr(epId)}')">Open Video Editor</button>
    </div>
  `;
}

function releaseEpisodeMediaHandles(epId) {
  const audioEl = document.getElementById(`ep-music-player-${epId}`);
  if (audioEl) {
    try {
      audioEl.pause();
      audioEl.removeAttribute('src');
      audioEl.load();
    } catch {}
  }
  const vidEl = document.getElementById(`ep-video-player-${epId}`);
  if (vidEl) {
    try {
      vidEl.pause();
      vidEl.removeAttribute('src');
      vidEl.load();
    } catch {}
  }
}

async function autoRemixVideoAudioIfRendered(epId) {
  const ep = state.episodes.find((x) => x.id === epId);
  const sb = state.trackerStoryboards[epId];
  const hasOutput = Boolean(ep?.output_file || sb?.output_file);
  if (!hasOutput) return null;
  const sub = document.getElementById(`ep-music-sub-${epId}`);
  if (sub) sub.textContent = 'Updating final_render.mp4 audio mix (wait a moment)...';
  state.remixingEpId = epId;
  releaseEpisodeMediaHandles(epId);
  await renderEpisodeTracker(document.getElementById('screen-content'));
  try {
    const res = await apiJson(`/api/episodes/${encodeURIComponent(epId)}/music/remix`, { method: 'POST' });
    const newVer = res.output_version || Date.now();
    state.renderVersions[epId] = newVer;
    state.lastAssemblyResult[epId] = res;
    delete state.trackerStoryboards[epId];
    showToast(res.message || `Updated final_render.mp4 audio for ${epId}`);
    return res;
  } finally {
    state.remixingEpId = null;
  }
}

async function uploadEpisodeMusic(epId, file) {
  const existingVol = state.trackerStoryboards[epId]?.music_volume;
  const formData = new FormData();
  formData.append('file', file);
  if (existingVol !== undefined && existingVol !== null) {
    formData.append('volume', String(existingVol));
  }
  try {
    showToast(`Uploading music track ${file.name} & syncing video...`);
    releaseEpisodeMediaHandles(epId);
    const res = await apiJson(`/api/episodes/${encodeURIComponent(epId)}/music`, { method: 'POST', body: formData });
    state.musicVersions[epId] = res.music_version || Date.now();
    const ep = state.episodes.find((x) => x.id === epId);
    const hasOutput = Boolean(ep?.output_file || state.trackerStoryboards[epId]?.output_file);
    delete state.trackerStoryboards[epId];
    if (hasOutput) {
      await autoRemixVideoAudioIfRendered(epId);
    } else {
      showToast(`Attached ${file.name} — preview below or click Assemble Final Cut to mix into MP4!`);
    }
    await renderCurrentRoute();
  } catch (err) {
    showToast(`Music update error: ${err.message}`);
    await renderCurrentRoute();
  }
}

const _cardAudioNodes = new WeakMap();
const _cardAudioSyncState = {};

function _setCardVideoPreviewGain(epId, targetVoiceRatio, bakedVoiceRatio = 1.0) {
  const vidEl = document.getElementById(`ep-video-player-${epId}`);
  if (!vidEl) return;
  const targetGain = levelRatioToGain(targetVoiceRatio);
  const bakedGain = Math.max(0.05, levelRatioToGain(bakedVoiceRatio));
  const relGain = Math.max(0.0, Math.min(3.5, targetGain / bakedGain));

  try {
    let entry = _cardAudioNodes.get(vidEl);
    if (!entry) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) {
        const ctx = _studioAudioState.ctx || new AC();
        _studioAudioState.ctx = ctx;
        const src = ctx.createMediaElementSource(vidEl);
        const gain = ctx.createGain();
        src.connect(gain);
        gain.connect(ctx.destination);
        entry = { ctx, gain };
        _cardAudioNodes.set(vidEl, entry);
      }
    }
    if (entry && entry.ctx && entry.gain) {
      if (entry.ctx.state === 'suspended') entry.ctx.resume().catch(() => {});
      entry.gain.gain.setValueAtTime(relGain, entry.ctx.currentTime);
      vidEl.volume = 1.0;
      return;
    }
  } catch {
    // Fallback below if AudioContext cannot attach
  }
  vidEl.volume = Math.max(0.0, Math.min(1.0, relGain));
}

function previewCardAudioSliders(epId) {
  const vSlider = document.getElementById(`ep-card-voice-slider-${epId}`);
  const mSlider = document.getElementById(`ep-card-music-slider-${epId}`);
  const vVal = Number(vSlider?.value ?? 1.0);
  const mVal = Number(mSlider?.value ?? 0.22);
  const vBadge = document.getElementById(`ep-card-voice-pct-${epId}`);
  const mBadge = document.getElementById(`ep-card-music-pct-${epId}`);
  if (vBadge) vBadge.textContent = `${Math.round(vVal * 100)}%`;
  if (mBadge) mBadge.textContent = `${Math.round(mVal * 100)}%`;

  const ep = state.episodes.find((x) => x.id === epId);
  const sb = state.trackerStoryboards[epId];
  const bakedVoice = Number(sb?.video_edits?.voice_volume ?? ep?.video_edits?.voice_volume ?? 1.0);
  _setCardVideoPreviewGain(epId, vVal, bakedVoice);

  const sub = document.getElementById(`ep-music-sub-${epId}`);
  const hasOutput = Boolean(ep?.output_file || sb?.output_file);
  if (sub && hasOutput) {
    sub.textContent = `Voice: ${Math.round(vVal * 100)}%${sb?.music_file ? ` · Music: ${Math.round(mVal * 100)}%` : ''} · Previewing live`;
  }

  const player = document.getElementById(`ep-music-player-${epId}`);
  if (player) {
    player.dataset.vol = String(mVal);
    player.volume = Math.max(0.0, Math.min(1.0, levelRatioToGain(mVal)));
  }
}

async function _flushCardAudioSync(epId) {
  const sync = _cardAudioSyncState[epId];
  if (!sync) return;
  if (sync.inFlight) {
    sync.dirty = true;
    return;
  }

  sync.inFlight = true;
  sync.dirty = false;
  const { voiceVol, musicVol } = sync;

  const ep = state.episodes.find((x) => x.id === epId);
  const sb = state.trackerStoryboards[epId];
  const hasOutput = Boolean(ep?.output_file || sb?.output_file);
  const sub = document.getElementById(`ep-music-sub-${epId}`);
  if (sub) {
    sub.textContent = hasOutput
      ? `Voice: ${Math.round(voiceVol * 100)}%${sb?.music_file ? ` · Music: ${Math.round(musicVol * 100)}%` : ''} · Saving to MP4...`
      : `Voice: ${Math.round(voiceVol * 100)}% · Music: ${Math.round(musicVol * 100)}%`;
  }

  try {
    if (hasOutput) {
      const res = await apiJson(`/api/episodes/${encodeURIComponent(epId)}/edits`, {
        method: 'POST',
        silentLoader: true,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ voice_volume: voiceVol, music_volume: musicVol })
      });
      const newVer = res.output_version || Date.now();
      state.renderVersions[epId] = newVer;
      state.lastAssemblyResult[epId] = res;
      if (ep) {
        ep.music_volume = musicVol;
        ep.video_edits = res.video_edits || { ...(ep.video_edits || {}), voice_volume: voiceVol };
        ep.output_version = newVer;
      }
      if (sb) {
        sb.music_volume = musicVol;
        sb.video_edits = res.video_edits || { ...(sb.video_edits || {}), voice_volume: voiceVol };
        sb.output_version = newVer;
      }

      if (!sync.dirty) {
        const vidEl = document.getElementById(`ep-video-player-${epId}`);
        if (vidEl && res.output_file) {
          const wasPlaying = !vidEl.paused;
          const curTime = vidEl.currentTime || 0;
          vidEl.pause();
          _setCardVideoPreviewGain(epId, 1.0, 1.0);
          vidEl.src = `${resolveAssetUrl(res.output_file)}?t=${encodeURIComponent(newVer)}`;
          vidEl.load();
          vidEl.addEventListener('loadedmetadata', () => {
            try {
              if (curTime > 0 && curTime < vidEl.duration) vidEl.currentTime = curTime;
              if (wasPlaying) vidEl.play().catch(() => {});
            } catch {}
          }, { once: true });
        }
        if (sub) {
          sub.textContent = `Voice: ${Math.round(voiceVol * 100)}%${sb?.music_file ? ` · Music: ${Math.round(musicVol * 100)}%` : ''} · Saved in MP4`;
        }
        showToast(`Saved audio: Voice ${Math.round(voiceVol * 100)}%${sb?.music_file ? ` · Music ${Math.round(musicVol * 100)}%` : ''}`, 'success');
      }
    } else {
      await apiJson(`/api/episodes/${encodeURIComponent(epId)}/music/volume`, {
        method: 'PUT',
        silentLoader: true,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ volume: musicVol })
      });
      if (ep) ep.music_volume = musicVol;
      if (sb) sb.music_volume = musicVol;
      if (sub) sub.textContent = `Voice: ${Math.round(voiceVol * 100)}% · Music: ${Math.round(musicVol * 100)}%`;
      showToast('Saved audio levels (will bake on Build)');
    }
  } catch (err) {
    showToast(`Audio sync error: ${err.message}`, 'error');
  } finally {
    sync.inFlight = false;
    if (sync.dirty) {
      await _flushCardAudioSync(epId);
    }
  }
}

function applyCardAudioLevels(epId) {
  const vSlider = document.getElementById(`ep-card-voice-slider-${epId}`);
  const mSlider = document.getElementById(`ep-card-music-slider-${epId}`);
  const voiceVol = Math.max(0.0, Math.min(1.6, Number(vSlider?.value ?? 1.0)));
  const musicVol = Math.max(0.0, Math.min(1.0, Number(mSlider?.value ?? 0.22)));

  previewCardAudioSliders(epId);

  const sync = _cardAudioSyncState[epId] || { timerId: null, inFlight: false, dirty: false, voiceVol, musicVol };
  sync.voiceVol = voiceVol;
  sync.musicVol = musicVol;
  _cardAudioSyncState[epId] = sync;

  const ep = state.episodes.find((x) => x.id === epId);
  const sb = state.trackerStoryboards[epId];
  const sub = document.getElementById(`ep-music-sub-${epId}`);
  if (sub && (ep?.output_file || sb?.output_file)) {
    sub.textContent = `Voice: ${Math.round(voiceVol * 100)}%${sb?.music_file ? ` · Music: ${Math.round(musicVol * 100)}%` : ''} · Queued to save...`;
  }

  clearTimeout(sync.timerId);
  sync.timerId = setTimeout(() => {
    _flushCardAudioSync(epId);
  }, 450);
}

async function updateEpisodeMusicVol(epId, volumeVal) {
  const mSlider = document.getElementById(`ep-card-music-slider-${epId}`);
  if (mSlider) mSlider.value = String(volumeVal);
  previewCardAudioSliders(epId);
  await applyCardAudioLevels(epId);
}

async function clearEpisodeMusic(epId) {
  try {
    showToast(`Removing music from ${epId} & updating video...`);
    releaseEpisodeMediaHandles(epId);
    await apiJson(`/api/episodes/${encodeURIComponent(epId)}/music`, { method: 'DELETE' });
    const ep = state.episodes.find((x) => x.id === epId);
    const hasOutput = Boolean(ep?.output_file || state.trackerStoryboards[epId]?.output_file);
    delete state.musicVersions[epId];
    if (hasOutput) {
      await autoRemixVideoAudioIfRendered(epId);
    } else {
      delete state.trackerStoryboards[epId];
      showToast(`Removed background music from ${epId}`);
    }
    await renderCurrentRoute();
  } catch (err) {
    showToast(`Remove music error: ${err.message}`);
    await renderCurrentRoute();
  }
}

/* =========================================================
   SCREEN 5: SCRIPT STUDIO
   ========================================================= */

function parseScriptScenes(md) {
  if (!md) return [];
  const blocks = md.split(/\n(?=##+\s)/g);
  const parsed = [];
  for (const blk of blocks) {
    const lines = blk.trim().split('\n');
    const rawHeading = (lines[0] || '').trim();
    if (!rawHeading.startsWith('#')) continue;
    const heading = rawHeading.replace(/^#+\s*/, '').trim();
    if (!heading || (rawHeading.startsWith('# ') && !/hook|scene|beat|turn|payoff/i.test(heading))) continue;

    const body = lines.slice(1).join('\n');
    const onScreen = body.match(/\[ON SCREEN:\s*([\s\S]*?)\]/i);
    const visMatch = !onScreen && body.match(/(?:^|\n)\s*(?:Visual|Camera):\s*([^\n]+)/i);
    const voiceMatch = body.match(/(?:^|\n)\s*(?:Voice|Dialogue|Spoken):\s*([\s\S]*?)(?=\n(?:Delivery|Tone|Pacing|Visual|\[ON SCREEN|##|$))/i);
    const delivMatch = body.match(/(?:^|\n)\s*Delivery:\s*([^\n]+)/i);

    let voiceText = voiceMatch ? voiceMatch[1].replace(/\s+/g, ' ').trim().replace(/^["“]|["”]$/g, '') : '';
    if (!voiceText) {
      voiceText = lines.slice(1)
        .filter((l) => l.trim() && !/^\s*(\[ON SCREEN:|Visual:|Delivery:|Tone:|Pacing:|Topic:|Angle:|Target Duration:)/i.test(l))
        .join(' ')
        .trim();
    }

    const visualText = (onScreen ? onScreen[1] : (visMatch ? visMatch[1] : '')).replace(/\s+/g, ' ').trim();
    const deliveryText = delivMatch ? delivMatch[1].trim().replace(/^\[|\]$/g, '').trim() : '';
    const words = voiceText ? voiceText.split(/\s+/).filter(Boolean).length : 0;
    const estSec = words ? Math.max(3.5, Number((words / 2.4).toFixed(1))) : 0;

    parsed.push({
      label: heading,
      narration: voiceText,
      visual: visualText,
      delivery: deliveryText,
      words,
      estSec
    });
  }
  return parsed;
}

function serializeScenesToMarkdown(epMeta, existingMd, scenes) {
  const headerLines = [];
  const rawLines = (existingMd || '').split('\n');
  for (const line of rawLines) {
    if (/^##+\s/.test(line.trim())) break;
    if (line.trim()) headerLines.push(line);
  }
  if (!headerLines.length) {
    const title = epMeta?.title || 'Episode Script';
    headerLines.push(`# ${title} (${epMeta?.episode_id || ''})`);
    if (epMeta?.target_duration) headerLines.push(`Target Duration: ${epMeta.target_duration}`);
  }
  const sceneBlocks = scenes.map((sc) => {
    const label = (sc.label || 'Scene').trim();
    const vis = (sc.visual || '').trim();
    const voice = (sc.narration || '').trim();
    const deliv = (sc.delivery || '').trim();
    const out = [`## ${label}`];
    if (vis) out.push(`[ON SCREEN: ${vis}]`);
    out.push(`Voice: ${voice}`);
    if (deliv) out.push(`Delivery: [${deliv}]`);
    return out.join('\n');
  });
  return `${headerLines.join('\n')}\n\n${sceneBlocks.join('\n\n')}\n`;
}

function extractFirstHookLine(md) {
  if (!md) return '';
  const hookBlock = md.match(/##+\s*Hook[^\n]*\n([\s\S]*?)(?=\n##+\s|$)/i);
  if (hookBlock && hookBlock[1]) {
    const blk = hookBlock[1];
    const voiceMatch = blk.match(/(?:^|\n)\s*(?:Voice|Dialogue|Spoken):\s*([^\n]+)/i);
    if (voiceMatch && voiceMatch[1]) {
      return voiceMatch[1].replace(/\*\*/g, '').replace(/^["“]|["”]$/g, '').trim();
    }
    const cleanLine = blk.split('\n')
      .map((l) => l.trim())
      .find((l) => l && !/^\[ON SCREEN:/i.test(l) && !/^(Visual|Delivery|Tone|Pacing):/i.test(l));
    if (cleanLine) return cleanLine.replace(/\*\*/g, '').trim();
  }
  const lines = md.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#') && !l.startsWith('---') && !/^\[ON SCREEN:/i.test(l));
  return (lines[0] || '').replace(/^(Voice|Dialogue|Spoken):\s*/i, '').trim();
}

let scriptSearchTimer = null;
function debouncedScriptSearch(val) {
  state.scriptSearch = val;
  clearTimeout(scriptSearchTimer);
  scriptSearchTimer = setTimeout(async () => {
    await renderScriptViewer(document.getElementById('screen-content'));
    const inp = document.getElementById('script-search-input');
    if (inp) {
      inp.focus();
      inp.setSelectionRange(inp.value.length, inp.value.length);
    }
  }, 180);
}

function syncSaveDot(epId, content) {
  const active = state.scripts.find((s) => s.episode_id === epId);
  const dirty = content !== (active?.content ?? '');
  const saveBtn = document.getElementById('btn-save-script');
  if (!saveBtn) return;
  saveBtn.classList.toggle('has-dot', dirty);
  const existing = saveBtn.querySelector('.dot');
  if (dirty && !existing) {
    const dot = document.createElement('span');
    dot.className = 'dot';
    dot.title = 'Unsaved changes';
    saveBtn.appendChild(dot);
  } else if (!dirty && existing) {
    existing.remove();
  }
}

function onScriptEditorInput(epId, val) {
  state.dirtyScripts[epId] = val;
  syncSaveDot(epId, val);
}

function onStructuredSceneEdit(epId, idx, field, val) {
  const active = state.scripts.find((s) => s.episode_id === epId);
  const currentMd = state.dirtyScripts[epId] ?? active?.content ?? '';
  const scenes = parseScriptScenes(currentMd);
  if (!scenes[idx]) return;
  scenes[idx][field] = val;
  const newMd = serializeScenesToMarkdown(active, currentMd, scenes);
  state.dirtyScripts[epId] = newMd;
  syncSaveDot(epId, newMd);

  // Update timing pill live for that scene card without full re-render
  if (field === 'narration') {
    const pill = document.getElementById(`sc-timing-${idx}`);
    if (pill) {
      const words = val.trim() ? val.trim().split(/\s+/).filter(Boolean).length : 0;
      const estSec = words ? Math.max(3.5, Number((words / 2.4).toFixed(1))) : 0;
      pill.textContent = estSec ? `~${estSec}s · ${words}w` : '0w';
      pill.style.borderColor = estSec > 6.5 ? 'var(--sun)' : '';
    }
  }
}

function addStructuredScene(epId) {
  const active = state.scripts.find((s) => s.episode_id === epId);
  const currentMd = state.dirtyScripts[epId] ?? active?.content ?? '';
  const scenes = parseScriptScenes(currentMd);
  const nextNum = scenes.length;
  scenes.push({
    label: nextNum === 0 ? 'Hook' : `Scene ${nextNum}`,
    visual: 'Vertical 9:16 shot matching the scene beat.',
    narration: 'Write spoken dialogue here.',
    delivery: 'Calm, engaging tone'
  });
  state.dirtyScripts[epId] = serializeScenesToMarkdown(active, currentMd, scenes);
  renderScriptViewer(document.getElementById('screen-content'));
}

function removeStructuredScene(epId, idx) {
  const active = state.scripts.find((s) => s.episode_id === epId);
  const currentMd = state.dirtyScripts[epId] ?? active?.content ?? '';
  const scenes = parseScriptScenes(currentMd);
  if (scenes.length <= 1) {
    showToast('Keep at least one scene in the script');
    return;
  }
  scenes.splice(idx, 1);
  state.dirtyScripts[epId] = serializeScenesToMarkdown(active, currentMd, scenes);
  renderScriptViewer(document.getElementById('screen-content'));
}

function renderAiRefinerPanel(epId, place = 'script') {
  const chats = Array.isArray(state.aiChats[epId]) ? state.aiChats[epId] : [];
  const pendingMd = state.aiPendingDrafts[epId] || null;
  const sending = Boolean(state.aiSending[epId]);
  const inputId = `ai-refiner-input-${place}-${epId}`;

  return `
    <section class="ai-refiner-box" aria-label="Ask Gemini AI to edit or add prompts">
      <div class="ai-refiner-head">
        <div>
          <strong>Ask Gemini AI (Fix, Expand, or Add Missing Scenes &amp; Prompts)</strong>
          <div style="font-size:0.76rem; color:var(--ink-muted);">
            Gemini sees your full script, duration &amp; prompts. Ask questions or tell it what to change (e.g. &ldquo;Add 3 more scenes for a 2 min video&rdquo; or &ldquo;Make Scene 2 image darker&rdquo;).
          </div>
        </div>
        ${chats.length ? `<button type="button" class="link-btn" style="font-size:0.75rem;" data-eid="${escapeAttr(epId)}" onclick="state.aiChats[this.dataset.eid]=[]; delete state.aiPendingDrafts[this.dataset.eid]; renderCurrentRoute();">Clear Chat</button>` : ''}
      </div>

      ${chats.length ? `
        <div class="ai-chat-thread">
          ${chats.map((turn) => `
            <div class="ai-chat-bubble ${turn.role === 'user' ? 'user' : 'assistant'}">${escapeHtml(turn.text)}</div>
          `).join('')}
        </div>
      ` : ''}

      ${pendingMd ? `
        <div class="ai-apply-bar">
          <span><strong>Updated script ready from Gemini!</strong> Save it to your script and refresh your media prompts.</span>
          <div style="display:flex; gap:8px; flex-wrap:wrap;">
            <button type="button" class="btn btn-small" data-eid="${escapeAttr(epId)}" onclick="applyAiRefinerDraft(this.dataset.eid, false)">Apply to Script</button>
            <button type="button" class="btn btn-primary btn-small" data-eid="${escapeAttr(epId)}" onclick="applyAiRefinerDraft(this.dataset.eid, true)">Apply &amp; Update Prompts</button>
          </div>
        </div>
      ` : ''}

      <div class="ai-refiner-bar">
        <textarea id="${escapeAttr(inputId)}" rows="2" placeholder="Ask Gemini anything or tell it what is missing (e.g. Change Scene 2 voice, make it 2 min with 12 scenes)..." onkeydown="if(event.key==='Enter' && !event.shiftKey){event.preventDefault(); sendAiRefinerMessage('${escapeAttr(epId)}', '${escapeAttr(place)}');}"></textarea>
        <button type="button" class="btn btn-primary btn-small" ${sending ? 'disabled' : ''} data-eid="${escapeAttr(epId)}" data-place="${escapeAttr(place)}" onclick="sendAiRefinerMessage(this.dataset.eid, this.dataset.place)">
          ${sending ? 'Asking Gemini...' : 'Send to Gemini'}
        </button>
      </div>
    </section>
  `;
}

async function sendAiRefinerMessage(epId, place = 'script') {
  const inp = document.getElementById(`ai-refiner-input-${place}-${epId}`);
  const msg = (inp?.value || '').trim();
  if (!msg) {
    showToast('Type what you want to ask or change first.');
    return;
  }
  const active = state.scripts.find((s) => s.episode_id === epId);
  const ep = state.episodes.find((e) => e.id === epId);
  const currentMd = state.dirtyScripts[epId] ?? active?.content ?? '';
  const dur = ep?.target_duration || active?.target_duration || '45s';

  if (!Array.isArray(state.aiChats[epId])) state.aiChats[epId] = [];
  const prevHistory = state.aiChats[epId].slice(-6);
  state.aiChats[epId].push({ role: 'user', text: msg });
  state.aiSending[epId] = true;
  if (inp) inp.value = '';
  await renderCurrentRoute();

  try {
    const res = await apiJson(`/api/episodes/${encodeURIComponent(epId)}/ai-refine`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: msg,
        current_markdown: currentMd,
        target_duration: dur,
        history: prevHistory
      })
    });
    const replyText = res.reply || 'Done.';
    state.aiChats[epId].push({ role: 'assistant', text: replyText });
    if (res.updated_script_markdown) {
      state.aiPendingDrafts[epId] = res.updated_script_markdown;
      showToast('Gemini updated the script — click Apply & Update Prompts!');
    } else if (res.status === 'prompt_only' && res.gemini_prompt) {
      await copyText(res.gemini_prompt, 'Gemini Context Prompt');
    }
  } catch (err) {
    state.aiChats[epId].push({ role: 'assistant', text: `Error: ${err.message}` });
    showToast(err.message);
  } finally {
    state.aiSending[epId] = false;
    await renderCurrentRoute();
  }
}

async function applyAiRefinerDraft(epId, alsoExtract = true) {
  const newMd = state.aiPendingDrafts[epId];
  if (!newMd) return;
  try {
    await apiJson(`/api/scripts/${encodeURIComponent(epId)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: newMd })
    });
    state.dirtyScripts[epId] = newMd;
    delete state.dirtyScripts[epId];
    const active = state.scripts.find((s) => s.episode_id === epId);
    if (active) active.content = newMd;
    delete state.aiPendingDrafts[epId];

    if (alsoExtract) {
      const extRes = await apiJson(`/api/episodes/${encodeURIComponent(epId)}/extract-prompts`, { method: 'POST' });
      showToast(`Applied changes & created ${extRes.prompts_count ?? 0} updated prompt(s)!`);
    } else {
      showToast(`Applied Gemini changes to ${epId} script!`);
    }
    await refreshNavBadges();
    await renderCurrentRoute();
  } catch (err) {
    showToast(err.message);
  }
}

async function aiRewriteActiveScript(epId) {
  const active = state.scripts.find((s) => s.episode_id === epId);
  const ep = state.episodes.find((e) => e.id === epId) || {};
  const currentMd = state.dirtyScripts[epId] ?? active?.content ?? '';
  const direction = prompt('Optional instruction for Gemini (or change Target Duration like 60s / 2 min / 3 min first):', '');
  if (direction === null) return;
  try {
    showToast(`Writing script for ${epId}...`);
    const res = await apiJson(`/api/scripts/${encodeURIComponent(epId)}/ai-generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        current_markdown: currentMd,
        instruction: direction,
        target_duration: ep.target_duration || active?.target_duration || '45s'
      })
    });
    if (res.status === 'generated' && res.script_markdown) {
      state.dirtyScripts[epId] = res.script_markdown;
      if (res.hook_result) state.hookResults[epId] = res.hook_result;
      showToast(res.message || 'AI draft ready — click Save!');
      await renderScriptViewer(document.getElementById('screen-content'));
    } else if (res.gemini_prompt) {
      await copyText(res.gemini_prompt, 'Gemini Prompt');
      showToast(res.message || 'Copied Gemini prompt');
    }
  } catch (err) {
    showToast(err.message);
  }
}

async function copyGeminiScriptPrompt(epId) {
  const active = state.scripts.find((s) => s.episode_id === epId);
  const ep = state.episodes.find((e) => e.id === epId) || {};
  const dur = ep.target_duration || active?.target_duration || '45s';
  let voiceRules = '';
  try {
    const s = await apiJson('/api/settings');
    voiceRules = (s.voice_markdown || '').slice(0, 900);
  } catch {}
  const prompt = [
    `Write a multi-scene YouTube script matching Target Duration "${dur}" (scale scenes cleanly: 4–5 scenes for 45s Short, 6–8 for 60s, 12–18 scenes for 2–3 min full video) and include 15–20 high-reach YouTube SEO Tags following these channel rules:`,
    voiceRules ? `\nCHANNEL VOICE:\n${voiceRules}\n` : '',
    `EPISODE: ${active?.title || ep.title || epId}`,
    `TOPIC: ${ep.topic || active?.title || ''}`,
    `ANGLE: ${ep.angle || ''}`,
    `TARGET DURATION: ${dur}`,
    `\nSTRICT FORMAT REQUIRED (include Tags: line + every scene needs [ON SCREEN: ...], Voice:, Delivery:):`,
    `# ${active?.title || ep.title || epId}\nTags: <15-20 comma-separated high-reach YouTube SEO tags>\n`,
    `## Hook\n[ON SCREEN: visual description]\nVoice: Spoken opening hook line\nDelivery: [tone & pause cue]`,
    `\n## Scene 1 — Setup\n[ON SCREEN: ...]\nVoice: ...\nDelivery: [...]`,
    `\n## Scene 2 ... (add as many scenes as needed to match ${dur})`,
    `\n## Scene N — Ending & Payoff\n...`
  ].join('\n');
  await copyText(prompt, 'Gemini script prompt');
}

async function renderScriptViewer(container) {
  const [scripts, episodes] = await Promise.all([
    apiJson('/api/scripts'),
    state.episodes.length ? Promise.resolve(state.episodes) : apiJson('/api/episodes?filter=all').catch(() => [])
  ]);
  state.scripts = Array.isArray(scripts) ? scripts : [];
  if (Array.isArray(episodes) && episodes.length) state.episodes = episodes;

  if (!state.activeScriptId && state.scripts.length) {
    state.activeScriptId = state.scripts[0].episode_id;
  }

  const catSet = new Set(state.scripts.map((s) => s.category || 'Other'));
  const catFilter = state.scriptCategoryFilter || 'all';
  const sq = (state.scriptSearch || '').trim().toLowerCase();
  const filteredScripts = state.scripts.filter((s) => {
    const isSeries = Number(s.part_count || 1) > 1 || Boolean(s.story_series_id && Number(s.part_count || 1) > 1);
    const isPub = s.ep_status === 'published';
    const cat = s.category || 'Other';
    if (catFilter === 'series' && !isSeries) return false;
    if (catFilter === 'single' && isSeries) return false;
    if (catFilter === 'published' && !isPub) return false;
    if (!['all', 'series', 'single', 'published'].includes(catFilter) && cat !== catFilter) return false;
    if (sq && !`${s.episode_id} ${s.title} ${s.story_topic || ''} ${cat}`.toLowerCase().includes(sq)) return false;
    return true;
  });

  // Group cleanly: Multi-part series kept together by Part order, singles grouped under their Category
  const groupedScripts = new Map();
  const orderedGroups = [...filteredScripts].sort((a, b) => {
    const serA = a.story_series_id || '';
    const serB = b.story_series_id || '';
    if (serA && serA === serB) return Number(a.part_number || 1) - Number(b.part_number || 1);
    return 0;
  });
  for (const s of orderedGroups) {
    const isSeries = Boolean(s.story_series_id && Number(s.part_count || 1) > 1);
    const gKey = isSeries
      ? `ser:${s.story_series_id}`
      : `cat:${s.category || 'Other'}`;
    const gLabel = isSeries
      ? `Series: ${s.story_topic || s.title} (${s.category || 'Other'} · ${s.part_count}P)`
      : `${s.category || 'Other'}`;
    if (!groupedScripts.has(gKey)) groupedScripts.set(gKey, { label: gLabel, items: [] });
    groupedScripts.get(gKey).items.push(s);
  }

  const active = filteredScripts.find((s) => s.episode_id === state.activeScriptId)
    || state.scripts.find((s) => s.episode_id === state.activeScriptId)
    || filteredScripts[0]
    || null;
  if (active) state.activeScriptId = active.episode_id;

  const draftContent = active ? (state.dirtyScripts[active.episode_id] ?? active.content ?? '') : '';
  const isDirty = active ? (draftContent !== (active.content ?? '')) : false;
  const hookRes = active ? state.hookResults[active.episode_id] : null;
  const scoreVal = active ? (hookRes?.score ?? Number(active.score || 78)) : 0;
  const band = bandInfo(scoreVal);
  const scenes = parseScriptScenes(draftContent);
  const totalEstSec = Number(scenes.reduce((acc, sc) => acc + (sc.estSec || 0), 0).toFixed(1));
  const totalWords = scenes.reduce((acc, sc) => acc + (sc.words || 0), 0);
  const detectedHook = extractFirstHookLine(draftContent);
  const lintState = active ? (state.titleLintInputs[active.episode_id] || { title: active.title || '', thumb: '' }) : { title: '', thumb: '' };
  const lintRes = active ? state.titleLintResults[active.episode_id] : null;
  const activeEpMeta = active ? state.episodes.find((e) => e.id === active.episode_id) : null;
  const hasExtractedPrompts = Number(activeEpMeta?.total_prompts || 0) > 0;

  const groupedListHtml = Array.from(groupedScripts.values()).map((grp) => `
    <li class="script-group-hdr">${escapeHtml(grp.label)}</li>
    ${grp.items.map((s) => `
      <li>
        <button type="button" aria-current="${active && active.episode_id === s.episode_id}" data-eid="${escapeAttr(s.episode_id)}" onclick="selectScript(this.dataset.eid)">
          <span class="t">
            <span>${s.part_number ? `P${s.part_number} · ` : ''}${escapeHtml(s.title)}</span>
            <span class="mono" style="font-size:0.74rem; color:var(--ink-muted);">${escapeHtml(s.score ?? '')}</span>
          </span>
          <span class="s">${escapeHtml(s.episode_id)} · ${escapeHtml(s.target_duration || '45s')} · ${s.ep_status === 'published' ? (s.has_video ? 'Published (Video Kept)' : 'Published') : escapeHtml(s.status || 'Draft')}</span>
        </button>
      </li>
    `).join('')}
  `).join('');

  container.innerHTML = `
    <div class="page-head">
      <div>
        <h1>Scripts &amp; Gemini AI</h1>
        <p class="sub">Organized by Series &amp; Category. Write or edit scenes, ask Gemini AI to add or fix details, and create prompts.</p>
      </div>
    </div>

    ${state.scripts.length ? `
      <div class="split">
        <div class="script-list-wrap">
          <div class="script-search" style="display:flex; flex-direction:column; gap:6px;">
            <input type="search" id="script-search-input" placeholder="Search ${state.scripts.length} script(s)..." value="${escapeAttr(state.scriptSearch)}" oninput="debouncedScriptSearch(this.value)" />
            <select aria-label="Filter scripts by category or series" onchange="state.scriptCategoryFilter=this.value; saveUiState(); renderScriptViewer(document.getElementById('screen-content'))" style="font-size:0.78rem; padding:5px 8px;">
              <option value="all" ${catFilter === 'all' ? 'selected' : ''}>All Scripts (${state.scripts.length})</option>
              <option value="series" ${catFilter === 'series' ? 'selected' : ''}>Multi-Part Series</option>
              <option value="single" ${catFilter === 'single' ? 'selected' : ''}>Single Shorts</option>
              <option value="published" ${catFilter === 'published' ? 'selected' : ''}>Published Archive</option>
              ${Array.from(catSet).sort().map((c) => `<option value="${escapeAttr(c)}" ${catFilter === c ? 'selected' : ''}>Category: ${escapeHtml(c)}</option>`).join('')}
            </select>
          </div>
          <ul class="script-list">
            ${groupedListHtml || '<li style="padding:14px; font-size:0.82rem; color:var(--ink-muted);">No scripts match this filter.</li>'}
          </ul>
        </div>

        ${active ? `
          <div class="script-doc">
            <div class="script-doc-head">
              <div>
                <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                  <span class="mono" style="font-size:0.82rem; color:var(--ink-muted); font-weight:700;">${escapeHtml(active.episode_id)}</span>
                  <h2 style="font-size:1.3rem;">${escapeHtml(active.title)}</h2>
                </div>
                <div style="font-size:0.82rem; color:var(--ink-muted); margin-top:4px;">
                  ${scenes.length} scene(s) · Est. spoken runtime <strong>~${totalEstSec}s</strong> (${totalWords} words) vs ${escapeHtml(active.target_duration || '45s')} target
                </div>
              </div>

              <div class="ss-toolbar-row">
                <div class="seg" role="group" aria-label="Editor view mode">
                  <button type="button" aria-pressed="${!state.scriptEditMode}" onclick="state.scriptEditMode=false; saveUiState(); renderScriptViewer(document.getElementById('screen-content'))">Scenes</button>
                  <button type="button" aria-pressed="${state.scriptEditMode}" onclick="state.scriptEditMode=true; saveUiState(); renderScriptViewer(document.getElementById('screen-content'))">Markdown</button>
                </div>
                <button type="button" class="btn btn-small" data-eid="${escapeAttr(active.episode_id)}" onclick="aiRewriteActiveScript(this.dataset.eid)" title="Write or rewrite scenes using Gemini AI">AI Rewrite</button>
                <button type="button" class="btn btn-small" data-eid="${escapeAttr(active.episode_id)}" onclick="copyGeminiScriptPrompt(this.dataset.eid)" title="Copy voice rules + episode details for Gemini">Copy Prompt</button>
                <button type="button" id="btn-save-script" class="btn btn-small ${isDirty ? 'has-dot' : ''}" data-eid="${escapeAttr(active.episode_id)}" onclick="saveActiveScript(this.dataset.eid)">
                  Save
                  ${isDirty ? '<span class="dot" title="Unsaved changes"></span>' : ''}
                </button>
                <button type="button" class="btn btn-primary btn-small" data-eid="${escapeAttr(active.episode_id)}" onclick="extractPromptsForEpisode(this.dataset.eid)">Create Prompts</button>
                ${hasExtractedPrompts ? `<button type="button" class="link-btn" data-eid="${escapeAttr(active.episode_id)}" onclick="focusEpisodeInQueue(this.dataset.eid)">Prompts →</button>` : ''}
              </div>
            </div>

            <!-- Hook Quality Strip -->
            <div class="ss-hook-strip">
              <div class="ss-hook-score">
                <div class="num">${scoreVal}<small style="font-size:0.8rem; font-weight:500; color:var(--ink-muted);">/100</small></div>
                <div class="tag">${escapeHtml(hookRes?.band || band.label)}</div>
              </div>
              <div>
                <div class="meter ${band.cls}" aria-label="Hook score ${scoreVal} out of 100">
                  <span class="grow" style="width:${Math.min(100, Math.max(0, scoreVal))}%"></span>
                  <span class="tick" style="left:55%" title="Workable 55"></span>
                  <span class="tick" style="left:72%" title="Strong 72"></span>
                </div>
                <div class="ss-hook-quote">"${escapeHtml(detectedHook || 'Add a Voice: line inside ## Hook to score')}"</div>
                ${hookRes?.weakest_tip ? `<div class="ss-hook-tip"><strong>Tip:</strong> ${escapeHtml(hookRes.weakest_tip)}</div>` : `<div class="ss-hook-tip">${escapeHtml(band.note)}</div>`}
                ${hookRes?.metrics ? `
                  <div style="margin-top:6px;">
                    <button type="button" class="link-btn" style="font-size:0.76rem;" onclick="state.hookBreakdownOpen=!state.hookBreakdownOpen; renderScriptViewer(document.getElementById('screen-content'))">
                      ${state.hookBreakdownOpen ? 'Hide score breakdown' : 'Show score breakdown'}
                    </button>
                    ${state.hookBreakdownOpen ? `
                      <div class="hook-metrics">
                        ${Object.entries(hookRes.metrics).map(([k, v]) => `<span class="spec-chip">${escapeHtml(k)}: ${v}</span>`).join('')}
                        ${hookRes.formula ? `<span class="spec-chip" style="border-color:var(--teal);">${escapeHtml(hookRes.formula)}</span>` : ''}
                      </div>
                    ` : ''}
                  </div>
                ` : ''}
              </div>
              <div>
                <button type="button" class="btn btn-small" data-eid="${escapeAttr(active.episode_id)}" onclick="scoreActiveHook(this.dataset.eid)">Check Hook</button>
              </div>
            </div>

            ${renderAiRefinerPanel(active.episode_id, 'script')}

            ${state.scriptEditMode ? `
              <div class="field">
                <label for="script-md-editor">script.md Markdown Source</label>
                <textarea id="script-md-editor" rows="16" style="font-family:var(--font-mono); font-size:0.84rem;" data-eid="${escapeAttr(active.episode_id)}" oninput="onScriptEditorInput(this.dataset.eid, this.value)">${escapeHtml(draftContent)}</textarea>
                <span class="hint">Format scenes using headings (<code>## Hook</code>, <code>## Scene 1</code>), <code>[ON SCREEN: ...]</code>, <code>Voice: ...</code>, and <code>Delivery: ...</code>.</span>
              </div>
            ` : `
              <div class="ss-scenes">
                ${scenes.length ? scenes.map((sc, idx) => `
                  <div class="ss-scene-card ${idx === 0 || /^hook/i.test(sc.label) ? 'is-hook' : ''}">
                    <div class="ss-scene-head">
                      <input type="text" class="ss-title-in" aria-label="Scene ${idx + 1} title" value="${escapeAttr(sc.label)}" data-eid="${escapeAttr(active.episode_id)}" data-idx="${idx}" oninput="onStructuredSceneEdit(this.dataset.eid, Number(this.dataset.idx), 'label', this.value)" />
                      <div style="display:flex; align-items:center; gap:8px;">
                        <span id="sc-timing-${idx}" class="spec-chip" style="${sc.estSec > 6.5 ? 'border-color:var(--sun);' : ''}">${sc.estSec ? `~${sc.estSec}s · ${sc.words}w` : '0w'}</span>
                        ${scenes.length > 1 ? `<button type="button" class="link-btn" style="font-size:0.76rem; color:var(--ink-muted);" data-eid="${escapeAttr(active.episode_id)}" data-idx="${idx}" onclick="removeStructuredScene(this.dataset.eid, Number(this.dataset.idx))">Remove</button>` : ''}
                      </div>
                    </div>
                    <div class="ss-scene-fields">
                      <div class="ss-field-row">
                        <span class="ss-field-lbl">Spoken</span>
                        <textarea rows="2" placeholder="Spoken voice line..." data-eid="${escapeAttr(active.episode_id)}" data-idx="${idx}" oninput="onStructuredSceneEdit(this.dataset.eid, Number(this.dataset.idx), 'narration', this.value)">${escapeHtml(sc.narration)}</textarea>
                      </div>
                      <div class="ss-field-row">
                        <span class="ss-field-lbl">On Screen</span>
                        <textarea rows="2" placeholder="Visual / camera prompt description..." data-eid="${escapeAttr(active.episode_id)}" data-idx="${idx}" oninput="onStructuredSceneEdit(this.dataset.eid, Number(this.dataset.idx), 'visual', this.value)">${escapeHtml(sc.visual)}</textarea>
                      </div>
                      <div class="ss-field-row">
                        <span class="ss-field-lbl">Delivery</span>
                        <input type="text" placeholder="Tone, pacing, pause cues..." value="${escapeAttr(sc.delivery)}" data-eid="${escapeAttr(active.episode_id)}" data-idx="${idx}" oninput="onStructuredSceneEdit(this.dataset.eid, Number(this.dataset.idx), 'delivery', this.value)" />
                      </div>
                    </div>
                  </div>
                `).join('') : `
                  <div style="padding:var(--s4); background:var(--paper-2); border:1px dashed var(--line-strong); border-radius:var(--radius); font-size:0.86rem;">
                    No structured scenes detected yet. Click <strong>+ Add Scene</strong> below or switch to <strong>Markdown</strong> view.
                  </div>
                `}
                <div>
                  <button type="button" class="btn btn-small" data-eid="${escapeAttr(active.episode_id)}" onclick="addStructuredScene(this.dataset.eid)">+ Add Scene</button>
                </div>
              </div>
            `}

            <!-- Optional Collapsible Packaging Linter -->
            <div class="ss-collapse">
              <button type="button" class="ss-collapse-head" onclick="state.lintExpanded=!state.lintExpanded; renderScriptViewer(document.getElementById('screen-content'))">
                <span>Title &amp; Thumbnail Check ${lintRes ? `(${lintRes.score}/100)` : '(Optional)'}</span>
                <span style="font-size:0.78rem; color:var(--ink-muted);">${state.lintExpanded ? 'Hide' : 'Open'}</span>
              </button>
              ${state.lintExpanded ? `
                <div class="ss-collapse-body">
                  <div class="mob-stack-grid" style="display:grid; grid-template-columns:1.4fr 1fr auto; gap:8px; align-items:center;">
                    <input type="text" id="lint-title-input" placeholder="YouTube Short Title" value="${escapeAttr(lintState.title)}" oninput="updateLintInput('${escapeAttr(active.episode_id)}', 'title', this.value)" />
                    <input type="text" id="lint-thumb-input" placeholder="Thumbnail text (max 3 words)" value="${escapeAttr(lintState.thumb)}" oninput="updateLintInput('${escapeAttr(active.episode_id)}', 'thumb', this.value)" />
                    <button type="button" class="btn btn-small" data-eid="${escapeAttr(active.episode_id)}" onclick="runPackageLintForScript(this.dataset.eid)">Check</button>
                  </div>
                  ${lintRes ? `
                    <div style="font-size:0.82rem; display:flex; flex-direction:column; gap:4px;">
                      <div><strong>Score: ${escapeHtml(lintRes.score ?? '—')}/100</strong> (${escapeHtml(lintRes.chars ?? 0)} chars)</div>
                      ${(lintRes.issues || []).map(([k, msg]) => `<div style="color:var(--coral);">✕ <strong>${escapeHtml(k)}:</strong> ${escapeHtml(msg)}</div>`).join('')}
                      ${(lintRes.good || []).map((msg) => `<div style="color:var(--pine);">✓ ${escapeHtml(msg)}</div>`).join('')}
                    </div>
                  ` : ''}
                </div>
              ` : ''}
            </div>
          </div>
        ` : ''}
      </div>
    ` : `
      <div class="panel">
        <div class="calm">
          <div class="pegrow"><i></i><i></i><i></i><i></i><i></i><i></i></div>
          <p><strong>No episode scripts found.</strong> Create a new short to generate its folder and starter script.md.</p>
          <div class="acts">
            <button type="button" class="btn btn-primary" onclick="openCreateEpisodeModal()">+ New Short</button>
          </div>
        </div>
      </div>
    `}
  `;
}

function selectScript(epId) {
  state.activeScriptId = epId;
  saveUiState();
  renderScriptViewer(document.getElementById('screen-content'));
}

function openScriptByEpisode(epId) {
  state.activeScriptId = epId;
  saveUiState();
  navigateTo('script-viewer');
}

function updateLintInput(epId, field, value) {
  if (!state.titleLintInputs[epId]) {
    const active = state.scripts.find((s) => s.episode_id === epId);
    state.titleLintInputs[epId] = { title: active?.title || '', thumb: '' };
  }
  state.titleLintInputs[epId][field] = value;
}

async function runPackageLintForScript(epId) {
  const title = document.getElementById('lint-title-input')?.value.trim() || '';
  const thumb = document.getElementById('lint-thumb-input')?.value.trim() || '';
  if (!title) {
    showToast('Enter a title to check');
    return;
  }
  try {
    const res = await apiJson('/api/skills/package-lint', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title, thumbnail: thumb })
    });
    if (res.error) {
      showToast(res.error);
      return;
    }
    state.titleLintResults[epId] = res;
    showToast(`Title packaging score: ${res.score}/100`);
    renderScriptViewer(document.getElementById('screen-content'));
  } catch (err) {
    showToast(err.message);
  }
}

async function saveActiveScript(epId) {
  const editor = document.getElementById('script-md-editor');
  const content = editor ? editor.value : state.dirtyScripts[epId];
  if (content === undefined) {
    showToast('No unsaved markdown edits');
    return;
  }
  try {
    await apiJson(`/api/scripts/${encodeURIComponent(epId)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content })
    });
    delete state.dirtyScripts[epId];
    showToast(`Saved script.md for ${epId}`);
    await renderScriptViewer(document.getElementById('screen-content'));
  } catch (err) {
    showToast(err.message);
  }
}

async function scoreActiveHook(epId) {
  const active = state.scripts.find((s) => s.episode_id === epId);
  const content = state.dirtyScripts[epId] ?? active?.content ?? '';
  const hook = extractFirstHookLine(content) || active?.title || '';
  if (!hook) {
    showToast('Write a hook line first');
    return;
  }
  try {
    const res = await apiJson('/api/scripts/hookscore', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hook, episode_id: epId })
    });
    state.hookResults[epId] = res;
    showToast(`Hook scored: ${res.score}/100 (${res.band || ''})`);
    await renderScriptViewer(document.getElementById('screen-content'));
  } catch (err) {
    showToast(err.message);
  }
}

async function extractPromptsForEpisode(epId) {
  const active = state.scripts.find((s) => s.episode_id === epId);
  const epMeta = state.episodes.find((e) => e.id === epId);
  const fulfilledCount = Number(epMeta?.fulfilled_prompts ?? active?.fulfilled_prompts ?? 0);
  if (fulfilledCount > 0) {
    if (!confirm(`${epId} already has ${fulfilledCount} fulfilled media file(s). Re-extracting prompts from script.md will reset prompts for this episode to pending. Continue?`)) {
      return;
    }
  }

  try {
    // Auto-save unsaved edits so extraction always uses latest script text
    if (state.dirtyScripts[epId] !== undefined) {
      await apiJson(`/api/scripts/${encodeURIComponent(epId)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: state.dirtyScripts[epId] })
      });
      delete state.dirtyScripts[epId];
    }

    showToast(`Extracting visual & voice prompts for ${epId}...`);
    const res = await apiJson(`/api/episodes/${encodeURIComponent(epId)}/extract-prompts`, { method: 'POST' });
    const added = res.prompts_count ?? 0;
    showToast(`Extracted ${added} prompt(s) for ${epId}`);
    state.toggledEpisodeIds.add(epId);
    state.expandedEpisodeIds.add(epId);
    state.promptFilters.episodeId = epId;
    state.promptFilters.status = 'pending';
    await refreshNavBadges();
    navigateTo('prompt-queue');
  } catch (err) {
    showToast(err.message);
  }
}

/* =========================================================
   SCREEN 6: RELEASE CALENDAR (FUTURE-ONLY + TIME-AWARE)
   ========================================================= */

function getLocalTodayIso(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function getLocalNowHHMM(d = new Date()) {
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function getNextValidFutureTime(dateIso, preferredTime = '18:00') {
  const now = new Date();
  const todayIso = getLocalTodayIso(now);
  const cleanPref = /^\d{2}:\d{2}$/.test(preferredTime) ? preferredTime : '18:00';
  if (dateIso > todayIso) return cleanPref;
  if (dateIso < todayIso) return '';
  const nowHHMM = getLocalNowHHMM(now);
  if (cleanPref > nowHHMM) return cleanPref;
  // Round up to next 30-min boundary after current time
  const next = new Date(now.getTime() + 15 * 60000);
  const mins = next.getMinutes();
  if (mins > 0 && mins <= 30) next.setMinutes(30, 0, 0);
  else if (mins > 30) { next.setHours(next.getHours() + 1, 0, 0, 0); }
  if (getLocalTodayIso(next) !== todayIso) {
    const endDay = '23:59';
    return endDay > nowHHMM ? endDay : '';
  }
  const cand = getLocalNowHHMM(next);
  return cand > nowHHMM ? cand : '';
}

function isScheduleSlotInFuture(dateIso, timeStr) {
  if (!dateIso || !/^\d{4}-\d{2}-\d{2}$/.test(dateIso)) return false;
  if (!timeStr || !/^\d{2}:\d{2}$/.test(timeStr)) return false;
  const now = new Date();
  const todayIso = getLocalTodayIso(now);
  if (dateIso > todayIso) return true;
  if (dateIso < todayIso) return false;
  return timeStr > getLocalNowHHMM(now);
}

function extractScheduleDateIso(raw) {
  const m = String(raw || '').match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (!m) return '';
  return `${m[1]}-${String(Number(m[2])).padStart(2, '0')}-${String(Number(m[3])).padStart(2, '0')}`;
}

function extractScheduleTimeHHMM(raw) {
  const m = String(raw || '').match(/\b(\d{1,2}):(\d{2})\b/);
  if (!m) return '';
  const hh = Number(m[1]), mm = Number(m[2]);
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return '';
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

function parseEpisodeDateMatch(ep, year, month, day) {
  const raw = String(ep.scheduled_date || '').trim();
  if (!raw) return false;
  const isoMatch = raw.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (isoMatch) {
    return Number(isoMatch[1]) === year && Number(isoMatch[2]) - 1 === month && Number(isoMatch[3]) === day;
  }
  const monthNames = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  const shortMonth = monthNames[month];
  const mdy = raw.toLowerCase().match(new RegExp(`\\b${shortMonth}[a-z]*\\s+${day}\\b`));
  if (mdy) return true;
  return false;
}

async function renderCalendar(container) {
  const [cal, cronStatus] = await Promise.all([
    apiJson('/api/calendar'),
    apiJson('/api/cron/status').catch(() => null)
  ]);
  state.calendar = cal;
  state.cronStatus = cronStatus;
  const eps = Array.isArray(cal.episodes) ? cal.episodes : [];
  state.episodes = eps;

  const now = new Date();
  const todayIso = getLocalTodayIso(now);
  const nowHHMM = getLocalNowHHMM(now);
  const nowDateFmt = now.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });

  if (!state.calViewDate) {
    state.calViewDate = { year: now.getFullYear(), month: now.getMonth() };
  }

  const { year, month } = state.calViewDate;
  const monthDate = new Date(year, month, 1);
  const monthLabel = `${monthDate.toLocaleDateString('en-US', { month: 'short' })} ${String(year).slice(-2)}`;
  const firstDow = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const prevDays = new Date(year, month, 0).getDate();

  // Order planner list: unscheduled MP4-ready first, then unscheduled drafts, then already scheduled
  const schedulable = eps
    .filter((ep) => ep.status !== 'published')
    .sort((a, b) => {
      const aSched = a.scheduled_date ? 1 : 0;
      const bSched = b.scheduled_date ? 1 : 0;
      if (aSched !== bSched) return aSched - bSched;
      const aReady = a.output_file ? 0 : 1;
      const bReady = b.output_file ? 0 : 1;
      return aReady - bReady;
    });

  if (!state.calSelectedEpId || !schedulable.some((e) => e.id === state.calSelectedEpId)) {
    state.calSelectedEpId = schedulable[0]?.id || null;
  }
  const selectedEp = schedulable.find((e) => e.id === state.calSelectedEpId) || null;

  const scheduledCount = eps.filter((e) => e.status !== 'published' && e.scheduled_date).length;
  const unscheduledCount = eps.filter((e) => e.status !== 'published' && !e.scheduled_date).length;
  const publishedCount = eps.filter((e) => e.status === 'published').length;

  const targetTime = state.calTargetTime || getNextValidFutureTime(todayIso, '18:00') || '18:00';
  state.calTargetTime = targetTime;

  if (!state.calSelectedDate || state.calSelectedDate < todayIso) {
    state.calSelectedDate = todayIso;
  }

  const cells = [];
  for (let i = 0; i < 42; i++) {
    const dOffset = i - firstDow + 1;
    let cellYear = year, cellMonth = month, cellDay = dOffset, isOther = false;
    if (dOffset <= 0) {
      isOther = true;
      cellMonth = month === 0 ? 11 : month - 1;
      cellYear = month === 0 ? year - 1 : year;
      cellDay = prevDays + dOffset;
    } else if (dOffset > daysInMonth) {
      isOther = true;
      cellMonth = month === 11 ? 0 : month + 1;
      cellYear = month === 11 ? year + 1 : year;
      cellDay = dOffset - daysInMonth;
    }

    const dateIso = `${cellYear}-${String(cellMonth + 1).padStart(2, '0')}-${String(cellDay).padStart(2, '0')}`;
    const dow = new Date(cellYear, cellMonth, cellDay).getDay();
    const isToday = !isOther && dateIso === todayIso;
    const isPast = dateIso < todayIso;
    const isTodayClosed = isToday && nowHHMM >= '23:58';
    const isLocked = isOther || isPast || isTodayClosed;
    const isCadence = !isLocked && (dow === 1 || dow === 3 || dow === 5);
    const isSelectedDay = !isOther && !isPast && state.calSelectedDate === dateIso;

    const dayEps = eps.filter((ep) => parseEpisodeDateMatch(ep, cellYear, cellMonth, cellDay));
    const chipsHtml = dayEps.map((ep) => {
      const chipTime = extractScheduleTimeHHMM(ep.scheduled_date);
      const isPub = ep.status === 'published';
      const isPendingRender = !isPub && !ep.output_file;
      return `
        <button type="button" class="chip ${isPub ? 'live' : ''} ${isPendingRender ? 'is-pending' : ''} ${state.calFreshIds.has(ep.id) ? 'settle' : ''}"
          title="${escapeAttr(`${ep.id}: ${ep.title}${ep.scheduled_date ? ` (${ep.scheduled_date})` : ''}`)}"
          data-eid="${escapeAttr(ep.id)}"
          onclick="event.stopPropagation(); openAssignDateModal(this.dataset.eid)">
          ${chipTime ? `<span class="chip-time">${escapeHtml(chipTime)}</span>` : ''}
          <span class="chip-title">${escapeHtml(ep.id)}${ep.title ? ` · ${escapeHtml(ep.title)}` : ''}</span>
        </button>
      `;
    }).join('');

    let dayTagHtml = '';
    if (isToday) dayTagHtml = '<span class="day-tag today">Today</span>';
    else if (isCadence && !dayEps.length) dayTagHtml = '<span class="day-cad-dot" title="Cadence day (Mon/Wed/Fri)"></span>';

    const titleAttr = isPast
      ? 'Past date — cannot schedule in the past'
      : (isTodayClosed ? 'Today has nearly ended — choose tomorrow or later' : (state.calSelectedEpId ? `Select or drop to schedule on ${dateIso}` : dateIso));

    cells.push(`
      <div class="day ${isOther ? 'other' : ''} ${isPast ? 'past' : ''} ${isToday ? 'today' : ''} ${isCadence ? 'cadence' : ''} ${isSelectedDay ? 'is-selected' : ''}"
        data-date="${dateIso}"
        ${!isLocked ? `role="button" tabindex="0" onclick="handleCalendarDayClick('${dateIso}', ${dayEps.length})" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();handleCalendarDayClick('${dateIso}', ${dayEps.length});}" ondragover="event.preventDefault(); this.classList.add('is-drop-over')" ondragleave="this.classList.remove('is-drop-over')" ondrop="handleCalendarDrop(event, '${dateIso}')"` : ''}
        title="${escapeAttr(titleAttr)}"
        aria-disabled="${isLocked}">
        <div class="day-head">
          <span class="dn">${cellDay}</span>
          ${dayTagHtml}
        </div>
        ${chipsHtml ? `<div class="day-chips">${chipsHtml}</div>` : ''}
      </div>
    `);
  }

  const timePresets = ['09:00', '12:00', '15:00', '18:00', '21:00'];
  const animCls = state.calMonthAnim ? 'is-anim' : '';
  state.calMonthAnim = false;
  const calTool = state.calExpandedTool || null;
  const calEpLabel = selectedEp ? `${selectedEp.id} (${selectedEp.output_file ? 'MP4' : 'Draft'})` : `Queue (${schedulable.length})`;
  const daySheetHtml = buildCalendarDaySheetHtml(state.calSelectedDate, eps, selectedEp, targetTime, todayIso);

  container.innerHTML = `
    <div class="cal-top-strip">
      <div>
        <h1>Release Calendar</h1>
        <p class="sub">Pick a future date &amp; time — scheduled Shorts auto-upload to YouTube.</p>
      </div>
      <div class="cal-kpi-pills">
        <span class="cal-stat-pill cal-now-pill">Now: ${escapeHtml(nowDateFmt)} · <span class="mono">${escapeHtml(nowHHMM)}</span></span>
        <span class="cal-stat-pill is-teal"><i class="dot"></i> ${scheduledCount} scheduled</span>
        <span class="cal-stat-pill"><i class="dot sun"></i> ${unscheduledCount} unscheduled</span>
        ${publishedCount ? `<span class="cal-stat-pill">${publishedCount} published</span>` : ''}
      </div>
    </div>

    <div class="tr-compact-bar cal-compact-bar ${calTool === 'ep' ? 'has-active' : ''}" id="cal-compact-bar">
      <div class="tr-tool-item ${calTool === 'ep' ? 'is-open' : ''} ${selectedEp ? 'has-val' : ''}" data-tool="ep">
        <button type="button" class="tr-tool-chip" aria-expanded="${calTool === 'ep'}" title="Select episode to schedule" onclick="toggleCalendarCompactTool('ep')">
          <svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M8 5v14M16 5v14"/></svg>
          <span class="tr-tool-lbl">${escapeHtml(calEpLabel)}</span>
        </button>
        <div class="tr-tool-ctrl">
          <select aria-label="Select episode to schedule" onchange="state.calExpandedTool=null; selectCalendarEpisode(this.value)">
            ${schedulable.length
              ? schedulable.map((ep) => `<option value="${escapeAttr(ep.id)}" ${state.calSelectedEpId === ep.id ? 'selected' : ''}>${escapeHtml(ep.id)} — ${escapeHtml(ep.title)}${ep.scheduled_date ? ` (${escapeHtml(ep.scheduled_date)})` : ''}</option>`).join('')
              : '<option value="">No unscheduled episodes</option>'}
          </select>
          <button type="button" class="tr-tool-close" aria-label="Collapse episode selector" onclick="toggleCalendarCompactTool(null)">×</button>
        </div>
      </div>

      <div class="tr-tool-item is-flip-tool ${calTool === 'time' ? 'is-flipped' : ''} has-val" data-tool="time">
        <button type="button" class="tr-tool-chip" aria-expanded="${calTool === 'time'}" title="Release time preset" onclick="toggleCalendarCompactTool('time')">
          <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15 14"/></svg>
          <span class="tr-tool-lbl">${escapeHtml(targetTime)}</span>
        </button>
        <div class="tr-tool-ctrl">
          <select aria-label="Preset release time" onchange="state.calExpandedTool=null; setCalendarTargetTime(this.value); toggleCalendarCompactTool(null)">
            ${timePresets.map((t) => `<option value="${t}" ${targetTime === t ? 'selected' : ''}>${t}</option>`).join('')}
            ${!timePresets.includes(targetTime) ? `<option value="${escapeAttr(targetTime)}" selected>${escapeHtml(targetTime)}</option>` : ''}
          </select>
          <button type="button" class="tr-tool-close" aria-label="Flip back time preset" onclick="toggleCalendarCompactTool(null)">×</button>
        </div>
      </div>

      <div class="tr-tool-item is-flip-tool ${calTool === 'custom' ? 'is-flipped' : ''}" data-tool="custom">
        <button type="button" class="tr-tool-chip" aria-expanded="${calTool === 'custom'}" title="Pick exact time" onclick="toggleCalendarCompactTool('custom')">
          <svg viewBox="0 0 24 24"><path d="M12 6v6l4 2"/><circle cx="12" cy="12" r="10"/></svg>
          <span class="tr-tool-lbl">Exact Time</span>
        </button>
        <div class="tr-tool-ctrl">
          <input type="time" aria-label="Exact release time" value="${escapeAttr(targetTime)}" onchange="if(this.value){setCalendarTargetTime(this.value);}" />
          <button type="button" class="tr-tool-close" aria-label="Flip back exact time" onclick="toggleCalendarCompactTool(null)">×</button>
        </div>
      </div>
    </div>

    <div class="cal-wrap">
      <div class="cal-board">
        <div class="cal-nav">
          <div class="cal-nav-left">
            <button type="button" class="btn btn-small cal-nav-arrow" aria-label="Previous month" onclick="shiftCalendarMonth(-1)">‹</button>
            <h2>${escapeHtml(monthLabel)}</h2>
            <button type="button" class="btn btn-small cal-nav-arrow" aria-label="Next month" onclick="shiftCalendarMonth(1)">›</button>
            <button type="button" class="btn btn-small" onclick="goCalendarToday()">Today</button>
          </div>
          <div class="cal-legend">
            <span><i style="background:var(--teal);"></i> Ready</span>
            <span><i style="background:var(--sun);"></i> Draft</span>
            <span><i style="background:var(--pine);"></i> Live</span>
          </div>
        </div>

        <div class="cal-scroll">
          <div class="cal-grid ${animCls}">
            ${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => `<div class="cal-dow">${d}</div>`).join('')}
            ${cells.join('')}
          </div>
        </div>

        <div class="cal-day-sheet" id="cal-day-sheet">
          ${daySheetHtml}
        </div>
      </div>

      <aside class="ready">
        <div class="ready-head">
          <h2>Schedule Queue (${schedulable.length})</h2>
          <p class="p">Pick an episode, then tap or drag onto a future date.</p>
        </div>

        <div class="cal-cron-bar">
          <div class="cal-cron-info">
            <strong><i class="cron-dot"></i> Auto-Upload Cron</strong>
            <div style="color:var(--ink-muted);">
              ${cronStatus ? `${escapeHtml(cronStatus.last_summary || 'Active (60s)')}${cronStatus.due_pending_count ? ` · ${cronStatus.due_pending_count} due` : ''}` : 'Active · checks every 60s'}
            </div>
          </div>
          <button type="button" class="btn btn-small" onclick="runScheduledUploadsNow(this)">Run Due</button>
        </div>

        <div class="cal-time-box">
          <div class="cal-time-row">
            <label for="cal-target-time">Target Release Time</label>
            <input type="time" id="cal-target-time" value="${escapeAttr(targetTime)}" onchange="setCalendarTargetTime(this.value || '18:00')" />
          </div>
          <div class="cal-preset-row">
            ${timePresets.map((t) => `
              <button type="button" class="cal-preset-btn" aria-pressed="${targetTime === t}" onclick="setCalendarTargetTime('${t}')">${t}</button>
            `).join('')}
          </div>
          <div style="font-size:0.74rem; color:var(--ink-muted);">
            If picking <strong>Today</strong> (${escapeHtml(todayIso)}), time must be after <strong>${escapeHtml(nowHHMM)}</strong>.
          </div>
        </div>

        <div class="cal-ep-list">
          ${schedulable.length ? schedulable.map((ep) => {
            const isSel = state.calSelectedEpId === ep.id;
            const isMp4 = Boolean(ep.output_file);
            return `
              <button type="button" class="pick ${isMp4 ? 'is-ready' : ''}" aria-pressed="${isSel}"
                draggable="true"
                data-eid="${escapeAttr(ep.id)}"
                ondragstart="state.calDragEpId=this.dataset.eid; state.calSelectedEpId=this.dataset.eid;"
                ondragend="state.calDragEpId=null"
                onclick="selectCalendarEpisode(this.dataset.eid)">
                <div class="pick-top">
                  <span>${escapeHtml(ep.id)} — ${escapeHtml(ep.title)}</span>
                </div>
                <div class="pick-meta">
                  <span>${isMp4 ? 'MP4 Ready' : escapeHtml(ep.stage || 'In progress')}</span>
                  <span>${ep.scheduled_date ? `${ep.auto_upload !== false ? 'Auto ' : ''}Slot: ${escapeHtml(ep.scheduled_date)}` : 'Unscheduled'}</span>
                </div>
                ${ep.auto_upload_error ? `<div style="margin-top:4px; font-size:0.72rem; color:var(--coral); font-weight:600;">${escapeHtml(ep.auto_upload_error)}</div>` : ''}
              </button>
            `;
          }).join('') : `<div class="empty">All episodes are published. Create a new Short to plan ahead.</div>`}
        </div>

        ${selectedEp ? `
          <div class="foot">
            <button type="button" class="btn btn-primary btn-small" style="flex:1;" data-eid="${escapeAttr(selectedEp.id)}" onclick="openAssignDateModal(this.dataset.eid, state.calSelectedDate)">Pick Date &amp; Time…</button>
            ${selectedEp.scheduled_date ? `
              <button type="button" class="btn btn-small" data-eid="${escapeAttr(selectedEp.id)}" onclick="unassignCalendarSlot(this.dataset.eid)">Clear Slot</button>
            ` : ''}
          </div>
        ` : ''}
      </aside>
    </div>
  `;

  _bindCalendarCompactOutsideClick();

  if (state.calFreshIds.size) {
    setTimeout(() => { state.calFreshIds.clear(); }, 600);
  }
}

function buildCalendarDaySheetHtml(dateIso, eps, selectedEp, targetTime, todayIso) {
  if (!dateIso) return '';
  const parts = String(dateIso).split('-').map(Number);
  const dtObj = (parts.length === 3) ? new Date(parts[0], parts[1] - 1, parts[2]) : new Date();
  const niceDate = dtObj.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
  const dayEps = (Array.isArray(eps) ? eps : []).filter((ep) => parseEpisodeDateMatch(ep, dtObj.getFullYear(), dtObj.getMonth(), dtObj.getDate()));
  const isToday = dateIso === todayIso;

  return `
    <div class="cal-sheet-head">
      <div>
        <strong>${escapeHtml(niceDate)}${isToday ? ' · Today' : ''}</strong>
        <span>${dayEps.length ? `${dayEps.length} video(s) planned` : 'No videos scheduled on this day'}</span>
      </div>
      ${selectedEp && dateIso >= todayIso ? `
        <div class="cal-sheet-acts">
          <button type="button" class="btn btn-primary btn-small" onclick="assignCalendarDay('${escapeAttr(dateIso)}', '${escapeAttr(selectedEp.id)}')">
            + Schedule ${escapeHtml(selectedEp.id)} @ ${escapeHtml(targetTime)}
          </button>
          <button type="button" class="btn btn-small" onclick="openAssignDateModal('${escapeAttr(selectedEp.id)}', '${escapeAttr(dateIso)}')">Custom…</button>
        </div>
      ` : ''}
    </div>
    ${dayEps.length ? `
      <div class="cal-sheet-list">
        ${dayEps.map((ep) => {
          const t = extractScheduleTimeHHMM(ep.scheduled_date) || 'Anytime';
          const isPub = ep.status === 'published';
          const isReady = Boolean(ep.output_file);
          return `
            <div class="cal-sheet-item ${isPub ? 'is-live' : (isReady ? 'is-ready' : 'is-pending')}">
              <span class="cal-sheet-time">${escapeHtml(t)}</span>
              <div class="cal-sheet-title">${escapeHtml(ep.id)} · ${escapeHtml(ep.title)}</div>
              <button type="button" class="btn btn-small" data-eid="${escapeAttr(ep.id)}" onclick="openAssignDateModal(this.dataset.eid)">Edit</button>
            </div>
          `;
        }).join('')}
      </div>
    ` : ''}
  `;
}

function handleCalendarDayClick(dateIso, dayEpCount = 0) {
  state.calSelectedDate = dateIso;
  if (window.innerWidth > 960) {
    if (state.calSelectedEpId) {
      assignCalendarDay(dateIso);
    }
    return;
  }
  const grid = document.querySelector('.cal-grid');
  if (grid) {
    grid.querySelectorAll('.day').forEach((cell) => {
      cell.classList.toggle('is-selected', cell.dataset.date === dateIso);
    });
  }
  const sheet = document.getElementById('cal-day-sheet');
  if (sheet) {
    const eps = Array.isArray(state.calendar?.episodes) ? state.calendar.episodes : state.episodes;
    const schedulable = eps.filter((ep) => ep.status !== 'published');
    const selectedEp = schedulable.find((e) => e.id === state.calSelectedEpId) || null;
    const targetTime = state.calTargetTime || '18:00';
    sheet.innerHTML = buildCalendarDaySheetHtml(dateIso, eps, selectedEp, targetTime, getLocalTodayIso());
  }
}

let _calOutsideBound = false;
function _bindCalendarCompactOutsideClick() {
  if (_calOutsideBound) return;
  _calOutsideBound = true;
  document.addEventListener('pointerdown', (e) => {
    const bar = document.getElementById('cal-compact-bar');
    if (!bar || !state.calExpandedTool) return;
    if (bar.contains(e.target)) return;
    toggleCalendarCompactTool(null);
  });
}

function toggleCalendarCompactTool(toolName) {
  const next = (!toolName || state.calExpandedTool === toolName) ? null : toolName;
  state.calExpandedTool = next;
  const bar = document.getElementById('cal-compact-bar');
  if (!bar) return;
  bar.classList.toggle('has-active', next === 'ep');
  bar.querySelectorAll('.tr-tool-item[data-tool]').forEach((el) => {
    const tool = el.dataset.tool;
    const isMatch = tool === next;
    if (el.classList.contains('is-flip-tool')) {
      el.classList.toggle('is-flipped', isMatch);
      el.classList.remove('is-open');
    } else {
      el.classList.toggle('is-open', isMatch);
      el.classList.remove('is-flipped');
    }
    const chip = el.querySelector('.tr-tool-chip');
    if (chip) chip.setAttribute('aria-expanded', String(isMatch));
  });
  if (next) {
    setTimeout(() => {
      const target = bar.querySelector(`.tr-tool-item[data-tool="${next}"] select, .tr-tool-item[data-tool="${next}"] input`);
      if (target) target.focus({ preventScroll: true });
    }, 60);
  }
}

function selectCalendarEpisode(epId) {
  state.calSelectedEpId = epId;
  renderCalendar(document.getElementById('screen-content'));
}

function setCalendarTargetTime(timeStr) {
  const cleanTime = timeStr || '18:00';
  state.calTargetTime = cleanTime;
  const inp = document.getElementById('cal-target-time');
  if (inp) inp.value = cleanTime;
  document.querySelectorAll('.cal-time-box .cal-preset-btn').forEach((btn) => {
    btn.setAttribute('aria-pressed', String(btn.textContent.trim() === cleanTime));
  });
  const compactTimeLbl = document.querySelector('#cal-compact-bar .tr-tool-item[data-tool="time"] .tr-tool-lbl');
  if (compactTimeLbl) compactTimeLbl.textContent = cleanTime;
  const compactTimeInp = document.querySelector('#cal-compact-bar .tr-tool-item[data-tool="custom"] input[type="time"]');
  if (compactTimeInp) compactTimeInp.value = cleanTime;
  const sheet = document.getElementById('cal-day-sheet');
  if (sheet && state.calSelectedDate) {
    const eps = Array.isArray(state.calendar?.episodes) ? state.calendar.episodes : state.episodes;
    const schedulable = eps.filter((ep) => ep.status !== 'published');
    const selectedEp = schedulable.find((e) => e.id === state.calSelectedEpId) || null;
    sheet.innerHTML = buildCalendarDaySheetHtml(state.calSelectedDate, eps, selectedEp, cleanTime, getLocalTodayIso());
  }
}

function shiftCalendarMonth(delta) {
  if (!state.calViewDate) return;
  let { year, month } = state.calViewDate;
  month += delta;
  if (month < 0) { month = 11; year--; }
  if (month > 11) { month = 0; year++; }
  state.calViewDate = { year, month };
  state.calMonthAnim = true;
  renderCalendar(document.getElementById('screen-content'));
}

function goCalendarToday() {
  const now = new Date();
  state.calViewDate = { year: now.getFullYear(), month: now.getMonth() };
  state.calMonthAnim = true;
  renderCalendar(document.getElementById('screen-content'));
}

function handleCalendarDrop(e, dateIso) {
  e.preventDefault();
  e.currentTarget.classList.remove('is-drop-over');
  const epId = state.calDragEpId || state.calSelectedEpId;
  state.calDragEpId = null;
  if (epId) assignCalendarDay(dateIso, epId);
}

async function assignCalendarDay(dateIso, forcedEpId = null) {
  const epId = forcedEpId || state.calSelectedEpId;
  if (!epId) return;

  const todayIso = getLocalTodayIso();
  const nowHHMM = getLocalNowHHMM();
  if (dateIso < todayIso) {
    showToast('Past dates are locked — pick today or a future date.');
    return;
  }

  state.calSelectedDate = dateIso;
  const chosenTime = state.calTargetTime || document.getElementById('cal-target-time')?.value || '18:00';
  if (dateIso === todayIso && !isScheduleSlotInFuture(dateIso, chosenTime)) {
    openAssignDateModal(epId, dateIso);
    showToast(`${chosenTime} already passed today — pick a time after ${nowHHMM}.`);
    return;
  }

  try {
    const slotLabel = `${dateIso} ${chosenTime}`;
    const schedAtUtc = new Date(`${dateIso}T${chosenTime}:00`).toISOString().replace(/\.\d{3}Z$/, 'Z');
    await apiJson('/api/calendar/assign', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        episode_id: epId,
        date_label: slotLabel,
        scheduled_time: chosenTime,
        scheduled_at_utc: schedAtUtc,
        auto_upload: true,
        auto_upload_privacy: 'public'
      })
    });
    state.calFreshIds.add(epId);
    showToast(`Scheduled ${epId} for ${slotLabel} (Auto-upload Public)`);
    await refreshNavBadges();
    await renderCalendar(document.getElementById('screen-content'));
  } catch (err) {
    showToast(err.message);
  }
}

async function runScheduledUploadsNow(btnEl) {
  const orig = btnEl ? btnEl.textContent : 'Run Due Now';
  if (btnEl) { btnEl.disabled = true; btnEl.textContent = 'Checking...'; }
  try {
    const res = await apiJson('/api/cron/run-scheduled?force=true', { method: 'POST' });
    if (res.uploaded_count > 0) {
      showToast(`Auto-uploaded ${res.uploaded_count} Short(s) to YouTube!`);
    } else if (Array.isArray(res.errors) && res.errors.length) {
      showToast(res.errors[0].error || res.summary, 'error');
    } else {
      showToast(res.summary || 'No due scheduled Shorts right now');
    }
    _invalidateApiCache();
    await refreshNavBadges();
    await renderCalendar(document.getElementById('screen-content'));
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    if (btnEl) { btnEl.disabled = false; btnEl.textContent = orig; }
  }
}

async function unassignCalendarSlot(epId) {
  try {
    await apiJson('/api/calendar/unassign', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ episode_id: epId })
    });
    showToast(`Cleared schedule slot for ${epId}`);
    await refreshNavBadges();
    await renderCurrentRoute();
  } catch (err) {
    showToast(err.message);
  }
}

/* =========================================================
   SCREEN 7: PUBLISH LOG
   ========================================================= */

let pubSearchTimer = null;
function debouncedPubSearch(val) {
  state.pubSearch = val;
  clearTimeout(pubSearchTimer);
  pubSearchTimer = setTimeout(async () => {
    await renderPublishLog(document.getElementById('screen-content'));
    const inp = document.getElementById('pub-search-input');
    if (inp) {
      inp.focus();
      inp.setSelectionRange(inp.value.length, inp.value.length);
    }
  }, 180);
}

async function removePublishLogEntry(epId) {
  if (!confirm(`Remove ${epId} from the Publish Log and move it back to active pipeline?`)) return;
  try {
    await apiJson(`/api/publish-log/${encodeURIComponent(epId)}`, { method: 'DELETE' });
    showToast(`Removed ${epId} from Publish Log`);
    await refreshNavBadges();
    await renderPublishLog(document.getElementById('screen-content'));
  } catch (err) {
    showToast(err.message);
  }
}

async function refreshPublishLogLiveStats() {
  try {
    showToast('Fetching latest YouTube views & watch stats...');
    await renderPublishLog(document.getElementById('screen-content'), true);
    showToast('Updated live YouTube stats!');
  } catch (err) {
    showToast(err.message);
  }
}

async function renderPublishLog(container, refreshLive = false) {
  const [log, episodes] = await Promise.all([
    apiJson(`/api/publish-log?refresh=${refreshLive ? 'true' : 'false'}`),
    apiJson('/api/episodes?filter=all')
  ]);
  state.publishLog = Array.isArray(log) ? log : [];
  state.episodes = Array.isArray(episodes) ? episodes : [];

  if (!refreshLive && state.publishLog.length > 0 && (Date.now() - state.lastPublishLiveSyncAt) > 120000) {
    state.lastPublishLiveSyncAt = Date.now();
    apiJson('/api/publish-log?refresh=true', { silentLoader: true, forceNetwork: true })
      .then((fresh) => {
        if (!Array.isArray(fresh) || state.currentRoute !== 'publish-log') return;
        const freshRaw = JSON.stringify(fresh);
        if (freshRaw !== JSON.stringify(state.publishLog)) {
          _apiGetCache.set('/api/publish-log?refresh=false', { rawText: freshRaw, data: fresh, ts: Date.now() });
          state.publishLog = fresh;
          renderPublishLog(document.getElementById('screen-content'), false);
        }
      })
      .catch(() => {});
  }

  const q = (state.pubSearch || '').trim().toLowerCase();
  const platFilter = state.pubPlatform || 'all';

  const upcomingDrops = state.episodes
    .filter((ep) => ep.status !== 'published' && (ep.scheduled_date || ep.output_file))
    .sort((a, b) => {
      const aHas = a.scheduled_date ? 0 : 1;
      const bHas = b.scheduled_date ? 0 : 1;
      if (aHas !== bHas) return aHas - bHas;
      return String(a.scheduled_date || '').localeCompare(String(b.scheduled_date || ''));
    });

  const filteredLog = state.publishLog.filter((row) => {
    if (platFilter !== 'all') {
      const pLower = String(row.platform || 'YouTube Shorts').toLowerCase();
      if (platFilter === 'YouTube Shorts' && !pLower.includes('youtube')) return false;
      if (platFilter === 'Instagram Reels' && !pLower.includes('instagram')) return false;
    }
    if (q) {
      const hay = `${row.episode_id || ''} ${row.title || ''} ${row.platform || ''} ${row.date || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const scheduledCnt = state.episodes.filter((ep) => ep.status !== 'published' && ep.scheduled_date).length;
  const readyMp4Cnt = state.episodes.filter((ep) => ep.status !== 'published' && ep.output_file && !ep.scheduled_date).length;

  container.innerHTML = `
    <div class="cal-top-strip">
      <div>
        <h1>Published History</h1>
        <p class="sub">Lightweight YouTube links &amp; live Views / Watch % (local video files are deleted automatically once published).</p>
      </div>
      <div class="head-acts" style="align-items:center;">
        <button type="button" class="btn btn-small" onclick="refreshPublishLogLiveStats()">Refresh Live Stats</button>
        <span class="cal-stat-pill is-teal"><i class="dot"></i> ${state.publishLog.length} published</span>
        <span class="cal-stat-pill">${scheduledCnt} scheduled</span>
      </div>
    </div>

    ${upcomingDrops.length ? `
      <section class="pub-queue" aria-label="Upcoming & ready to publish">
        <div class="pub-queue-head">
          <strong>Ready &amp; Scheduled Queue (${upcomingDrops.length})</strong>
          <button type="button" class="link-btn" onclick="navigateTo('calendar')">Open Calendar →</button>
        </div>
        <div>
          ${upcomingDrops.slice(0, 6).map((ep) => `
            <div class="pub-queue-row ${ep.scheduled_date ? '' : 'unsched'}">
              <div>
                <strong>${escapeHtml(ep.id)}</strong> — ${escapeHtml(ep.title || '')}
                <div style="font-size:0.78rem; color:var(--ink-muted); margin-top:2px;">
                  ${ep.scheduled_date ? `Scheduled: <span class="mono">${escapeHtml(ep.scheduled_date)}</span>` : 'MP4 ready · Not scheduled yet'}
                  ${ep.output_file ? ' · MP4 rendered' : ' · Render pending'}
                </div>
              </div>
              <div style="display:flex; gap:8px; flex-wrap:wrap;">
                <button type="button" class="btn btn-small" onclick="openAssignDateModal('${escapeAttr(ep.id)}')">${ep.scheduled_date ? 'Edit Slot' : 'Schedule'}</button>
                <button type="button" class="btn btn-primary btn-small" onclick="openPublishEpisodeModal('${escapeAttr(ep.id)}')">Mark Published</button>
              </div>
            </div>
          `).join('')}
        </div>
      </section>
    ` : ''}

    <div class="toolbar">
      <div class="seg" role="group" aria-label="Platform filter">
        <button type="button" aria-pressed="${platFilter === 'all'}" onclick="state.pubPlatform='all'; renderPublishLog(document.getElementById('screen-content'))">All</button>
        <button type="button" aria-pressed="${platFilter === 'YouTube Shorts'}" onclick="state.pubPlatform='YouTube Shorts'; renderPublishLog(document.getElementById('screen-content'))">YouTube Shorts</button>
        <button type="button" aria-pressed="${platFilter === 'Instagram Reels'}" onclick="state.pubPlatform='Instagram Reels'; renderPublishLog(document.getElementById('screen-content'))">Instagram Reels</button>
      </div>
      <input type="search" id="pub-search-input" placeholder="Search published episodes..." value="${escapeAttr(state.pubSearch || '')}" oninput="debouncedPubSearch(this.value)" style="flex:1; min-width:180px;" />
    </div>

    ${filteredLog.length ? `
      <div class="tablewrap">
        <table>
          <thead>
            <tr>
              <th>Date</th>
              <th>Episode</th>
              <th>Platform</th>
              <th>Views</th>
              <th>Watch %</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            ${filteredLog.map((row) => `
              <tr>
                <td class="mono">${escapeHtml(row.date || row.published_at || '—')}</td>
                <td><strong>${escapeHtml(row.episode_id || '')}</strong> · ${escapeHtml(row.title || '')}</td>
                <td><span class="spec-chip">${escapeHtml(row.platform || 'YouTube Shorts')}</span></td>
                <td>
                  <strong>${escapeHtml(row.views ?? '—')}</strong>
                  ${row.likes ? `<div style="font-size:0.72rem; color:var(--ink-muted);">${escapeHtml(row.likes)} likes</div>` : ''}
                </td>
                <td>
                  <strong>${escapeHtml(row.avg_view_pct ?? '—')}</strong>
                  ${row.watch_minutes ? `<div style="font-size:0.72rem; color:var(--ink-muted);">${escapeHtml(row.watch_minutes)} watched</div>` : ''}
                </td>
                <td>
                  <div style="display:flex; gap:10px; align-items:center; flex-wrap:wrap;">
                    ${row.url ? `<a class="link-btn" href="${escapeAttr(row.url)}" target="_blank" rel="noopener">Watch ↗</a>` : ''}
                    <button type="button" class="link-btn" onclick="openPublishEpisodeModal('${escapeAttr(row.episode_id)}')">Edit Stats</button>
                    <button type="button" class="link-btn" style="color:var(--coral);" onclick="removePublishLogEntry('${escapeAttr(row.episode_id)}')">Remove</button>
                  </div>
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    ` : `
      <div class="panel">
        <div class="calm">
          <div class="pegrow"><i></i><i></i><i></i><i></i><i></i><i></i></div>
          <p><strong>${state.publishLog.length ? 'No matching publish entries.' : 'No published shorts logged yet.'}</strong> ${state.publishLog.length ? 'Try clearing your search or platform filter.' : 'Once you upload a Short and mark it published, it appears here with views & watch tracking.'}</p>
        </div>
      </div>
    `}
  `;
}

/* =========================================================
   SCREEN 8: SETTINGS (VOICE.MD + SMTP + SYSTEM HEALTH)
   ========================================================= */

async function renderSettings(container) {
  const [settings, notif] = await Promise.all([
    apiJson('/api/settings'),
    apiJson('/api/notifications/status')
  ]);

  const prevServer = state.settings.voice_saved;
  const freshVoice = settings.voice_markdown || '';
  if (!prevServer || state.settings.voice_markdown === prevServer) {
    state.settings.voice_markdown = freshVoice;
  }
  state.settings.voice_saved = freshVoice;
  state.settings.system_status = settings.system_status || {};
  state.notifStatus = notif || {};

  const isDirty = state.settings.voice_markdown !== state.settings.voice_saved;
  const sys = state.settings.system_status;
  const linesCount = state.settings.voice_markdown ? state.settings.voice_markdown.split(/\r?\n/).length : 0;
  const wordsCount = state.settings.voice_markdown.trim() ? state.settings.voice_markdown.trim().split(/\s+/).length : 0;

  container.innerHTML = `
    <div class="page-head">
      <div>
        <h1>Settings</h1>
        <p class="sub">Creator voice rules (<code>.agents/youtube/voice.md</code>), Gmail alerts, and local engine status.</p>
      </div>
      <div class="head-acts">
        <button type="button" class="btn btn-small" onclick="refreshSettingsForce()">Refresh Check</button>
      </div>
    </div>

    <div class="settings">
      <section class="settings-card">
        <div class="settings-card-head">
          <div>
            <h2 style="font-size:1.08rem;">Channel Voice Profile</h2>
            <span id="voice-meta-count" style="font-size:0.76rem; color:var(--ink-muted); font-family:var(--font-mono);">${linesCount} lines · ${wordsCount} words</span>
          </div>
          <div style="display:flex; gap:8px; align-items:center;">
            <button type="button" id="btn-revert-voice" class="btn btn-small ${isDirty ? '' : 'hidden'}" onclick="revertVoiceSettings()">Revert</button>
            <button type="button" id="btn-save-voice" class="btn btn-primary btn-small ${isDirty ? 'has-dot' : ''}" onclick="saveVoiceSettings()">
              Save Voice
              ${isDirty ? '<span class="dot" title="Unsaved changes"></span>' : ''}
            </button>
          </div>
        </div>
        <p class="lead">Defines tone, pacing, banned openers, and storytelling identity used when authoring or adapting scripts.</p>
        <div class="field">
          <textarea id="voice-markdown-editor" rows="17" style="font-family:var(--font-mono); font-size:0.83rem; line-height:1.55;" oninput="onVoiceEditorInput(this.value)">${escapeHtml(state.settings.voice_markdown)}</textarea>
        </div>
      </section>

      <div style="display:flex; flex-direction:column; gap:var(--s4);">
        <section class="settings-card">
          <div class="settings-card-head">
            <h2 style="font-size:1.05rem;">Email Alerts (Gmail SMTP)</h2>
            <span class="spec-chip">${escapeHtml(notif.smtp_server || 'smtp.gmail.com')}:${escapeHtml(notif.smtp_port || 587)}</span>
          </div>
          <div class="state-line ${notif.configured ? 'on' : ''}">
            <span class="state-line-left">
              <i></i>
              <span>${notif.configured ? `Connected (${escapeHtml(notif.configured_email_masked || 'Gmail SMTP')})` : 'Not configured in .env'}</span>
            </span>
          </div>
          <p class="lead">Sends automated notifications when prompts are extracted and (next phase) when viral trend spikes hit your watchlist.</p>
          <div>
            <button type="button" class="btn btn-small" id="btn-test-email" ${notif.configured ? '' : 'disabled'} onclick="sendTestNotificationEmail()">Send Test Email</button>
          </div>
        </section>

        <section class="settings-card">
          <div class="settings-card-head">
            <h2 style="font-size:1.05rem;">Local Runtime &amp; Skills</h2>
            <span class="spec-chip">v${escapeHtml(sys.version || '1.2.0')}</span>
          </div>
          <div class="state-list">
            <div class="state-line ${sys.ffmpeg_available ? 'on' : ''}">
              <span class="state-line-left"><i></i><span>FFmpeg Video Engine</span></span>
              <span class="spec-chip">${sys.ffmpeg_available ? 'Ready' : 'Missing'}</span>
            </div>
            <div class="state-line ${sys.yt_dlp_available ? 'on' : ''}">
              <span class="state-line-left"><i></i><span>yt-dlp Trend Scanner</span></span>
              <span class="spec-chip">${sys.yt_dlp_available ? (sys.yt_dlp_cookies?.js_runtime ? `Ready (${escapeHtml(sys.yt_dlp_cookies.js_runtime.split(':')[0])})` : 'Ready') : 'Optional'}</span>
            </div>
            <div class="state-line ${sys.youtube_api_configured ? 'on' : ''}">
              <span class="state-line-left"><i></i><span>YouTube Data API v3</span></span>
              <span class="spec-chip">${sys.youtube_api_configured ? 'Key Configured' : 'yt-dlp Fallback'}</span>
            </div>
            <div class="state-line ${sys.voice_profile_active ? 'on' : ''}">
              <span class="state-line-left"><i></i><span>Voice Rules (voice.md)</span></span>
              <span class="spec-chip">${sys.voice_profile_active ? 'Active' : 'Missing'}</span>
            </div>
            <div class="state-line ${sys.env_configured ? 'on' : ''}">
              <span class="state-line-left"><i></i><span>Environment (.env)</span></span>
              <span class="spec-chip">${sys.env_configured ? 'Loaded' : 'Missing'}</span>
            </div>
            <div class="state-line ${sys.gemini_api_configured ? 'on' : ''}">
              <span class="state-line-left"><i></i><span>AI Script Engine</span></span>
              <span class="spec-chip">${escapeHtml(sys.gemini_api || 'Manual / Local')}</span>
            </div>
          </div>
          ${Array.isArray(sys.skills_loaded) && sys.skills_loaded.length ? `
            <div>
              <div style="font-size:0.75rem; font-weight:700; text-transform:uppercase; letter-spacing:0.04em; color:var(--ink-muted); margin-bottom:6px;">
                Active YT Agent Skills (${sys.skills_loaded.length})
              </div>
              <div class="skill-tags">
                ${sys.skills_loaded.map((s) => `<span class="spec-chip">${escapeHtml(s)}</span>`).join('')}
              </div>
            </div>
          ` : ''}
        </section>

        <section class="settings-card">
          <div class="settings-card-head">
            <h2 style="font-size:1.05rem;">YouTube Auto-Upload (OAuth)</h2>
            <span class="spec-chip">${sys.youtube_oauth_detail?.client_type ? escapeHtml(sys.youtube_oauth_detail.client_type) : 'OAuth 2.0'}</span>
          </div>
          <div class="state-line ${sys.youtube_oauth_detail?.connected ? 'on' : ''}">
            <span class="state-line-left">
              <i></i>
              <span>${sys.youtube_oauth_detail?.connected
                ? `Connected: ${escapeHtml(sys.youtube_oauth_detail.channel_title || 'YouTube Channel')}`
                : (sys.youtube_oauth_detail?.client_secrets_exists ? 'client_secrets.json ready — click Connect' : 'Upload client_secrets.json first')}</span>
            </span>
          </div>
          <p class="lead">Lets you upload final videos straight to YouTube, run the 60s Auto-Upload Cron for scheduled Shorts, and fetch live Views &amp; Watch % automatically. (On Render Free tier, ping <code>/api/cron/run-scheduled?key=&lt;CRON_SECRET&gt;</code> every 5m if the server sleeps.)</p>
          <div style="display:flex; gap:8px; flex-wrap:wrap; align-items:center;">
            <label class="btn btn-small" style="margin:0; cursor:pointer;">
              ${sys.youtube_oauth_detail?.client_secrets_exists ? 'Replace client_secrets.json' : 'Upload client_secrets.json'}
              <input type="file" accept=".json" class="hidden" onchange="if(this.files[0]) uploadClientSecretsFile(this.files[0])" />
            </label>
            ${sys.youtube_oauth_detail?.connected
              ? `<button type="button" class="btn btn-small" onclick="disconnectYoutubeChannel()">Disconnect</button>`
              : `<button type="button" class="btn btn-primary btn-small" ${sys.youtube_oauth_detail?.client_secrets_exists ? '' : 'disabled'} onclick="connectYoutubeChannel()">Connect YouTube Channel</button>`
            }
          </div>
        </section>

        <section class="settings-card">
          <div class="settings-card-head">
            <h2 style="font-size:1.05rem;">YouTube Download Cookies (Cloud Fix)</h2>
            <span class="spec-chip">${sys.yt_dlp_cookies?.configured ? `${Number(sys.yt_dlp_cookies.cookie_entries || 0)} entries` : 'Optional'}</span>
          </div>
          <div class="state-line ${sys.yt_dlp_cookies?.configured ? 'on' : ''}">
            <span class="state-line-left">
              <i></i>
              <span>${sys.yt_dlp_cookies?.configured
                ? (sys.yt_dlp_cookies?.authenticated
                    ? `Active (${escapeHtml(sys.yt_dlp_cookies.source || 'cookies.txt')} · Signed-in session)`
                    : `Loaded (${escapeHtml(sys.yt_dlp_cookies.source || 'cookies.txt')} · No YouTube login cookie detected — re-export while signed in)`)
                : 'No cookies.txt loaded (only needed if cloud server hits bot-check)'}</span>
            </span>
          </div>
          <p class="lead">If Direct Edit on Render/cloud says YouTube blocked download, upload a Netscape <code>cookies.txt</code> file or paste cookies text below.</p>
          <div style="display:flex; gap:8px; flex-wrap:wrap; align-items:center;">
            <label class="btn btn-small" style="margin:0; cursor:pointer;">
              ${sys.yt_dlp_cookies?.configured ? 'Replace cookies.txt' : 'Upload cookies.txt'}
              <input type="file" accept=".txt" class="hidden" onchange="if(this.files[0]) uploadYoutubeCookiesFile(this.files[0]); this.value='';" />
            </label>
            <button type="button" class="btn btn-small" onclick="document.getElementById('yt-cookies-paste-wrap')?.classList.toggle('hidden')">Paste Cookies</button>
            ${sys.yt_dlp_cookies?.configured
              ? `<button type="button" class="btn btn-small" onclick="clearYoutubeCookies()">Remove</button>`
              : ''}
          </div>
          <div id="yt-cookies-paste-wrap" class="hidden" style="display:flex; flex-direction:column; gap:8px; margin-top:10px;">
            <textarea id="yt-cookies-paste-input" rows="4" placeholder="# Netscape HTTP Cookie File&#10;.youtube.com	TRUE	/	TRUE	..." style="font-family:var(--font-mono); font-size:0.76rem;"></textarea>
            <div style="display:flex; gap:8px;">
              <button type="button" class="btn btn-primary btn-small" onclick="saveYoutubeCookiesFromText()">Save Cookies</button>
              <button type="button" class="btn btn-small" onclick="document.getElementById('yt-cookies-paste-wrap')?.classList.add('hidden')">Cancel</button>
            </div>
          </div>
        </section>

        <section class="settings-card">
          <div class="settings-card-head">
            <h2 style="font-size:1.05rem;">Start Fresh (Reset Project Data)</h2>
            <span class="spec-chip">Next: ep_1</span>
          </div>
          <p class="lead">Deletes all episodes, media files, prompts, trends &amp; publish history so you start cleanly at <code>ep_1</code>. Keeps your login, YouTube channel link &amp; voice rules.</p>
          <div>
            <button type="button" class="btn btn-small" style="color:var(--coral); border-color:var(--coral);" onclick="resetStudioDataFresh()">Delete All Project Data &amp; Start at ep_1</button>
          </div>
        </section>
      </div>
    </div>
  `;
}

async function refreshSettingsForce() {
  try {
    const [settings, notif] = await Promise.all([
      apiJson('/api/settings?refresh=true', { forceNetwork: true }),
      apiJson('/api/notifications/status', { forceNetwork: true })
    ]);
    _apiGetCache.set('/api/settings', { rawText: JSON.stringify(settings), data: settings, ts: Date.now() });
    await renderSettings(document.getElementById('screen-content'));
    showToast('Refreshed system & YouTube status');
  } catch (err) {
    showToast(err.message);
  }
}

async function resetStudioDataFresh() {
  if (!confirm('Delete all episodes, uploaded media, prompts, trends & publish history to start fresh from ep_1? (Your login, YouTube connection & voice.md stay intact.)')) {
    return;
  }
  try {
    await apiJson('/api/studio/reset', { method: 'POST' });
    state.episodes = [];
    state.prompts = [];
    state.scripts = [];
    state.publishLog = [];
    state.trends.items = [];
    state.trends.seen_count = 0;
    state.aiChats = {};
    state.aiPendingDrafts = {};
    state.activeScriptId = null;
    state.overviewSelectedEpId = null;
    state.lastZipReceipt = null;
    state.lastAssemblyResult = {};
    showToast('Reset complete — next episode will start strictly at ep_1!');
    await refreshNavBadges();
    await renderCurrentRoute();
  } catch (err) {
    showToast(err.message);
  }
}

async function uploadClientSecretsFile(file) {
  const formData = new FormData();
  formData.append('file', file);
  try {
    showToast(`Saving ${file.name}...`);
    const res = await apiJson('/api/youtube/client-secrets', { method: 'POST', body: formData });
    showToast(`Saved ${res.path || 'client_secrets.json'} (${res.client_type}) — now click Connect YouTube Channel`);
    await renderSettings(document.getElementById('screen-content'));
  } catch (err) {
    showToast(err.message);
  }
}

async function connectYoutubeChannel() {
  try {
    const res = await apiJson('/api/youtube/auth/start');
    if (res.auth_url) {
      window.open(res.auth_url, 'yt_oauth_popup', 'width=560,height=680');
      showToast('Complete Google sign-in in the popup window...');
    }
  } catch (err) {
    showToast(err.message);
  }
}

async function disconnectYoutubeChannel() {
  try {
    await apiJson('/api/youtube/disconnect', { method: 'POST' });
    showToast('Disconnected YouTube channel');
    await renderSettings(document.getElementById('screen-content'));
  } catch (err) {
    showToast(err.message);
  }
}

async function uploadYoutubeCookiesFile(file) {
  const formData = new FormData();
  formData.append('file', file);
  try {
    showToast(`Saving ${file.name}...`);
    const res = await apiJson('/api/youtube/cookies', { method: 'POST', body: formData });
    showToast(`Saved YouTube cookies (${res.cookie_entries || 0} entries)`);
    _invalidateApiCache();
    await renderSettings(document.getElementById('screen-content'));
  } catch (err) {
    showToast(err.message);
  }
}

async function saveYoutubeCookiesFromText() {
  const txt = document.getElementById('yt-cookies-paste-input')?.value || '';
  try {
    const res = await apiJson('/api/youtube/cookies', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cookies_text: txt })
    });
    showToast(`Saved YouTube cookies (${res.cookie_entries || 0} entries)`);
    _invalidateApiCache();
    await renderSettings(document.getElementById('screen-content'));
  } catch (err) {
    showToast(err.message);
  }
}

async function clearYoutubeCookies() {
  try {
    await apiJson('/api/youtube/cookies', { method: 'DELETE' });
    showToast('Removed YouTube cookies');
    _invalidateApiCache();
    await renderSettings(document.getElementById('screen-content'));
  } catch (err) {
    showToast(err.message);
  }
}

window.addEventListener('message', (ev) => {
  if (ev.origin !== window.location.origin) return;
  if (ev.data && ev.data.type === 'yt-oauth-done') {
    showToast(`Connected YouTube: ${ev.data.channel || 'Channel'}!`);
    if (state.currentRoute === 'settings') {
      renderSettings(document.getElementById('screen-content'));
    }
  }
});

function onVoiceEditorInput(val) {
  state.settings.voice_markdown = val;
  updateVoiceDirtyDot();
  const metaEl = document.getElementById('voice-meta-count');
  if (metaEl) {
    const linesCount = val ? val.split(/\r?\n/).length : 0;
    const wordsCount = val.trim() ? val.trim().split(/\s+/).length : 0;
    metaEl.textContent = `${linesCount} lines · ${wordsCount} words`;
  }
}

function revertVoiceSettings() {
  state.settings.voice_markdown = state.settings.voice_saved;
  const ed = document.getElementById('voice-markdown-editor');
  if (ed) ed.value = state.settings.voice_saved;
  onVoiceEditorInput(state.settings.voice_saved);
  showToast('Reverted unsaved changes to voice.md');
}

function updateVoiceDirtyDot() {
  const btn = document.getElementById('btn-save-voice');
  const revBtn = document.getElementById('btn-revert-voice');
  if (!btn) return;
  const dirty = state.settings.voice_markdown !== state.settings.voice_saved;
  btn.classList.toggle('has-dot', dirty);
  if (revBtn) revBtn.classList.toggle('hidden', !dirty);
  const existing = btn.querySelector('.dot');
  if (dirty && !existing) {
    const dot = document.createElement('span');
    dot.className = 'dot';
    btn.appendChild(dot);
  } else if (!dirty && existing) {
    existing.remove();
  }
}

async function saveVoiceSettings() {
  try {
    await apiJson('/api/settings/voice', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ voice_markdown: state.settings.voice_markdown })
    });
    state.settings.voice_saved = state.settings.voice_markdown;
    updateVoiceDirtyDot();
    showToast('Saved .agents/youtube/voice.md');
  } catch (err) {
    showToast(err.message);
  }
}

async function sendTestNotificationEmail() {
  const btn = document.getElementById('btn-test-email');
  if (btn) { btn.disabled = true; btn.textContent = 'Sending...'; }
  try {
    const res = await apiJson('/api/notifications/test-email', { method: 'POST' });
    showToast(res.message || 'Test email sent!');
  } catch (err) {
    showToast(err.message);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Send Test Email'; }
  }
}

/* =========================================================
   MODALS: UPLOAD, CREATE EPISODE, BULK ZIP, BATCH EXPORT, DATE
   ========================================================= */

function openUploadModalById(promptId) {
  const p = state.prompts.find((x) => x.id === promptId);
  if (!p) {
    showToast('Prompt details not found; try refreshing the queue.');
    return;
  }
  const rawExpected = String(p.expected_filename || p.id || '');
  const cleanName = rawExpected.replace(/(?:\.(?:png|jpe?g|webp|mp4|mov|webm|mkv|wav|mp3|m4a|aac|ogg))+$/i, '');
  const defaultFmtMap = { image: '.png', video: '.mp4', voice: '.wav' };
  const expectedFmt = p.expected_format || defaultFmtMap[p.type] || '';
  openUploadModal(
    p.id,
    p.episode_label || p.episode_id || '',
    p.scene || '',
    cleanName,
    expectedFmt,
    p.type || ''
  );
}

function openUploadModal(promptId, epTitle, sceneLabel, expectedFilename, expectedFormat = '', mediaType = '') {
  document.getElementById('modal-prompt-id').value = promptId;
  document.getElementById('modal-ep-title').textContent = `${epTitle} · ${sceneLabel}`;
  const expRow = document.getElementById('modal-expected-filename-row');
  const expCode = document.getElementById('modal-expected-filename');
  const expFmt = document.getElementById('modal-expected-format');
  const expCopyBtn = document.getElementById('modal-expected-copy-btn');
  if (expectedFilename && expRow && expCode) {
    expCode.textContent = expectedFilename;
    if (expFmt) {
      expFmt.textContent = expectedFormat ? `${expectedFormat} format` : '';
      expFmt.classList.toggle('hidden', !expectedFormat);
    }
    if (expCopyBtn) expCopyBtn.dataset.copy = expectedFilename;
    expRow.classList.remove('hidden');
  } else if (expRow) {
    expRow.classList.add('hidden');
  }
  const fileInp = document.getElementById('modal-file-input');
  if (fileInp) {
    fileInp.value = '';
    const acceptMap = { image: 'image/*', video: 'video/*', voice: 'audio/*' };
    fileInp.accept = acceptMap[mediaType] || '';
  }
  document.getElementById('upload-modal').classList.remove('hidden');
}

function closeUploadModal() {
  document.getElementById('upload-modal').classList.add('hidden');
}

async function submitFulfillForm(e) {
  e.preventDefault();
  const promptId = document.getElementById('modal-prompt-id').value;
  const fileInput = document.getElementById('modal-file-input');
  if (!fileInput.files.length) return;

  const submitBtn = document.querySelector('#upload-form button[type="submit"]');
  if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = 'Uploading...'; }

  const formData = new FormData();
  formData.append('file', fileInput.files[0]);

  try {
    await apiJson(`/api/prompts/${encodeURIComponent(promptId)}/fulfill`, {
      method: 'POST',
      body: formData
    });
    state.justPeggedIds = new Set([promptId]);
    closeUploadModal();
    showToast(`Fulfilled ${promptId}`);
    await refreshNavBadges();
    await renderCurrentRoute();
  } catch (err) {
    showToast(err.message);
  } finally {
    if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = 'Upload & Fulfill'; }
  }
}

function openCreateEpisodeModal() {
  document.getElementById('create-episode-form')?.reset();
  document.getElementById('create-episode-modal').classList.remove('hidden');
}

async function autoFillNewEpisodeIdea() {
  const seed = document.getElementById('new-ep-title')?.value.trim() || '';
  try {
    const res = await apiJson('/api/skills/ideate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: seed ? 'B' : 'A', seed })
    });
    if (res.working_title) document.getElementById('new-ep-title').value = res.working_title;
    if (res.topic) document.getElementById('new-ep-topic').value = res.topic;
    if (res.angle) document.getElementById('new-ep-angle').value = res.angle;
    showToast(`Drafted concept (${res.mode || 'Idea'})`);
  } catch (err) {
    showToast(err.message);
  }
}

function closeCreateEpisodeModal() {
  document.getElementById('create-episode-modal').classList.add('hidden');
}

async function submitCreateEpisode(e) {
  e.preventDefault();
  const title = document.getElementById('new-ep-title').value.trim();
  const topic = document.getElementById('new-ep-topic').value.trim();
  const angle = document.getElementById('new-ep-angle').value.trim();
  const target_duration = document.getElementById('new-ep-duration').value.trim() || '45s';

  try {
    const ep = await apiJson('/api/episodes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title, topic, angle, target_duration })
    });
    closeCreateEpisodeModal();
    showToast(`Created ${ep.id} — ${ep.title}`);
    state.activeScriptId = ep.id;
    await refreshNavBadges();
    navigateTo('script-viewer');
  } catch (err) {
    showToast(err.message);
  }
}

function onBulkFileSelectionChange(fileList) {
  const listEl = document.getElementById('bulk-upload-file-list');
  if (!listEl) return;
  const files = Array.from(fileList || []);
  if (!files.length) {
    listEl.classList.add('hidden');
    listEl.innerHTML = '';
    return;
  }
  listEl.classList.remove('hidden');
  listEl.innerHTML = `<strong>${files.length} selected:</strong> ` +
    files.slice(0, 6).map((f) => `<span>${escapeHtml(f.name)}</span>`).join(', ') +
    (files.length > 6 ? ` <span>+${files.length - 6} more</span>` : '');
}

async function openBulkUploadModal(preselectEpisodeId = 'all') {
  const select = document.getElementById('bulk-upload-episode-select');
  if (select) {
    if (!state.episodes.length) {
      try { state.episodes = await apiJson('/api/episodes?filter=all'); } catch {}
    }
    select.innerHTML = `<option value="all">Auto-detect from filenames (All Episodes)</option>` +
      state.episodes.map((ep) => `<option value="${escapeAttr(ep.id)}" ${ep.id === preselectEpisodeId ? 'selected' : ''}>${escapeHtml(ep.id)} — ${escapeHtml(ep.title)}</option>`).join('');
  }
  const inp = document.getElementById('bulk-upload-file-input');
  if (inp) inp.value = '';
  onBulkFileSelectionChange([]);
  document.getElementById('bulk-upload-modal').classList.remove('hidden');
}

function closeBulkUploadModal() {
  document.getElementById('bulk-upload-modal').classList.add('hidden');
}

async function submitBulkUploadZip(e) {
  e.preventDefault();
  const files = Array.from(document.getElementById('bulk-upload-file-input')?.files || []);
  const epId = document.getElementById('bulk-upload-episode-select').value;
  if (!files.length) return;
  const btn = document.getElementById('btn-submit-bulk-upload');
  if (btn) { btn.disabled = true; btn.classList.add('is-loading'); btn.textContent = `Uploading (${files.length})...`; }
  try {
    await uploadBulkFilesDirectly(files, epId);
    closeBulkUploadModal();
  } finally {
    if (btn) { btn.disabled = false; btn.classList.remove('is-loading'); btn.textContent = 'Auto-Match & Fulfill'; }
  }
}

function openAssignDateModal(epId, prefillDateIso = null) {
  const ep = state.episodes.find((x) => x.id === epId) || state.calendar.episodes.find((x) => x.id === epId);
  const todayIso = getLocalTodayIso();
  document.getElementById('modal-date-ep-id').value = epId;
  document.getElementById('modal-date-ep-title').textContent = ep ? `${ep.id} — ${ep.title}` : epId;

  const dateInp = document.getElementById('modal-date-input');
  const timeInp = document.getElementById('modal-time-input');
  const clearBtn = document.getElementById('btn-clear-schedule');

  const parsedDate = prefillDateIso || extractScheduleDateIso(ep?.scheduled_date);
  const initDate = parsedDate && parsedDate >= todayIso ? parsedDate : todayIso;
  const parsedTime = extractScheduleTimeHHMM(ep?.scheduled_date) || state.calTargetTime || '18:00';
  const initTime = getNextValidFutureTime(initDate, parsedTime) || '23:59';

  if (dateInp) {
    dateInp.min = todayIso;
    dateInp.value = initDate;
  }
  if (timeInp) {
    timeInp.value = initTime;
  }
  if (clearBtn) {
    clearBtn.classList.toggle('hidden', !(ep && ep.scheduled_date));
  }

  const autoChk = document.getElementById('modal-auto-upload');
  const autoPriv = document.getElementById('modal-auto-upload-privacy');
  if (autoChk) autoChk.checked = ep ? (ep.auto_upload !== false) : true;
  if (autoPriv) autoPriv.value = ep?.auto_upload_privacy || 'public';

  validateScheduleModalInputs();
  document.getElementById('assign-date-modal').classList.remove('hidden');
  state.activeModal = { type: 'assign-date', epId };
  saveUiState();
}

function applyModalPresetTime(timeStr) {
  const timeInp = document.getElementById('modal-time-input');
  if (timeInp) timeInp.value = timeStr;
  const autoChk = document.getElementById('modal-auto-upload');
  const autoPriv = document.getElementById('modal-auto-upload-privacy');
  if (autoChk) autoChk.checked = ep ? (ep.auto_upload !== false) : true;
  if (autoPriv) autoPriv.value = ep?.auto_upload_privacy || 'public';

  validateScheduleModalInputs();
}

function validateScheduleModalInputs() {
  const dateInp = document.getElementById('modal-date-input');
  const timeInp = document.getElementById('modal-time-input');
  const warnEl = document.getElementById('modal-schedule-warn');
  const saveBtn = document.getElementById('btn-save-schedule');
  const presetBox = document.getElementById('modal-time-presets');

  const dateVal = dateInp?.value || '';
  const timeVal = timeInp?.value || '';
  const todayIso = getLocalTodayIso();
  const nowHHMM = getLocalNowHHMM();

  if (timeInp) {
    timeInp.min = dateVal === todayIso ? nowHHMM : '';
  }

  if (presetBox) {
    const presets = ['09:00', '12:00', '15:00', '18:00', '21:00'];
    presetBox.innerHTML = presets.map((t) => {
      const disabled = dateVal === todayIso && t <= nowHHMM;
      return `<button type="button" class="cal-preset-btn" ${disabled ? 'disabled title="Time has already passed today"' : ''} aria-pressed="${timeVal === t}" onclick="applyModalPresetTime('${t}')">${t}</button>`;
    }).join('');
  }

  let errMsg = '';
  if (!dateVal) {
    errMsg = 'Select a release date.';
  } else if (dateVal < todayIso) {
    errMsg = `Cannot schedule on a past date (${dateVal}). Choose ${todayIso} or later.`;
  } else if (!timeVal) {
    errMsg = 'Select a release time.';
  } else if (dateVal === todayIso && timeVal <= nowHHMM) {
    errMsg = `Cannot schedule in the past — for Today (${todayIso}), pick a time after ${nowHHMM}.`;
  }

  if (warnEl) {
    warnEl.textContent = errMsg;
    warnEl.classList.toggle('hidden', !errMsg);
  }
  if (saveBtn) saveBtn.disabled = Boolean(errMsg);
  return !errMsg;
}

function closeAssignDateModal() {
  document.getElementById('assign-date-modal').classList.add('hidden');
  state.activeModal = null;
  saveUiState();
}

async function clearScheduleFromModal() {
  const epId = document.getElementById('modal-date-ep-id').value;
  if (!epId) return;
  closeAssignDateModal();
  await unassignCalendarSlot(epId);
}

async function submitAssignDate(e) {
  e.preventDefault();
  if (!validateScheduleModalInputs()) return;
  const epId = document.getElementById('modal-date-ep-id').value;
  const dateVal = document.getElementById('modal-date-input').value;
  const timeVal = document.getElementById('modal-time-input').value;
  const autoUpload = Boolean(document.getElementById('modal-auto-upload')?.checked ?? true);
  const autoPrivacy = document.getElementById('modal-auto-upload-privacy')?.value || 'public';
  const dateLabel = `${dateVal} ${timeVal}`;
  if (!epId || !dateVal || !timeVal) return;
  try {
    const schedAtUtc = new Date(`${dateVal}T${timeVal}:00`).toISOString().replace(/\.\d{3}Z$/, 'Z');
    await apiJson('/api/calendar/assign', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        episode_id: epId,
        date_label: dateLabel,
        scheduled_time: timeVal,
        scheduled_at_utc: schedAtUtc,
        auto_upload: autoUpload,
        auto_upload_privacy: autoPrivacy
      })
    });
    state.calFreshIds.add(epId);
    state.calTargetTime = timeVal;
    closeAssignDateModal();
    showToast(`Scheduled ${epId} -> ${dateLabel}${autoUpload ? ` (Auto-upload ${autoPrivacy})` : ''}`);
    await refreshNavBadges();
    await renderCurrentRoute();
  } catch (err) {
    showToast(err.message);
  }
}

/* =========================================================
   PREVIEW MODAL (STORYBOARD / FINAL RENDER / LIBRARY) & EPISODE CRUD
   ========================================================= */

function closePreviewModal() {
  const body = document.getElementById('preview-modal-body');
  if (body) {
    body.querySelectorAll('video, audio').forEach((mediaEl) => {
      try {
        mediaEl.pause();
        mediaEl.removeAttribute('src');
        mediaEl.load();
      } catch {}
    });
    body.innerHTML = '';
  }
  document.getElementById('preview-modal')?.classList.add('hidden');
  state.activeModal = null;
  saveUiState();
}

async function openStoryboardModal(epId) {
  const ep = state.episodes.find((e) => e.id === epId);
  document.getElementById('preview-modal-title').textContent = ep ? `Storyboard Preview — ${ep.id}: ${ep.title}` : `Storyboard — ${epId}`;
  document.getElementById('preview-modal-sub').textContent = 'Review uploaded scene visuals and voice stems in story order before assembling.';
  const body = document.getElementById('preview-modal-body');
  const foot = document.getElementById('preview-modal-foot');
  body.innerHTML = '<div class="route-loader" style="min-height:150px;"><span class="ui-spinner"></span><span>Loading storyboard stems...</span></div>';
  document.getElementById('preview-modal').classList.remove('hidden');
  state.activeModal = { type: 'storyboard', epId };
  saveUiState();

  try {
    const sb = await apiJson(`/api/episodes/${encodeURIComponent(epId)}/storyboard`);
    const scenes = Array.isArray(sb.scenes) ? sb.scenes : [];
    document.getElementById('preview-modal-sub').textContent =
      `${scenes.length} scene(s) · ${sb.ready_visuals || 0} visuals ready · ${sb.ready_voices || 0} voice stems ready`;

    const sbMusicUrl = sb.music_file ? `${resolveAssetUrl(sb.music_file)}?t=${encodeURIComponent(sb.music_version || '1')}` : '';
    const sbMusicVol = Number(sb.music_volume ?? 0.22);
    const musicBannerHtml = sbMusicUrl ? `
      <div class="tracker-music-bar" style="margin-bottom:var(--s3);">
        <div class="tracker-music-top">
          <div class="music-info">
            <strong>Backing Music: ${escapeHtml(sb.music_name || 'Track')}</strong>
            <span style="font-size:0.76rem; color:var(--ink-muted);">Mix level: ${Math.round(sbMusicVol * 100)}%</span>
          </div>
        </div>
        <audio class="tracker-music-player" controls preload="metadata" data-vol="${sbMusicVol}" onloadedmetadata="this.volume=Math.max(0.05,Math.min(1,Number(this.dataset.vol||0.22)))" onplay="this.volume=Math.max(0.05,Math.min(1,Number(this.dataset.vol||0.22)))" src="${escapeAttr(sbMusicUrl)}"></audio>
      </div>
    ` : '';

    body.innerHTML = scenes.length ? `
      ${musicBannerHtml}
      <div class="storyboard-grid">
        ${scenes.map((sc) => {
          const vidUrl = sc.video_path ? resolveAssetUrl(sc.video_path) : '';
          const imgUrl = sc.image_path ? resolveAssetUrl(sc.image_path) : '';
          const voiceUrl = sc.voice_path ? resolveAssetUrl(sc.voice_path) : '';
          return `
            <div class="storyboard-card">
              <div style="display:flex; justify-content:space-between; align-items:center;">
                <strong style="font-family:var(--font-head); font-size:0.9rem;">Scene ${sc.scene_number}: ${escapeHtml(sc.scene)}</strong>
                <span class="spec-chip">${vidUrl ? 'Video' : (imgUrl ? 'Image' : 'Missing visual')}</span>
              </div>
              ${vidUrl
                ? `<video controls playsinline preload="metadata" src="${escapeAttr(vidUrl)}"></video>`
                : (imgUrl
                    ? `<img src="${escapeAttr(imgUrl)}" alt="Scene ${sc.scene_number}" />`
                    : `<div style="padding:20px; text-align:center; border:1px dashed var(--line-strong); border-radius:4px; font-size:0.8rem; color:var(--ink-muted);">No video/image uploaded yet</div>`)
              }
              ${voiceUrl
                ? `<audio controls preload="metadata" src="${escapeAttr(voiceUrl)}"></audio>`
                : `<div style="font-size:0.78rem; color:var(--ink-muted);">No voice audio uploaded yet</div>`
              }
            </div>
          `;
        }).join('')}
      </div>
    ` : '<div class="empty">No scene stems found for this episode.</div>';

    foot.innerHTML = `
      ${sb.output_file ? `<button type="button" class="btn btn-teal" data-eid="${escapeAttr(epId)}" onclick="openFinalVideoPreview(this.dataset.eid)">Watch Final Render</button>` : ''}
      <button type="button" class="btn btn-primary" data-eid="${escapeAttr(epId)}" onclick="closePreviewModal(); triggerEpisodeAssembly(this.dataset.eid)">Assemble Final Cut</button>
      <button type="button" class="btn" onclick="closePreviewModal()">Close</button>
    `;
  } catch (err) {
    body.innerHTML = `<div class="vault-err">${escapeHtml(err.message)}</div>`;
    foot.innerHTML = '<button type="button" class="btn" onclick="closePreviewModal()">Close</button>';
  }
}

async function openFinalVideoPreview(epId) {
  const ep = state.episodes.find((e) => e.id === epId);
  const body = document.getElementById('preview-modal-body');
  const foot = document.getElementById('preview-modal-foot');
  document.getElementById('preview-modal-title').textContent = ep ? `Final Cut — ${ep.id}: ${ep.title}` : `Final Cut — ${epId}`;
  document.getElementById('preview-modal-sub').textContent = ep?.output_file || 'final_render.mp4';
  body.innerHTML = '<div class="route-loader" style="min-height:180px;"><span class="ui-spinner"></span><span>Loading final video...</span></div>';
  document.getElementById('preview-modal').classList.remove('hidden');
  state.activeModal = { type: 'final-video', epId };
  saveUiState();
  let outFile = ep?.output_file;
  if (!outFile) {
    try {
      const sb = await apiJson(`/api/episodes/${encodeURIComponent(epId)}/storyboard`);
      outFile = sb.output_file;
    } catch {}
  }
  const url = outFile ? resolveAssetUrl(outFile) : '';
  document.getElementById('preview-modal-sub').textContent = outFile || 'final_render.mp4';

  if (!url) {
    body.innerHTML = '<div class="vault-err">final_render.mp4 not found on disk yet. Run Assemble Final Cut first.</div>';
    foot.innerHTML = '<button type="button" class="btn" onclick="closePreviewModal()">Close</button>';
  } else {
    body.innerHTML = `
      <div class="video-stage">
        <video controls autoplay playsinline src="${escapeAttr(url)}?t=${Date.now()}"></video>
      </div>
    `;
    foot.innerHTML = `
      <button type="button" class="btn" data-eid="${escapeAttr(epId)}" onclick="openStoryboardModal(this.dataset.eid)">View Scene Stems</button>
      <a class="btn btn-primary" href="${escapeAttr(url)}" download="final_render.mp4">Download MP4</a>
      <button type="button" class="btn" onclick="closePreviewModal()">Close</button>
    `;
  }
  document.getElementById('preview-modal').classList.remove('hidden');
}

function switchEditModalTab(tab) {
  const isStudio = tab !== 'meta';
  document.getElementById('edit-tab-btn-studio')?.setAttribute('aria-pressed', String(isStudio));
  document.getElementById('edit-tab-btn-meta')?.setAttribute('aria-pressed', String(!isStudio));
  document.getElementById('edit-panel-studio')?.classList.toggle('hidden', !isStudio);
  document.getElementById('edit-episode-form')?.classList.toggle('hidden', isStudio);
  if (state.activeModal && state.activeModal.type === 'edit-episode') {
    state.activeModal.tab = isStudio ? 'studio' : 'meta';
    saveUiState();
  }
}

const _studioAudioState = {
  ctx: null,
  vidGain: null,
  audGain: null,
  rawRel: null,
  rawVer: null,
  outRel: null,
  outVer: null,
  mode: 'video',
  eventsBound: false,
  audioCues: [],
  impactBeats: [],
  rafId: null,
  triggeredBeats: new Set(),
  fxTimer: null
};

function _ensureStudioWebAudio() {
  const baseV = Math.max(0.0, Math.min(1.6, Number(document.getElementById('ed-voice-vol')?.value ?? 1.0)));
  const maxCueV = (_studioAudioState.audioCues || []).reduce((mx, c) => Math.max(mx, Number(c?.voice_pct ?? 0) / 100), baseV);
  const vidEl = document.getElementById('studio-edit-video');
  // Keep native HTMLAudio/HTMLVideo playback unhooked for 0-100% so browsers never mute hardware audio;
  // only attach Web Audio gain when boosting voiceover above 100% or if already attached.
  if (!vidEl || (maxCueV <= 1.02 && !vidEl._waSource)) {
    return false;
  }
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) return false;
  if (!_studioAudioState.ctx) {
    try {
      _studioAudioState.ctx = new AudioCtx();
    } catch {
      return false;
    }
  }
  const ctx = _studioAudioState.ctx;
  if (ctx.state === 'suspended') {
    ctx.resume().catch(() => {});
  }
  if (!vidEl._waSource) {
    try {
      const src = ctx.createMediaElementSource(vidEl);
      const gain = ctx.createGain();
      src.connect(gain);
      gain.connect(ctx.destination);
      vidEl._waSource = src;
      _studioAudioState.vidGain = gain;
    } catch {}
  }
  return true;
}

function _getEffectiveStudioAudioLevelsAt(baseV, baseM, timeSec, durSec) {
  let effV = baseV;
  let effM = baseM;
  const cues = _studioAudioState.audioCues || [];
  if (!cues.length || !Number.isFinite(timeSec)) {
    return { vRatio: effV, mRatio: effM };
  }
  const t = Math.max(0, timeSec);
  const totalDur = (Number.isFinite(durSec) && durSec > 0.4) ? durSec : 30.0;
  for (const cue of cues) {
    if (!cue) continue;
    const mode = cue.mode === 'last' ? 'last' : 'range';
    let s = 0;
    let e = totalDur;
    let holdEnd = true;
    if (mode === 'last') {
      const lastS = Math.max(0.5, Number(cue.last_sec ?? 4.0));
      s = Math.max(0, totalDur - lastS);
      e = totalDur;
      holdEnd = true;
    } else {
      s = Math.max(0, Number(cue.start ?? 0));
      e = (cue.end !== null && cue.end !== '' && Number.isFinite(Number(cue.end)))
        ? Math.min(totalDur, Number(cue.end))
        : totalDur;
      holdEnd = cue.end === null || cue.end === '' || e >= totalDur - 0.04;
    }
    if (e <= s + 0.1 || t < s || t > e) continue;
    const ramp = Math.max(0.05, Math.min(Number(cue.ramp ?? 0.5), (e - s) * 0.48));
    const inW = Math.min(1, (t - s) / ramp);
    const outW = holdEnd ? 1 : Math.min(1, (e - t) / ramp);
    const w = Math.max(0, Math.min(1, Math.min(inW, outW)));
    const targetV = Math.max(0, Math.min(1.6, Number(cue.voice_pct ?? 20) / 100));
    const targetM = Math.max(0, Math.min(1.0, Number(cue.music_pct ?? 85) / 100));
    effV = effV + (targetV - effV) * w;
    effM = effM + (targetM - effM) * w;
  }
  return { vRatio: effV, mRatio: effM };
}

function _applyStudioGainsLive() {
  const vVol = Math.max(0.0, Math.min(1.6, Number(document.getElementById('ed-voice-vol')?.value ?? 1.0)));
  const mVol = Math.max(0.0, Math.min(1.0, Number(document.getElementById('ed-music-vol')?.value ?? 0.22)));
  const vEl = document.getElementById('ed-voice-vol-val');
  const mEl = document.getElementById('ed-music-vol-val');
  const vNum = document.getElementById('ed-voice-vol-pct');
  const mNum = document.getElementById('ed-music-vol-pct');
  if (vEl) vEl.textContent = `${Math.round(vVol * 100)}%`;
  if (mEl) mEl.textContent = `${Math.round(mVol * 100)}%`;
  if (vNum && document.activeElement !== vNum) vNum.value = String(Math.round(vVol * 100));
  if (mNum && document.activeElement !== mNum) mNum.value = String(Math.round(mVol * 100));

  const vidEl = document.getElementById('studio-edit-video');
  const audEl = document.getElementById('studio-edit-audio');
  const { vRatio, mRatio } = (vidEl && _studioAudioState.mode === 'audio' && _studioAudioState.rawRel)
    ? _getEffectiveStudioAudioLevelsAt(vVol, mVol, vidEl.currentTime || 0, vidEl.duration)
    : { vRatio: vVol, mRatio: mVol };
  const vGain = levelRatioToGain(vRatio);
  const mGain = levelRatioToGain(mRatio);
  if (vidEl && vidEl._waSource && _studioAudioState.vidGain && _studioAudioState.ctx) {
    if (_studioAudioState.ctx.state === 'suspended') {
      _studioAudioState.ctx.resume().catch(() => {});
    }
    _studioAudioState.vidGain.gain.setValueAtTime(vGain, _studioAudioState.ctx.currentTime);
    vidEl.volume = 1.0;
  } else if (vidEl) {
    vidEl.volume = Math.max(0.0, Math.min(1.0, vGain));
  }
  if (audEl) {
    audEl.volume = Math.max(0.0, Math.min(1.0, mGain));
  }
}

function triggerLiveImpactFxBurst(manualTest = false) {
  const el = document.getElementById('studio-live-impact-fx');
  if (!el) return;
  let style = document.getElementById('ed-impact-style')?.value || 'none';
  if (style === 'none') {
    if (!manualTest) return;
    style = 'glass_crack';
    showToast('Select an Impact Style above (currently Off) — previewing Glass Crack!');
  }
  const durMs = Math.max(250, Math.min(1200, Math.round(Number(document.getElementById('ed-impact-duration')?.value || 0.55) * 1000)));
  if (_studioAudioState.fxTimer) {
    clearTimeout(_studioAudioState.fxTimer);
    _studioAudioState.fxTimer = null;
  }
  el.innerHTML = style === 'glass_crack'
    ? '<svg viewBox="0 0 100 177" preserveAspectRatio="none" style="width:100%;height:100%;display:block;"><g stroke="#d8faff" stroke-width="0.9" fill="none" stroke-opacity="0.95"><path d="M50 88 L8 18 M50 88 L92 14 M50 88 L4 94 M50 88 L96 105 M50 88 L22 170 M50 88 L86 168 M28 52 L64 46 M34 128 L72 122"/></g></svg>'
    : (style === 'slice_snap'
        ? '<div style="width:100%;height:100%;background:repeating-linear-gradient(180deg, rgba(120,245,255,0.22) 0px, rgba(120,245,255,0.22) 3px, transparent 3px, transparent 22px);"></div>'
        : '<div style="width:100%;height:100%;background:repeating-linear-gradient(90deg, rgba(255,255,255,0.18) 0 2px, transparent 2px 25%), repeating-linear-gradient(180deg, rgba(255,255,255,0.18) 0 2px, transparent 2px 17%);"></div>');
  el.className = 'studio-live-impact-fx';
  void el.offsetWidth;
  el.style.animationDuration = `${durMs}ms`;
  el.classList.add(`is-${style}`);
  _studioAudioState.fxTimer = setTimeout(() => {
    el.className = 'studio-live-impact-fx hidden';
  }, durMs + 40);
}

function _stopStudioLiveMonitor() {
  if (_studioAudioState.rafId) {
    cancelAnimationFrame(_studioAudioState.rafId);
    _studioAudioState.rafId = null;
  }
}

function _startStudioLiveMonitor() {
  _stopStudioLiveMonitor();
  const vidEl = document.getElementById('studio-edit-video');
  if (!vidEl) return;
  const tick = () => {
    if (vidEl.paused || vidEl.ended) {
      _studioAudioState.rafId = null;
      return;
    }
    if ((_studioAudioState.audioCues || []).length > 0) {
      _applyStudioGainsLive();
    }
    const impStyle = document.getElementById('ed-impact-style')?.value || 'none';
    const bRef = state.studioBakedEdits || {};
    const usingRaw = Boolean(_studioAudioState.rawRel) && (_studioAudioState.mode === 'audio' || _studioHasVisualDiffFromBaked());
    const alreadyBakedFx = !usingRaw && impStyle === (bRef.impact_style || 'none');
    if (impStyle !== 'none' && !alreadyBakedFx && (_studioAudioState.impactBeats || []).length > 0) {
      const t = Number(vidEl.currentTime || 0);
      for (const b of _studioAudioState.impactBeats) {
        if (t >= b && t <= b + 0.14 && !_studioAudioState.triggeredBeats.has(b)) {
          _studioAudioState.triggeredBeats.add(b);
          triggerLiveImpactFxBurst(false);
        }
      }
    }
    _studioAudioState.rafId = requestAnimationFrame(tick);
  };
  _studioAudioState.rafId = requestAnimationFrame(tick);
}

function renderStudioAudioCuesList() {
  const wrap = document.getElementById('studio-audio-cues-list');
  if (!wrap) return;
  const cues = _studioAudioState.audioCues || [];
  if (!cues.length) {
    wrap.innerHTML = '<div style="font-size:0.75rem; color:var(--ink-muted);">No timed rules yet — voice &amp; music stay constant. Tap a preset above or <strong>+ Add Rule</strong>.</div>';
    return;
  }
  wrap.innerHTML = cues.map((cue, idx) => {
    const isLast = cue.mode === 'last';
    return `
      <div class="studio-cue-card">
        <div class="studio-cue-row-top">
          <select aria-label="Timing mode" onchange="updateStudioAudioCue(${idx}, 'mode', this.value)">
            <option value="last" ${isLast ? 'selected' : ''}>Last X Seconds (Outro)</option>
            <option value="range" ${!isLast ? 'selected' : ''}>Start → End Time</option>
          </select>
          ${isLast ? `
            <span style="font-size:0.76rem; color:var(--ink-muted);">Last</span>
            <input type="number" min="0.5" max="120" step="0.5" value="${Number(cue.last_sec ?? 4)}" style="width:68px;" oninput="updateStudioAudioCue(${idx}, 'last_sec', Number(this.value || 4))" />
            <span style="font-size:0.76rem; color:var(--ink-muted);">sec</span>
          ` : `
            <input type="number" min="0" step="0.1" value="${Number(cue.start ?? 0)}" style="width:66px;" placeholder="Start" oninput="updateStudioAudioCue(${idx}, 'start', Number(this.value || 0))" />
            <button type="button" class="btn btn-small" onclick="setStudioAudioCueFromVideo(${idx}, 'start')" title="Use current video time">Set</button>
            <span style="font-size:0.76rem;">to</span>
            <input type="number" min="0.1" step="0.1" value="${cue.end ?? ''}" style="width:66px;" placeholder="End" oninput="updateStudioAudioCue(${idx}, 'end', this.value === '' ? null : Number(this.value))" />
            <button type="button" class="btn btn-small" onclick="setStudioAudioCueFromVideo(${idx}, 'end')" title="Use current video time">Set</button>
          `}
          <button type="button" class="link-btn danger" style="margin-left:auto; font-size:0.74rem;" onclick="removeStudioAudioCue(${idx})">Remove</button>
        </div>
        <div class="studio-cue-metrics">
          <div>
            <label>Voice % (0–160)</label>
            <input type="number" min="0" max="160" step="5" value="${Number(cue.voice_pct ?? 20)}" oninput="updateStudioAudioCue(${idx}, 'voice_pct', Number(this.value || 0))" />
          </div>
          <div>
            <label>BG Music % (0–100)</label>
            <input type="number" min="0" max="100" step="5" value="${Number(cue.music_pct ?? 85)}" oninput="updateStudioAudioCue(${idx}, 'music_pct', Number(this.value || 0))" />
          </div>
          <div>
            <label>Smooth Ramp (s)</label>
            <input type="number" min="0.05" max="2.5" step="0.1" value="${Number(cue.ramp ?? 0.5)}" oninput="updateStudioAudioCue(${idx}, 'ramp', Number(this.value || 0.5))" />
          </div>
        </div>
      </div>
    `;
  }).join('');
}

function addStudioAudioCue(presetObj = null) {
  if ((_studioAudioState.audioCues || []).length >= 12) {
    showToast('Maximum 12 timed audio cues allowed.', 'error');
    return;
  }
  const cue = presetObj || { mode: 'last', start: 0, end: null, last_sec: 4.0, voice_pct: 15, music_pct: 90, ramp: 0.5 };
  _studioAudioState.audioCues.push({ ...cue });
  _ensureStudioWebAudio();
  renderStudioAudioCuesList();
  _applyStudioGainsLive();
}

function applyStudioAudioCuePreset(kind) {
  if (kind === 'outro_drop') {
    addStudioAudioCue({ mode: 'last', start: 0, end: null, last_sec: 4.0, voice_pct: 15, music_pct: 90, ramp: 0.6 });
  } else if (kind === 'outro_music') {
    addStudioAudioCue({ mode: 'last', start: 0, end: null, last_sec: 3.0, voice_pct: 0, music_pct: 100, ramp: 0.45 });
  } else if (kind === 'intro_swell') {
    addStudioAudioCue({ mode: 'range', start: 0.0, end: 1.5, last_sec: 4.0, voice_pct: 40, music_pct: 85, ramp: 0.35 });
  }
}

function updateStudioAudioCue(idx, field, val) {
  const cue = (_studioAudioState.audioCues || [])[idx];
  if (!cue) return;
  cue[field] = val;
  if (field === 'mode') {
    renderStudioAudioCuesList();
  }
  if (field === 'voice_pct') {
    _ensureStudioWebAudio();
  }
  _applyStudioGainsLive();
}

function removeStudioAudioCue(idx) {
  (_studioAudioState.audioCues || []).splice(idx, 1);
  renderStudioAudioCuesList();
  _applyStudioGainsLive();
}

function setStudioAudioCueFromVideo(idx, which) {
  const vidEl = document.getElementById('studio-edit-video');
  const cue = (_studioAudioState.audioCues || [])[idx];
  if (!vidEl || !cue) return;
  const t = Number((vidEl.currentTime || 0).toFixed(1));
  cue[which] = t;
  renderStudioAudioCuesList();
  _applyStudioGainsLive();
}

function renderStudioImpactBeatsList() {
  const wrap = document.getElementById('studio-impact-beats-list');
  if (!wrap) return;
  const beats = _studioAudioState.impactBeats || [];
  if (!beats.length) {
    wrap.innerHTML = '<span style="font-size:0.75rem; color:var(--ink-muted);">No beats marked yet — play the video &amp; tap <strong>+ Mark Beat (Playhead)</strong> on music drops.</span>';
    return;
  }
  wrap.innerHTML = beats.map((b, idx) => `
    <span class="studio-beat-chip">
      <span>⚡</span>
      <input type="number" min="0" max="600" step="0.1" value="${Number(b).toFixed(1)}" onchange="updateStudioImpactBeat(${idx}, this.value)" />s
      <button type="button" onclick="removeStudioImpactBeat(${idx})" title="Remove beat">×</button>
    </span>
  `).join('');
}

function markStudioImpactBeatFromVideo() {
  const vidEl = document.getElementById('studio-edit-video');
  const t = vidEl ? Number((vidEl.currentTime || 0).toFixed(1)) : 0.5;
  addStudioImpactBeat(t);
  const styleEl = document.getElementById('ed-impact-style');
  if (styleEl && styleEl.value === 'none') {
    styleEl.value = 'glass_crack';
  }
  onStudioControlPreview();
}

function addStudioImpactBeat(secVal) {
  const v = Math.max(0, Math.min(600, Number(Number(secVal || 0).toFixed(2))));
  const list = _studioAudioState.impactBeats || [];
  if (list.length >= 8) {
    showToast('Maximum 8 impact beats per Short.', 'error');
    return;
  }
  if (!list.some((x) => Math.abs(x - v) < 0.25)) {
    list.push(v);
    list.sort((a, b) => a - b);
    _studioAudioState.impactBeats = list;
  }
  renderStudioImpactBeatsList();
  onStudioControlPreview();
}

function updateStudioImpactBeat(idx, rawVal) {
  const v = Math.max(0, Math.min(600, Number(Number(rawVal || 0).toFixed(2))));
  _studioAudioState.impactBeats[idx] = v;
  _studioAudioState.impactBeats.sort((a, b) => a - b);
  renderStudioImpactBeatsList();
  onStudioControlPreview();
}

function removeStudioImpactBeat(idx) {
  _studioAudioState.impactBeats.splice(idx, 1);
  renderStudioImpactBeatsList();
  onStudioControlPreview();
}

function clearStudioImpactBeats() {
  _studioAudioState.impactBeats = [];
  renderStudioImpactBeatsList();
  onStudioControlPreview();
}

function _getStudioMusicSlicePosition(videoTimeSec) {
  const audEl = document.getElementById('studio-edit-audio');
  const mStart = Math.max(0, Number(document.getElementById('ed-music-start')?.value || 0));
  const endRaw = document.getElementById('ed-music-end')?.value.trim();
  const trackDur = (audEl && Number.isFinite(audEl.duration) && audEl.duration > 0) ? audEl.duration : 0;
  let mEnd = (endRaw !== '' && endRaw !== undefined) ? Number(endRaw) : trackDur;
  if (!Number.isFinite(mEnd) || mEnd <= mStart + 0.3) mEnd = trackDur;
  if (mEnd > mStart + 0.3) {
    const sliceLen = mEnd - mStart;
    return mStart + (Math.max(0, videoTimeSec) % sliceLen);
  }
  return mStart + Math.max(0, videoTimeSec);
}

function _bindStudioLiveMediaEvents() {
  if (_studioAudioState.eventsBound) return;
  _studioAudioState.eventsBound = true;
  const vidEl = document.getElementById('studio-edit-video');
  const audEl = document.getElementById('studio-edit-audio');
  if (!vidEl || !audEl) return;

  vidEl.addEventListener('play', () => {
    _ensureStudioWebAudio();
    _studioAudioState.triggeredBeats.clear();
    _applyStudioGainsLive();
    _startStudioLiveMonitor();
    vidEl.playbackRate = Number(document.getElementById('ed-speed')?.value || 1.0);
    if (_studioAudioState.mode === 'audio' && _studioAudioState.rawRel && audEl.getAttribute('src')) {
      try {
        audEl.currentTime = _getStudioMusicSlicePosition(vidEl.currentTime || 0);
        audEl.play().catch(() => {});
      } catch {}
    }
  });
  vidEl.addEventListener('pause', () => {
    _stopStudioLiveMonitor();
    if (_studioAudioState.mode === 'audio' && _studioAudioState.rawRel && !audEl.paused) {
      try { audEl.pause(); } catch {}
    }
  });
  vidEl.addEventListener('ended', () => {
    _stopStudioLiveMonitor();
    _studioAudioState.triggeredBeats.clear();
  });
  vidEl.addEventListener('seeking', () => {
    _studioAudioState.triggeredBeats.clear();
    _applyStudioGainsLive();
    if (_studioAudioState.mode === 'audio' && _studioAudioState.rawRel && audEl.getAttribute('src')) {
      try { audEl.currentTime = _getStudioMusicSlicePosition(vidEl.currentTime || 0); } catch {}
    }
  });
  audEl.addEventListener('play', () => {
    _ensureStudioWebAudio();
    _applyStudioGainsLive();
    const mStart = Math.max(0, Number(document.getElementById('ed-music-start')?.value || 0));
    const endRaw = document.getElementById('ed-music-end')?.value.trim();
    const mEnd = (endRaw !== '' && endRaw !== undefined) ? Number(endRaw) : null;
    if (audEl.paused === false && mStart > 0 && audEl.currentTime < mStart - 0.15) {
      audEl.currentTime = mStart;
    }
    if (mEnd && audEl.currentTime >= mEnd) {
      audEl.currentTime = mStart;
    }
  });
  audEl.addEventListener('timeupdate', () => {
    const mStart = Math.max(0, Number(document.getElementById('ed-music-start')?.value || 0));
    const endRaw = document.getElementById('ed-music-end')?.value.trim();
    const mEnd = (endRaw !== '' && endRaw !== undefined) ? Number(endRaw) : null;
    if (mEnd && mEnd > mStart + 0.3 && audEl.currentTime >= mEnd) {
      audEl.currentTime = mStart;
    }
  });
}

function _syncStudioVideoSourceForMode(mode) {
  const vidEl = document.getElementById('studio-edit-video');
  if (!vidEl) return;
  const wantRaw = Boolean(_studioAudioState.rawRel) && (
    mode === 'audio' || _studioHasVisualDiffFromBaked()
  );
  const targetRel = wantRaw ? _studioAudioState.rawRel : _studioAudioState.outRel;
  const targetVer = wantRaw ? _studioAudioState.rawVer : _studioAudioState.outVer;
  if (!targetRel) return;
  const targetUrl = `${resolveAssetUrl(targetRel)}?t=${encodeURIComponent(targetVer || '1')}`;
  if (vidEl.getAttribute('src') === targetUrl) return;
  const prevTime = Number(vidEl.currentTime || 0);
  const wasPlaying = !vidEl.paused;
  vidEl.src = targetUrl;
  vidEl.load();
  vidEl.addEventListener('loadedmetadata', () => {
    try {
      if (prevTime > 0 && prevTime < vidEl.duration) vidEl.currentTime = prevTime;
      vidEl.playbackRate = Number(document.getElementById('ed-speed')?.value || 1.0);
      if (wasPlaying) vidEl.play().catch(() => {});
    } catch {}
  }, { once: true });
}

function switchStudioSubTab(mode) {
  const validMode = ['video', 'look', 'audio'].includes(mode) ? mode : 'video';
  const isVideo = validMode === 'video';
  const isLook = validMode === 'look';
  const isAudio = validMode === 'audio';
  _studioAudioState.mode = validMode;

  document.getElementById('studio-subtab-video')?.setAttribute('aria-pressed', String(isVideo));
  document.getElementById('studio-subtab-look')?.setAttribute('aria-pressed', String(isLook));
  document.getElementById('studio-subtab-audio')?.setAttribute('aria-pressed', String(isAudio));
  document.getElementById('studio-pane-video')?.classList.toggle('hidden', !isVideo);
  document.getElementById('studio-pane-look')?.classList.toggle('hidden', !isLook);
  document.getElementById('studio-pane-audio')?.classList.toggle('hidden', !isAudio);

  const hint = document.getElementById('studio-active-mode-hint');
  if (hint) {
    hint.textContent = isAudio
      ? 'Voice Boost, Music Volume & Cut'
      : (isLook ? 'Colors, Brightness & Text Overlay' : 'Ratio, Zoom, Rotate & Trim');
  }
  const audEl = document.getElementById('studio-edit-audio');
  if (!isAudio && audEl && !audEl.paused) {
    try { audEl.pause(); } catch {}
  }
  _syncStudioVideoSourceForMode(validMode);
  const liveNote = document.getElementById('studio-audio-live-note');
  if (liveNote) {
    liveNote.textContent = _studioAudioState.rawRel
      ? 'Live Mix Preview active — press Play on video or audio and adjust % sliders in real time!'
      : 'Press Play on the track below to preview volume & cut points, then click Apply Edits to Video →';
  }
  if (state.activeModal && state.activeModal.type === 'edit-episode') {
    state.activeModal.subtab = validMode;
    saveUiState();
  }
}

function setStudioVideoLoader(show, msg = 'Rendering edits...', pct = null) {
  const el = document.getElementById('studio-video-loader');
  const txt = document.getElementById('studio-video-loader-text');
  const spin = document.getElementById('studio-video-loader-spin');
  const ringWrap = document.getElementById('studio-video-loader-ring-wrap');
  const barWrap = document.getElementById('studio-video-loader-bar-wrap');
  const ring = document.getElementById('studio-video-loader-ring');
  const pctEl = document.getElementById('studio-video-loader-pct');
  const barEl = document.getElementById('studio-video-loader-bar');

  if (txt && msg) txt.textContent = msg;
  const isPct = pct !== null && Number.isFinite(Number(pct));
  if (el) el.classList.toggle('is-pct-loader', isPct);
  if (spin) spin.classList.toggle('hidden', isPct);
  if (ringWrap) ringWrap.classList.toggle('hidden', !isPct);
  if (barWrap) barWrap.classList.toggle('hidden', !isPct);

  if (isPct) {
    const pVal = Math.max(1, Math.min(100, Math.round(Number(pct))));
    if (pctEl) pctEl.textContent = `${pVal}%`;
    if (ring) ring.style.strokeDashoffset = (125.66 * (1 - pVal / 100)).toFixed(2);
    if (barEl) barEl.style.width = `${pVal}%`;
  }
  if (el) el.classList.toggle('hidden', !show);
}

async function uploadStudioEditorMusic(file) {
  const epId = document.getElementById('edit-ep-id')?.value;
  if (!epId || !file) return;
  const vol = Number(document.getElementById('ed-music-vol')?.value ?? 0.22);
  const audEl = document.getElementById('studio-edit-audio');
  if (audEl) { try { audEl.pause(); audEl.removeAttribute('src'); audEl.load(); } catch {} }
  const formData = new FormData();
  formData.append('file', file);
  formData.append('volume', String(vol));
  try {
    showToast(`Uploading ${file.name}...`);
    const res = await apiJson(`/api/episodes/${encodeURIComponent(epId)}/music`, { method: 'POST', body: formData });
    state.musicVersions[epId] = res.music_version || Date.now();
    delete state.trackerStoryboards[epId];
    if (audEl && res.music_file) {
      audEl.src = `${resolveAssetUrl(res.music_file)}?t=${encodeURIComponent(state.musicVersions[epId])}`;
      audEl.volume = Math.max(0.0, Math.min(1.0, vol));
      audEl.load();
    }
    document.getElementById('studio-music-preview-wrap')?.classList.remove('hidden');
    const badge = document.getElementById('studio-music-name');
    if (badge) badge.textContent = res.music_name || file.name;
    _setStudioMusicControlsEnabled(true);
    showToast(`Attached ${file.name} — click Apply Edits to Video → to bake into MP4!`);
  } catch (err) {
    showToast(`Upload failed: ${err.message}`);
  }
}

function _syncChannelLogoUi(logoInfo) {
  const info = logoInfo || { has_logo: false, filename: null, logo_url: null, version: null };
  state.channelLogo = info;
  const chip = document.getElementById('studio-logo-status-chip');
  const clearBtn = document.getElementById('btn-clear-channel-logo');
  if (chip) chip.textContent = info.has_logo ? (info.filename || 'Logo ready') : 'No logo';
  if (clearBtn) clearBtn.classList.toggle('hidden', !info.has_logo);
  onStudioControlPreview();
}

async function uploadStudioChannelLogo(file) {
  if (!file) return;
  const formData = new FormData();
  formData.append('file', file);
  try {
    showToast(`Uploading logo ${file.name}...`);
    const info = await apiJson('/api/studio/channel-logo', { method: 'POST', body: formData });
    const chk = document.getElementById('ed-logo-enabled');
    if (chk) chk.checked = true;
    state.studioBakedLogoEnabled = false;
    _syncChannelLogoUi(info);
    showToast('Channel logo saved — enable & click Apply Edits to Video → to burn it in!');
  } catch (err) {
    showToast(`Logo upload failed: ${err.message}`);
  }
}

async function clearStudioChannelLogo() {
  try {
    const info = await apiJson('/api/studio/channel-logo', { method: 'DELETE' });
    const chk = document.getElementById('ed-logo-enabled');
    if (chk) chk.checked = false;
    _syncChannelLogoUi(info);
    showToast('Channel logo removed');
  } catch (err) {
    showToast(`Failed to remove logo: ${err.message}`);
  }
}

function _setStudioFetchErrorNote(msg = '') {
  const el = document.getElementById('studio-fetch-error-note');
  if (!el) return;
  const clean = String(msg || '').trim();
  el.textContent = clean;
  el.classList.toggle('hidden', !clean);
}

function _setStudioEmptyState(isEmpty) {
  const stage = document.getElementById('studio-preview-stage');
  const vidEl = document.getElementById('studio-edit-video');
  const vidEmpty = document.getElementById('studio-edit-video-empty');
  if (stage) stage.classList.toggle('is-empty', Boolean(isEmpty));
  if (vidEl) vidEl.classList.toggle('hidden', Boolean(isEmpty));
  if (vidEmpty) vidEmpty.classList.toggle('hidden', !isEmpty);
}

async function _applyLoadedStudioSourceResponse(epId, res) {
  const vidEl = document.getElementById('studio-edit-video');
  const newVer = res.output_version || Date.now();
  state.renderVersions[epId] = newVer;
  state.lastAssemblyResult[epId] = res;
  _studioAudioState.outRel = res.output_file || null;
  _studioAudioState.outVer = newVer;
  _studioAudioState.rawRel = res.raw_video_file || null;
  _studioAudioState.rawVer = res.raw_video_version || newVer;
  _invalidateApiCache();
  delete state.trackerStoryboards[epId];
  const epObj = state.episodes.find((x) => x.id === epId);
  if (epObj && res.output_file) {
    epObj.output_file = res.output_file;
    epObj.output_version = newVer;
    if (!epObj.status || epObj.status === 'in-assembly' || epObj.status === 'draft') {
      epObj.status = 'ready';
      epObj.stage = 'Assembled — Ready to Schedule';
    }
  }

  if (vidEl && res.output_file) {
    _setStudioFetchErrorNote('');
    _setStudioBakedState({}, true);
    vidEl.removeAttribute('src');
    _syncStudioVideoSourceForMode(_studioAudioState.mode || 'video');
    _setStudioEmptyState(false);
    onStudioControlPreview();
  }
  const dlBtn = document.getElementById('studio-download-mp4-btn');
  if (dlBtn && res.output_file) {
    dlBtn.href = `${resolveAssetUrl(res.output_file)}?t=${encodeURIComponent(newVer)}`;
    dlBtn.download = `${epId}_final.mp4`;
    dlBtn.classList.remove('hidden');
  }
  await refreshNavBadges();
  await renderCurrentRoute();
}

async function uploadStudioSourceClip(file) {
  const epId = document.getElementById('edit-ep-id')?.value;
  if (!epId || !file) return;
  const formData = new FormData();
  formData.append('file', file);
  setStudioVideoLoader(true, `Uploading & preparing ${file.name}...`);
  try {
    releaseEpisodeMediaHandles(epId);
    const vidEl = document.getElementById('studio-edit-video');
    if (vidEl) { try { vidEl.pause(); vidEl.removeAttribute('src'); vidEl.load(); } catch {} }
    const res = await apiJson(`/api/episodes/${encodeURIComponent(epId)}/source-video`, {
      method: 'POST',
      body: formData
    });
    await _applyLoadedStudioSourceResponse(epId, res);
    showToast(res.message || 'Source clip updated!');
  } catch (err) {
    showToast(`Clip upload failed: ${err.message}`);
  } finally {
    setStudioVideoLoader(false);
  }
}

async function retryFetchStudioSourceClip(overrideUrl = '') {
  const epId = document.getElementById('edit-ep-id')?.value;
  if (!epId) return;
  _setStudioFetchErrorNote('');
  setStudioVideoLoader(true, 'Fetching video from source URL...');
  try {
    const cleanOverride = String(overrideUrl || '').trim();
    const res = await apiJson(`/api/episodes/${encodeURIComponent(epId)}/fetch-source-video`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(cleanOverride ? { source_url: cleanOverride } : {})
    });
    if (cleanOverride) {
      const epObj = state.episodes.find((x) => x.id === epId);
      if (epObj) epObj.source_video_url = cleanOverride;
      document.getElementById('btn-retry-fetch-source')?.classList.remove('hidden');
    }
    if (res?.downloaded && res.render) {
      await _applyLoadedStudioSourceResponse(epId, res.render);
      showToast(res.render.message || 'Video fetched and ready for editing!');
    } else {
      const errMsg = res?.download_error || 'Could not auto-fetch video. Upload the clip manually.';
      _setStudioFetchErrorNote(errMsg);
      showToast(errMsg, 'error');
    }
  } catch (err) {
    _setStudioFetchErrorNote(err.message);
    showToast(`Auto-fetch failed: ${err.message}`, 'error');
  } finally {
    setStudioVideoLoader(false);
  }
}

async function fetchStudioSourceFromInput() {
  const inp = document.getElementById('studio-direct-url-input');
  const rawUrl = (inp?.value || '').trim();
  if (!/^https?:\/\//i.test(rawUrl)) {
    showToast('Paste a valid http:// or https:// video URL first.', 'error');
    inp?.focus();
    return;
  }
  await retryFetchStudioSourceClip(rawUrl);
}

const STUDIO_OVERLAY_POS_XY = {
  top: [50, 14],
  upper: [50, 26],
  center: [50, 50],
  lower: [50, 68],
  bottom: [50, 78],
};

const STUDIO_LOGO_POS_XY = {
  'top-right': [86, 10],
  'top-left': [14, 10],
  'bottom-right': [86, 86],
  'bottom-left': [14, 86],
  center: [50, 50],
};

function _readCurrentStudioVisualState() {
  const ovPos = document.getElementById('ed-overlay-pos')?.value || 'top';
  const ovDef = STUDIO_OVERLAY_POS_XY[ovPos] || [50, 14];
  const logoPos = document.getElementById('ed-logo-pos')?.value || 'top-right';
  const logoDef = STUDIO_LOGO_POS_XY[logoPos] || [86, 10];
  return {
    aspect_ratio: document.getElementById('ed-aspect')?.value || '9:16',
    fit_mode: document.getElementById('ed-fit-mode')?.value || 'crop',
    rotation: Number(document.getElementById('ed-rotation')?.value || 0),
    flip_h: Boolean(document.getElementById('ed-flip-h')?.checked),
    zoom: Number(document.getElementById('ed-zoom')?.value || 1.0),
    pan_x: Number(document.getElementById('ed-pan-x')?.value || 0),
    pan_y: Number(document.getElementById('ed-pan-y')?.value || 0),
    motion_effect: document.getElementById('ed-motion-effect')?.value || 'none',
    color_preset: document.getElementById('ed-color')?.value || 'none',
    brightness: Number(document.getElementById('ed-brightness')?.value || 0),
    contrast: Number(document.getElementById('ed-contrast')?.value || 1.0),
    saturation: Number(document.getElementById('ed-saturation')?.value || 1.0),
    overlay_text: (document.getElementById('ed-overlay-text')?.value || '').trim(),
    overlay_pos: ovPos,
    overlay_x: Number(document.getElementById('ed-overlay-x')?.value ?? ovDef[0]),
    overlay_y: Number(document.getElementById('ed-overlay-y')?.value ?? ovDef[1]),
    overlay_style: document.getElementById('ed-overlay-style')?.value || 'shadow',
    overlay_size: Number(document.getElementById('ed-overlay-size')?.value || 58),
    logo_enabled: Boolean(document.getElementById('ed-logo-enabled')?.checked),
    logo_pos: logoPos,
    logo_x: Number(document.getElementById('ed-logo-x')?.value ?? logoDef[0]),
    logo_y: Number(document.getElementById('ed-logo-y')?.value ?? logoDef[1]),
    logo_size: Number(document.getElementById('ed-logo-size')?.value || 16),
    logo_opacity: Number(document.getElementById('ed-logo-opacity')?.value || 0.88),
    impact_style: document.getElementById('ed-impact-style')?.value || 'none',
    impact_duration: Number(document.getElementById('ed-impact-duration')?.value || 0.55),
    impact_intensity: Number(document.getElementById('ed-impact-intensity')?.value || 1.0),
    impact_beats: [...(_studioAudioState.impactBeats || [])]
  };
}

function _setStudioBakedState(ed = {}, hasOutput = true) {
  const s = hasOutput ? (ed || {}) : {};
  const ovPos = s.overlay_pos || 'top';
  const ovDef = STUDIO_OVERLAY_POS_XY[ovPos] || [50, 14];
  const logoPos = s.logo_pos || 'top-right';
  const logoDef = STUDIO_LOGO_POS_XY[logoPos] || [86, 10];
  state.studioBakedEdits = {
    aspect_ratio: s.aspect_ratio || '9:16',
    fit_mode: s.fit_mode || 'crop',
    rotation: Number(s.rotation ?? 0),
    flip_h: Boolean(s.flip_h),
    zoom: Number(s.zoom ?? 1.0),
    pan_x: Number(s.pan_x ?? 0),
    pan_y: Number(s.pan_y ?? 0),
    motion_effect: s.motion_effect || 'none',
    color_preset: s.color_preset || 'none',
    brightness: Number(s.brightness ?? 0),
    contrast: Number(s.contrast ?? 1.0),
    saturation: Number(s.saturation ?? 1.0),
    overlay_text: String(s.overlay_text || '').trim(),
    overlay_pos: ovPos,
    overlay_x: Number(s.overlay_x ?? ovDef[0]),
    overlay_y: Number(s.overlay_y ?? ovDef[1]),
    overlay_style: s.overlay_style || 'shadow',
    overlay_size: Number(s.overlay_size ?? 58),
    logo_enabled: Boolean(s.logo_enabled),
    logo_pos: logoPos,
    logo_x: Number(s.logo_x ?? logoDef[0]),
    logo_y: Number(s.logo_y ?? logoDef[1]),
    logo_size: Number(s.logo_size ?? 16),
    logo_opacity: Number(s.logo_opacity ?? 0.88),
    impact_style: s.impact_style || 'none',
    impact_duration: Number(s.impact_duration ?? 0.55),
    impact_intensity: Number(s.impact_intensity ?? 1.0),
    impact_beats: Array.isArray(s.impact_beats) ? [...s.impact_beats] : []
  };
  state.studioBakedZoom = state.studioBakedEdits.zoom;
  state.studioBakedPanX = state.studioBakedEdits.pan_x;
  state.studioBakedPanY = state.studioBakedEdits.pan_y;
  state.studioBakedColor = state.studioBakedEdits.color_preset;
  state.studioBakedRotation = state.studioBakedEdits.rotation;
  state.studioBakedFlipH = state.studioBakedEdits.flip_h;
  state.studioBakedBrightness = state.studioBakedEdits.brightness;
  state.studioBakedContrast = state.studioBakedEdits.contrast;
  state.studioBakedSaturation = state.studioBakedEdits.saturation;
  state.studioBakedMotion = state.studioBakedEdits.motion_effect;
  state.studioBakedOverlayText = state.studioBakedEdits.overlay_text;
  state.studioBakedLogoEnabled = state.studioBakedEdits.logo_enabled;
  state.studioBakedLogoPos = state.studioBakedEdits.logo_pos;
  state.studioBakedLogoSize = state.studioBakedEdits.logo_size;
  state.studioBakedLogoOpacity = state.studioBakedEdits.logo_opacity;
}

function _studioHasVisualDiffFromBaked() {
  const b = state.studioBakedEdits;
  if (!b) return false;
  const cur = _readCurrentStudioVisualState();
  return (
    cur.aspect_ratio !== b.aspect_ratio
    || cur.fit_mode !== b.fit_mode
    || cur.rotation !== b.rotation
    || cur.flip_h !== b.flip_h
    || Math.abs(cur.zoom - b.zoom) > 0.01
    || Math.abs(cur.pan_x - b.pan_x) > 1
    || Math.abs(cur.pan_y - b.pan_y) > 1
    || cur.motion_effect !== b.motion_effect
    || cur.color_preset !== b.color_preset
    || Math.abs(cur.brightness - b.brightness) > 0.005
    || Math.abs(cur.contrast - b.contrast) > 0.01
    || Math.abs(cur.saturation - b.saturation) > 0.01
    || cur.overlay_text !== b.overlay_text
    || (Boolean(cur.overlay_text) && (
      cur.overlay_pos !== b.overlay_pos
      || Math.abs(cur.overlay_x - Number(b.overlay_x ?? 50)) > 0.8
      || Math.abs(cur.overlay_y - Number(b.overlay_y ?? 14)) > 0.8
      || cur.overlay_style !== b.overlay_style
      || Math.abs(cur.overlay_size - b.overlay_size) > 1
    ))
    || cur.logo_enabled !== b.logo_enabled
    || (cur.logo_enabled && (
      cur.logo_pos !== b.logo_pos
      || Math.abs(cur.logo_x - Number(b.logo_x ?? 86)) > 0.8
      || Math.abs(cur.logo_y - Number(b.logo_y ?? 10)) > 0.8
      || Math.abs(cur.logo_size - b.logo_size) > 0.5
      || Math.abs(cur.logo_opacity - b.logo_opacity) > 0.02
    ))
    || cur.impact_style !== (b.impact_style || 'none')
    || (cur.impact_style !== 'none' && (
      JSON.stringify(cur.impact_beats || []) !== JSON.stringify(b.impact_beats || [])
      || Math.abs(cur.impact_duration - Number(b.impact_duration ?? 0.55)) > 0.02
      || Math.abs(cur.impact_intensity - Number(b.impact_intensity ?? 1.0)) > 0.05
    ))
  );
}

function onStudioControlPreview() {
  const cur = _readCurrentStudioVisualState();
  const impValEl = document.getElementById('ed-impact-intensity-val');
  if (impValEl) impValEl.textContent = `${Math.round(cur.impact_intensity * 100)}%`;
  const aspect = cur.aspect_ratio;
  const fitMode = cur.fit_mode;
  const rot = cur.rotation;
  const flipH = cur.flip_h;
  const zoom = cur.zoom;
  const panX = cur.pan_x;
  const panY = cur.pan_y;
  const color = cur.color_preset;
  const bright = cur.brightness;
  const cont = cur.contrast;
  const sat = cur.saturation;

  const zLabel = document.getElementById('studio-zoom-label');
  if (zLabel) {
    zLabel.textContent = zoom > 1.01
      ? `${zoom.toFixed(2)}x (Zoom In)`
      : (zoom < 0.99 ? `${zoom.toFixed(2)}x (Zoom Out)` : '1.00x (Fit)');
  }
  const pxLabel = document.getElementById('ed-pan-x-val');
  if (pxLabel) pxLabel.textContent = `${panX > 0 ? '+' : ''}${panX}%`;
  const pyLabel = document.getElementById('ed-pan-y-val');
  if (pyLabel) pyLabel.textContent = `${panY > 0 ? '+' : ''}${panY}%`;

  const bVal = document.getElementById('ed-brightness-val');
  if (bVal) bVal.textContent = `${bright > 0 ? '+' : ''}${Math.round(bright * 100)}%`;
  const cVal = document.getElementById('ed-contrast-val');
  if (cVal) cVal.textContent = `${Math.round(cont * 100)}%`;
  const sVal = document.getElementById('ed-saturation-val');
  if (sVal) sVal.textContent = `${Math.round(sat * 100)}%`;

  const badge = document.getElementById('studio-preview-badge');
  if (badge) {
    badge.textContent = `${aspect} Live Preview (${zoom.toFixed(2)}x${rot ? ` · ${rot}°` : ''}${color !== 'none' ? ` · ${color}` : ''})`;
  }

  const stage = document.getElementById('studio-preview-stage');
  if (stage) {
    const ratioMap = { '9:16': '9 / 16', '16:9': '16 / 9', '1:1': '1 / 1', '4:5': '4 / 5' };
    stage.style.aspectRatio = ratioMap[aspect] || '9 / 16';
  }

  // Switch seamlessly between final_render.mp4 (exact baked preview) and raw_no_music.mp4 (clean canvas when re-editing)
  if (_studioAudioState.outRel) {
    _syncStudioVideoSourceForMode(_studioAudioState.mode || 'video');
  }
  const usingUnbakedRaw = Boolean(_studioAudioState.rawRel) && (_studioAudioState.mode === 'audio' || _studioHasVisualDiffFromBaked());
  const b = state.studioBakedEdits || {};

  // Live text overlay preview on video stage
  const ovText = cur.overlay_text;
  const ovPos = cur.overlay_pos;
  const ovX = cur.overlay_x;
  const ovY = cur.overlay_y;
  const ovStyle = cur.overlay_style;
  const ovSize = cur.overlay_size;
  const ovSizeLabel = document.getElementById('ed-overlay-size-val');
  if (ovSizeLabel) ovSizeLabel.textContent = String(ovSize);
  const ovXLabel = document.getElementById('ed-overlay-x-val');
  const ovYLabel = document.getElementById('ed-overlay-y-val');
  if (ovXLabel) ovXLabel.textContent = `${Math.round(ovX)}%`;
  if (ovYLabel) ovYLabel.textContent = `${Math.round(ovY)}%`;
  const ovEl = document.getElementById('studio-live-text-overlay');
  if (ovEl) {
    const matchesBakedOverlay = !usingUnbakedRaw
      && Boolean(ovText)
      && ovText === (b.overlay_text || '')
      && ovPos === (b.overlay_pos || 'top')
      && Math.abs(ovX - Number(b.overlay_x ?? 50)) <= 0.8
      && Math.abs(ovY - Number(b.overlay_y ?? 14)) <= 0.8
      && ovStyle === (b.overlay_style || 'shadow')
      && Math.abs(ovSize - Number(b.overlay_size || 58)) <= 1;
    if (ovText) {
      ovEl.textContent = ovText;
      ovEl.className = `studio-live-overlay style-${ovStyle}${matchesBakedOverlay ? ' is-baked-handle' : ''}`;
      ovEl.style.left = `${ovX}%`;
      ovEl.style.top = `${ovY}%`;
      ovEl.style.bottom = 'auto';
      ovEl.style.transform = 'translate(-50%, -50%)';
      ovEl.style.fontSize = `${Math.max(12, Math.round(ovSize * 0.28))}px`;
    } else {
      ovEl.className = 'studio-live-overlay hidden';
    }
  }

  // Live channel logo preview overlay
  const logoEnabled = cur.logo_enabled;
  const logoPos = cur.logo_pos;
  const logoX = cur.logo_x;
  const logoY = cur.logo_y;
  const logoSize = cur.logo_size;
  const logoOpacity = cur.logo_opacity;
  const lSizeEl = document.getElementById('ed-logo-size-val');
  if (lSizeEl) lSizeEl.textContent = `${Math.round(logoSize)}%`;
  const lOpEl = document.getElementById('ed-logo-opacity-val');
  if (lOpEl) lOpEl.textContent = `${Math.round(logoOpacity * 100)}%`;
  const lXEl = document.getElementById('ed-logo-x-val');
  const lYEl = document.getElementById('ed-logo-y-val');
  if (lXEl) lXEl.textContent = `${Math.round(logoX)}%`;
  if (lYEl) lYEl.textContent = `${Math.round(logoY)}%`;

  const logoEl = document.getElementById('studio-live-logo-overlay');
  if (logoEl) {
    const info = state.channelLogo || {};
    const sameBakedLogo = !usingUnbakedRaw
      && Boolean(b.logo_enabled)
      && logoEnabled === true
      && logoPos === (b.logo_pos || 'top-right')
      && Math.abs(logoX - Number(b.logo_x ?? 86)) <= 0.8
      && Math.abs(logoY - Number(b.logo_y ?? 10)) <= 0.8
      && Math.abs(logoSize - Number(b.logo_size || 16)) < 0.5
      && Math.abs(logoOpacity - Number(b.logo_opacity || 0.88)) < 0.02;
    if (logoEnabled && info.has_logo && info.logo_url) {
      const nextSrc = `${resolveAssetUrl(info.logo_url)}?v=${encodeURIComponent(info.version || '1')}`;
      if (logoEl.dataset.srcKey !== nextSrc) {
        logoEl.src = nextSrc;
        logoEl.dataset.srcKey = nextSrc;
      }
      logoEl.className = `studio-live-logo${sameBakedLogo ? ' is-baked-handle' : ''}`;
      logoEl.style.left = `${logoX}%`;
      logoEl.style.top = `${logoY}%`;
      logoEl.style.right = 'auto';
      logoEl.style.bottom = 'auto';
      logoEl.style.transform = 'translate(-50%, -50%)';
      logoEl.style.width = `${logoSize}%`;
      logoEl.style.opacity = sameBakedLogo ? '0.18' : String(logoOpacity);
    } else {
      logoEl.className = 'studio-live-logo hidden';
    }
  }

  const vid = document.getElementById('studio-edit-video');
  if (vid) {
    vid.style.objectFit = (fitMode === 'blur' && zoom <= 1.01) ? 'contain' : 'cover';
    const refZoom = usingUnbakedRaw ? 1.0 : Number(b.zoom || 1.0);
    const refPanX = usingUnbakedRaw ? 0 : Number(b.pan_x || 0);
    const refPanY = usingUnbakedRaw ? 0 : Number(b.pan_y || 0);
    const refRot = usingUnbakedRaw ? 0 : Number(b.rotation || 0);
    const refFlipH = usingUnbakedRaw ? false : Boolean(b.flip_h);
    const refColor = usingUnbakedRaw ? 'none' : (b.color_preset || 'none');
    const refBright = usingUnbakedRaw ? 0 : Number(b.brightness || 0);
    const refCont = usingUnbakedRaw ? 1.0 : Number(b.contrast || 1.0);
    const refSat = usingUnbakedRaw ? 1.0 : Number(b.saturation || 1.0);
    const refMotion = usingUnbakedRaw ? 'none' : (b.motion_effect || 'none');

    const relZoom = Math.max(0.5, zoom / refZoom);
    const tx = zoom > 1.0 ? (-panX * 0.25) : 0;
    const ty = zoom > 1.0 ? (-panY * 0.25) : 0;
    const trParts = [];
    if (Math.abs(relZoom - 1.0) > 0.01) trParts.push(`scale(${relZoom.toFixed(3)})`);
    if (Math.abs(panX - refPanX) > 1 || Math.abs(panY - refPanY) > 1) {
      trParts.push(`translate(${tx}%, ${ty}%)`);
    }
    if (rot !== refRot) trParts.push(`rotate(${rot}deg)`);
    if (flipH !== refFlipH) trParts.push('scaleX(-1)');
    vid.style.transform = trParts.length ? trParts.join(' ') : 'none';

    const presetFilters = {
      none: '',
      vibrant: 'contrast(1.08) saturate(1.22) brightness(1.02)',
      warm: 'contrast(1.05) saturate(1.12) brightness(1.03) sepia(0.14)',
      moody: 'contrast(1.16) saturate(0.88) brightness(0.96)',
      cinematic: 'contrast(1.12) saturate(0.94) brightness(0.98)',
      bw: 'grayscale(1) contrast(1.12)'
    };
    const fParts = [];
    if (color !== refColor && presetFilters[color]) {
      fParts.push(presetFilters[color]);
    }
    if (Math.abs(bright - refBright) > 0.005) fParts.push(`brightness(${(1 + bright).toFixed(2)})`);
    if (Math.abs(cont - refCont) > 0.01) fParts.push(`contrast(${cont.toFixed(2)})`);
    if (Math.abs(sat - refSat) > 0.01) fParts.push(`saturate(${sat.toFixed(2)})`);
    vid.style.filter = fParts.length ? fParts.join(' ') : 'none';
    const motion = cur.motion_effect;
    vid.classList.remove('motion-ken_burns_in', 'motion-ken_burns_out', 'motion-pulse_beat', 'motion-handheld');
    if (motion !== 'none' && motion !== refMotion) {
      vid.classList.add(`motion-${motion}`);
    }
    try {
      vid.playbackRate = Number(document.getElementById('ed-speed')?.value || 1.0);
    } catch {}
  }
}

function onStudioOverlayPresetChange() {
  const pos = document.getElementById('ed-overlay-pos')?.value || 'top';
  const xy = STUDIO_OVERLAY_POS_XY[pos];
  if (xy) {
    const xEl = document.getElementById('ed-overlay-x');
    const yEl = document.getElementById('ed-overlay-y');
    if (xEl) xEl.value = String(xy[0]);
    if (yEl) yEl.value = String(xy[1]);
  }
  onStudioControlPreview();
}

function onStudioOverlayCoordInput() {
  const sel = document.getElementById('ed-overlay-pos');
  if (sel) sel.value = 'custom';
  onStudioControlPreview();
}

function onStudioLogoPresetChange() {
  const pos = document.getElementById('ed-logo-pos')?.value || 'top-right';
  const xy = STUDIO_LOGO_POS_XY[pos];
  if (xy) {
    const xEl = document.getElementById('ed-logo-x');
    const yEl = document.getElementById('ed-logo-y');
    if (xEl) xEl.value = String(xy[0]);
    if (yEl) yEl.value = String(xy[1]);
  }
  onStudioControlPreview();
}

function onStudioLogoCoordInput() {
  const sel = document.getElementById('ed-logo-pos');
  if (sel) sel.value = 'custom';
  onStudioControlPreview();
}

function startStudioStageDrag(ev, kind) {
  if (ev.button !== undefined && ev.button !== 0) return;
  const stage = document.getElementById('studio-preview-stage');
  const dragEl = ev.currentTarget;
  if (!stage || !dragEl) return;
  ev.preventDefault();
  ev.stopPropagation();

  dragEl.classList.add('is-dragging');
  try { dragEl.setPointerCapture?.(ev.pointerId); } catch {}

  const updateAtPoint = (clientX, clientY) => {
    const rect = stage.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const rawX = ((clientX - rect.left) / rect.width) * 100;
    const rawY = ((clientY - rect.top) / rect.height) * 100;
    if (kind === 'overlay') {
      const ox = Math.max(8, Math.min(92, Math.round(rawX)));
      const oy = Math.max(6, Math.min(92, Math.round(rawY)));
      const xInp = document.getElementById('ed-overlay-x');
      const yInp = document.getElementById('ed-overlay-y');
      const sel = document.getElementById('ed-overlay-pos');
      if (xInp) xInp.value = String(ox);
      if (yInp) yInp.value = String(oy);
      if (sel) sel.value = 'custom';
    } else {
      const lx = Math.max(5, Math.min(95, Math.round(rawX)));
      const ly = Math.max(5, Math.min(95, Math.round(rawY)));
      const xInp = document.getElementById('ed-logo-x');
      const yInp = document.getElementById('ed-logo-y');
      const sel = document.getElementById('ed-logo-pos');
      if (xInp) xInp.value = String(lx);
      if (yInp) yInp.value = String(ly);
      if (sel) sel.value = 'custom';
    }
    onStudioControlPreview();
  };

  updateAtPoint(ev.clientX, ev.clientY);
  const onMove = (moveEv) => {
    moveEv.preventDefault();
    updateAtPoint(moveEv.clientX, moveEv.clientY);
  };
  const onUp = () => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onUp);
    dragEl.classList.remove('is-dragging');
  };
  window.addEventListener('pointermove', onMove, { passive: false });
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onUp);
}

function onStudioVoicePctSync(source) {
  const slider = document.getElementById('ed-voice-vol');
  const numInp = document.getElementById('ed-voice-vol-pct');
  if (!slider || !numInp) return;
  if (source === 'num') {
    const pct = Math.max(0, Math.min(160, Math.round(Number(numInp.value || 0))));
    slider.value = (pct / 100).toFixed(2);
  }
  _ensureStudioWebAudio();
  onStudioAudioSliderChange();
}

function onStudioMusicPctSync(source) {
  const slider = document.getElementById('ed-music-vol');
  const numInp = document.getElementById('ed-music-vol-pct');
  if (!slider || !numInp) return;
  if (source === 'num') {
    const pct = Math.max(0, Math.min(100, Math.round(Number(numInp.value || 0))));
    slider.value = (pct / 100).toFixed(2);
  }
  _ensureStudioWebAudio();
  onStudioAudioSliderChange();
}

function setStudioMusicQuickPct(pct) {
  const clamped = Math.max(0, Math.min(100, Math.round(Number(pct))));
  const slider = document.getElementById('ed-music-vol');
  const numInp = document.getElementById('ed-music-vol-pct');
  if (slider) slider.value = (clamped / 100).toFixed(2);
  if (numInp) numInp.value = String(clamped);
  _ensureStudioWebAudio();
  onStudioAudioSliderChange();
}

function onStudioAudioSliderChange() {
  _applyStudioGainsLive();
}

function setTrimFromStudioVideo(which) {
  const vid = document.getElementById('studio-edit-video');
  if (!vid || Number.isNaN(vid.currentTime)) return;
  const val = Number(vid.currentTime || 0).toFixed(1);
  const inp = document.getElementById(which === 'start' ? 'ed-trim-start' : 'ed-trim-end');
  if (inp) inp.value = val;
}

function setMusicCutFromStudioAudio(which) {
  const aud = document.getElementById('studio-edit-audio');
  if (!aud || Number.isNaN(aud.currentTime)) return;
  const val = Number(aud.currentTime || 0).toFixed(1);
  const inp = document.getElementById(which === 'start' ? 'ed-music-start' : 'ed-music-end');
  if (inp) inp.value = val;
}

function _populateStudioControls(ed, musicVol) {
  const v = ed || {};
  const setVal = (id, val) => { const el = document.getElementById(id); if (el) el.value = val; };
  const setChk = (id, val) => { const el = document.getElementById(id); if (el) el.checked = Boolean(val); };

  setVal('ed-aspect', v.aspect_ratio || '9:16');
  setVal('ed-fit-mode', v.fit_mode || 'crop');
  setVal('ed-rotation', String(v.rotation ?? 0));
  setChk('ed-flip-h', v.flip_h);
  setVal('ed-zoom', v.zoom ?? 1.0);
  setVal('ed-pan-x', v.pan_x ?? 0);
  setVal('ed-pan-y', v.pan_y ?? 0);
  setVal('ed-trim-start', v.trim_start ?? 0);
  setVal('ed-trim-end', v.trim_end ?? '');
  setVal('ed-speed', Number(v.speed ?? 1.0).toFixed(2));
  setVal('ed-motion-effect', v.motion_effect || 'none');
  setVal('ed-color', v.color_preset || 'none');
  setVal('ed-brightness', v.brightness ?? 0);
  setVal('ed-contrast', v.contrast ?? 1.0);
  setVal('ed-saturation', v.saturation ?? 1.0);
  setChk('ed-sharpen', v.sharpen);
  setChk('ed-vignette', v.vignette);
  setChk('ed-fade-in', v.fade_in);
  setChk('ed-fade-out', v.fade_out);
  setVal('ed-overlay-text', v.overlay_text || '');
  const ovPos = v.overlay_pos || 'top';
  const ovDef = STUDIO_OVERLAY_POS_XY[ovPos] || [50, 14];
  setVal('ed-overlay-pos', ovPos);
  setVal('ed-overlay-x', v.overlay_x ?? ovDef[0]);
  setVal('ed-overlay-y', v.overlay_y ?? ovDef[1]);
  setVal('ed-overlay-style', v.overlay_style || 'shadow');
  setVal('ed-overlay-size', v.overlay_size ?? 58);
  setVal('ed-overlay-start', v.overlay_start ?? 0);
  setVal('ed-overlay-end', v.overlay_end ?? '');
  setChk('ed-logo-enabled', v.logo_enabled);
  const logoPos = v.logo_pos || 'top-right';
  const logoDef = STUDIO_LOGO_POS_XY[logoPos] || [86, 10];
  setVal('ed-logo-pos', logoPos);
  setVal('ed-logo-x', v.logo_x ?? logoDef[0]);
  setVal('ed-logo-y', v.logo_y ?? logoDef[1]);
  setVal('ed-logo-size', v.logo_size ?? 16);
  setVal('ed-logo-opacity', v.logo_opacity ?? 0.88);
  setVal('ed-voice-vol', v.voice_volume ?? 1.0);
  const vFx = v.voice_effect || (v.voice_eq === 'clean' ? 'clean' : 'none');
  setVal('ed-voice-effect', vFx);
  setVal('ed-music-vol', musicVol ?? 0.22);
  setVal('ed-music-start', v.music_start ?? 0);
  setVal('ed-music-end', v.music_end ?? '');
  setVal('ed-music-fade', v.music_fade_out ?? 1.2);
  setVal('ed-impact-style', v.impact_style || 'none');
  setVal('ed-impact-duration', Number(v.impact_duration ?? 0.55).toFixed(2));
  setVal('ed-impact-intensity', v.impact_intensity ?? 1.0);
  _studioAudioState.audioCues = Array.isArray(v.audio_cues) ? v.audio_cues.map((c) => ({ ...c })) : [];
  _studioAudioState.impactBeats = Array.isArray(v.impact_beats) ? [...v.impact_beats] : [];
  renderStudioAudioCuesList();
  renderStudioImpactBeatsList();
  onStudioControlPreview();
  onStudioAudioSliderChange();
}

async function openEditEpisodeModal(epId, restoreOpts = null) {
  const ep = state.episodes.find((x) => x.id === epId);
  if (!ep) return;
  document.getElementById('edit-ep-id').value = ep.id;
  document.getElementById('edit-ep-modal-sub').textContent = `${ep.id} — ${ep.title}`;
  document.getElementById('edit-ep-title').value = ep.title || '';
  document.getElementById('edit-ep-topic').value = ep.topic || '';
  document.getElementById('edit-ep-angle').value = ep.angle || '';
  document.getElementById('edit-ep-duration').value = ep.target_duration || '45s';
  document.getElementById('edit-ep-stage').value = ep.stage || 'Prompts Generated';

  const initTab = restoreOpts?.tab || (ep.output_file ? 'studio' : 'meta');
  const initSubtab = restoreOpts?.subtab || 'video';
  state.activeModal = { type: 'edit-episode', epId: ep.id, tab: initTab, subtab: initSubtab };
  saveUiState();

  switchEditModalTab(initTab);
  switchStudioSubTab(initSubtab);
  document.getElementById('edit-episode-modal').classList.remove('hidden');
  setStudioVideoLoader(true, 'Loading studio media...');

  let sb = state.trackerStoryboards[epId];
  if (!sb) {
    try {
      sb = await apiJson(`/api/episodes/${encodeURIComponent(epId)}/storyboard`);
      state.trackerStoryboards[epId] = sb;
    } catch {
      sb = {};
    }
  }
  setStudioVideoLoader(false);

  const vidEl = document.getElementById('studio-edit-video');
  const vidEmpty = document.getElementById('studio-edit-video-empty');
  const readout = document.getElementById('studio-video-time-readout');
  const outRel = ep.output_file || sb?.output_file || null;
  const outVer = state.renderVersions[epId] || ep.output_version || sb?.output_version || Date.now();
  _studioAudioState.outRel = outRel;
  _studioAudioState.outVer = outVer;
  _studioAudioState.rawRel = sb?.raw_video_file || null;
  _studioAudioState.rawVer = sb?.raw_video_version || outVer;
  _bindStudioLiveMediaEvents();

  const initEd = sb?.video_edits || ep.video_edits || {};
  _setStudioBakedState(initEd, Boolean(outRel));

  if (vidEl && outRel) {
    vidEl.removeAttribute('src');
    _syncStudioVideoSourceForMode(initSubtab);
    _setStudioEmptyState(false);
    vidEl.ontimeupdate = () => {
      if (readout) {
        const dur = Number.isFinite(vidEl.duration) ? vidEl.duration.toFixed(1) : '?';
        readout.textContent = `${vidEl.currentTime.toFixed(1)}s / ${dur}s`;
      }
    };
  } else if (vidEl) {
    vidEl.removeAttribute('src');
    _setStudioEmptyState(true);
  }
  const urlInp = document.getElementById('studio-direct-url-input');
  if (urlInp) urlInp.value = '';
  const retryFetchBtn = document.getElementById('btn-retry-fetch-source');
  if (retryFetchBtn) {
    retryFetchBtn.classList.toggle('hidden', !ep.source_video_url);
  }
  _setStudioFetchErrorNote(outRel ? '' : (restoreOpts?.fetchError || ''));

  const audWrap = document.getElementById('studio-music-preview-wrap');
  const audEl = document.getElementById('studio-edit-audio');
  const mBadge = document.getElementById('studio-music-name');
  if (sb?.music_file && audEl) {
    const mVer = state.musicVersions[epId] || sb.music_version || Date.now();
    audEl.src = `${resolveAssetUrl(sb.music_file)}?t=${encodeURIComponent(mVer)}`;
    audWrap?.classList.remove('hidden');
    if (mBadge) mBadge.textContent = sb.music_name || 'Attached Track';
    _setStudioMusicControlsEnabled(true);
  } else if (audEl) {
    audEl.removeAttribute('src');
    audWrap?.classList.add('hidden');
    if (mBadge) mBadge.textContent = 'No BGM attached';
    _setStudioMusicControlsEnabled(false);
  }

  const dlBtn = document.getElementById('studio-download-mp4-btn');
  if (dlBtn) {
    if (outRel) {
      dlBtn.href = `${resolveAssetUrl(outRel)}?t=${encodeURIComponent(outVer)}`;
      dlBtn.download = `${epId}_final.mp4`;
      dlBtn.classList.remove('hidden');
    } else {
      dlBtn.classList.add('hidden');
      dlBtn.removeAttribute('href');
    }
  }

  _populateStudioControls(initEd, sb?.music_volume ?? ep.music_volume ?? 0.22);
  if (sb?.channel_logo) {
    _syncChannelLogoUi(sb.channel_logo);
  } else {
    apiJson('/api/studio/channel-logo', { silentLoader: true })
      .then((logoInfo) => _syncChannelLogoUi(logoInfo))
      .catch(() => {});
  }
}

function closeEditEpisodeModal() {
  _stopStudioLiveMonitor();
  const vidEl = document.getElementById('studio-edit-video');
  const audEl = document.getElementById('studio-edit-audio');
  if (vidEl) { try { vidEl.pause(); vidEl.removeAttribute('src'); vidEl.load(); } catch {} }
  if (audEl) { try { audEl.pause(); audEl.removeAttribute('src'); audEl.load(); } catch {} }
  setStudioVideoLoader(false);
  document.getElementById('edit-episode-modal').classList.add('hidden');
  state.activeModal = null;
  saveUiState();
}

async function applyStudioVideoAudioEdits(closeAfter = true) {
  const epId = document.getElementById('edit-ep-id').value;
  if (!epId) return;
  const trimStart = Number(document.getElementById('ed-trim-start').value || 0);
  const trimEndVal = document.getElementById('ed-trim-end').value.trim();
  const trimEnd = trimEndVal !== '' ? Number(trimEndVal) : null;
  if (trimEnd !== null && trimEnd <= trimStart + 0.3) {
    showToast('Video Cut End must be at least 0.3s after Video Cut Start.');
    switchStudioSubTab('video');
    return;
  }
  const musicStart = Number(document.getElementById('ed-music-start').value || 0);
  const musicEndVal = document.getElementById('ed-music-end').value.trim();
  const musicEnd = musicEndVal !== '' ? Number(musicEndVal) : null;
  if (musicEnd !== null && musicEnd <= musicStart + 0.3) {
    showToast('Music Cut End must be at least 0.3s after Music Cut Start.');
    switchStudioSubTab('audio');
    return;
  }
  const payload = {
    aspect_ratio: document.getElementById('ed-aspect')?.value || '9:16',
    fit_mode: document.getElementById('ed-fit-mode')?.value || 'crop',
    rotation: Number(document.getElementById('ed-rotation')?.value || 0),
    flip_h: Boolean(document.getElementById('ed-flip-h')?.checked),
    zoom: Number(document.getElementById('ed-zoom')?.value || 1.0),
    pan_x: Number(document.getElementById('ed-pan-x')?.value || 0),
    pan_y: Number(document.getElementById('ed-pan-y')?.value || 0),
    trim_start: trimStart,
    trim_end: trimEnd,
    speed: Number(document.getElementById('ed-speed')?.value || 1.0),
    motion_effect: document.getElementById('ed-motion-effect')?.value || 'none',
    color_preset: document.getElementById('ed-color')?.value || 'none',
    brightness: Number(document.getElementById('ed-brightness')?.value || 0),
    contrast: Number(document.getElementById('ed-contrast')?.value || 1.0),
    saturation: Number(document.getElementById('ed-saturation')?.value || 1.0),
    sharpen: Boolean(document.getElementById('ed-sharpen')?.checked),
    vignette: Boolean(document.getElementById('ed-vignette')?.checked),
    overlay_text: document.getElementById('ed-overlay-text')?.value.trim() || '',
    overlay_pos: document.getElementById('ed-overlay-pos')?.value || 'top',
    overlay_x: Number(document.getElementById('ed-overlay-x')?.value ?? 50),
    overlay_y: Number(document.getElementById('ed-overlay-y')?.value ?? 14),
    overlay_style: document.getElementById('ed-overlay-style')?.value || 'shadow',
    overlay_size: Number(document.getElementById('ed-overlay-size')?.value || 58),
    overlay_start: Number(document.getElementById('ed-overlay-start')?.value || 0),
    overlay_end: (document.getElementById('ed-overlay-end')?.value.trim() ? Number(document.getElementById('ed-overlay-end').value.trim()) : null),
    fade_in: Boolean(document.getElementById('ed-fade-in')?.checked),
    fade_out: Boolean(document.getElementById('ed-fade-out')?.checked),
    logo_enabled: Boolean(document.getElementById('ed-logo-enabled')?.checked),
    logo_pos: document.getElementById('ed-logo-pos')?.value || 'top-right',
    logo_x: Number(document.getElementById('ed-logo-x')?.value ?? 86),
    logo_y: Number(document.getElementById('ed-logo-y')?.value ?? 10),
    logo_size: Number(document.getElementById('ed-logo-size')?.value || 16),
    logo_opacity: Number(document.getElementById('ed-logo-opacity')?.value || 0.88),
    voice_volume: Number(document.getElementById('ed-voice-vol')?.value ?? 1.0),
    voice_effect: document.getElementById('ed-voice-effect')?.value || 'none',
    voice_eq: (document.getElementById('ed-voice-effect')?.value === 'clean') ? 'clean' : 'none',
    music_volume: Number(document.getElementById('ed-music-vol')?.value ?? 0.22),
    music_start: musicStart,
    music_end: musicEnd,
    music_fade_out: Number(document.getElementById('ed-music-fade')?.value ?? 1.2),
    audio_cues: (_studioAudioState.audioCues || []).map((c) => ({ ...c })),
    impact_style: document.getElementById('ed-impact-style')?.value || 'none',
    impact_beats: [...(_studioAudioState.impactBeats || [])],
    impact_duration: Number(document.getElementById('ed-impact-duration')?.value || 0.55),
    impact_intensity: Number(document.getElementById('ed-impact-intensity')?.value || 1.0)
  };

  const btn = document.getElementById('btn-apply-studio-edits');
  if (btn) { btn.disabled = true; btn.classList.add('is-loading'); btn.textContent = 'Rendering Edits...'; }
  setStudioVideoLoader(true, 'Preparing video & audio edits...', 1);
  try {
    releaseEpisodeMediaHandles(epId);
    const vidEl = document.getElementById('studio-edit-video');
    if (vidEl) { try { vidEl.pause(); vidEl.removeAttribute('src'); vidEl.load(); } catch {} }

    let displayPct = 1;
    let targetPct = 2;
    let stageText = 'Preparing video & audio edits...';

    const initJob = await apiJson(`/api/episodes/${encodeURIComponent(epId)}/edits/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      silentLoader: true
    });
    if (initJob && initJob.status && initJob.status !== 'running' && initJob.status !== 'idle') {
      if (initJob.result) {
        if (initJob.result.status === 'error') {
          throw new Error(initJob.result.error_detail || initJob.result.message || 'Edit render failed');
        }
      }
    }
    if (initJob && typeof initJob.pct === 'number') {
      targetPct = Math.max(2, Math.min(99, initJob.pct));
    }
    if (initJob?.stage) stageText = initJob.stage;

    const res = (initJob && initJob.status !== 'running' && initJob.status !== 'idle' && initJob.result)
      ? initJob.result
      : await new Promise((resolve, reject) => {
          let settled = false;
          let animId = null;
          let pollId = null;
          const cleanup = () => {
            if (animId) clearInterval(animId);
            if (pollId) clearInterval(pollId);
          };
          animId = setInterval(() => {
            if (settled) return;
            const gap = targetPct - displayPct;
            if (gap > 0) {
              displayPct = Math.min(targetPct, displayPct + Math.max(1, Math.ceil(gap * 0.25)));
              setStudioVideoLoader(true, stageText, displayPct);
            }
          }, 75);
          const pollOnce = async () => {
            if (settled) return;
            try {
              const job = await apiJson(`/api/episodes/${encodeURIComponent(epId)}/assemble/status`, {
                silentLoader: true,
                forceNetwork: true
              });
              if (!job || settled) return;
              if (job.status === 'running') {
                targetPct = Math.max(targetPct, Math.min(99, Number(job.pct || 2)));
                if (job.stage) stageText = job.stage;
                return;
              }
              if (job.status === 'idle') {
                settled = true;
                cleanup();
                reject(new Error('Render interrupted because the server restarted (512 MB memory limit). Try again or trim the clip shorter.'));
                return;
              }
              settled = true;
              const out = job.result || job;
              if (out?.status === 'ready' || out?.output_file || job.status === 'ready') {
                stageText = 'Edits ready!';
                while (displayPct < 100) {
                  displayPct = Math.min(100, displayPct + Math.max(2, Math.ceil((100 - displayPct) * 0.35)));
                  setStudioVideoLoader(true, stageText, displayPct);
                  await new Promise((r) => setTimeout(r, 30));
                }
                await new Promise((r) => setTimeout(r, 160));
                cleanup();
                resolve(out);
              } else {
                cleanup();
                reject(new Error(out?.error_detail || out?.message || job.stage || 'Edit render failed'));
              }
            } catch {
              // Keep polling smoothly on transient hiccups
            }
          };
          pollId = setInterval(pollOnce, 380);
          pollOnce();
        });

    const newVer = res.output_version || Date.now();
    state.renderVersions[epId] = newVer;
    state.lastAssemblyResult[epId] = res;
    _invalidateApiCache();
    delete state.trackerStoryboards[epId];

    const [freshEps] = await Promise.all([
      apiJson('/api/episodes?filter=all', { silentLoader: true, forceNetwork: true }).catch(() => null),
      refreshNavBadges()
    ]);
    if (Array.isArray(freshEps)) {
      state.episodes = freshEps;
    }
    const epObj = state.episodes.find((x) => x.id === epId);
    if (epObj) {
      epObj.music_volume = payload.music_volume;
      epObj.video_edits = res.video_edits || payload;
      epObj.output_version = newVer;
      if (res.output_file) epObj.output_file = res.output_file;
    }
    state.expandedTrackerEpIds.add(epId);
    state.toggledTrackerEpIds.add(epId);

    if (closeAfter) {
      closeEditEpisodeModal();
      showToast(res.message || 'Video & audio edits applied!');
      await navigateTo('episode-tracker');
      requestAnimationFrame(() => {
        document.getElementById(`tracker-ep-${epId}`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      });
    } else if (vidEl && res.output_file) {
      _setStudioBakedState(res.video_edits || payload, true);
      _studioAudioState.outRel = res.output_file;
      _studioAudioState.outVer = newVer;
      if (res.raw_video_file) {
        _studioAudioState.rawRel = res.raw_video_file;
        _studioAudioState.rawVer = res.raw_video_version || newVer;
      }
      vidEl.removeAttribute('src');
      _syncStudioVideoSourceForMode(_studioAudioState.mode);
      onStudioControlPreview();
      const dlBtn = document.getElementById('studio-download-mp4-btn');
      if (dlBtn) {
        dlBtn.href = `${resolveAssetUrl(res.output_file)}?t=${encodeURIComponent(newVer)}`;
        dlBtn.classList.remove('hidden');
      }
      showToast(res.message || 'Video & audio edits reset!');
      await renderCurrentRoute();
    }
  } catch (err) {
    _invalidateApiCache();
    delete state.trackerStoryboards[epId];
    const freshEps = await apiJson('/api/episodes?filter=all', { silentLoader: true, forceNetwork: true }).catch(() => null);
    if (Array.isArray(freshEps)) {
      state.episodes = freshEps;
    }
    const latestEp = state.episodes.find((x) => x.id === epId);
    const vidEl = document.getElementById('studio-edit-video');
    if (latestEp?.output_file && vidEl) {
      _studioAudioState.outRel = latestEp.output_file;
      _studioAudioState.outVer = latestEp.output_version || Date.now();
      vidEl.removeAttribute('src');
      _syncStudioVideoSourceForMode(_studioAudioState.mode || 'video');
      _setStudioEmptyState(false);
    } else {
      if (vidEl) vidEl.removeAttribute('src');
      _setStudioEmptyState(true);
      _setStudioFetchErrorNote(err.message);
    }
    showToast(`Edit failed: ${err.message}`, 'error');
    await renderCurrentRoute();
  } finally {
    setStudioVideoLoader(false);
    if (btn) { btn.disabled = false; btn.classList.remove('is-loading'); btn.textContent = 'Apply Edits to Video →'; }
  }
}

async function resetStudioVideoAudioEdits() {
  const mVol = Number(document.getElementById('ed-music-vol')?.value ?? 0.22);
  _populateStudioControls({
    aspect_ratio: '9:16', fit_mode: 'crop', rotation: 0, flip_h: false,
    zoom: 1.0, pan_x: 0, pan_y: 0, trim_start: 0, trim_end: null,
    speed: 1.0, motion_effect: 'none', color_preset: 'none', brightness: 0, contrast: 1.0, saturation: 1.0,
    sharpen: false, vignette: false,
    overlay_text: '', overlay_pos: 'top', overlay_x: 50, overlay_y: 14, overlay_style: 'shadow', overlay_size: 58, overlay_start: 0, overlay_end: null,
    fade_in: false, fade_out: false,
    logo_enabled: false, logo_pos: 'top-right', logo_x: 86, logo_y: 10, logo_size: 16, logo_opacity: 0.88,
    voice_volume: 1.0, voice_effect: 'none', voice_eq: 'none', music_start: 0, music_end: null, music_fade_out: 1.2,
    audio_cues: [], impact_style: 'none', impact_beats: [], impact_duration: 0.55, impact_intensity: 1.0
  }, mVol);
  await applyStudioVideoAudioEdits(false);
}

async function submitEditEpisode(e) {
  e.preventDefault();
  const epId = document.getElementById('edit-ep-id').value;
  const payload = {
    title: document.getElementById('edit-ep-title').value.trim(),
    topic: document.getElementById('edit-ep-topic').value.trim(),
    angle: document.getElementById('edit-ep-angle').value.trim(),
    target_duration: document.getElementById('edit-ep-duration').value.trim() || '45s',
    stage: document.getElementById('edit-ep-stage').value
  };
  try {
    await apiJson(`/api/episodes/${encodeURIComponent(epId)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    closeEditEpisodeModal();
    showToast(`Updated ${epId}`);
    await refreshNavBadges();
    await renderCurrentRoute();
  } catch (err) {
    showToast(err.message);
  }
}

function openPublishEpisodeModal(epId) {
  const ep = state.episodes.find((x) => x.id === epId);
  const existingRow = (state.publishLog || []).find((r) => r.episode_id === epId);
  document.getElementById('publish-ep-id').value = epId;
  document.getElementById('publish-ep-label').textContent = ep
    ? `${ep.id} — ${ep.title}`
    : (existingRow ? `${epId} — ${existingRow.title || ''}` : epId);

  const platEl = document.getElementById('publish-platform-input');
  const dateEl = document.getElementById('publish-date-input');
  const urlEl = document.getElementById('publish-url-input');
  const viewsEl = document.getElementById('publish-views-input');
  const watchEl = document.getElementById('publish-watch-input');

  if (platEl) {
    const rawPlat = String(existingRow?.platform || 'YouTube Shorts').toLowerCase();
    platEl.value = rawPlat.includes('instagram') ? 'Instagram Reels' : 'YouTube Shorts';
  }
  if (dateEl) dateEl.value = extractScheduleDateIso(existingRow?.date || ep?.scheduled_date) || getLocalTodayIso();
  if (urlEl) urlEl.value = existingRow?.url || ep?.youtube_url || '';
  if (viewsEl) viewsEl.value = existingRow?.views && existingRow.views !== '—' ? existingRow.views : '';
  if (watchEl) watchEl.value = existingRow?.avg_view_pct && existingRow.avg_view_pct !== '—' ? existingRow.avg_view_pct : '';

  document.getElementById('publish-episode-modal').classList.remove('hidden');
  state.activeModal = { type: 'publish-episode', epId };
  saveUiState();
}

function closePublishModal() {
  document.getElementById('publish-episode-modal').classList.add('hidden');
  state.activeModal = null;
  saveUiState();
}

async function submitPublishEpisode(e) {
  e.preventDefault();
  const epId = document.getElementById('publish-ep-id').value;
  const platform = document.getElementById('publish-platform-input')?.value || 'YouTube Shorts';
  const date = document.getElementById('publish-date-input').value.trim();
  const url = document.getElementById('publish-url-input').value.trim();
  const views = document.getElementById('publish-views-input')?.value.trim() || '—';
  const avg_view_pct = document.getElementById('publish-watch-input')?.value.trim() || '—';
  try {
    await apiJson('/api/publish-log', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ episode_id: epId, platform, url, date, views, avg_view_pct })
    });
    closePublishModal();
    showToast(`Saved publish log for ${epId}`);
    await refreshNavBadges();
    await renderCurrentRoute();
  } catch (err) {
    showToast(err.message);
  }
}

async function deleteEpisodeById(epId) {
  const ep = state.episodes.find((x) => x.id === epId);
  const label = ep ? `${ep.id} (${ep.title})` : epId;
  if (!confirm(`Delete ${label} and all of its prompts & local media files? This cannot be undone.`)) {
    return;
  }
  try {
    await apiJson(`/api/episodes/${encodeURIComponent(epId)}`, { method: 'DELETE' });
    delete state.lastAssemblyResult[epId];
    showToast(`Deleted ${epId}`);
    await refreshNavBadges();
    await renderCurrentRoute();
  } catch (err) {
    showToast(err.message);
  }
}

async function openYoutubeUploadModal(epId) {
  let ep = (state.episodes || []).find((x) => x.id === epId);
  if (!ep) {
    try {
      const freshEps = await apiJson('/api/episodes?filter=all', { forceNetwork: true });
      if (Array.isArray(freshEps)) {
        state.episodes = freshEps;
        ep = freshEps.find((x) => x.id === epId);
      }
    } catch {}
  }
  if (!ep) {
    showToast(`Episode ${epId} not found yet.`, 'error');
    return;
  }
  document.getElementById('yt-up-ep-id').value = epId;
  document.getElementById('yt-upload-sub').textContent = `${ep.id} — ${ep.output_file || 'final_render.mp4'}`;
  document.getElementById('yt-up-title').value = ep.title || ep.id;
  const savedDesc = String(ep.description || '').trim();
  const descParts = [ep.topic || '', ep.angle || '', ep.audio_cue ? `Audio: ${ep.audio_cue}` : '', '#Shorts'].filter(Boolean);
  document.getElementById('yt-up-desc').value = savedDesc || descParts.join('\n\n');
  const epTags = Array.isArray(ep.tags) ? ep.tags.join(', ') : (typeof ep.tags === 'string' ? ep.tags : '');
  document.getElementById('yt-up-tags').value = epTags || 'Shorts, Viral, Trending, Storytelling';

  const pinWrap = document.getElementById('yt-up-pinned-wrap');
  const pinInp = document.getElementById('yt-up-pinned');
  const pinnedTxt = String(ep.pinned_comment || '').trim();
  if (pinWrap && pinInp) {
    pinInp.value = pinnedTxt;
    pinWrap.classList.toggle('hidden', !pinnedTxt);
  }

  const thumbWrap = document.getElementById('yt-up-thumb-wrap');
  const thumbImg = document.getElementById('yt-up-thumb-img');
  const thumbName = document.getElementById('yt-up-thumb-name');
  if (thumbWrap) thumbWrap.classList.add('hidden');
  apiJson(`/api/episodes/${encodeURIComponent(epId)}/thumbnail`, { silentLoader: true, forceNetwork: true })
    .then((tMeta) => {
      if (!thumbWrap || !thumbImg) return;
      if (tMeta?.has_thumbnail && tMeta.thumbnail_url) {
        thumbImg.src = `${resolveAssetUrl(tMeta.thumbnail_url)}?t=${Date.now()}`;
        if (thumbName) thumbName.textContent = `${tMeta.filename || 'thumbnail'} (${tMeta.size_kb || 0} KB)`;
        thumbWrap.classList.remove('hidden');
      } else {
        thumbWrap.classList.add('hidden');
      }
    })
    .catch(() => {});
  document.getElementById('yt-up-privacy').value = ep.scheduled_date && extractScheduleDateIso(ep.scheduled_date) >= getLocalTodayIso() ? 'scheduled' : 'public';

  const todayIso = getLocalTodayIso();
  const schedDate = extractScheduleDateIso(ep.scheduled_date);
  const initDate = schedDate && schedDate >= todayIso ? schedDate : todayIso;
  const initTime = getNextValidFutureTime(initDate, extractScheduleTimeHHMM(ep.scheduled_date) || '18:00') || '23:59';
  const dEl = document.getElementById('yt-up-date');
  const tEl = document.getElementById('yt-up-time');
  if (dEl) { dEl.min = todayIso; dEl.value = initDate; }
  if (tEl) { tEl.value = initTime; }
  onYtPrivacyChange();

  const warnEl = document.getElementById('yt-upload-auth-warn');
  const submitBtn = document.getElementById('btn-yt-upload-submit');
  try {
    const ytStatus = await apiJson('/api/youtube/status');
    const isConn = Boolean(ytStatus.connected);
    if (warnEl) warnEl.classList.toggle('hidden', isConn);
    if (submitBtn) submitBtn.disabled = !isConn;
    if (isConn && ytStatus.channel_title) {
      document.getElementById('yt-upload-sub').textContent = `${ep.id} -> ${ytStatus.channel_title}`;
    }
  } catch {
    if (warnEl) warnEl.classList.remove('hidden');
  }

  document.getElementById('youtube-upload-modal').classList.remove('hidden');
  state.activeModal = { type: 'youtube-upload', epId };
  saveUiState();
}

function closeYoutubeUploadModal() {
  document.getElementById('youtube-upload-modal').classList.add('hidden');
  state.activeModal = null;
  saveUiState();
}

function onYtPrivacyChange() {
  const priv = document.getElementById('yt-up-privacy')?.value;
  const row = document.getElementById('yt-up-schedule-row');
  if (row) row.classList.toggle('hidden', priv !== 'scheduled');
}

async function submitYoutubeUpload(e) {
  e.preventDefault();
  const epId = document.getElementById('yt-up-ep-id').value;
  const privacy = document.getElementById('yt-up-privacy').value;
  let publishAtUtc = null;
  if (privacy === 'scheduled') {
    const dVal = document.getElementById('yt-up-date').value;
    const tVal = document.getElementById('yt-up-time').value;
    if (!isScheduleSlotInFuture(dVal, tVal)) {
      showToast('Pick a future date & time for scheduled YouTube publishing.');
      return;
    }
    publishAtUtc = new Date(`${dVal}T${tVal}:00`).toISOString().replace(/\.\d{3}Z$/, 'Z');
  }

  const btn = document.getElementById('btn-yt-upload-submit');
  if (btn) { btn.disabled = true; btn.classList.add('is-loading'); btn.textContent = 'Uploading to YouTube...'; }
  try {
    const res = await apiJson(`/api/episodes/${encodeURIComponent(epId)}/youtube-upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: document.getElementById('yt-up-title').value.trim(),
        description: document.getElementById('yt-up-desc').value,
        tags: document.getElementById('yt-up-tags').value,
        privacy_status: privacy,
        publish_at_utc: publishAtUtc
      })
    });
    closeYoutubeUploadModal();
    showToast(res.message || `Uploaded ${epId} to YouTube!`);
    await refreshNavBadges();
    await renderCurrentRoute();
  } catch (err) {
    showToast(err.message);
  } finally {
    if (btn) { btn.disabled = false; btn.classList.remove('is-loading'); btn.textContent = 'Upload MP4 to YouTube'; }
  }
}

/* =========================================================
   MODAL ESCAPE / BACKDROP HELPERS & BOOT
   ========================================================= */

function closeTopOpenModal(forceAll = false) {
  const modalClosers = [
    ['youtube-upload-modal', closeYoutubeUploadModal],
    ['publish-episode-modal', closePublishModal],
    ['adapt-trend-modal', closeAdaptTrendModal],
    ['assign-date-modal', closeAssignDateModal],
    ['bulk-upload-modal', closeBulkUploadModal],
    ['create-episode-modal', closeCreateEpisodeModal],
    ['upload-modal', closeUploadModal],
    ['preview-modal', closePreviewModal],
    ['edit-episode-modal', closeEditEpisodeModal],
  ];
  for (const [id, closeFn] of modalClosers) {
    const el = document.getElementById(id);
    if (el && !el.classList.contains('hidden')) {
      if (!forceAll && id === 'edit-episode-modal') {
        const loader = document.getElementById('studio-video-loader');
        if (loader && !loader.classList.contains('hidden')) return;
      }
      closeFn();
      if (!forceAll) return;
    }
  }
}

window.addEventListener('DOMContentLoaded', () => {
  initWelcomeExperience();

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeTopOpenModal(false);
    }
  });

  document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) {
        closeTopOpenModal(false);
      }
    });
  });

  const hasResetToken = new URLSearchParams(window.location.search).has('reset_token');
  if (hasResetToken) {
    initAuthResetLinkCheck();
    return;
  }

  try {
    const saved = localStorage.getItem(SESSION_KEY);
    if (saved) {
      const user = JSON.parse(saved);
      state.currentUser = user;
      enterDashboard(user);
    }
  } catch {
    localStorage.removeItem(SESSION_KEY);
  }
});
