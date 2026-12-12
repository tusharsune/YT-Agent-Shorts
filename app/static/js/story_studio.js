/* Story Studio UI — Cartoon & Image-Sequence Series Builder (Pegboard Design System) */
const STORY_UI_STATE_KEY = 'shorts_studio_story_state_v1';

const _storyState = {
  seriesList: [],
  categories: ['Tech & Apps', 'Business & Money', 'AI & Coding', 'Science & Facts', 'History & Mystery', 'Motivation & Life', 'Other'],
  styles: [],
  activeSeriesId: null,
  activeEpId: null,
  activeCategory: 'all',
  search: '',
  plannerOpen: null,
  showSafeZone: false,
  showPlacement: true,
  uiLoaded: false,
  pollTimer: null,
  aiBusyByEp: {},
  aiRepliesByEp: {},
  aiDraftsByEp: {},
  aiScopeByEp: {},
  previewSourceByEp: {},
  assetVersions: {},
};

function _saveStoryUiState() {
  try {
    localStorage.setItem(STORY_UI_STATE_KEY, JSON.stringify({
      activeSeriesId: _storyState.activeSeriesId,
      activeEpId: _storyState.activeEpId,
      activeCategory: _storyState.activeCategory,
      search: _storyState.search,
      plannerOpen: _storyState.plannerOpen,
      showSafeZone: _storyState.showSafeZone,
      showPlacement: _storyState.showPlacement,
    }));
  } catch {}
}

