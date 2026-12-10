/* Story Studio UI — Cartoon & Image-Sequence Series Builder (reuses Episodes, Toolkit & Schedule) */
const _storyState = {
  seriesList: [],
  styles: [],
  activeSeriesId: null,
  activeEpId: null,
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

async function renderStoryStudio(container) {
  _stopStoryBuildPoll();
  const data = await apiJson('/api/story-studio/series');
  _storyState.seriesList = Array.isArray(data?.items) ? data.items : [];
  _storyState.styles = Array.isArray(data?.styles) ? data.styles : [];

  const { series, part } = _getActiveSeriesAndPart();

  container.innerHTML = `
    <div class="view-head">
      <div>
        <span class="eyebrow">Cartoon &amp; Image Storytelling</span>
        <h1>Story Studio</h1>
        <p class="view-sub">Enter an app or website — Gemini chooses the smartest curiosity angle, part count (1–3), cartoon beat prompts, and high-CTR thumbnail prompt. Upload images + 1 voiceover, then render smooth transitions &amp; viral captions straight into My Videos.</p>
      </div>
    </div>

    <div class="card story-planner-card">
      <div class="card-head">
        <div>
          <span class="eyebrow">Step 1 · AI Series Blueprint</span>
          <h2 style="font-size:1.05rem;">Plan New App / Story Series</h2>
        </div>
        <span class="fmt-pill">Gemini Smart Mode</span>
      </div>
      <form id="story-series-form" onsubmit="submitStorySeriesPlan(event)" class="story-form-grid">
        <div class="field" style="grid-column: span 2;">
          <label for="st-topic">App, Website, or Story Topic</label>
          <input type="text" id="st-topic" required placeholder="e.g. Instagram, WhatsApp, Zomato, Google Maps, Swiggy..." />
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
          <label for="st-duration">Target Length per Part</label>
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
          <label for="st-angle">Custom Shock Angle (Optional — leave blank so Gemini picks the sharpest hook)</label>
          <input type="text" id="st-angle" placeholder="Leave blank for Gemini AI to auto-pick the most viral curiosity fact..." />
        </div>
        <div style="display:flex; align-items:flex-end; justify-content:flex-end;">
          <button type="submit" id="btn-plan-story-series" class="btn btn-primary" style="width:100%;">Plan Viral Series →</button>
        </div>
      </form>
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
      <div class="card" style="text-align:center; padding:32px 18px; color:var(--ink-muted);">
        <strong style="color:var(--pine); display:block; margin-bottom:6px;">No Story Series Created Yet</strong>
        <span>Type an app name above (like <strong>Instagram</strong>) and click <strong>Plan Viral Series →</strong> to generate scripts, cartoon image prompts, and thumbnail prompts.</span>
      </div>
    `;
  }

  const seriesTabs = _storyState.seriesList
    .map((s) => {
      const active = s.id === series.id;
      return `
        <button type="button" class="story-series-chip ${active ? 'is-active' : ''}" onclick="selectStorySeries('${escapeAttr(s.id)}')">
          <strong>${escapeHtml(s.topic)}</strong>
          <span>${s.part_count} Part${s.part_count > 1 ? 's' : ''}</span>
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
        <button type="button" class="story-part-tab ${active ? 'is-active' : ''}" onclick="selectStoryPart('${escapeAttr(series.id)}', '${escapeAttr(p.episode_id)}')">
          Part ${p.part_number} · ${escapeHtml(p.episode_id)} ${doneReady ? '✓' : ''}
        </button>
      `;
    })
    .join('');

  return `
    <div class="story-series-bar">
      <div class="story-series-chips">${seriesTabs}</div>
    </div>

    <div class="card story-workspace-card">
      <div class="card-head" style="flex-wrap:wrap; gap:10px;">
        <div>
          <span class="eyebrow">${escapeHtml(series.topic)} · ${escapeHtml(series.part_count)} Part Series</span>
          <h2 style="font-size:1.12rem;">${escapeHtml(series.smart_angle || series.topic)}</h2>
          <p style="font-size:0.8rem; color:var(--ink-muted); margin-top:3px;">${escapeHtml(series.part_reason || '')}</p>
        </div>
        <button type="button" class="btn btn-small" onclick="removeStorySeries('${escapeAttr(series.id)}')">Remove Series</button>
      </div>

      <div class="story-part-tabs">${partPills}</div>

      ${part ? _renderStoryPartWorkspace(part) : '<p>Select a Part above.</p>'}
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

  const scenesHtml = (part.scenes || [])
    .map((sc, idx) => {
      const uploadedName = orderedImages[idx] || null;
      return `
        <div class="story-beat-row">
          <div class="story-beat-head">
            <span class="fmt-pill">Beat ${sc.scene_number} · ${escapeHtml(sc.title || '')}</span>
            <span class="story-file-tag">${escapeHtml(sc.expected_filename)}</span>
            ${uploadedName ? `<span class="badge done">Uploaded: ${escapeHtml(uploadedName)}</span>` : '<span class="badge pending">Needs Image</span>'}
          </div>
          <p class="story-beat-voice">"${escapeHtml(sc.voice_line || '')}"</p>
          <div class="story-beat-prompt-row">
            <code>${escapeHtml(sc.image_prompt || '')}</code>
            <button type="button" class="btn btn-small" onclick="copyText(${JSON.stringify(sc.image_prompt || '')}, 'Beat ${sc.scene_number} Prompt')">Copy</button>
          </div>
        </div>
      `;
    })
    .join('');

  const galleryHtml = orderedImages.length
    ? orderedImages
        .map((fn, idx) => {
          const url = resolveAssetUrl(imageUrls[fn] || '');
          return `
            <div class="story-thumb-tile">
              <div class="story-thumb-num">#${idx + 1}</div>
              <img src="${escapeAttr(url)}" alt="${escapeAttr(fn)}" loading="lazy" />
              <div class="story-thumb-name" title="${escapeAttr(fn)}">${escapeHtml(fn)}</div>
              <div class="story-thumb-acts">
                <button type="button" class="btn btn-small" title="Move Left" ${idx === 0 ? 'disabled' : ''} onclick="moveStoryImage('${escapeAttr(epId)}', ${idx}, -1)">←</button>
                <button type="button" class="btn btn-small" title="Move Right" ${idx === orderedImages.length - 1 ? 'disabled' : ''} onclick="moveStoryImage('${escapeAttr(epId)}', ${idx}, 1)">→</button>
                <button type="button" class="btn btn-small" title="Delete Image" onclick="removeStoryImage('${escapeAttr(epId)}', '${escapeAttr(fn)}')">×</button>
              </div>
            </div>
          `;
        })
        .join('')
    : '<div class="story-empty-gallery">No cartoon images uploaded for this Part yet. Upload your images below in order (1, 2, 3...).</div>';

  return `
    <div class="story-part-grid">
      <div class="story-col-main">
        <!-- Packaging & Thumbnail Prompt -->
        <div class="story-subcard">
          <div class="story-subcard-head">
            <div>
              <strong>Title, Hook &amp; High-CTR Thumbnail Prompt</strong>
              <div style="font-size:0.78rem; color:var(--ink-muted);">Title Score: <strong>${part.title_score ?? '--'}/100</strong> · Hook Score: <strong>${part.hook_score ?? '--'}/100</strong> · Thumbnail Text: <code>${escapeHtml(part.thumbnail_text || '')}</code></div>
            </div>
            <button type="button" class="btn btn-small" onclick="copyText(${JSON.stringify(part.title || '')}, 'Part Title')">Copy Title</button>
          </div>
          <div style="font-weight:700; font-size:0.92rem; color:var(--pine);">${escapeHtml(part.title || ep.title || '')}</div>
          <div class="story-prompt-box">
            <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:4px;">
              <span style="font-size:0.76rem; font-weight:700; color:var(--coral);">Thumbnail Image Prompt · Save file as: <code>${escapeHtml(part.thumbnail_filename || `${epId}_thumb.png`)}</code></span>
              <button type="button" class="btn btn-small" onclick="copyText(${JSON.stringify(part.thumbnail_prompt || '')}, 'Thumbnail Prompt')">Copy Prompt</button>
            </div>
            <div style="font-size:0.8rem; color:var(--ink);">${escapeHtml(part.thumbnail_prompt || '')}</div>
          </div>
          <div class="story-thumb-upload-row">
            <div class="story-thumb-preview-mini">
              ${part.thumbnail_url ? `<img src="${escapeAttr(resolveAssetUrl(part.thumbnail_url))}?t=${Date.now()}" alt="Thumbnail" />` : '<span>No Thumb</span>'}
            </div>
            <div style="flex:1; display:flex; flex-direction:column; gap:6px;">
              <div style="display:flex; gap:8px; flex-wrap:wrap; align-items:center;">
                <label class="btn btn-small" style="cursor:pointer;">
                  ${part.thumbnail_url ? 'Replace Thumbnail Image' : 'Upload Generated Thumbnail'}
                  <input type="file" accept="image/*" class="hidden" onchange="if(this.files[0]) uploadStoryThumbnailFile('${escapeAttr(epId)}', this.files[0]); this.value='';" />
                </label>
                <label style="display:inline-flex; align-items:center; gap:6px; font-size:0.8rem; font-weight:600; cursor:pointer;">
                  <input type="checkbox" ${cfg.use_cover_frame !== false ? 'checked' : ''} onchange="saveStoryField('${escapeAttr(epId)}', { use_cover_frame: this.checked })" />
                  Inject as 0.25s opening cover frame
                </label>
              </div>
              <span class="hint">Tip: You can also drop <code>${escapeHtml(part.thumbnail_filename || `${epId}_thumb.png`)}</code> in Smart Auto-Upload anytime.</span>
            </div>
          </div>
        </div>

        <!-- Step 2A: Voiceover + Narration + Music -->
        <div class="story-subcard">
          <div class="story-subcard-head">
            <div>
              <strong>Narration Voiceover &amp; BGM</strong>
              <div style="font-size:0.78rem; color:var(--ink-muted);">Record or generate 1 single voice file using the script below — FFmpeg syncs your images automatically.</div>
            </div>
            <button type="button" class="btn btn-small" onclick="copyText(${JSON.stringify(part.narration_text || cfg.caption_script || '')}, 'Full Narration Text')">Copy Narration</button>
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
          ${part.full_voice_url ? `<audio controls src="${escapeAttr(resolveAssetUrl(part.full_voice_url))}?t=${Date.now()}" style="width:100%; height:34px; margin-top:4px;"></audio>` : ''}
        </div>

        <!-- Step 2B: Ordered Images + Gallery -->
        <div class="story-subcard">
          <div class="story-subcard-head">
            <div>
              <strong>Ordered Cartoon / Story Images (${orderedImages.length} uploaded · ${(part.scenes || []).length} planned beats)</strong>
              <div style="font-size:0.78rem; color:var(--ink-muted);">Select multiple images in order (e.g. <code>01.png</code>..<code>10.png</code> or <code>${escapeHtml(epId)}_s1_img.png</code>).</div>
            </div>
            <div style="display:flex; gap:6px; flex-wrap:wrap;">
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
          <details style="margin-top:8px;">
            <summary style="cursor:pointer; font-size:0.84rem; font-weight:700; color:var(--pine);">Show All ${(part.scenes || []).length} Beat Image Prompts &amp; Voice Lines</summary>
            <div class="story-beats-list">${scenesHtml}</div>
          </details>
        </div>
      </div>

      <!-- Right Column: Transitions, Captions, Build & Preview -->
      <div class="story-col-side">
        <div class="story-subcard">
          <strong>Transitions, Motion &amp; Viral Captions</strong>

          <div class="field">
            <label for="st-cfg-trans-${escapeAttr(epId)}">Image Transition Style (xfade)</label>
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

          <div class="mob-stack-grid" style="display:grid; grid-template-columns:1.2fr 0.8fr; gap:8px;">
            <div class="field">
              <label for="st-cfg-timing-${escapeAttr(epId)}">Slide Timing</label>
              <select id="st-cfg-timing-${escapeAttr(epId)}" onchange="saveStoryField('${escapeAttr(epId)}', { timing_mode: this.value })">
                <option value="auto_voice" ${cfg.timing_mode === 'auto_voice' ? 'selected' : ''}>Auto-Sync to Voice Pauses</option>
                <option value="equal" ${cfg.timing_mode === 'equal' ? 'selected' : ''}>Equal Timing</option>
              </select>
            </div>
            <div class="field">
              <label for="st-cfg-sec-${escapeAttr(epId)}">Sec (no voice)</label>
              <input type="number" step="0.2" min="1.4" max="8" id="st-cfg-sec-${escapeAttr(epId)}" value="${escapeAttr(cfg.slide_seconds ?? 2.6)}" onchange="saveStoryField('${escapeAttr(epId)}', { slide_seconds: Number(this.value || 2.6) })" />
            </div>
          </div>

          <label style="display:flex; align-items:center; gap:8px; font-size:0.84rem; font-weight:700; cursor:pointer;">
            <input type="checkbox" ${cfg.captions_enabled !== false ? 'checked' : ''} onchange="saveStoryField('${escapeAttr(epId)}', { captions_enabled: this.checked })" />
            Burn Synced 2–4 Word Viral Captions
          </label>

          <div class="field">
            <label for="st-cfg-captext-${escapeAttr(epId)}">Caption Text (Auto-filled from Script — editable)</label>
            <textarea id="st-cfg-captext-${escapeAttr(epId)}" rows="4" onchange="saveStoryField('${escapeAttr(epId)}', { caption_script: this.value })">${escapeHtml(cfg.caption_script || '')}</textarea>
          </div>

          <div class="field">
            <label for="st-cfg-endcard-${escapeAttr(epId)}">Cliffhanger End Card Banner (last 1.25s, optional)</label>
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
              <video controls playsinline preload="metadata" src="${escapeAttr(resolveAssetUrl(outRel))}?t=${encodeURIComponent(outVer)}" style="width:100%; border-radius:8px; background:#000; max-height:360px;"></video>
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
  if (container && s) {
    const { part } = _getActiveSeriesAndPart();
    await renderStoryStudio(container);
  }
}

async function selectStoryPart(seriesId, epId) {
  _storyState.activeSeriesId = seriesId;
  _storyState.activeEpId = epId;
  const container = document.getElementById('screen-content');
  if (container) await renderStoryStudio(container);
}

async function removeStorySeries(seriesId) {
  if (!confirm('Remove this series card from Story Studio? (Episodes stay in My Videos unless deleted there.)')) return;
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
