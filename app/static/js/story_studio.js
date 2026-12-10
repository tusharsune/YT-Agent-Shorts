/* Story Studio UI — Cartoon & Image-Sequence Series Builder (Pegboard Design System) */
const _storyState = {
  seriesList: [],
  styles: [],
  activeSeriesId: null,
  activeEpId: null,
  plannerOpen: null,
  pollTimer: null,
};

function _stopStoryBuildPoll() {
  if (_storyState.pollTimer) {
    clearTimeout(_storyState.pollTimer);
    _storyState.pollTimer = null;
  }
}

function _getActiveSeriesAndPart() {
  if (!_storyState.seriesList.length) return { series: null, part: null };
  const series =
    _storyState.seriesList.find((s) => s.id === _storyState.activeSeriesId) ||
    _storyState.seriesList[0];
  _storyState.activeSeriesId = series.id;
  const parts = Array.isArray(series.parts) ? series.parts : [];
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
  const data = await apiJson('/api/story-studio/series');
  _storyState.seriesList = Array.isArray(data?.items) ? data.items : [];
  _storyState.styles = Array.isArray(data?.styles) ? data.styles : [];

  if (_storyState.plannerOpen === null) {
    _storyState.plannerOpen = _storyState.seriesList.length === 0;
  }

  const { series, part } = _getActiveSeriesAndPart();
  const showPlanner = _storyState.plannerOpen || !series;

  container.innerHTML = `
    <div class="view-head">
      <div>
        <span class="eyebrow">Cartoon &amp; Image Storytelling</span>
        <h1>Story Studio</h1>
        <p class="view-sub">Pick an app or topic — Gemini plans the smartest hook, part count (1–3), cartoon beat prompts, and high-CTR thumbnail prompt. Upload images + 1 voiceover, then render transitions &amp; captions straight into My Videos.</p>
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

  const seriesTabs = _storyState.seriesList
    .map((s) => {
      const active = s.id === series.id;
      return `
        <button type="button" class="cal-preset-btn story-series-pill" aria-pressed="${active ? 'true' : 'false'}" onclick="selectStorySeries('${escapeAttr(s.id)}')">
          <span>${escapeHtml(s.topic)}</span>
          <span class="fmt-pill">${s.part_count}P</span>
        </button>
      `;
    })
    .join('');

  const parts = Array.isArray(series.parts) ? series.parts : [];
  const partPills = parts
    .map((p) => {
      const active = part && p.episode_id === part.episode_id;
      const doneReady = Boolean(p.episode?.output_file);
      return `
        <button type="button" aria-pressed="${active ? 'true' : 'false'}" onclick="selectStoryPart('${escapeAttr(series.id)}', '${escapeAttr(p.episode_id)}')">
          Part ${p.part_number} · ${escapeHtml(p.episode_id)} ${doneReady ? '✓' : ''}
        </button>
      `;
    })
    .join('');

  return `
    <div class="story-series-strip">${seriesTabs}</div>

    <div class="panel story-workspace-panel">
      <div class="ov-card-head" style="flex-wrap:wrap; gap:10px;">
        <div>
          <span class="eyebrow">${escapeHtml(series.topic)} · ${escapeHtml(series.part_count)} Part Series</span>
          <h2>${escapeHtml(series.smart_angle || series.topic)}</h2>
          <p style="font-size:0.8rem; color:var(--ink-muted); margin-top:3px;">${escapeHtml(series.part_reason || '')}</p>
        </div>
        <button type="button" class="btn btn-small" onclick="removeStorySeries('${escapeAttr(series.id)}')">Remove Series</button>
      </div>

      <div class="story-panel-pad">
        <div class="story-tabs-bar">
          <div class="seg" role="tablist" aria-label="Series Parts">${partPills}</div>
        </div>
        ${part ? _renderStoryPartWorkspace(part) : '<p>Select a Part above.</p>'}
      </div>
    </div>
  `;
}

function _renderStoryPartWorkspace(part) {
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
        <!-- Packaging & Thumbnail Prompt -->
        <div class="story-subcard">
          <div class="story-subcard-head">
            <div>
              <strong>Title &amp; High-CTR Thumbnail Prompt</strong>
              <div class="chips-row" style="margin-top:4px;">
                <span class="spec-chip">Title: ${part.title_score ?? '--'}/100</span>
                <span class="spec-chip">Hook: ${part.hook_score ?? '--'}/100</span>
                <span class="spec-chip">Text: ${escapeHtml(part.thumbnail_text || '')}</span>
              </div>
            </div>
            <button type="button" class="btn btn-small" onclick="copyStoryItem('${escapeAttr(epId)}', 'title')">Copy Title</button>
          </div>
          <div style="font-weight:700; font-size:0.95rem; color:var(--pine);">${escapeHtml(part.title || ep.title || '')}</div>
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

          <label style="display:flex; align-items:center; gap:8px; font-size:0.84rem; font-weight:700; cursor:pointer;">
            <input type="checkbox" ${cfg.captions_enabled !== false ? 'checked' : ''} onchange="saveStoryField('${escapeAttr(epId)}', { captions_enabled: this.checked })" />
            Burn Synced 2–4 Word Captions
          </label>

          <div class="field">
            <label for="st-cfg-captext-${escapeAttr(epId)}">Caption Text (Editable)</label>
            <textarea id="st-cfg-captext-${escapeAttr(epId)}" rows="4" onchange="saveStoryField('${escapeAttr(epId)}', { caption_script: this.value })">${escapeHtml(cfg.caption_script || '')}</textarea>
          </div>

          <div class="field">
            <label for="st-cfg-endcard-${escapeAttr(epId)}">Cliffhanger End Banner (last 1.25s)</label>
            <input type="text" id="st-cfg-endcard-${escapeAttr(epId)}" placeholder="e.g. WATCH PART 2 →" value="${escapeAttr(cfg.end_card_text || '')}" onchange="saveStoryField('${escapeAttr(epId)}', { end_card_text: this.value })" />
          </div>

          <button type="button" id="btn-story-build-${escapeAttr(epId)}" class="btn btn-primary" ${isRunning ? 'disabled' : ''} onclick="startStoryBuild('${escapeAttr(epId)}')" style="width:100%;">
            ${isRunning ? `Building (${buildState.pct || 1}%)...` : (outRel ? 'Rebuild Story Short →' : 'Build Story Short →')}
          </button>

          <div id="story-build-progress-${escapeAttr(epId)}" class="story-build-progress ${isRunning ? '' : 'hidden'}">
            <div class="stage-loader-bar" style="width:100%;"><span id="story-build-bar-${escapeAttr(epId)}" style="width:${Math.max(2, buildState.pct || 1)}%"></span></div>
            <div id="story-build-stage-${escapeAttr(epId)}" style="font-size:0.78rem; color:var(--ink-muted);">${escapeHtml(buildState.stage || 'Starting...')}</div>
          </div>

          ${outRel ? `
            <div class="story-video-done">
              <div class="ov-spotlight-video">
                <video controls playsinline preload="metadata" src="${escapeAttr(resolveAssetUrl(outRel))}?t=${encodeURIComponent(outVer)}"></video>
              </div>
              <div style="display:flex; gap:6px; flex-wrap:wrap;">
                <button type="button" class="btn btn-small" onclick="openEditEpisodeModal('${escapeAttr(epId)}', { tab: 'studio' })">Toolkit / Fine Edits</button>
                <button type="button" class="btn btn-small" onclick="openAssignDateModal('${escapeAttr(epId)}')">Schedule</button>
                <button type="button" class="btn btn-primary btn-small" onclick="openYoutubeUploadModal('${escapeAttr(epId)}')">Publish YouTube</button>
              </div>
            </div>
          ` : ''}
        </div>
      </div>
    </div>
  `;
}