function _loadStoryUiState() {
  if (_storyState.uiLoaded) return;
  _storyState.uiLoaded = true;
  try {
    const raw = localStorage.getItem(STORY_UI_STATE_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (!saved || typeof saved !== 'object') return;
    if (saved.activeSeriesId) _storyState.activeSeriesId = saved.activeSeriesId;
    if (saved.activeEpId) _storyState.activeEpId = saved.activeEpId;
    if (typeof saved.activeCategory === 'string') _storyState.activeCategory = saved.activeCategory;
    if (typeof saved.search === 'string') _storyState.search = saved.search;
    if (typeof saved.plannerOpen === 'boolean') _storyState.plannerOpen = saved.plannerOpen;
    if (typeof saved.showSafeZone === 'boolean') _storyState.showSafeZone = saved.showSafeZone;
    if (typeof saved.showPlacement === 'boolean') _storyState.showPlacement = saved.showPlacement;
  } catch {}
}

const STORY_CAPTION_Y_PRESETS = {
  top: 14,
  upper: 28,
  center: 48,
  safe: 60,
  lower: 69,
  bottom_safe: 74,
};

const STORY_LOGO_POS_XY = {
  'top-right': [88, 8],
  'top-left': [12, 8],
  'bottom-right': [88, 80],
  'bottom-left': [12, 80],
  center: [50, 50],
};

function _stopStoryBuildPoll() {
  if (_storyState.pollTimer) {
    clearTimeout(_storyState.pollTimer);
    _storyState.pollTimer = null;
  }
}

function _getFilteredStorySeries() {
  const cat = _storyState.activeCategory || 'all';
  const q = (_storyState.search || '').trim().toLowerCase();
  return _storyState.seriesList.filter((s) => {
    const sCat = s.category || 'Other';
    if (cat !== 'all' && sCat !== cat) return false;
    if (!q) return true;
    const partText = (s.parts || []).map((p) => `${p.episode_id} ${p.title || ''}`).join(' ');
    return `${s.topic || ''} ${s.smart_angle || ''} ${sCat} ${partText}`.toLowerCase().includes(q);
  });
}

function _getActiveSeriesAndPart() {
  if (!_storyState.seriesList.length) return { series: null, part: null };
  const filtered = _getFilteredStorySeries();
  const pool = filtered.length ? filtered : _storyState.seriesList;
  const series =
    pool.find((s) => s.id === _storyState.activeSeriesId) ||
    pool[0] ||
    _storyState.seriesList[0];
  _storyState.activeSeriesId = series.id;
  const parts = Array.isArray(series.parts) ? [...series.parts].sort((a, b) => Number(a.part_number || 1) - Number(b.part_number || 1)) : [];
  const part =
    parts.find((p) => p.episode_id === _storyState.activeEpId) ||
    parts[0] ||
    null;
  if (part) _storyState.activeEpId = part.episode_id;
  return { series, part };
}

function toggleStoryPlanner(openState = null) {
  const cur = _storyState.plannerOpen;
  _storyState.plannerOpen = openState === null ? !cur : Boolean(openState);
  _saveStoryUiState();
  const body = document.getElementById('story-planner-body');
  const btn = document.getElementById('btn-toggle-story-planner');
  if (body) body.classList.toggle('hidden', !_storyState.plannerOpen);
  if (btn) btn.textContent = _storyState.plannerOpen ? 'Hide Planner' : '+ Plan New Series';
}

function fillStoryTopicPreset(name) {
  const inp = document.getElementById('st-topic');
  if (!inp) return;
  inp.value = name;
  inp.focus();
}

function _stripMediaExt(name) {
  return String(name || '').replace(/\.(png|jpg|jpeg|webp|mp4|mov|webm|mkv|mp3|wav|m4a|aac|ogg)$/i, '');
}

function _copyIconBtn(copyVal, label) {
  return `
    <button type="button" class="story-copy-icon-btn" title="Copy ${escapeAttr(label)}" aria-label="Copy ${escapeAttr(label)}" data-copy="${escapeAttr(copyVal)}" onclick="event.stopPropagation(); copyText(this.dataset.copy || '', '${escapeAttr(label)}')">
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
        <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
      </svg>
    </button>
  `;
}

function copyStoryItem(epId, kind, idx = -1) {
  const series = _storyState.seriesList.find((s) => (s.parts || []).some((p) => p.episode_id === epId));
  const part = series?.parts?.find((p) => p.episode_id === epId);
  if (!part) {
    showToast('Could not locate item to copy', 'error');
    return;
  }
  const cfg = part.story_config || {};
  if (kind === 'title') {
    return copyText(part.title || part.episode?.title || '', 'Part Title');
  }
  if (kind === 'thumb_prompt') {
    return copyText(part.thumbnail_prompt || '', 'Thumbnail Prompt');
  }
  if (kind === 'thumb_name') {
    return copyText(_stripMediaExt(part.thumbnail_filename || `${epId}_thumb`), 'Thumbnail Name');
  }
  if (kind === 'script') {
    return copyText(part.narration_text || cfg.caption_script || '', 'Full Narration Script');
  }
  if (kind === 'beat_prompt') {
    const sc = (part.scenes || [])[idx];
    return copyText(sc?.image_prompt || '', `Beat ${sc?.scene_number || idx + 1} Prompt`);
  }
  if (kind === 'beat_name') {
    const sc = (part.scenes || [])[idx];
    const stem = _stripMediaExt(sc?.expected_filename || `${epId}_s${idx + 1}_img`);
    return copyText(stem, `Beat ${sc?.scene_number || idx + 1} Image Name`);
  }
}

function copyAllPartPrompts(epId) {
  const { part } = _getActiveSeriesAndPart();
  if (!part || part.episode_id !== epId) return;
  const thumbStem = _stripMediaExt(part.thumbnail_filename || `${epId}_thumb`);
  const lines = [
    `=== ${part.title || epId} ===`,
    '',
    `[THUMBNAIL PROMPT — Save as: ${thumbStem}]`,
    `Thumbnail Text: ${part.thumbnail_text || ''}`,
    part.thumbnail_prompt || '',
    '',
  ];
  for (const sc of part.scenes || []) {
    const beatStem = _stripMediaExt(sc.expected_filename || `${epId}_s${sc.scene_number}_img`);
    lines.push(`[BEAT ${sc.scene_number}: ${sc.title || ''} — Save as: ${beatStem}]`);
    lines.push(`Line: "${sc.voice_line || ''}"`);
    lines.push(`Prompt: ${sc.image_prompt || ''}`);
    lines.push('');
  }
  copyText(lines.join('\n').trim(), 'All Beat & Thumbnail Prompts');
}

async function renderStoryStudio(container) {
  _stopStoryBuildPoll();
  _loadStoryUiState();
  const data = await apiJson('/api/story-studio/series');
  _storyState.seriesList = Array.isArray(data?.items) ? data.items : [];
  if (Array.isArray(data?.categories) && data.categories.length) {
    _storyState.categories = data.categories;
  }
  _storyState.styles = Array.isArray(data?.styles) ? data.styles : [];

  if (_storyState.plannerOpen === null) {
    _storyState.plannerOpen = _storyState.seriesList.length === 0;
  }

  const { series, part } = _getActiveSeriesAndPart();
  _saveStoryUiState();
  const showPlanner = _storyState.plannerOpen || !series;

  const catOptionsHtml = _storyState.categories
    .map((c) => `<option value="${escapeAttr(c)}">${escapeHtml(c)}</option>`)
    .join('');

  container.innerHTML = `
    <div class="view-head">
      <div>
        <span class="eyebrow">Cartoon &amp; Image Storytelling</span>
        <h1>Story Studio</h1>
        <p class="view-sub">Pick an app or topic — Gemini plans the smartest hook, part count (1–3), cartoon beat prompts, and high-CTR thumbnail prompt. Scripts &amp; multi-part videos stay organized by Category.</p>
      </div>
      <div class="toolbar">
        ${series ? `<button type="button" id="btn-toggle-story-planner" class="btn btn-primary" onclick="toggleStoryPlanner()">${showPlanner ? 'Hide Planner' : '+ Plan New Series'}</button>` : ''}
      </div>
    </div>

    <div class="panel story-planner-panel">
      <div class="ov-card-head">
        <div>
          <span class="eyebrow">Step 1 · AI Series Blueprint</span>
          <h2>Plan New App / Story Series</h2>
        </div>
        <span class="fmt-pill">Gemini Smart Mode</span>
      </div>
      <div id="story-planner-body" class="story-panel-pad ${showPlanner ? '' : 'hidden'}">
        <div class="cal-preset-row" style="margin-bottom:12px;">
          <span style="font-size:0.78rem; color:var(--ink-muted); font-weight:600; align-self:center; margin-right:4px;">Quick topics:</span>
          ${['Instagram', 'WhatsApp', 'Zomato', 'UPI', 'YouTube', 'Netflix']
            .map((t) => `<button type="button" class="cal-preset-btn" onclick="fillStoryTopicPreset('${t}')">${t}</button>`)
            .join('')}
        </div>
        <form id="story-series-form" onsubmit="submitStorySeriesPlan(event)" class="story-form-grid">
          <div class="field" style="grid-column: span 2;">
            <label for="st-topic">App, Website, or Story Topic</label>
            <input type="text" id="st-topic" required placeholder="e.g. Instagram, WhatsApp, Zomato, Google Maps..." />
          </div>
          <div class="field">
            <label for="st-category">Category</label>
            <select id="st-category">
              <option value="auto" selected>Auto-Detect Category</option>
              ${catOptionsHtml}
            </select>
          </div>
          <div class="field">
            <label for="st-style">Cartoon / Visual Art Style</label>
            <select id="st-style">
              <option value="2d_cartoon" selected>2D Expressive Cartoon (Storytelling)</option>
              <option value="comic_pop">Graphic Comic Pop</option>
              <option value="minimal_vector">Minimal Vector Tech Icons</option>
              <option value="anime_drama">Anime Drama Story</option>
            </select>
          </div>
          <div class="field">
            <label for="st-duration">Length per Part</label>
            <select id="st-duration">
              <option value="35s">35s Tight Short</option>
              <option value="45s" selected>45s Story Short</option>
              <option value="60s">60s Deep Story</option>
            </select>
          </div>
          <div class="field">
            <label for="st-parts">Number of Parts</label>
            <select id="st-parts">
              <option value="0" selected>Auto by Gemini (Recommended)</option>
              <option value="1">1 Standalone Short</option>
              <option value="2">2-Part Cliffhanger Series</option>
              <option value="3">3-Part Binge Series</option>
            </select>
          </div>
          <div class="field" style="grid-column: span 2;">
            <label for="st-angle">Custom Shock Angle (Optional — leave blank for Gemini best hook)</label>
            <input type="text" id="st-angle" placeholder="Leave blank so Gemini automatically picks the strongest viral curiosity fact..." />
          </div>
          <div style="display:flex; align-items:flex-end;">
            <button type="submit" id="btn-plan-story-series" class="btn btn-primary" style="width:100%;">Plan Viral Series →</button>
          </div>
        </form>
      </div>
    </div>

    ${_renderStorySeriesWorkspace(series, part)}
  `;

  if (part && part.assemble_status?.status === 'running') {
    _startStoryBuildPoll(part.episode_id);
  }
}

function _renderStorySeriesWorkspace(series, part) {
  if (!series) {
    return `
      <div class="panel story-panel-pad" style="text-align:center; color:var(--ink-muted); margin-top:16px;">
        <strong style="color:var(--pine); display:block; margin-bottom:4px;">Ready to plan your first viral story</strong>
        <span>Tap a quick topic above (like <strong>Instagram</strong>) and click <strong>Plan Viral Series →</strong>.</span>
      </div>
    `;
  }

  const catCounts = {};
  for (const s of _storyState.seriesList) {
    const c = s.category || 'Other';
    catCounts[c] = (catCounts[c] || 0) + 1;
  }
  const activeCat = _storyState.activeCategory || 'all';
  const catFilterHtml = [
    `<button type="button" class="cal-preset-btn" aria-pressed="${activeCat === 'all' ? 'true' : 'false'}" onclick="setStoryCategoryFilter('all')">All (${_storyState.seriesList.length})</button>`,
    ...Object.keys(catCounts).sort().map((c) => `
      <button type="button" class="cal-preset-btn" aria-pressed="${activeCat === c ? 'true' : 'false'}" onclick="setStoryCategoryFilter('${escapeAttr(c)}')">${escapeHtml(c)} (${catCounts[c]})</button>
    `),
  ].join('');

  const filteredSeries = _getFilteredStorySeries();
  const groupedByCat = new Map();
  for (const s of filteredSeries) {
    const c = s.category || 'Other';
    if (!groupedByCat.has(c)) groupedByCat.set(c, []);
    groupedByCat.get(c).push(s);
  }

  const seriesTabs = filteredSeries.length
    ? Array.from(groupedByCat.entries()).map(([catName, catItems]) => {
        const pills = catItems.map((s) => {
          const active = s.id === series.id;
          const allPub = (s.parts || []).length > 0 && (s.parts || []).every((p) => p.episode?.status === 'published');
          return `
            <button type="button" class="cal-preset-btn story-series-pill" aria-pressed="${active ? 'true' : 'false'}" onclick="selectStorySeries('${escapeAttr(s.id)}')">
              <span>${escapeHtml(s.topic)}</span>
              <span class="fmt-pill">${s.part_count}P</span>
              ${allPub ? '<span class="fmt-pill is-pub">Published</span>' : ''}
            </button>
          `;
        }).join('');
        return activeCat === 'all'
          ? `<div class="story-cat-group"><span class="story-cat-label">${escapeHtml(catName)}</span><div class="story-cat-pills">${pills}</div></div>`
          : pills;
      }).join('')
    : '<span style="font-size:0.82rem; color:var(--ink-muted);">No series match this filter.</span>';

  const parts = Array.isArray(series.parts)
    ? [...series.parts].sort((a, b) => Number(a.part_number || 1) - Number(b.part_number || 1))
    : [];
  const partPills = parts
    .map((p) => {
      const active = part && p.episode_id === part.episode_id;
      const doneReady = Boolean(p.episode?.output_file);
      const isPub = p.episode?.status === 'published';
      return `
        <button type="button" aria-pressed="${active ? 'true' : 'false'}" onclick="selectStoryPart('${escapeAttr(series.id)}', '${escapeAttr(p.episode_id)}')">
          Part ${p.part_number} · ${escapeHtml(p.episode_id)} ${isPub ? (doneReady ? '✓ Live' : '✓ Pub') : (doneReady ? '✓' : '')}
        </button>
      `;
    })
    .join('');

  const isMultiPart = parts.length > 1 || Number(series.part_count || 1) > 1;
  const seriesCat = series.category || 'Other';
  const catSelectOpts = _storyState.categories
    .map((c) => `<option value="${escapeAttr(c)}" ${c === seriesCat ? 'selected' : ''}>${escapeHtml(c)}</option>`)
    .join('');

  return `
    <div class="story-library-bar">
      <div class="story-cat-filter-row" role="group" aria-label="Filter Story Studio by category">${catFilterHtml}</div>
      <input type="search" id="story-series-search" placeholder="Search series or part..." value="${escapeAttr(_storyState.search)}" oninput="debouncedStorySearch(this.value)" style="max-width:240px; min-width:150px;" />
    </div>

    <div class="story-series-strip">${seriesTabs}</div>

    <div class="panel story-workspace-panel">
      <div class="ov-card-head" style="flex-wrap:wrap; gap:10px;">
        <div>
          <div style="display:flex; gap:6px; align-items:center; flex-wrap:wrap;">
            <span class="eyebrow">${escapeHtml(series.topic)} · ${parts.length} Part${parts.length > 1 ? 's' : ''} · ${escapeHtml(series.art_style)}</span>
            <span class="spec-chip">${isMultiPart ? 'Series Videos & Scripts Kept Until Deleted' : '1-Part: Script Kept · Video Cleans on Publish'}</span>
          </div>
          <h2>${escapeHtml(series.smart_angle || series.topic)}</h2>
          <p style="font-size:0.8rem; color:var(--ink-muted); margin-top:3px;">${escapeHtml(series.part_reason || '')}</p>
          ${series.character_sheet ? `<div class="story-char-chip"><strong>Locked Character:</strong> ${escapeHtml(series.character_sheet)}</div>` : ''}
        </div>
        <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
          <select aria-label="Series Category" onchange="updateStorySeriesCategory('${escapeAttr(series.id)}', this.value)" style="font-size:0.78rem; padding:5px 8px;">${catSelectOpts}</select>
          <button type="button" class="btn btn-small" onclick="removeStorySeries('${escapeAttr(series.id)}')">Remove Series</button>
        </div>
      </div>

      <div class="story-panel-pad">
        <div class="story-tabs-bar">
          <div class="seg" role="tablist" aria-label="Series Parts">${partPills}</div>
          ${part ? `<button type="button" class="btn btn-small" onclick="openScriptByEpisode('${escapeAttr(part.episode_id)}')">Open in Scripts &amp; AI →</button>` : ''}
        </div>
        ${part ? _renderStoryPartWorkspace(part, isMultiPart) : '<p>Select a Part above.</p>'}
      </div>
    </div>
  `;
}

function _renderStoryPartWorkspace(part, isMultiPart = false) {
  const epId = part.episode_id;
  const ep = part.episode || {};
  const cfg = part.story_config || {};
  const orderedImages = Array.isArray(cfg.ordered_images) ? cfg.ordered_images : [];
  const imageUrls = part.image_urls || {};
  const outRel = ep.output_file || null;
  const outVer = state.renderVersions?.[epId] || ep.output_version || Date.now();
  const buildState = part.assemble_status || { status: 'idle', pct: 0 };
  const isRunning = buildState.status === 'running';
  const plannedCount = (part.scenes || []).length;

  const hasImages = orderedImages.length > 0;
  const hasVoice = Boolean(cfg.full_voice_file);
  const hasThumb = Boolean(part.thumbnail_url);
  const hasVideo = Boolean(outRel);

  const thumbStem = _stripMediaExt(part.thumbnail_filename || `${epId}_thumb`);

  const scenesHtml = (part.scenes || [])
    .map((sc, idx) => {
      const uploadedName = orderedImages[idx] || null;
      const beatStem = _stripMediaExt(sc.expected_filename || `${epId}_s${sc.scene_number}_img`);
      return `
        <div class="story-beat-row">
          <div class="story-beat-head">
            <span class="step-pill">Beat ${sc.scene_number}</span>
            <strong style="font-size:0.84rem;">${escapeHtml(sc.title || '')}</strong>
            <span class="story-name-copy-wrap">
              <code class="story-file-tag">${escapeHtml(beatStem)}</code>
              ${_copyIconBtn(beatStem, `Beat ${sc.scene_number} Image Name`)}
            </span>
            <span class="qstatus-pill ${uploadedName ? 'is-ok' : ''}">${uploadedName ? 'Uploaded' : 'Pending Image'}</span>
          </div>
          <p class="story-beat-voice">"${escapeHtml(sc.voice_line || '')}"</p>
          <div class="story-beat-prompt-row">
            <div class="qprompt-box" style="flex:1; padding:8px 10px; font-size:0.76rem;">${escapeHtml(sc.image_prompt || '')}</div>
            <button type="button" class="btn btn-small" onclick="copyStoryItem('${escapeAttr(epId)}', 'beat_prompt', ${idx})">Copy</button>
          </div>
        </div>
      `;
    })
    .join('');

  const galleryHtml = orderedImages.length
    ? orderedImages
        .map((fn, idx) => {
          const url = resolveAssetUrl(imageUrls[fn] || '');
          const cleanTileStem = _stripMediaExt(fn);
          return `
            <div class="story-thumb-tile">
              <div class="story-thumb-num">#${idx + 1}</div>
              <img src="${escapeAttr(url)}" alt="${escapeAttr(cleanTileStem)}" loading="lazy" />
              <div class="story-thumb-name-row">
                <span class="story-thumb-name" title="${escapeAttr(cleanTileStem)}">${escapeHtml(cleanTileStem)}</span>
                ${_copyIconBtn(cleanTileStem, 'Image Name')}
              </div>
              <div class="story-thumb-acts">
                <button type="button" class="btn btn-small" title="Move Left" ${idx === 0 ? 'disabled' : ''} onclick="moveStoryImage('${escapeAttr(epId)}', ${idx}, -1)">←</button>
                <button type="button" class="btn btn-small" title="Move Right" ${idx === orderedImages.length - 1 ? 'disabled' : ''} onclick="moveStoryImage('${escapeAttr(epId)}', ${idx}, 1)">→</button>
                <button type="button" class="btn btn-small" title="Delete Image" onclick="removeStoryImage('${escapeAttr(epId)}', '${escapeAttr(fn)}')">×</button>
              </div>
            </div>
          `;
        })
        .join('')
    : '<div class="story-empty-gallery">No cartoon images uploaded yet. Tap <strong>Upload Ordered Images</strong> above to drop ordered image files in sequence.</div>';

  const activeTitle = part.title || ep.title || '';
  const variants = Array.isArray(part.title_variants) ? part.title_variants : [];
  const tagsList = Array.isArray(part.tags) ? part.tags : (Array.isArray(ep.tags) ? ep.tags : []);
  const tagsStr = tagsList.join(', ');
  const descStr = part.description ?? ep.description ?? '';
  const pinnedStr = part.pinned_comment ?? ep.pinned_comment ?? '';

  const capX = Number(cfg.caption_x_pct ?? 50);
  const capY = Number(cfg.caption_y_pct ?? (STORY_CAPTION_Y_PRESETS[cfg.caption_position] ?? 60));
  const capSize = Number(cfg.caption_size_pct ?? 100);
  const capBoxOp = Number(cfg.caption_box_opacity ?? (cfg.caption_style === 'classic' ? 0 : 0.48));
  const capStyle = cfg.caption_style || 'pop';
  const capPos = cfg.caption_position || 'safe';

  const logoInfo = part.channel_logo || state.channelLogo || { has_logo: false };
  const logoEnabled = cfg.logo_enabled !== false;
  const logoPos = cfg.logo_pos || 'top-right';
  const logoXY = STORY_LOGO_POS_XY[logoPos] || [88, 8];
  const logoX = Number(cfg.logo_x_pct ?? logoXY[0]);
  const logoY = Number(cfg.logo_y_pct ?? logoXY[1]);
  const logoSize = Number(cfg.logo_size_pct ?? 14);
  const logoOp = Number(cfg.logo_opacity ?? 0.88);

  const assetVer = _storyState.assetVersions[epId] || outVer;
  const thumbUrl = part.thumbnail_url
    ? `${resolveAssetUrl(part.thumbnail_url)}?t=${encodeURIComponent(assetVer)}`
    : '';
  const beatUrl = orderedImages.length
    ? `${resolveAssetUrl(imageUrls[orderedImages[0]] || '')}?t=${encodeURIComponent(assetVer)}`
    : '';
  let previewMode = _storyState.previewSourceByEp[epId] || '';
  if (previewMode === 'video' && !outRel) previewMode = '';
  if (previewMode === 'cover' && !thumbUrl) previewMode = '';
  if (previewMode === 'beat' && !beatUrl) previewMode = '';
  if (!previewMode) {
    if (outRel) previewMode = 'video';
    else if (thumbUrl && (cfg.use_cover_frame !== false || !beatUrl)) previewMode = 'cover';
    else if (beatUrl) previewMode = 'beat';
    else previewMode = 'none';
  }
  const stageSwitchHtml = (thumbUrl || beatUrl || outRel)
    ? `
      <div class="story-stage-switcher" role="group" aria-label="Preview Source">
        ${thumbUrl ? `<button type="button" class="cal-preset-btn" aria-pressed="${previewMode === 'cover' ? 'true' : 'false'}" onclick="setStoryPreviewSource('${escapeAttr(epId)}', 'cover')">Cover Thumb</button>` : ''}
        ${beatUrl ? `<button type="button" class="cal-preset-btn" aria-pressed="${previewMode === 'beat' ? 'true' : 'false'}" onclick="setStoryPreviewSource('${escapeAttr(epId)}', 'beat')">Beat 1</button>` : ''}
        ${outRel ? `<button type="button" class="cal-preset-btn" aria-pressed="${previewMode === 'video' ? 'true' : 'false'}" onclick="setStoryPreviewSource('${escapeAttr(epId)}', 'video')">Built Video</button>` : ''}
      </div>
    `
    : '';
  const sampleCapWords = String(cfg.caption_script || part.narration_text || 'Tap & drag caption')
    .replace(/\[[^\]]+\]/g, ' ')
    .trim()
    .split(/\s+/)
    .slice(0, 3)
    .join(' ') || 'Drag Caption';
  const capBgStyle = capStyle === 'coral'
    ? `background:rgba(255,93,59,${Math.max(0.25, capBoxOp || 0.9).toFixed(2)});`
    : (capBoxOp > 0.02 ? `background:rgba(0,0,0,${capBoxOp.toFixed(2)});` : 'background:transparent;');
  const capFontPx = Math.max(11, Math.round(17 * (capSize / 100)));

  const variantsHtml = variants.length
    ? `
      <div class="story-variants-list" aria-label="A/B Scored Title Options">
        ${variants.map((v) => {
          const vt = typeof v === 'string' ? v : (v.title || '');
          const vs = typeof v === 'object' && v.score != null ? v.score : '--';
          const isCur = vt.trim() === activeTitle.trim();
          return `
            <button type="button" class="story-variant-btn ${isCur ? 'is-active' : ''}" data-eid="${escapeAttr(epId)}" data-title="${escapeAttr(vt)}" onclick="selectStoryTitleVariant(this.dataset.eid, this.dataset.title)">
              <span class="story-var-score">${escapeHtml(vs)}</span>
              <span class="story-var-text">${escapeHtml(vt)}</span>
              ${isCur ? '<span class="story-var-check">✓ Active</span>' : ''}
            </button>
          `;
        }).join('')}
      </div>
    `
    : `<div style="font-weight:700; font-size:0.95rem; color:var(--pine);">${escapeHtml(activeTitle)}</div>`;

  const aiScope = _storyState.aiScopeByEp[epId] || 'auto';
  const aiDraft = _storyState.aiDraftsByEp[epId] || '';
  const aiBusy = Boolean(_storyState.aiBusyByEp[epId]);
  const aiReply = _storyState.aiRepliesByEp[epId] || null;
  const aiBeatOptions = (part.scenes || [])
    .map((sc) => {
      const val = `beat:${sc.scene_number}`;
      const label = `Beat ${sc.scene_number}: ${String(sc.title || 'Scene').slice(0, 26)}`;
      return `<option value="${escapeAttr(val)}" ${aiScope === val ? 'selected' : ''}>${escapeHtml(label)}</option>`;
    })
    .join('');
  const aiReplyFields = Array.isArray(aiReply?.updated_fields)
    ? aiReply.updated_fields.map((f) => `<span class="spec-chip">${escapeHtml(String(f).replace(/_/g, ' '))}</span>`).join('')
    : '';

  return `
    <!-- Quick Progress Strip -->
    <div class="story-checklist">
      <span class="story-check-chip is-ok">1. Script Ready</span>
      <span class="story-check-chip ${hasImages ? 'is-ok' : ''}">2. Images (${orderedImages.length}/${plannedCount})</span>
      <span class="story-check-chip ${hasVoice ? 'is-ok' : ''}">3. Voiceover ${hasVoice ? '✓' : 'Optional'}</span>
      <span class="story-check-chip ${hasThumb ? 'is-ok' : ''}">4. Thumbnail ${hasThumb ? '✓' : 'Optional'}</span>
      <span class="story-check-chip ${hasVideo ? 'is-ok' : ''}">5. ${hasVideo ? 'Video Ready ✓' : 'Not Built'}</span>
    </div>

    <div class="story-part-grid">
      <div class="story-col-main">
        <!-- Gemini AI Refiner for this Part -->
        <div id="st-ai-box-${escapeAttr(epId)}" class="story-subcard ai-refiner-box story-ai-refiner">
          <div class="ai-refiner-head">
            <div>
              <strong>Gemini AI Refiner · Direct Part Editor</strong>
              <div class="story-ai-sub">Tell Gemini what feels off — only the requested part updates and refreshes live here.</div>
            </div>
            <select id="st-ai-scope-${escapeAttr(epId)}" class="story-ai-scope-select" aria-label="Target section for Gemini update" onchange="onStoryAiScopeChange('${escapeAttr(epId)}', this.value)" ${aiBusy ? 'disabled' : ''}>
              <option value="auto" ${aiScope === 'auto' ? 'selected' : ''}>Auto-Detect Section</option>
              <option value="hook" ${aiScope === 'hook' ? 'selected' : ''}>Hook &amp; Beat 1 Only</option>
              <option value="narration" ${aiScope === 'narration' ? 'selected' : ''}>Narration &amp; Captions Only</option>
              <option value="prompts" ${aiScope === 'prompts' ? 'selected' : ''}>All Image Prompts Only</option>
              <option value="titles_thumb" ${aiScope === 'titles_thumb' ? 'selected' : ''}>Titles &amp; Thumbnail Prompt</option>
              <option value="seo" ${aiScope === 'seo' ? 'selected' : ''}>Description, Tags &amp; Comment</option>
              <option value="all" ${aiScope === 'all' ? 'selected' : ''}>Rewrite Whole Part</option>
              ${aiBeatOptions}
            </select>
          </div>

          <div class="story-ai-chips" role="group" aria-label="Quick Gemini presets">
            <button type="button" class="cal-preset-btn" onclick="applyStoryQuickAiPreset('${escapeAttr(epId)}', 'hook', 'Make Beat 1 opening hook much stronger and Beat 1 image a 16mm fisheye Dutch-tilt scroll-stopper with surreal visual stakes so Hook Score hits 75+.')" ${aiBusy ? 'disabled' : ''}>Boost Hook</button>
            <button type="button" class="cal-preset-btn" onclick="applyStoryQuickAiPreset('${escapeAttr(epId)}', 'narration', 'Make the narration tighter, conversational, and high-retention with zero filler words (around 35-45s spoken pace).')" ${aiBusy ? 'disabled' : ''}>Punchier Script</button>
            <button type="button" class="cal-preset-btn" onclick="applyStoryQuickAiPreset('${escapeAttr(epId)}', 'prompts', 'Replace every plain or repetitive camera angle with bold rotating perspectives (16mm fisheye POV, 90-deg overhead bird-eye, worm-eye low angle, over-shoulder shadow, macro cutaway, 50/50 split) and surreal physical visual metaphors with dramatic dual-tone lighting while keeping the locked character sheet.')" ${aiBusy ? 'disabled' : ''}>Wild Image Angles</button>
            <button type="button" class="cal-preset-btn" onclick="applyStoryQuickAiPreset('${escapeAttr(epId)}', 'titles_thumb', 'Reinvent thumbnail_prompt with a wildly creative scroll-stopping YouTube concept (impossible scale, 50/50 torn contrast, 16mm shatter POV, or X-ray cutaway with clean negative space for bold 2-3 word text) plus 3 sharper curiosity titles under 55 chars.')" ${aiBusy ? 'disabled' : ''}>New Titles &amp; Thumb</button>
            <button type="button" class="cal-preset-btn" onclick="applyStoryQuickAiPreset('${escapeAttr(epId)}', 'titles_thumb', 'Keep titles unchanged if good, and pitch an unexpected, thumb-stopping visual concept for thumbnail_prompt using bold surreal metaphor, extreme foreshortening or split-screen tension, glowing dual-tone rim light, and clean dark negative space for text — zero generic desk/screen poses.')" ${aiBusy ? 'disabled' : ''}>Wild Thumb Idea</button>
            <button type="button" class="cal-preset-btn" onclick="applyStoryQuickAiPreset('${escapeAttr(epId)}', 'seo', 'Improve the YouTube description, 15-20 search tags, and pinned comment hook to boost Shorts discovery and engagement.')" ${aiBusy ? 'disabled' : ''}>Upgrade SEO &amp; Tags</button>
          </div>

          <div class="ai-refiner-bar">
            <textarea id="st-ai-input-${escapeAttr(epId)}" rows="2" placeholder="Ask Gemini to fix a beat prompt, sharpen the hook, change tone, rewrite titles, or tweak narration..." oninput="onStoryAiInputDraft('${escapeAttr(epId)}', this.value)" onkeydown="if((event.ctrlKey||event.metaKey)&&event.key==='Enter'){event.preventDefault();askGeminiRefineStoryPart('${escapeAttr(epId)}');}" ${aiBusy ? 'disabled' : ''}>${escapeHtml(aiDraft)}</textarea>
            <button type="button" id="btn-story-ai-refine-${escapeAttr(epId)}" class="btn btn-primary story-ai-send-btn" onclick="askGeminiRefineStoryPart('${escapeAttr(epId)}')" ${aiBusy ? 'disabled' : ''}>${aiBusy ? 'Gemini Updating...' : 'Ask Gemini &amp; Update →'}</button>
          </div>

          <div id="st-ai-status-${escapeAttr(epId)}">${aiBusy ? `
            <div class="ai-apply-bar">
              <span><strong>Gemini is updating this part...</strong> Keeping your locked character &amp; uploaded media safe.</span>
            </div>
          ` : (aiReply ? `
            <div class="ai-apply-bar story-ai-reply-bar">
              <div class="story-ai-reply-top">
                <div style="display:flex; gap:6px; align-items:center; flex-wrap:wrap;">
                  <strong>Updated via ${escapeHtml(aiReply.model_used || 'Gemini')}</strong>
                  ${aiReplyFields}
                </div>
                <button type="button" class="btn btn-small" onclick="dismissStoryAiReply('${escapeAttr(epId)}')">Dismiss</button>
              </div>
              ${aiReply.reply ? `<div class="story-ai-reply-text">${escapeHtml(aiReply.reply)}</div>` : ''}
            </div>
          ` : '')}</div>
        </div>

        <!-- Packaging, A/B Titles & Thumbnail Prompt -->
        <div class="story-subcard">
          <div class="story-subcard-head">
            <div>
              <strong>A/B Titles, Hook Score &amp; Thumbnail Prompt</strong>
              <div class="chips-row" style="margin-top:4px;">
                <span class="spec-chip">Title: ${part.title_score ?? '--'}/100</span>
                <span class="spec-chip">Hook: ${part.hook_score ?? '--'}/100${part.hook_band ? ` (${escapeHtml(part.hook_band)})` : ''}</span>
                <span class="spec-chip">Text: ${escapeHtml(part.thumbnail_text || '')}</span>
              </div>
              ${part.hook_weakest_tip ? `<div style="font-size:0.76rem; color:var(--coral); margin-top:4px; font-weight:600;">Hook tip: ${escapeHtml(part.hook_weakest_tip)}</div>` : ''}
            </div>
            <button type="button" class="btn btn-small" onclick="copyStoryItem('${escapeAttr(epId)}', 'title')">Copy Title</button>
          </div>
          ${variantsHtml}
          <div class="qprompt-box" style="font-size:0.78rem; padding:10px;">
            <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:6px; font-family:var(--font-body);">
              <span class="story-name-copy-wrap" style="font-size:0.76rem; font-weight:700; color:var(--coral);">
                <span>Thumbnail Prompt · Save as:</span>
                <code>${escapeHtml(thumbStem)}</code>
                ${_copyIconBtn(thumbStem, 'Thumbnail Name')}
              </span>
              <button type="button" class="btn btn-small" onclick="copyStoryItem('${escapeAttr(epId)}', 'thumb_prompt')">Copy Prompt</button>
            </div>
            ${escapeHtml(part.thumbnail_prompt || '')}
          </div>
          <div class="story-thumb-upload-row">
            <div class="story-thumb-preview-mini">
              ${part.thumbnail_url ? `<img src="${escapeAttr(resolveAssetUrl(part.thumbnail_url))}?t=${Date.now()}" alt="Thumbnail" />` : '<span>No Thumb</span>'}
            </div>
            <div style="flex:1; display:flex; flex-direction:column; gap:6px; min-width:0;">
              <div style="display:flex; gap:8px; flex-wrap:wrap; align-items:center;">
                <label class="btn btn-small" style="cursor:pointer;">
                  ${part.thumbnail_url ? 'Replace Thumbnail' : 'Upload Thumbnail Image'}
                  <input type="file" accept="image/*" class="hidden" onchange="if(this.files[0]) uploadStoryThumbnailFile('${escapeAttr(epId)}', this.files[0]); this.value='';" />
                </label>
                <label style="display:inline-flex; align-items:center; gap:6px; font-size:0.8rem; font-weight:600; cursor:pointer;">
                  <input type="checkbox" ${cfg.use_cover_frame !== false ? 'checked' : ''} onchange="saveStoryField('${escapeAttr(epId)}', { use_cover_frame: this.checked })" />
                  Flash as 0.25s opening cover frame
                </label>
              </div>
              <span class="hint">Also works in Smart Auto-Upload using <code>${escapeHtml(thumbStem)}</code>.</span>
            </div>
          </div>
        </div>

        <!-- YouTube Packaging Bundle (Description, SEO Tags & Pinned Comment) -->
        <div class="story-subcard">
          <div class="story-subcard-head">
            <div>
              <strong>YouTube SEO Bundle (Auto-Fills Upload)</strong>
              <div style="font-size:0.76rem; color:var(--ink-muted);">Pre-fills Title, Description &amp; ${tagsList.length || 15}+ SEO Tags when publishing to YouTube.</div>
            </div>
          </div>
          <div class="field">
            <div style="display:flex; justify-content:space-between; align-items:center;">
              <label for="st-pkg-desc-${escapeAttr(epId)}">YouTube Description &amp; Hashtags</label>
              <button type="button" class="link-btn" style="font-size:0.76rem;" onclick="copyText(document.getElementById('st-pkg-desc-${escapeAttr(epId)}')?.value || '', 'Description')">Copy</button>
            </div>
            <textarea id="st-pkg-desc-${escapeAttr(epId)}" rows="3" onchange="saveStoryPackaging('${escapeAttr(epId)}', { description: this.value })">${escapeHtml(descStr)}</textarea>
          </div>
          <div class="field">
            <div style="display:flex; justify-content:space-between; align-items:center;">
              <label for="st-pkg-tags-${escapeAttr(epId)}">SEO Tags (${tagsList.length})</label>
              <button type="button" class="link-btn" style="font-size:0.76rem;" onclick="copyText(document.getElementById('st-pkg-tags-${escapeAttr(epId)}')?.value || '', 'SEO Tags')">Copy</button>
            </div>
            <input type="text" id="st-pkg-tags-${escapeAttr(epId)}" value="${escapeAttr(tagsStr)}" onchange="saveStoryPackaging('${escapeAttr(epId)}', { tags: this.value })" />
          </div>
          <div class="field">
            <div style="display:flex; justify-content:space-between; align-items:center;">
              <label for="st-pkg-pin-${escapeAttr(epId)}">Pinned Comment CTA</label>
              <button type="button" class="link-btn" style="font-size:0.76rem;" onclick="copyText(document.getElementById('st-pkg-pin-${escapeAttr(epId)}')?.value || '', 'Pinned Comment')">Copy</button>
            </div>
            <input type="text" id="st-pkg-pin-${escapeAttr(epId)}" value="${escapeAttr(pinnedStr)}" onchange="saveStoryPackaging('${escapeAttr(epId)}', { pinned_comment: this.value })" />
          </div>
        </div>

        <!-- Narration Voiceover + BGM -->
        <div class="story-subcard">
          <div class="story-subcard-head">
            <div>
              <strong>Narration Script, Voiceover &amp; BGM</strong>
              <div style="font-size:0.78rem; color:var(--ink-muted);">Record 1 full voice file reading the script below — FFmpeg syncs your images to pauses automatically.</div>
            </div>
            <button type="button" class="btn btn-small" onclick="copyStoryItem('${escapeAttr(epId)}', 'script')">Copy Script</button>
          </div>
          <div class="story-narration-preview">${escapeHtml(part.narration_text || cfg.caption_script || '')}</div>
          <div class="story-audio-controls">
            <label class="btn btn-primary btn-small" style="cursor:pointer;">
              ${cfg.full_voice_file ? `Replace Voiceover (${escapeHtml(cfg.full_voice_file)})` : 'Upload Full Voiceover (MP3/WAV)'}
              <input type="file" accept="audio/*,.mp3,.wav,.m4a,.aac,.ogg" class="hidden" onchange="if(this.files[0]) uploadStoryVoiceFile('${escapeAttr(epId)}', this.files[0]); this.value='';" />
            </label>
            <label class="btn btn-small" style="cursor:pointer;">
              ${part.music_name ? `BGM: ${escapeHtml(part.music_name)}` : '+ Attach BGM Track'}
              <input type="file" accept="audio/*,.mp3,.wav,.m4a,.aac,.ogg" class="hidden" onchange="if(this.files[0]) uploadStoryMusicFile('${escapeAttr(epId)}', this.files[0]); this.value='';" />
            </label>
          </div>
          ${part.full_voice_url ? `<audio controls src="${escapeAttr(resolveAssetUrl(part.full_voice_url))}?t=${Date.now()}" style="width:100%; height:34px; margin-top:2px;"></audio>` : ''}
        </div>

        <!-- Ordered Cartoon Images & All Prompts -->
        <div class="story-subcard">
          <div class="story-subcard-head">
            <div>
              <strong>Ordered Cartoon Images (${orderedImages.length} / ${plannedCount} beats)</strong>
              <div style="font-size:0.78rem; color:var(--ink-muted);">Use Copy All Prompts to generate images fast, then drop them here in order.</div>
            </div>
            <div style="display:flex; gap:6px; flex-wrap:wrap;">
              <button type="button" class="btn btn-small" onclick="copyAllPartPrompts('${escapeAttr(epId)}')">Copy All Prompts</button>
              <label class="btn btn-primary btn-small" style="cursor:pointer;">
                Upload Ordered Images
                <input type="file" multiple accept="image/*" class="hidden" onchange="if(this.files.length) uploadStoryImageBatch('${escapeAttr(epId)}', this.files, false); this.value='';" />
              </label>
              ${orderedImages.length ? `
                <label class="btn btn-small" style="cursor:pointer;">
                  Replace All
                  <input type="file" multiple accept="image/*" class="hidden" onchange="if(this.files.length) uploadStoryImageBatch('${escapeAttr(epId)}', this.files, true); this.value='';" />
                </label>
              ` : ''}
            </div>
          </div>
          <div class="story-thumb-gallery">${galleryHtml}</div>
          <details style="margin-top:4px;">
            <summary style="cursor:pointer; font-size:0.84rem; font-weight:700; color:var(--pine);">View / Copy Individual Beat Prompts (${plannedCount})</summary>
            <div class="story-beats-list">${scenesHtml}</div>
          </details>
        </div>
      </div>

      <!-- Right Column: Style, Captions & Render -->
      <div class="story-col-side">
        <div class="story-subcard">
          <strong>Transitions, Motion &amp; Captions</strong>

          <div class="field">
            <label for="st-cfg-trans-${escapeAttr(epId)}">Image Transition Style</label>
            <select id="st-cfg-trans-${escapeAttr(epId)}" onchange="saveStoryField('${escapeAttr(epId)}', { transition_style: this.value })">
              <option value="dynamic" ${cfg.transition_style === 'dynamic' ? 'selected' : ''}>Dynamic Mix (Slide + Zoom + Wipe + Flash)</option>
              <option value="slide" ${cfg.transition_style === 'slide' ? 'selected' : ''}>Smooth Whip Slide</option>
              <option value="zoom" ${cfg.transition_style === 'zoom' ? 'selected' : ''}>Zoom Punch + Fade</option>
              <option value="wipe" ${cfg.transition_style === 'wipe' ? 'selected' : ''}>Directional Wipe</option>
              <option value="flash" ${cfg.transition_style === 'flash' ? 'selected' : ''}>Flash Cut Reveal</option>
              <option value="fade" ${cfg.transition_style === 'fade' ? 'selected' : ''}>Clean Dissolve</option>
            </select>
          </div>

          <div class="field">
            <label for="st-cfg-motion-${escapeAttr(epId)}">Camera Motion Style</label>
            <select id="st-cfg-motion-${escapeAttr(epId)}" onchange="saveStoryField('${escapeAttr(epId)}', { motion_mode: this.value })">
              <option value="auto_mix" ${cfg.motion_mode === 'auto_mix' ? 'selected' : ''}>Auto Mix (Zoom In/Out + Pan L/R)</option>
              <option value="zoom_in" ${cfg.motion_mode === 'zoom_in' ? 'selected' : ''}>Zoom Push-In Only</option>
              <option value="pan_mix" ${cfg.motion_mode === 'pan_mix' ? 'selected' : ''}>Pan Left / Right Showcase</option>
            </select>
          </div>

          <div class="mob-stack-grid" style="display:grid; grid-template-columns:1.25fr 0.75fr; gap:8px;">
            <div class="field">
              <label for="st-cfg-timing-${escapeAttr(epId)}">Slide Timing</label>
              <select id="st-cfg-timing-${escapeAttr(epId)}" onchange="saveStoryField('${escapeAttr(epId)}', { timing_mode: this.value })">
                <option value="auto_voice" ${cfg.timing_mode === 'auto_voice' ? 'selected' : ''}>Auto-Sync to Voice</option>
                <option value="equal" ${cfg.timing_mode === 'equal' ? 'selected' : ''}>Equal Split</option>
              </select>
            </div>
            <div class="field">
              <label for="st-cfg-sec-${escapeAttr(epId)}">Sec / Slide</label>
              <input type="number" step="0.2" min="1.4" max="8" id="st-cfg-sec-${escapeAttr(epId)}" value="${escapeAttr(cfg.slide_seconds ?? 2.6)}" onchange="saveStoryField('${escapeAttr(epId)}', { slide_seconds: Number(this.value || 2.6) })" />
            </div>
          </div>

          <div class="mob-stack-grid" style="display:grid; grid-template-columns:1fr 1fr; gap:8px;">
            <div class="field">
              <label for="st-cfg-capstyle-${escapeAttr(epId)}">Caption Look</label>
              <select id="st-cfg-capstyle-${escapeAttr(epId)}" onchange="onStoryCaptionStyleChange('${escapeAttr(epId)}', this.value)">
                <option value="pop" ${capStyle === 'pop' ? 'selected' : ''}>Keyword-Pop Yellow + Box</option>
                <option value="classic" ${capStyle === 'classic' ? 'selected' : ''}>Classic Crisp White</option>
                <option value="coral" ${capStyle === 'coral' ? 'selected' : ''}>Coral Highlight Box</option>
              </select>
            </div>
            <div class="field">
              <label for="st-cfg-cappos-${escapeAttr(epId)}">Caption Position</label>
              <select id="st-cfg-cappos-${escapeAttr(epId)}" onchange="onStoryCaptionPresetChange('${escapeAttr(epId)}', this.value)">
                <option value="top" ${capPos === 'top' ? 'selected' : ''}>Top (14%)</option>
                <option value="upper" ${capPos === 'upper' ? 'selected' : ''}>Upper Third (28%)</option>
                <option value="center" ${capPos === 'center' ? 'selected' : ''}>Mid Center (48%)</option>
                <option value="safe" ${capPos === 'safe' ? 'selected' : ''}>Shorts Safe Zone (60%)</option>
                <option value="lower" ${capPos === 'lower' ? 'selected' : ''}>Lower Third (69%)</option>
                <option value="bottom_safe" ${capPos === 'bottom_safe' ? 'selected' : ''}>Bottom Safe (74%)</option>
                <option value="custom" ${capPos === 'custom' ? 'selected' : ''}>Custom (Drag on Video)</option>
              </select>
            </div>
          </div>

          <label style="display:flex; align-items:center; gap:8px; font-size:0.84rem; font-weight:700; cursor:pointer;">
            <input type="checkbox" id="st-cfg-capen-${escapeAttr(epId)}" ${cfg.captions_enabled !== false ? 'checked' : ''} onchange="onStoryCaptionToggle('${escapeAttr(epId)}', this.checked)" />
            Burn Synced 2–3 Word Captions (Drag on preview below)
          </label>

          <div class="studio-grid-2" style="gap:8px;">
            <div class="field">
              <label for="st-cfg-capx-${escapeAttr(epId)}">Left / Right (<span id="st-cfg-capx-val-${escapeAttr(epId)}">${Math.round(capX)}%</span>)</label>
              <input type="range" id="st-cfg-capx-${escapeAttr(epId)}" min="10" max="90" step="1" value="${Math.round(capX)}" oninput="onStoryCaptionSliderInput('${escapeAttr(epId)}')" onchange="saveStoryCaptionGeometry('${escapeAttr(epId)}', true)" />
            </div>
            <div class="field">
              <label for="st-cfg-capy-${escapeAttr(epId)}">Up / Down (<span id="st-cfg-capy-val-${escapeAttr(epId)}">${Math.round(capY)}%</span>)</label>
              <input type="range" id="st-cfg-capy-${escapeAttr(epId)}" min="8" max="90" step="1" value="${Math.round(capY)}" oninput="onStoryCaptionSliderInput('${escapeAttr(epId)}')" onchange="saveStoryCaptionGeometry('${escapeAttr(epId)}', true)" />
            </div>
            <div class="field">
              <label for="st-cfg-capsize-${escapeAttr(epId)}">Caption Size (<span id="st-cfg-capsize-val-${escapeAttr(epId)}">${Math.round(capSize)}%</span>)</label>
              <input type="range" id="st-cfg-capsize-${escapeAttr(epId)}" min="60" max="145" step="5" value="${Math.round(capSize)}" oninput="onStoryCaptionSliderInput('${escapeAttr(epId)}')" onchange="saveStoryCaptionGeometry('${escapeAttr(epId)}', false)" />
            </div>
            <div class="field">
              <label for="st-cfg-capbox-${escapeAttr(epId)}">Box Opacity (<span id="st-cfg-capbox-val-${escapeAttr(epId)}">${Math.round(capBoxOp * 100)}%</span>)</label>
              <input type="range" id="st-cfg-capbox-${escapeAttr(epId)}" min="0" max="0.90" step="0.05" value="${capBoxOp.toFixed(2)}" oninput="onStoryCaptionSliderInput('${escapeAttr(epId)}')" onchange="saveStoryCaptionGeometry('${escapeAttr(epId)}', false)" />
            </div>
          </div>

          <!-- Channel Logo Controls inside Story Studio -->
          <div class="story-logo-box">
            <div style="display:flex; justify-content:space-between; align-items:center; gap:6px; flex-wrap:wrap;">
              <strong style="font-size:0.82rem;">Channel Logo Watermark</strong>
              <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                <span class="spec-chip">${logoInfo.has_logo ? escapeHtml(logoInfo.filename || 'Logo ready') : 'No logo'}</span>
                <label class="btn btn-small" style="margin:0; cursor:pointer;">
                  ${logoInfo.has_logo ? 'Replace Logo' : 'Upload Logo'}
                  <input type="file" accept=".png,.webp,.jpg,.jpeg" class="hidden" onchange="if(this.files[0]) uploadStoryStudioLogo('${escapeAttr(epId)}', this.files[0]); this.value='';" />
                </label>
                ${logoInfo.has_logo ? `<button type="button" class="link-btn danger" style="font-size:0.74rem;" onclick="clearStoryStudioLogo()">Remove</button>` : ''}
              </div>
            </div>
            <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; margin-top:4px;">
              <label style="display:inline-flex; align-items:center; gap:6px; font-size:0.8rem; font-weight:600; cursor:pointer;">
                <input type="checkbox" id="st-cfg-logoen-${escapeAttr(epId)}" ${logoEnabled ? 'checked' : ''} onchange="onStoryLogoToggle('${escapeAttr(epId)}', this.checked)" />
                Show Logo on Video
              </label>
              <select id="st-cfg-logopos-${escapeAttr(epId)}" style="max-width:165px; font-size:0.78rem;" onchange="onStoryLogoPresetChange('${escapeAttr(epId)}', this.value)">
                <option value="top-right" ${logoPos === 'top-right' ? 'selected' : ''}>Top Right</option>
                <option value="top-left" ${logoPos === 'top-left' ? 'selected' : ''}>Top Left</option>
                <option value="bottom-right" ${logoPos === 'bottom-right' ? 'selected' : ''}>Bottom Right</option>
                <option value="bottom-left" ${logoPos === 'bottom-left' ? 'selected' : ''}>Bottom Left</option>
                <option value="center" ${logoPos === 'center' ? 'selected' : ''}>Center</option>
                <option value="custom" ${logoPos === 'custom' ? 'selected' : ''}>Custom (Drag)</option>
              </select>
            </div>
            <div class="studio-grid-2" style="gap:8px; margin-top:4px;">
              <div class="field">
                <label for="st-cfg-logosize-${escapeAttr(epId)}">Logo Size (<span id="st-cfg-logosize-val-${escapeAttr(epId)}">${Math.round(logoSize)}%</span>)</label>
                <input type="range" id="st-cfg-logosize-${escapeAttr(epId)}" min="8" max="35" step="1" value="${Math.round(logoSize)}" oninput="onStoryLogoSliderInput('${escapeAttr(epId)}')" onchange="saveStoryLogoGeometry('${escapeAttr(epId)}', false)" />
              </div>
              <div class="field">
                <label for="st-cfg-logoop-${escapeAttr(epId)}">Opacity (<span id="st-cfg-logoop-val-${escapeAttr(epId)}">${Math.round(logoOp * 100)}%</span>)</label>
                <input type="range" id="st-cfg-logoop-${escapeAttr(epId)}" min="0.15" max="1.0" step="0.05" value="${logoOp.toFixed(2)}" oninput="onStoryLogoSliderInput('${escapeAttr(epId)}')" onchange="saveStoryLogoGeometry('${escapeAttr(epId)}', false)" />
              </div>
              <div class="field">
                <label for="st-cfg-logox-${escapeAttr(epId)}">Logo X (<span id="st-cfg-logox-val-${escapeAttr(epId)}">${Math.round(logoX)}%</span>)</label>
                <input type="range" id="st-cfg-logox-${escapeAttr(epId)}" min="5" max="95" step="1" value="${Math.round(logoX)}" oninput="onStoryLogoSliderInput('${escapeAttr(epId)}')" onchange="saveStoryLogoGeometry('${escapeAttr(epId)}', true)" />
              </div>
              <div class="field">
                <label for="st-cfg-logoy-${escapeAttr(epId)}">Logo Y (<span id="st-cfg-logoy-val-${escapeAttr(epId)}">${Math.round(logoY)}%</span>)</label>
                <input type="range" id="st-cfg-logoy-${escapeAttr(epId)}" min="5" max="95" step="1" value="${Math.round(logoY)}" oninput="onStoryLogoSliderInput('${escapeAttr(epId)}')" onchange="saveStoryLogoGeometry('${escapeAttr(epId)}', true)" />
              </div>
            </div>
          </div>

          <div style="display:flex; flex-direction:column; gap:5px; font-size:0.8rem;">
            <label style="display:inline-flex; align-items:center; gap:7px; font-weight:600; cursor:pointer;">
              <input type="checkbox" ${cfg.trim_silence !== false ? 'checked' : ''} onchange="saveStoryField('${escapeAttr(epId)}', { trim_silence: this.checked })" />
              Trim 0.0s Dead-Air Silence (Instant Hook)
            </label>
            <label style="display:inline-flex; align-items:center; gap:7px; font-weight:600; cursor:pointer;">
              <input type="checkbox" ${cfg.sfx_enabled !== false ? 'checked' : ''} onchange="saveStoryField('${escapeAttr(epId)}', { sfx_enabled: this.checked })" />
              Subtle Transition Whoosh SFX
            </label>
          </div>

          <div class="field">
            <label for="st-cfg-captext-${escapeAttr(epId)}">Caption Text (Editable)</label>
            <textarea id="st-cfg-captext-${escapeAttr(epId)}" rows="3" oninput="syncStoryDragSampleText('${escapeAttr(epId)}', this.value)" onchange="saveStoryField('${escapeAttr(epId)}', { caption_script: this.value })">${escapeHtml(cfg.caption_script || '')}</textarea>
          </div>

          <div class="field">
            <label for="st-cfg-endcard-${escapeAttr(epId)}">Cliffhanger End Banner (last 1.25s)</label>
            <input type="text" id="st-cfg-endcard-${escapeAttr(epId)}" placeholder="e.g. WATCH PART 2 →" value="${escapeAttr(cfg.end_card_text || '')}" onchange="saveStoryField('${escapeAttr(epId)}', { end_card_text: this.value })" />
          </div>

          <!-- Interactive Touch-Draggable Stage (Works on Uploaded Frame OR Final Built Video) -->
          <div class="story-video-done">
            <div style="display:flex; justify-content:space-between; align-items:center; gap:6px; flex-wrap:wrap;">
              <span style="font-size:0.75rem; font-weight:700; color:var(--pine);">Drag Caption &amp; Logo with finger/mouse</span>
              <div style="display:flex; gap:6px;">
                <button type="button" id="btn-story-guides-${escapeAttr(epId)}" class="btn btn-small" onclick="toggleStoryPlacementGuides('${escapeAttr(epId)}')">${_storyState.showPlacement ? 'Hide Guides' : 'Show Guides'}</button>
                <button type="button" id="btn-story-safezone-${escapeAttr(epId)}" class="btn btn-small" onclick="toggleStorySafeZone('${escapeAttr(epId)}')">${_storyState.showSafeZone ? 'Hide Safe Zone' : 'Shorts Safe Zone'}</button>
              </div>
            </div>
            ${stageSwitchHtml}
            <div id="story-stage-${escapeAttr(epId)}" class="ov-spotlight-video story-video-stage">
              ${previewMode === 'video' && outRel
                ? `<video controls playsinline preload="metadata" ${thumbUrl ? `poster="${escapeAttr(thumbUrl)}"` : ''} src="${escapeAttr(resolveAssetUrl(outRel))}?t=${encodeURIComponent(outVer)}"></video>`
                : (previewMode === 'cover' && thumbUrl
                    ? `<img class="story-stage-bg" src="${escapeAttr(thumbUrl)}" alt="Cover Thumbnail Preview" />`
                    : (beatUrl
                        ? `<img class="story-stage-bg" src="${escapeAttr(beatUrl)}" alt="Beat 1 Preview Frame" />`
                        : (thumbUrl
                            ? `<img class="story-stage-bg" src="${escapeAttr(thumbUrl)}" alt="Cover Thumbnail Preview" />`
                            : `<div class="story-stage-placeholder">Upload a cartoon image or thumbnail on the left to preview placement over artwork.</div>`)))}
              <div id="story-drag-cap-${escapeAttr(epId)}"
                   class="story-drag-caption ${cfg.captions_enabled !== false && _storyState.showPlacement ? '' : 'hidden'} style-${escapeAttr(capStyle)}"
                   style="left:${capX}%; top:${capY}%; font-size:${capFontPx}px; ${capBgStyle}"
                   onpointerdown="startStoryStageDrag(event, '${escapeAttr(epId)}', 'caption')"
                   title="Drag to position captions">
                <span class="drag-grip-dot" aria-hidden="true">⋮⋮</span>
                <span id="story-drag-cap-txt-${escapeAttr(epId)}">${escapeHtml(sampleCapWords)}</span>
              </div>
              <img id="story-drag-logo-${escapeAttr(epId)}"
                   class="story-drag-logo ${logoEnabled && logoInfo.has_logo && logoInfo.logo_url && _storyState.showPlacement ? '' : 'hidden'}"
                   src="${logoInfo.has_logo && logoInfo.logo_url ? `${escapeAttr(resolveAssetUrl(logoInfo.logo_url))}?v=${encodeURIComponent(logoInfo.version || '1')}` : ''}"
                   alt="Logo"
                   draggable="false"
                   style="left:${logoX}%; top:${logoY}%; width:${logoSize}%; opacity:${logoOp};"
                   onpointerdown="startStoryStageDrag(event, '${escapeAttr(epId)}', 'logo')"
                   title="Drag to position channel logo" />
              <div id="story-safe-hud-${escapeAttr(epId)}" class="story-safe-hud ${_storyState.showSafeZone ? '' : 'hidden'}" aria-hidden="true">
                <div class="hud-top">Shorts Top Bar</div>
                <div class="hud-right"><span>👍</span><span>💬</span><span>↗</span></div>
                <div class="hud-bottom">YT Title, Channel &amp; Sound Zone (Keep Captions Above)</div>
              </div>
            </div>
            ${ep.status === 'published' && ep.video_purged && !outRel ? `
              <div class="notice" style="font-size:0.78rem; padding:8px 10px;">
                <div class="msg"><strong>Published to YouTube</strong> — 1-part video cleaned; script &amp; prompts preserved.</div>
                ${ep.youtube_url ? `<a class="link-btn" href="${escapeAttr(ep.youtube_url)}" target="_blank" rel="noopener">YouTube ↗</a>` : ''}
              </div>
            ` : ''}
            ${outRel ? `
              <div style="display:flex; gap:6px; flex-wrap:wrap; align-items:center;">
                <button type="button" class="btn btn-small" onclick="openEditEpisodeModal('${escapeAttr(epId)}', { tab: 'studio' })">Toolkit / Fine Edits</button>
                <button type="button" class="btn btn-small" onclick="openAssignDateModal('${escapeAttr(epId)}')">Schedule</button>
                ${ep.status === 'published' && isMultiPart
                  ? `<span class="spec-chip" style="border-color:var(--teal);">Published · Kept (Series)</span>`
                  : `<button type="button" class="btn btn-primary btn-small" onclick="openYoutubeUploadModal('${escapeAttr(epId)}')">Publish YouTube</button>`}
                ${ep.youtube_url ? `<a class="link-btn" href="${escapeAttr(ep.youtube_url)}" target="_blank" rel="noopener">YouTube ↗</a>` : ''}
              </div>
            ` : ''}
          </div>

          <button type="button" id="btn-story-build-${escapeAttr(epId)}" class="btn btn-primary" ${isRunning ? 'disabled' : ''} onclick="startStoryBuild('${escapeAttr(epId)}')" style="width:100%;">
            ${isRunning ? `Building (${buildState.pct || 1}%)...` : (outRel ? 'Rebuild Story Short →' : 'Build Story Short →')}
          </button>

          <div id="story-build-progress-${escapeAttr(epId)}" class="story-build-progress ${isRunning ? '' : 'hidden'}">
            <div class="stage-loader-bar" style="width:100%;"><span id="story-build-bar-${escapeAttr(epId)}" style="width:${Math.max(2, buildState.pct || 1)}%"></span></div>
            <div id="story-build-stage-${escapeAttr(epId)}" style="font-size:0.78rem; color:var(--ink-muted);">${escapeHtml(buildState.stage || 'Starting...')}</div>
          </div>
        </div>
      </div>
    </div>
  `;
}

async function submitStorySeriesPlan(event) {
  event.preventDefault();
  const topic = document.getElementById('st-topic')?.value.trim();
  const category = document.getElementById('st-category')?.value || 'auto';
  const style_key = document.getElementById('st-style')?.value || '2d_cartoon';
  const target_duration = document.getElementById('st-duration')?.value || '45s';
  const forced_parts = Number(document.getElementById('st-parts')?.value || 0);
  const custom_angle = document.getElementById('st-angle')?.value.trim() || '';

  const btn = document.getElementById('btn-plan-story-series');
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Gemini is planning series...';
  }
  try {
    const created = await apiJson('/api/story-studio/series', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ topic, category, style_key, target_duration, forced_parts, custom_angle }),
    });
    _storyState.activeSeriesId = created?.id || null;
    _storyState.activeEpId = created?.parts?.[0]?.episode_id || null;
    _storyState.activeCategory = 'all';
    _storyState.plannerOpen = false;
    _saveStoryUiState();
    await refreshNavBadges();
    await renderCurrentRoute();
    showToast(`Planned ${created?.part_count || 1}-Part series for ${topic}!`);
  } catch (err) {
    showToast(`Failed to plan series: ${err.message}`, 'error');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = 'Plan Viral Series →';
    }
  }
}

async function selectStorySeries(seriesId) {
  _storyState.activeSeriesId = seriesId;
  const s = _storyState.seriesList.find((x) => x.id === seriesId);
  _storyState.activeEpId = s?.parts?.[0]?.episode_id || null;
  _saveStoryUiState();
  const container = document.getElementById('screen-content');
  if (container && s) await renderStoryStudio(container);
}