async function submitStorySeriesPlan(event) {
  event.preventDefault();
  const topic = document.getElementById('st-topic')?.value.trim();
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
      body: JSON.stringify({ topic, style_key, target_duration, forced_parts, custom_angle }),
    });
    _storyState.activeSeriesId = created?.id || null;
    _storyState.activeEpId = created?.parts?.[0]?.episode_id || null;
    _storyState.plannerOpen = false;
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
  const container = document.getElementById('screen-content');
  if (container && s) await renderStoryStudio(container);
}

async function selectStoryPart(seriesId, epId) {
  _storyState.activeSeriesId = seriesId;
  _storyState.activeEpId = epId;
  const container = document.getElementById('screen-content');
  if (container) await renderStoryStudio(container);
}

async function removeStorySeries(seriesId) {
  if (!confirm('Remove this series from Story Studio? (Episodes stay in My Videos unless deleted there.)')) return;
  try {
    await apiJson(`/api/story-studio/series/${encodeURIComponent(seriesId)}`, { method: 'DELETE' });
    _storyState.activeSeriesId = null;
    _storyState.activeEpId = null;
    await renderCurrentRoute();
    showToast('Series removed from Story Studio.');
  } catch (err) {
    showToast(`Delete failed: ${err.message}`, 'error');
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
  await renderCurrentRoute();
}

async function removeStoryImage(epId, filename) {
  try {
    await apiJson(`/api/story-studio/episodes/${encodeURIComponent(epId)}/images/${encodeURIComponent(filename)}`, {
      method: 'DELETE',
    });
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