async function selectStoryPart(seriesId, epId) {
  _storyState.activeSeriesId = seriesId;
  _storyState.activeEpId = epId;
  _saveStoryUiState();
  const container = document.getElementById('screen-content');
  if (container) await renderStoryStudio(container);
}

function setStoryCategoryFilter(cat) {
  _storyState.activeCategory = cat || 'all';
  _saveStoryUiState();
  const container = document.getElementById('screen-content');
  if (container) renderStoryStudio(container);
}

let _storySearchTimer = null;
function debouncedStorySearch(val) {
  _storyState.search = val || '';
  _saveStoryUiState();
  clearTimeout(_storySearchTimer);
  _storySearchTimer = setTimeout(async () => {
    const container = document.getElementById('screen-content');
    if (container && state.currentRoute === 'story-studio') {
      await renderStoryStudio(container);
      const inp = document.getElementById('story-series-search');
      if (inp) {
        inp.focus();
        inp.setSelectionRange(inp.value.length, inp.value.length);
      }
    }
  }, 160);
}

async function updateStorySeriesCategory(seriesId, category) {
  try {
    await apiJson(`/api/story-studio/series/${encodeURIComponent(seriesId)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ category }),
    });
    await renderCurrentRoute();
    showToast(`Moved series to ${category}`);
  } catch (err) {
    showToast(`Update failed: ${err.message}`, 'error');
  }
}

async function removeStorySeries(seriesId) {
  if (!confirm('Remove this series from Story Studio? (Episodes stay in My Videos unless deleted there.)')) return;
  try {
    await apiJson(`/api/story-studio/series/${encodeURIComponent(seriesId)}`, { method: 'DELETE' });
    _storyState.activeSeriesId = null;
    _storyState.activeEpId = null;
    _saveStoryUiState();
    await renderCurrentRoute();
    showToast('Series removed from Story Studio.');
  } catch (err) {
    showToast(`Delete failed: ${err.message}`, 'error');
  }
}

async function saveStoryPackaging(epId, updates) {
  try {
    const res = await apiJson(`/api/story-studio/episodes/${encodeURIComponent(epId)}/packaging`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(updates),
    });
    const part = _getActiveSeriesAndPart().part;
    if (part && part.episode_id === epId) {
      if (res.title) part.title = res.title;
      if (res.title_score != null) part.title_score = res.title_score;
      if (res.description !== undefined) part.description = res.description;
      if (res.tags !== undefined) part.tags = res.tags;
      if (res.pinned_comment !== undefined) part.pinned_comment = res.pinned_comment;
      if (part.episode) {
        Object.assign(part.episode, {
          title: res.title || part.episode.title,
          description: res.description ?? part.episode.description,
          tags: res.tags ?? part.episode.tags,
          pinned_comment: res.pinned_comment ?? part.episode.pinned_comment,
        });
      }
    }
    const epObj = Array.isArray(state.episodes) ? state.episodes.find((e) => e.id === epId) : null;
    if (epObj) {
      if (res.title) epObj.title = res.title;
      if (res.description !== undefined) epObj.description = res.description;
      if (res.tags !== undefined) epObj.tags = res.tags;
      if (res.pinned_comment !== undefined) epObj.pinned_comment = res.pinned_comment;
    }
    showToast('Saved YouTube SEO packaging!');
  } catch (err) {
    showToast(`Save failed: ${err.message}`, 'error');
  }
}

async function selectStoryTitleVariant(epId, titleText) {
  await saveStoryPackaging(epId, { title: titleText });
  await renderCurrentRoute();
}

function onStoryAiScopeChange(epId, val) {
  _storyState.aiScopeByEp[epId] = val || 'auto';
}

function onStoryAiInputDraft(epId, val) {
  _storyState.aiDraftsByEp[epId] = val;
}

function dismissStoryAiReply(epId) {
  delete _storyState.aiRepliesByEp[epId];
  const statusEl = document.getElementById(`st-ai-status-${epId}`);
  if (statusEl) statusEl.innerHTML = '';
}

function applyStoryQuickAiPreset(epId, scope, instructionText) {
  _storyState.aiScopeByEp[epId] = scope || 'auto';
  _storyState.aiDraftsByEp[epId] = instructionText || '';
  const sel = document.getElementById(`st-ai-scope-${epId}`);
  if (sel) sel.value = _storyState.aiScopeByEp[epId];
  const inp = document.getElementById(`st-ai-input-${epId}`);
  if (inp) {
    inp.value = _storyState.aiDraftsByEp[epId];
    inp.focus();
  }
  askGeminiRefineStoryPart(epId);
}

function _setStoryAiBusyDom(epId, busy) {
  const box = document.getElementById(`st-ai-box-${epId}`);
  const btn = document.getElementById(`btn-story-ai-refine-${epId}`);
  const inp = document.getElementById(`st-ai-input-${epId}`);
  const sel = document.getElementById(`st-ai-scope-${epId}`);
  const statusEl = document.getElementById(`st-ai-status-${epId}`);
  if (btn) {
    btn.disabled = busy;
    btn.textContent = busy ? 'Gemini Updating...' : 'Ask Gemini & Update →';
  }
  if (inp) inp.disabled = busy;
  if (sel) sel.disabled = busy;
  if (box) {
    box.querySelectorAll('.story-ai-chips button').forEach((b) => { b.disabled = busy; });
  }
  if (statusEl && busy) {
    statusEl.innerHTML = '<div class="ai-apply-bar"><span><strong>Gemini is updating this part...</strong> Keeping your locked character &amp; uploaded media safe.</span></div>';
  }
}

async function askGeminiRefineStoryPart(epId) {
  const inp = document.getElementById(`st-ai-input-${epId}`);
  const sel = document.getElementById(`st-ai-scope-${epId}`);
  const instruction = (inp ? inp.value : (_storyState.aiDraftsByEp[epId] || '')).trim();
  const targetScope = (sel ? sel.value : (_storyState.aiScopeByEp[epId] || 'auto')).trim() || 'auto';

  if (!instruction) {
    showToast('Tell Gemini what to improve or click a preset above.', 'error');
    if (inp) inp.focus();
    return;
  }

  _storyState.aiDraftsByEp[epId] = instruction;
  _storyState.aiScopeByEp[epId] = targetScope;
  _storyState.aiBusyByEp[epId] = true;
  _setStoryAiBusyDom(epId, true);

  try {
    const res = await apiJson(`/api/story-studio/episodes/${encodeURIComponent(epId)}/ai-refine`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        instruction,
        target_scope: targetScope,
      }),
    });

    if (res?.series?.id) {
      const idx = _storyState.seriesList.findIndex((s) => s.id === res.series.id);
      if (idx >= 0) _storyState.seriesList[idx] = res.series;
    }
    if (res?.part?.episode && Array.isArray(state.episodes)) {
      const epIdx = state.episodes.findIndex((e) => e.id === epId);
      if (epIdx >= 0) {
        state.episodes[epIdx] = { ...state.episodes[epIdx], ...res.part.episode };
      }
    }
    if (state.trackerStoryboards && state.trackerStoryboards[epId]) {
      delete state.trackerStoryboards[epId];
    }
    if (typeof _invalidateApiCache === 'function') {
      _invalidateApiCache();
    }

    _storyState.aiDraftsByEp[epId] = '';
    _storyState.aiRepliesByEp[epId] = {
      model_used: res?.model_used || 'Gemini',
      reply: res?.reply || 'Updated this Story Studio part.',
      updated_fields: Array.isArray(res?.updated_fields) ? res.updated_fields : [],
    };
    _storyState.aiBusyByEp[epId] = false;

    const target = document.getElementById('screen-content');
    if (target && state.currentRoute === 'story-studio') {
      await renderStoryStudio(target);
    }
    if (typeof refreshNavBadges === 'function') {
      refreshNavBadges().catch(() => {});
    }
    showToast('Gemini updated this Story Studio part!');
  } catch (err) {
    _storyState.aiBusyByEp[epId] = false;
    _setStoryAiBusyDom(epId, false);
    const statusEl = document.getElementById(`st-ai-status-${epId}`);
    if (statusEl) {
      statusEl.innerHTML = `<div class="ai-apply-bar" style="border-color:var(--coral);"><span><strong>Update failed:</strong> ${escapeHtml(err.message)}</span></div>`;
    }
    showToast(`Gemini update failed: ${err.message}`, 'error');
  }
}

function setStoryPreviewSource(epId, mode) {
  _storyState.previewSourceByEp[epId] = mode;
  const target = document.getElementById('screen-content');
  if (target && state.currentRoute === 'story-studio') {
    renderStoryStudio(target);
  }
}

function toggleStorySafeZone(epId) {
  _storyState.showSafeZone = !_storyState.showSafeZone;
  _saveStoryUiState();
  const hud = document.getElementById(`story-safe-hud-${epId}`);
  const btn = document.getElementById(`btn-story-safezone-${epId}`);
  if (hud) hud.classList.toggle('hidden', !_storyState.showSafeZone);
  if (btn) btn.textContent = _storyState.showSafeZone ? 'Hide Safe Zone' : 'Shorts Safe Zone';
}

function toggleStoryPlacementGuides(epId) {
  _storyState.showPlacement = !_storyState.showPlacement;
  _saveStoryUiState();
  const btn = document.getElementById(`btn-story-guides-${epId}`);
  if (btn) btn.textContent = _storyState.showPlacement ? 'Hide Guides' : 'Show Guides';
  _syncStoryStageOverlays(epId);
}

function syncStoryDragSampleText(epId, txt) {
  const span = document.getElementById(`story-drag-cap-txt-${epId}`);
  if (!span) return;
  const words = String(txt || '').replace(/\[[^\]]+\]/g, ' ').trim().split(/\s+/).slice(0, 3).join(' ');
  span.textContent = words || 'Drag Caption';
}

function _syncStoryStageOverlays(epId) {
  const capEl = document.getElementById(`story-drag-cap-${epId}`);
  if (capEl) {
    const enabled = document.getElementById(`st-cfg-capen-${epId}`)?.checked ?? true;
    const x = Number(document.getElementById(`st-cfg-capx-${epId}`)?.value ?? 50);
    const y = Number(document.getElementById(`st-cfg-capy-${epId}`)?.value ?? 60);
    const sz = Number(document.getElementById(`st-cfg-capsize-${epId}`)?.value ?? 100);
    const boxOp = Number(document.getElementById(`st-cfg-capbox-${epId}`)?.value ?? 0.48);
    const style = document.getElementById(`st-cfg-capstyle-${epId}`)?.value || 'pop';
    capEl.style.left = `${x}%`;
    capEl.style.top = `${y}%`;
    capEl.style.fontSize = `${Math.max(11, Math.round(17 * (sz / 100)))}px`;
    if (style === 'coral') {
      capEl.style.background = `rgba(255,93,59,${Math.max(0.25, boxOp || 0.9).toFixed(2)})`;
    } else if (boxOp > 0.02) {
      capEl.style.background = `rgba(0,0,0,${boxOp.toFixed(2)})`;
    } else {
      capEl.style.background = 'transparent';
    }
    capEl.className = `story-drag-caption ${enabled && _storyState.showPlacement ? '' : 'hidden'} style-${style}`;
    const xv = document.getElementById(`st-cfg-capx-val-${epId}`);
    const yv = document.getElementById(`st-cfg-capy-val-${epId}`);
    const sv = document.getElementById(`st-cfg-capsize-val-${epId}`);
    const bv = document.getElementById(`st-cfg-capbox-val-${epId}`);
    if (xv) xv.textContent = `${Math.round(x)}%`;
    if (yv) yv.textContent = `${Math.round(y)}%`;
    if (sv) sv.textContent = `${Math.round(sz)}%`;
    if (bv) bv.textContent = `${Math.round(boxOp * 100)}%`;
  }

  const logoEl = document.getElementById(`story-drag-logo-${epId}`);
  if (logoEl) {
    const lEn = document.getElementById(`st-cfg-logoen-${epId}`)?.checked ?? true;
    const lx = Number(document.getElementById(`st-cfg-logox-${epId}`)?.value ?? 88);
    const ly = Number(document.getElementById(`st-cfg-logoy-${epId}`)?.value ?? 8);
    const lsz = Number(document.getElementById(`st-cfg-logosize-${epId}`)?.value ?? 14);
    const lop = Number(document.getElementById(`st-cfg-logoop-${epId}`)?.value ?? 0.88);
    const hasLogo = Boolean(logoEl.getAttribute('src'));
    logoEl.style.left = `${lx}%`;
    logoEl.style.top = `${ly}%`;
    logoEl.style.width = `${lsz}%`;
    logoEl.style.opacity = String(lop);
    logoEl.classList.toggle('hidden', !(lEn && hasLogo && _storyState.showPlacement));
    const lxv = document.getElementById(`st-cfg-logox-val-${epId}`);
    const lyv = document.getElementById(`st-cfg-logoy-val-${epId}`);
    const lsv = document.getElementById(`st-cfg-logosize-val-${epId}`);
    const lov = document.getElementById(`st-cfg-logoop-val-${epId}`);
    if (lxv) lxv.textContent = `${Math.round(lx)}%`;
    if (lyv) lyv.textContent = `${Math.round(ly)}%`;
    if (lsv) lsv.textContent = `${Math.round(lsz)}%`;
    if (lov) lov.textContent = `${Math.round(lop * 100)}%`;
  }
}

function onStoryCaptionToggle(epId, checked) {
  _syncStoryStageOverlays(epId);
  saveStoryField(epId, { captions_enabled: Boolean(checked) });
}

function onStoryCaptionStyleChange(epId, styleVal) {
  const boxInp = document.getElementById(`st-cfg-capbox-${epId}`);
  const nextBox = styleVal === 'classic' ? 0.0 : (styleVal === 'coral' ? 0.90 : 0.48);
  if (boxInp) boxInp.value = nextBox.toFixed(2);
  _syncStoryStageOverlays(epId);
  saveStoryField(epId, { caption_style: styleVal, caption_box_opacity: nextBox });
}

function onStoryCaptionPresetChange(epId, posVal) {
  if (posVal !== 'custom' && STORY_CAPTION_Y_PRESETS[posVal] !== undefined) {
    const xInp = document.getElementById(`st-cfg-capx-${epId}`);
    const yInp = document.getElementById(`st-cfg-capy-${epId}`);
    if (xInp) xInp.value = '50';
    if (yInp) yInp.value = String(STORY_CAPTION_Y_PRESETS[posVal]);
    _syncStoryStageOverlays(epId);
    saveStoryField(epId, {
      caption_position: posVal,
      caption_x_pct: 50,
      caption_y_pct: STORY_CAPTION_Y_PRESETS[posVal],
    });
  } else {
    saveStoryField(epId, { caption_position: posVal });
  }
}

function onStoryCaptionSliderInput(epId, markCustom = false) {
  if (markCustom) {
    const sel = document.getElementById(`st-cfg-cappos-${epId}`);
    if (sel) sel.value = 'custom';
  }
  _syncStoryStageOverlays(epId);
}

function saveStoryCaptionGeometry(epId, markCustom = false) {
  if (markCustom) {
    const sel = document.getElementById(`st-cfg-cappos-${epId}`);
    if (sel) sel.value = 'custom';
  }
  saveStoryField(epId, {
    caption_position: document.getElementById(`st-cfg-cappos-${epId}`)?.value || 'safe',
    caption_x_pct: Number(document.getElementById(`st-cfg-capx-${epId}`)?.value ?? 50),
    caption_y_pct: Number(document.getElementById(`st-cfg-capy-${epId}`)?.value ?? 60),
    caption_size_pct: Number(document.getElementById(`st-cfg-capsize-${epId}`)?.value ?? 100),
    caption_box_opacity: Number(document.getElementById(`st-cfg-capbox-${epId}`)?.value ?? 0.48),
  });
}

function onStoryLogoToggle(epId, checked) {
  _syncStoryStageOverlays(epId);
  saveStoryField(epId, { logo_enabled: Boolean(checked) });
}

function onStoryLogoPresetChange(epId, posVal) {
  const xy = STORY_LOGO_POS_XY[posVal];
  if (xy) {
    const xInp = document.getElementById(`st-cfg-logox-${epId}`);
    const yInp = document.getElementById(`st-cfg-logoy-${epId}`);
    if (xInp) xInp.value = String(xy[0]);
    if (yInp) yInp.value = String(xy[1]);
    _syncStoryStageOverlays(epId);
    saveStoryField(epId, { logo_pos: posVal, logo_x_pct: xy[0], logo_y_pct: xy[1] });
  } else {
    saveStoryField(epId, { logo_pos: posVal });
  }
}

function onStoryLogoSliderInput(epId) {
  _syncStoryStageOverlays(epId);
}

function saveStoryLogoGeometry(epId, markCustom = false) {
  if (markCustom) {
    const sel = document.getElementById(`st-cfg-logopos-${epId}`);
    if (sel) sel.value = 'custom';
  }
  saveStoryField(epId, {
    logo_pos: document.getElementById(`st-cfg-logopos-${epId}`)?.value || 'top-right',
    logo_x_pct: Number(document.getElementById(`st-cfg-logox-${epId}`)?.value ?? 88),
    logo_y_pct: Number(document.getElementById(`st-cfg-logoy-${epId}`)?.value ?? 8),
    logo_size_pct: Number(document.getElementById(`st-cfg-logosize-${epId}`)?.value ?? 14),
    logo_opacity: Number(document.getElementById(`st-cfg-logoop-${epId}`)?.value ?? 0.88),
  });
}

function startStoryStageDrag(ev, epId, kind) {
  if (ev.button !== undefined && ev.button !== 0) return;
  const stage = document.getElementById(`story-stage-${epId}`);
  const dragEl = ev.currentTarget;
  if (!stage || !dragEl) return;
  ev.preventDefault();
  ev.stopPropagation();

  dragEl.classList.add('is-dragging');
  try { dragEl.setPointerCapture?.(ev.pointerId); } catch {}

  const updateFromClient = (clientX, clientY) => {
    const rect = stage.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const rawX = ((clientX - rect.left) / rect.width) * 100;
    const rawY = ((clientY - rect.top) / rect.height) * 100;
    if (kind === 'caption') {
      const cx = Math.max(10, Math.min(90, Math.round(rawX)));
      const cy = Math.max(8, Math.min(90, Math.round(rawY)));
      const xInp = document.getElementById(`st-cfg-capx-${epId}`);
      const yInp = document.getElementById(`st-cfg-capy-${epId}`);
      const sel = document.getElementById(`st-cfg-cappos-${epId}`);
      if (xInp) xInp.value = String(cx);
      if (yInp) yInp.value = String(cy);
      if (sel) sel.value = 'custom';
      _syncStoryStageOverlays(epId);
      return { caption_position: 'custom', caption_x_pct: cx, caption_y_pct: cy };
    } else {
      const lx = Math.max(5, Math.min(95, Math.round(rawX)));
      const ly = Math.max(5, Math.min(95, Math.round(rawY)));
      const xInp = document.getElementById(`st-cfg-logox-${epId}`);
      const yInp = document.getElementById(`st-cfg-logoy-${epId}`);
      const sel = document.getElementById(`st-cfg-logopos-${epId}`);
      if (xInp) xInp.value = String(lx);
      if (yInp) yInp.value = String(ly);
      if (sel) sel.value = 'custom';
      _syncStoryStageOverlays(epId);
      return { logo_pos: 'custom', logo_x_pct: lx, logo_y_pct: ly };
    }
  };

  let lastUpdates = updateFromClient(ev.clientX, ev.clientY);
  const onMove = (moveEv) => {
    moveEv.preventDefault();
    lastUpdates = updateFromClient(moveEv.clientX, moveEv.clientY) || lastUpdates;
  };
  const onUp = () => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onUp);
    dragEl.classList.remove('is-dragging');
    if (lastUpdates) {
      saveStoryField(epId, lastUpdates);
    }
  };
  window.addEventListener('pointermove', onMove, { passive: false });
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onUp);
}

async function uploadStoryStudioLogo(epId, file) {
  if (!file) return;
  const fd = new FormData();
  fd.append('file', file);
  try {
    const info = await apiJson('/api/studio/channel-logo', { method: 'POST', body: fd });
    state.channelLogo = info;
    await saveStoryField(epId, { logo_enabled: true });
    await renderCurrentRoute();
    showToast('Channel logo saved for Story Studio!');
  } catch (err) {
    showToast(`Logo upload failed: ${err.message}`, 'error');
  }
}

async function clearStoryStudioLogo() {
  try {
    const info = await apiJson('/api/studio/channel-logo', { method: 'DELETE' });
    state.channelLogo = info;
    await renderCurrentRoute();
    showToast('Channel logo removed');
  } catch (err) {
    showToast(`Failed to remove logo: ${err.message}`, 'error');
  }
}

async function saveStoryField(epId, updates) {
  try {
    await apiJson(`/api/story-studio/episodes/${encodeURIComponent(epId)}/config`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(updates),
    });
    const part = _getActiveSeriesAndPart().part;
    if (part && part.episode_id === epId && part.story_config) {
      Object.assign(part.story_config, updates);
    }
  } catch (err) {
    showToast(`Save failed: ${err.message}`, 'error');
  }
}

async function uploadStoryImageBatch(epId, fileList, replace = false) {
  const fd = new FormData();
  for (const f of fileList) fd.append('files', f);
  fd.append('replace', replace ? 'true' : 'false');
  try {
    const res = await apiJson(`/api/story-studio/episodes/${encodeURIComponent(epId)}/images`, {
      method: 'POST',
      body: fd,
    });
    _storyState.assetVersions[epId] = Date.now();
    if (typeof _invalidateApiCache === 'function') _invalidateApiCache();
    await refreshNavBadges();
    await renderCurrentRoute();
    showToast(`Saved ${res?.ordered_images?.length || fileList.length} story image(s)!`);
  } catch (err) {
    showToast(`Image upload failed: ${err.message}`, 'error');
  }
}

async function moveStoryImage(epId, idx, delta) {
  const { part } = _getActiveSeriesAndPart();
  const list = [...(part?.story_config?.ordered_images || [])];
  const target = idx + delta;
  if (target < 0 || target >= list.length) return;
  const [item] = list.splice(idx, 1);
  list.splice(target, 0, item);
  await saveStoryField(epId, { ordered_images: list });
  _storyState.assetVersions[epId] = Date.now();
  if (typeof _invalidateApiCache === 'function') _invalidateApiCache();
  await renderCurrentRoute();
}

async function removeStoryImage(epId, filename) {
  try {
    await apiJson(`/api/story-studio/episodes/${encodeURIComponent(epId)}/images/${encodeURIComponent(filename)}`, {
      method: 'DELETE',
    });
    _storyState.assetVersions[epId] = Date.now();
    if (typeof _invalidateApiCache === 'function') _invalidateApiCache();
    await renderCurrentRoute();
  } catch (err) {
    showToast(`Remove failed: ${err.message}`, 'error');
  }
}

async function uploadStoryVoiceFile(epId, file) {
  const fd = new FormData();
  fd.append('file', file);
  try {
    await apiJson(`/api/story-studio/episodes/${encodeURIComponent(epId)}/voice`, {
      method: 'POST',
      body: fd,
    });
    if (typeof _invalidateApiCache === 'function') _invalidateApiCache();
    await renderCurrentRoute();
    showToast('Full voiceover attached!');
  } catch (err) {
    showToast(`Voice upload failed: ${err.message}`, 'error');
  }
}

async function uploadStoryThumbnailFile(epId, file) {
  const fd = new FormData();
  fd.append('file', file);
  try {
    await apiJson(`/api/story-studio/episodes/${encodeURIComponent(epId)}/thumbnail`, {
      method: 'POST',
      body: fd,
    });
    _storyState.assetVersions[epId] = Date.now();
    _storyState.previewSourceByEp[epId] = 'cover';
    if (typeof _invalidateApiCache === 'function') _invalidateApiCache();
    await refreshNavBadges();
    await renderCurrentRoute();
    showToast('Thumbnail uploaded!');
  } catch (err) {
    showToast(`Thumbnail upload failed: ${err.message}`, 'error');
  }
}

async function uploadStoryMusicFile(epId, file) {
  const fd = new FormData();
  fd.append('file', file);
  try {
    await apiJson(`/api/episodes/${encodeURIComponent(epId)}/music`, {
      method: 'POST',
      body: fd,
    });
    await renderCurrentRoute();
    showToast('Background music attached!');
  } catch (err) {
    showToast(`Music upload failed: ${err.message}`, 'error');
  }
}

async function startStoryBuild(epId) {
  const btn = document.getElementById(`btn-story-build-${epId}`);
  const prog = document.getElementById(`story-build-progress-${epId}`);
  if (btn) btn.disabled = true;
  if (prog) prog.classList.remove('hidden');
  try {
    await apiJson(`/api/story-studio/episodes/${encodeURIComponent(epId)}/build`, { method: 'POST' });
    _startStoryBuildPoll(epId);
  } catch (err) {
    if (btn) btn.disabled = false;
    showToast(`Build failed: ${err.message}`, 'error');
  }
}

function _startStoryBuildPoll(epId) {
  _stopStoryBuildPoll();
  const poll = async () => {
    try {
      const st = await apiJson(`/api/episodes/${encodeURIComponent(epId)}/assemble/status`, {
        silentLoader: true,
        forceNetwork: true,
      });
      const bar = document.getElementById(`story-build-bar-${epId}`);
      const lbl = document.getElementById(`story-build-stage-${epId}`);
      const btn = document.getElementById(`btn-story-build-${epId}`);
      if (bar) bar.style.width = `${Math.max(3, Math.min(100, Number(st?.pct || 1)))}%`;
      if (lbl) lbl.textContent = st?.stage || 'Rendering...';
      if (btn && st?.status === 'running') btn.textContent = `Building (${st?.pct || 1}%)...`;

      if (st?.status === 'ready' || st?.status === 'done') {
        _stopStoryBuildPoll();
        state.renderVersions[epId] = Date.now();
        delete state.trackerStoryboards[epId];
        await refreshNavBadges();
        await renderCurrentRoute();
        showToast(st.result?.message || st.message || 'Story Short ready to preview & schedule!');
        return;
      }
      if (st?.status === 'error') {
        _stopStoryBuildPoll();
        if (btn) {
          btn.disabled = false;
          btn.textContent = 'Build Story Short →';
        }
        showToast(st.result?.error || st.error || st.stage || 'Story build failed.', 'error');
        return;
      }
      if (st?.status === 'idle') {
        _stopStoryBuildPoll();
        return;
      }
      _storyState.pollTimer = setTimeout(poll, 1200);
    } catch {
      _storyState.pollTimer = setTimeout(poll, 2000);
    }
  };
  _storyState.pollTimer = setTimeout(poll, 800);
}
