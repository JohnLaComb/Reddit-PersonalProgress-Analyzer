(function (global) {
  'use strict';

  const ThreadBench = (global.ThreadBench = global.ThreadBench || {});

  const SESSION_API_KEY = 'threadbench_api_key';
  const SESSION_THEME_KEY = 'threadbench_theme';

  const PRESETS = {
    chess: {
      domain: 'r/chess rapid improvement',
      breakpoints: '1000, 1200, 1400, 1500',
      eliteMode: 'custom_rule',
      eliteRule: { metric: 'end_elo', op: '>=', value: '1500' },
      metrics: [
        { name: 'start_elo', type: 'number', direction: 'neutral', description: 'Starting Elo rating', isPrimary: false },
        { name: 'end_elo', type: 'number', direction: 'higher_is_better', description: 'Latest or ending Elo rating', isPrimary: true },
        { name: 'daily_minutes', type: 'number', direction: 'neutral', description: 'Daily practice time in minutes', isPrimary: false },
        { name: 'used_blitz', type: 'boolean', direction: 'neutral', description: 'Whether author played blitz/bullet', isPrimary: false }
      ]
    },
    fitness: {
      domain: 'r/C25K running & mile progression',
      breakpoints: '480, 420, 360',
      eliteMode: 'custom_rule',
      eliteRule: { metric: 'mile_seconds', op: '<=', value: '360' },
      metrics: [
        { name: 'start_mile_seconds', type: 'number', direction: 'lower_is_better', description: 'Starting 1-mile time in seconds', isPrimary: false },
        { name: 'mile_seconds', type: 'number', direction: 'lower_is_better', description: 'Latest 1-mile time in seconds', isPrimary: true },
        { name: 'weekly_miles', type: 'number', direction: 'higher_is_better', description: 'Weekly running mileage (mpw)', isPrimary: false },
        { name: 'strength_training', type: 'boolean', direction: 'neutral', description: 'Includes strength/weights work', isPrimary: false }
      ]
    }
  };

  const state = {
    currentFile: null,
    activeRunId: null,
    activeRunRecord: null,
    posts: [],
    parsedArchive: null,
    rescueKeywords: [],
    parseStats: null,
    parseAbortController: null,
    pipelineAbortController: null,
    pipelineRunning: false,
    bucketFilter: 'all',
    metrics: [
      { name: 'progress_value', type: 'number', direction: 'higher_is_better', description: 'Primary numeric milestone achieved', isPrimary: true }
    ],
    pass1Map: new Map(),
    pass2Map: new Map(),
    taxonomy: null,
    statsDigest: null,
    eliteInfo: null,
    finalReportText: '',
    chartInstances: {}
  };

  const dom = {};

  function $(id) {
    return document.getElementById(id);
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatNumber(n) {
    return Number(n || 0).toLocaleString();
  }

  function formatBytes(bytes) {
    if (!bytes) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB'];
    let idx = 0;
    let val = bytes;
    while (val >= 1024 && idx < units.length - 1) {
      val /= 1024;
      idx++;
    }
    return `${val.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
  }

  function formatDateRange(minUtc, maxUtc) {
    if (!minUtc && !maxUtc) return 'N/A';
    const fmt = (sec) => (sec ? new Date(sec * 1000).toISOString().slice(0, 10) : '?');
    return `${fmt(minUtc)} to ${fmt(maxUtc)}`;
  }

  function sanitizeMetricName(raw) {
    return String(raw || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_]+/g, '_')
      .replace(/^_+|_+$/g, '');
  }

  function normalizeRescueKeywords(keywords) {
    const seen = new Set();
    return (Array.isArray(keywords) ? keywords : [])
      .map((keyword) => String(keyword || '').trim().replace(/\s+/g, ' '))
      .filter((keyword) => {
        const key = keyword.toLowerCase();
        if (!keyword || keyword.length > 40 || seen.has(key) || seen.size >= 20) return false;
        seen.add(key);
        return true;
      });
  }

  function getApiKey() {
    return dom.apiKeyInput.value.trim();
  }

  function modelSelectionLabel(model) {
    return model === 'auto_waterfall' ? 'Auto-Waterfall (Recommended)' : model;
  }

  function logMessage(msg, level = 'info') {
    const entry = document.createElement('div');
    entry.className = `log-entry log-${level}`;
    const ts = new Date().toLocaleTimeString([], { hour12: false });
    entry.innerHTML = `<span class="log-ts">[${escapeHtml(ts)}]</span><span class="log-msg">${escapeHtml(msg)}</span>`;
    dom.batchLog.appendChild(entry);
    dom.batchLog.scrollTop = dom.batchLog.scrollHeight;
  }

  function logGeminiTelemetry(msg, level = 'info') {
    logMessage(msg, /^Batch truncated \(/.test(String(msg)) ? 'warn' : level);
  }

  function setPipelineStage(text, pillClass = 'pill-muted') {
    dom.pipelineStagePill.textContent = text;
    dom.pipelineStagePill.className = `pill ${pillClass}`;
  }

  function setPipelineProgress(pct, label) {
    const clamped = Math.max(0, Math.min(100, Math.round(pct)));
    dom.pipelineProgressBar.style.width = `${clamped}%`;
    dom.pipelineProgressPct.textContent = `${clamped}%`;
    if (label) dom.pipelineProgressLabel.textContent = label;
  }

  function cacheDom() {
    dom.btnThemeToggle = $('btn-theme-toggle');
    dom.themeIcon = $('theme-icon');
    dom.btnOpenRuns = $('btn-open-runs');
    dom.savedRunsBadge = $('saved-runs-badge');

    dom.apiKeyInput = $('api-key-input');
    dom.btnToggleKey = $('btn-toggle-key');
    dom.btnClearKey = $('btn-clear-key');
    dom.apiStatusPill = $('api-status-pill');
    dom.modelSelect = $('model-select');
    dom.pass2ModelSelect = $('pass2-model-select');
    dom.batchSizeInput = $('batch-size-input');
    dom.rpmLimitInput = $('rpm-limit-input');

    dom.dropzone = $('dropzone');
    dom.fileInput = $('file-input');
    dom.btnBrowseFile = $('btn-browse-file');
    dom.fileFormatPill = $('file-format-pill');
    dom.bypassStage1Toggle = $('bypass-stage1-toggle');
    dom.legacyStage1Toggle = $('legacy-stage1-toggle');
    dom.btnReparse = $('btn-reparse');
    dom.btnCancelParse = $('btn-cancel-parse');

    dom.parseProgressWrap = $('parse-progress-wrap');
    dom.parseProgressLabel = $('parse-progress-label');
    dom.parseProgressPct = $('parse-progress-pct');
    dom.parseProgressBar = $('parse-progress-bar');

    dom.kpiScanned = $('kpi-scanned');
    dom.kpiDeleted = $('kpi-deleted');
    dom.kpiFiltered = $('kpi-filtered');
    dom.kpiAuthors = $('kpi-authors');
    dom.kpiBucketA = $('kpi-bucket-a');
    dom.kpiBucketB = $('kpi-bucket-b');
    dom.parseSummaryLine = $('parse-summary-line');

    dom.previewDrawer = $('preview-drawer');
    dom.previewCountBadge = $('preview-count-badge');
    dom.previewTbody = $('preview-tbody');
    dom.highSignalFlairs = $('high-signal-flairs');

    dom.domainContextInput = $('domain-context-input');
    dom.tierBreakpointsInput = $('tier-breakpoints-input');
    dom.rescueKeywordsList = $('rescue-keywords-list');
    dom.rescueKeywordInput = $('rescue-keyword-input');
    dom.btnAddRescueKeyword = $('btn-add-rescue-keyword');
    dom.survivorBatchSummary = $('survivor-batch-summary');
    dom.btnAutoDetect = $('btn-auto-detect');
    dom.btnAddMetric = $('btn-add-metric');
    dom.metricsList = $('metrics-list');

    dom.customRuleBuilder = $('custom-rule-builder');
    dom.eliteRuleMetric = $('elite-rule-metric');
    dom.eliteRuleMetricOptions = $('elite-rule-metric-options');
    dom.eliteRuleOp = $('elite-rule-op');
    dom.eliteRuleValue = $('elite-rule-value');

    dom.eliteMatchCount = $('elite-match-count');
    dom.pipelineStagePill = $('pipeline-stage-pill');
    dom.btnRunPipeline = $('btn-run-pipeline');
    dom.btnPausePipeline = $('btn-pause-pipeline');
    dom.btnResumeLatest = $('btn-resume-latest');
    dom.pipelineProgressLabel = $('pipeline-progress-label');
    dom.pipelineProgressPct = $('pipeline-progress-pct');
    dom.pipelineProgressBar = $('pipeline-progress-bar');
    dom.batchLog = $('batch-log');
    dom.btnClearLog = $('btn-clear-log');

    dom.btnCopyReport = $('btn-copy-report');
    dom.btnDownloadMd = $('btn-download-md');
    dom.btnDownloadCsv = $('btn-download-csv');
    dom.btnDownloadCsvParts = $('btn-download-csv-parts');
    dom.btnImportCsv = $('btn-import-csv');
    dom.csvImportInput = $('csv-import-input');
    dom.chartsGrid = $('charts-grid');
    dom.renderedReport = $('rendered-report');
    dom.plaintextReport = $('plaintext-report');
    dom.reportStyleSelect = $('report-style-select');

    dom.runsModal = $('runs-modal');
    dom.runsList = $('runs-list');
    dom.btnCloseRuns = $('btn-close-runs');
    dom.btnCloseRunsFooter = $('btn-close-runs-footer');
    dom.btnWipeAllRuns = $('btn-wipe-all-runs');
  }

  /* ---------------- Theme & API Key ---------------- */

  function applyTheme(theme) {
    const resolved = theme === 'light' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', resolved);
    dom.themeIcon.textContent = resolved === 'light' ? '🌙' : '☀️';
    try {
      sessionStorage.setItem(SESSION_THEME_KEY, resolved);
    } catch (_err) {
      // Ignore storage errors
    }
    if (state.statsDigest) {
      renderCharts(state.statsDigest);
    }
  }

  function initTheme() {
    let saved = 'dark';
    try {
      saved = sessionStorage.getItem(SESSION_THEME_KEY) || 'dark';
    } catch (_err) {
      saved = 'dark';
    }
    applyTheme(saved);

    dom.btnThemeToggle.addEventListener('click', () => {
      const current = document.documentElement.getAttribute('data-theme');
      applyTheme(current === 'light' ? 'dark' : 'light');
    });
  }

  function syncApiKeyUI() {
    const val = getApiKey();
    try {
      if (val) sessionStorage.setItem(SESSION_API_KEY, val);
      else sessionStorage.removeItem(SESSION_API_KEY);
    } catch (_err) {
      // Ignore
    }

    if (!val) {
      dom.apiStatusPill.textContent = 'No API Key Set';
      dom.apiStatusPill.className = 'pill pill-muted';
    } else if (val.startsWith('AIza')) {
      dom.apiStatusPill.textContent = 'Key Ready (sessionStorage)';
      dom.apiStatusPill.className = 'pill pill-ok';
    } else {
      dom.apiStatusPill.textContent = 'Key Set (verify AIza... prefix)';
      dom.apiStatusPill.className = 'pill pill-warn';
    }
  }

  function initApiControls() {
    try {
      const existing = sessionStorage.getItem(SESSION_API_KEY) || '';
      if (existing) dom.apiKeyInput.value = existing;
    } catch (_err) {
      // Ignore
    }
    syncApiKeyUI();

    dom.apiKeyInput.addEventListener('input', syncApiKeyUI);

    dom.btnToggleKey.addEventListener('click', () => {
      const isHidden = dom.apiKeyInput.type === 'password';
      dom.apiKeyInput.type = isHidden ? 'text' : 'password';
      dom.btnToggleKey.textContent = isHidden ? 'Hide' : 'Show';
    });

    dom.btnClearKey.addEventListener('click', () => {
      dom.apiKeyInput.value = '';
      syncApiKeyUI();
      logMessage('API key cleared from sessionStorage.', 'info');
    });

    dom.modelSelect.addEventListener('change', () => {
      persistConfigToActiveRun();
    });

    [dom.pass2ModelSelect, dom.batchSizeInput, dom.rpmLimitInput, dom.reportStyleSelect].forEach((el) => {
      el.addEventListener('change', persistConfigToActiveRun);
    });
  }

  /* ---------------- Schema Configurator ---------------- */

  function getEliteMode() {
    const checked = document.querySelector('input[name="elite-mode"]:checked');
    return checked ? checked.value : 'custom_rule';
  }

  function setEliteMode(mode) {
    const target = document.querySelector(`input[name="elite-mode"][value="${mode}"]`);
    if (target) target.checked = true;
    syncEliteRuleControls();
  }

  function syncEliteRuleControls() {
    const isCustom = getEliteMode() === 'custom_rule';
    dom.customRuleBuilder.classList.toggle('disabled-box', !isCustom);
    dom.eliteRuleMetric.disabled = !isCustom;
    dom.eliteRuleOp.disabled = !isCustom;
    dom.eliteRuleValue.disabled = !isCustom;
  }

  function syncEliteMetricDropdown(preferredValue) {
    const prev = preferredValue || dom.eliteRuleMetric.value;
    dom.eliteRuleMetricOptions.innerHTML = '';

    const validMetrics = state.metrics.filter((m) => sanitizeMetricName(m.name));
    if (validMetrics.length === 0) {
      dom.eliteRuleMetric.value = '';
      return;
    }

    for (const m of validMetrics) {
      const cleanName = sanitizeMetricName(m.name);
      const opt = document.createElement('option');
      opt.value = cleanName;
      opt.label = `${cleanName} (${m.type})`;
      dom.eliteRuleMetricOptions.appendChild(opt);
    }

    if (prev && validMetrics.some((m) => sanitizeMetricName(m.name) === prev)) {
      dom.eliteRuleMetric.value = prev;
    } else {
      const primary = validMetrics.find((m) => m.isPrimary) || validMetrics[0];
      dom.eliteRuleMetric.value = sanitizeMetricName(primary.name);
    }
  }

  function addTypedEliteRuleMetric() {
    const name = sanitizeMetricName(dom.eliteRuleMetric.value);
    if (!name) {
      dom.eliteRuleMetric.value = '';
      return;
    }

    dom.eliteRuleMetric.value = name;
    const exists = state.metrics.some((metric) => sanitizeMetricName(metric.name) === name);
    if (!exists) {
      state.metrics.push({
        name,
        type: 'number',
        direction: 'higher_is_better',
        description: 'Custom numeric metric for the Elite cohort cutoff.',
        isPrimary: state.metrics.length === 0
      });
      renderMetricsBuilder();
      logMessage(`Added "${name}" as a numeric extraction metric for the Elite cutoff.`, 'info');
    }

    persistConfigToActiveRun();
  }

  function renderMetricsBuilder() {
    dom.metricsList.innerHTML = '';

    if (state.metrics.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'summary-line';
      empty.textContent = 'No custom metrics configured. Click "+ Add Metric", choose a preset, or run Auto-Detect (universal fields are always extracted).';
      dom.metricsList.appendChild(empty);
      syncEliteMetricDropdown();
      return;
    }

    if (!state.metrics.some((m) => m.isPrimary)) {
      state.metrics[0].isPrimary = true;
    }

    state.metrics.forEach((metric, idx) => {
      const row = document.createElement('div');
      row.className = 'metric-row';
      row.innerHTML = `
        <div class="primary-radio-cell" title="Use as Primary Progress Metric for tiers & Auto Top 10%">
          <input type="radio" name="primary-metric" data-role="primary" ${metric.isPrimary ? 'checked' : ''} aria-label="Primary progress metric" />
        </div>
        <input type="text" data-role="name" value="${escapeHtml(metric.name)}" placeholder="e.g. end_elo" />
        <select data-role="type">
          <option value="number" ${metric.type === 'number' ? 'selected' : ''}>number</option>
          <option value="string" ${metric.type === 'string' ? 'selected' : ''}>string</option>
          <option value="boolean" ${metric.type === 'boolean' ? 'selected' : ''}>boolean</option>
        </select>
        <select data-role="direction">
          <option value="higher_is_better" ${metric.direction === 'higher_is_better' ? 'selected' : ''}>higher_is_better</option>
          <option value="lower_is_better" ${metric.direction === 'lower_is_better' ? 'selected' : ''}>lower_is_better</option>
          <option value="neutral" ${metric.direction === 'neutral' ? 'selected' : ''}>neutral</option>
        </select>
        <input type="text" data-role="desc" value="${escapeHtml(metric.description || '')}" placeholder="Description or unit (optional)" />
        <button type="button" class="btn btn-ghost btn-xs" data-role="remove" title="Remove metric">✕</button>
      `;

      row.querySelector('[data-role="primary"]').addEventListener('change', () => {
        state.metrics.forEach((m, i) => {
          m.isPrimary = i === idx;
        });
        persistConfigToActiveRun();
      });

      row.querySelector('[data-role="name"]').addEventListener('input', (e) => {
        state.metrics[idx].name = e.target.value;
        syncEliteMetricDropdown();
        persistConfigToActiveRun();
      });

      row.querySelector('[data-role="name"]').addEventListener('blur', (e) => {
        const cleaned = sanitizeMetricName(e.target.value);
        if (cleaned) {
          e.target.value = cleaned;
          state.metrics[idx].name = cleaned;
          syncEliteMetricDropdown();
          persistConfigToActiveRun();
        }
      });

      row.querySelector('[data-role="type"]').addEventListener('change', (e) => {
        state.metrics[idx].type = e.target.value;
        syncEliteMetricDropdown();
        persistConfigToActiveRun();
      });

      row.querySelector('[data-role="direction"]').addEventListener('change', (e) => {
        state.metrics[idx].direction = e.target.value;
        persistConfigToActiveRun();
      });

      row.querySelector('[data-role="desc"]').addEventListener('input', (e) => {
        state.metrics[idx].description = e.target.value;
        persistConfigToActiveRun();
      });

      row.querySelector('[data-role="remove"]').addEventListener('click', () => {
        state.metrics.splice(idx, 1);
        renderMetricsBuilder();
        persistConfigToActiveRun();
      });

      dom.metricsList.appendChild(row);
    });

    syncEliteMetricDropdown();
  }

  function applyPreset(presetKey) {
    if (presetKey === 'clear') {
      state.metrics = [];
      dom.domainContextInput.value = '';
      dom.tierBreakpointsInput.value = '';
      setEliteMode('custom_rule');
      renderMetricsBuilder();
      persistConfigToActiveRun();
      logMessage('Cleared custom schema metrics.', 'info');
      return;
    }

    const preset = PRESETS[presetKey];
    if (!preset) return;
    dom.domainContextInput.value = preset.domain;
    dom.tierBreakpointsInput.value = preset.breakpoints;
    state.metrics = preset.metrics.map((m) => ({ ...m }));
    renderMetricsBuilder();
    setEliteMode(preset.eliteMode);
    if (preset.eliteRule) {
      syncEliteMetricDropdown(preset.eliteRule.metric);
      dom.eliteRuleOp.value = preset.eliteRule.op;
      dom.eliteRuleValue.value = preset.eliteRule.value;
    }
    persistConfigToActiveRun();
    logMessage(`Loaded ${presetKey} schema preset (${state.metrics.length} metrics).`, 'info');
  }

  function collectCurrentConfig() {
    const cleanedMetrics = state.metrics
      .map((m) => ({
        name: sanitizeMetricName(m.name),
        type: m.type,
        direction: m.direction,
        description: (m.description || '').trim(),
        isPrimary: Boolean(m.isPrimary)
      }))
      .filter((m) => m.name.length > 0);

    const primaryMetricObj = cleanedMetrics.find((m) => m.isPrimary) || cleanedMetrics[0] || null;
    return {
      domainContext: dom.domainContextInput.value.trim(),
      tierBreakpoints: dom.tierBreakpointsInput.value.trim(),
      rescueKeywords: state.rescueKeywords.slice(),
      metrics: cleanedMetrics,
      primaryMetric: primaryMetricObj ? primaryMetricObj.name : '',
      eliteMode: getEliteMode(),
      eliteRule: {
        metric: dom.eliteRuleMetric.value,
        op: dom.eliteRuleOp.value,
        value: dom.eliteRuleValue.value.trim()
      },
      extractionModel: dom.modelSelect.value || 'auto_waterfall',
      manualModelOverride: Boolean(dom.modelSelect.value && dom.modelSelect.value !== 'auto_waterfall'),
      pass2Model: dom.pass2ModelSelect.value || 'auto_waterfall',
      batchSize: Math.max(10, Math.min(20, Number(dom.batchSizeInput.value) || 15)),
      rpmLimit: Math.max(1, Math.min(120, Number(dom.rpmLimitInput.value) || 15)),
      reportStyle: dom.reportStyleSelect.value || 'reddit_post_maker',
      bypassStage1: dom.bypassStage1Toggle.checked,
      legacyStage1: dom.legacyStage1Toggle.checked
    };
  }

  function restoreConfigToUI(cfg) {
    if (!cfg) return;
    dom.domainContextInput.value = cfg.domainContext || '';
    dom.tierBreakpointsInput.value = cfg.tierBreakpoints || '';
    state.rescueKeywords = normalizeRescueKeywords(cfg.rescueKeywords);
    renderRescueKeywords();
    state.metrics = Array.isArray(cfg.metrics) ? cfg.metrics.map((m) => ({ ...m })) : [];
    renderMetricsBuilder();

    setEliteMode(cfg.eliteMode || 'custom_rule');
    if (cfg.eliteRule) {
      syncEliteMetricDropdown(cfg.eliteRule.metric);
      dom.eliteRuleOp.value = cfg.eliteRule.op || '>=';
      dom.eliteRuleValue.value = cfg.eliteRule.value || '';
    }

    if (cfg.extractionModel) {
      dom.modelSelect.value = cfg.extractionModel === 'gemini-4-neon' ? 'auto_waterfall' : cfg.extractionModel;
      if (!dom.modelSelect.value) dom.modelSelect.value = 'auto_waterfall';
    }
    dom.pass2ModelSelect.value = cfg.pass2Model || 'auto_waterfall';
    if (!dom.pass2ModelSelect.value) dom.pass2ModelSelect.value = 'auto_waterfall';
    const styleExists = Array.from(dom.reportStyleSelect.options).some((option) => option.value === cfg.reportStyle);
    const reportStyle = cfg.reportStyle === 'reddit_overview' ? 'reddit_post_maker' : cfg.reportStyle;
    dom.reportStyleSelect.value = styleExists || reportStyle === 'reddit_post_maker'
      ? reportStyle
      : 'reddit_post_maker';
    if (cfg.batchSize) {
      dom.batchSizeInput.value = Math.max(10, Math.min(20, Number(cfg.batchSize) || 15));
    }
    if (cfg.rpmLimit) dom.rpmLimitInput.value = cfg.rpmLimit;
    dom.bypassStage1Toggle.checked = Boolean(cfg.bypassStage1);
    dom.legacyStage1Toggle.checked = Boolean(cfg.legacyStage1);
  }

  function initSchemaConfigurator() {
    renderMetricsBuilder();
    syncEliteRuleControls();
    renderRescueKeywords();

    dom.btnAddMetric.addEventListener('click', () => {
      state.metrics.push({
        name: `metric_${state.metrics.length + 1}`,
        type: 'number',
        direction: 'higher_is_better',
        description: '',
        isPrimary: state.metrics.length === 0
      });
      renderMetricsBuilder();
      persistConfigToActiveRun();
    });

    dom.eliteRuleMetric.addEventListener('blur', addTypedEliteRuleMetric);

    document.querySelectorAll('[data-preset]').forEach((btn) => {
      btn.addEventListener('click', () => applyPreset(btn.getAttribute('data-preset')));
    });

    document.querySelectorAll('input[name="elite-mode"]').forEach((radio) => {
      radio.addEventListener('change', () => {
        syncEliteRuleControls();
        persistConfigToActiveRun();
      });
    });

    dom.bypassStage1Toggle.addEventListener('change', () => {
      if (dom.bypassStage1Toggle.checked) dom.legacyStage1Toggle.checked = false;
      persistConfigToActiveRun();
      if (state.currentFile) ingestFile(state.currentFile);
    });
    dom.legacyStage1Toggle.addEventListener('change', () => {
      if (dom.legacyStage1Toggle.checked) dom.bypassStage1Toggle.checked = false;
      persistConfigToActiveRun();
      if (state.currentFile) ingestFile(state.currentFile);
    });

    [
      dom.domainContextInput,
      dom.tierBreakpointsInput,
      dom.eliteRuleMetric,
      dom.eliteRuleOp,
      dom.eliteRuleValue
    ].forEach((el) => {
      el.addEventListener('change', persistConfigToActiveRun);
    });

    dom.btnAddRescueKeyword.addEventListener('click', addRescueKeywordFromInput);
    dom.rescueKeywordInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        addRescueKeywordFromInput();
      }
    });
    dom.batchSizeInput.addEventListener('input', updateSurvivorCounts);
  }

  /* ---------------- Funnel KPIs & Preview Table ---------------- */

  function updateFunnelKPIs(stats) {
    const s = stats || {};
    dom.kpiScanned.textContent = formatNumber(s.totalScanned || 0);
    dom.kpiDeleted.textContent = formatNumber(s.deletedOrBotFiltered || 0);
    dom.kpiFiltered.textContent = formatNumber((s.noiseFlairFiltered || 0) + (s.belowWordFloor || 0) + (s.noStage1Match || 0));
    dom.kpiAuthors.textContent = formatNumber(s.uniqueAuthors || 0);
    dom.kpiBucketA.textContent = formatNumber(s.bucketACount || 0);
    dom.kpiBucketB.textContent = formatNumber(s.bucketBCount || 0);
  }

  function renderPreviewTable() {
    const filtered = state.bucketFilter === 'all'
      ? state.posts
      : state.posts.filter((p) => p.bucket === state.bucketFilter);

    dom.previewCountBadge.textContent = `${formatNumber(filtered.length)} post${filtered.length === 1 ? '' : 's'}`;
    updateSurvivorCounts();

    if (filtered.length === 0) {
      dom.previewTbody.innerHTML = '<tr><td colspan="8" class="empty-cell">No surviving posts match this filter.</td></tr>';
      return;
    }

    const slice = filtered.slice(0, 50);
    const frag = document.createDocumentFragment();

    for (const post of slice) {
      const tr = document.createElement('tr');
      const dateStr = post.created_iso ? post.created_iso.slice(0, 10) : '—';
      const bucketLabel = post.bucket === 'stall' ? 'Bucket B' : 'Bucket A';
      const bucketClass = post.bucket === 'stall' ? 'bucket-stall' : 'bucket-progress';
      const signals = Array.isArray(post.stage1_signals) ? post.stage1_signals : [];
      const chipsHtml = signals.slice(0, 4).map((sig) => `<span class="signal-chip">${escapeHtml(sig)}</span>`).join('');

      tr.innerHTML = `
        <td><code>${escapeHtml(post.post_id)}</code></td>
        <td><span class="bucket-tag ${bucketClass}">${bucketLabel}</span></td>
        <td>${escapeHtml(post.author)}</td>
        <td>${escapeHtml(dateStr)}</td>
        <td>${formatNumber(post.word_count)}</td>
        <td>${formatNumber(post.upvotes)}</td>
        <td>${post.flair ? `<span class="signal-chip">${escapeHtml(post.flair)}</span>` : '—'}</td>
        <td class="snippet-cell">
          <div class="snippet-signals">${chipsHtml}</div>
          <div class="snippet-text" title="Click to expand/collapse">${escapeHtml(post.full_text || post.text)}</div>
        </td>
      `;

      const snippetEl = tr.querySelector('.snippet-text');
      snippetEl.addEventListener('click', () => {
        snippetEl.classList.toggle('expanded');
      });

      frag.appendChild(tr);
    }

    dom.previewTbody.innerHTML = '';
    dom.previewTbody.appendChild(frag);
  }

  function updateSurvivorCounts() {
    const postCount = state.posts.length;
    const batchSize = Math.max(10, Math.min(20, Number(dom.batchSizeInput.value) || 15));
    const batchCount = postCount ? Math.ceil(postCount / batchSize) : 0;
    dom.previewCountBadge.textContent = `${formatNumber(postCount)} posts • ${formatNumber(batchCount)} batches`;
    dom.survivorBatchSummary.textContent =
      `${formatNumber(postCount)} surviving posts • ${formatNumber(batchCount)} extraction batch${batchCount === 1 ? '' : 'es'} at batch size ${batchSize}`;
  }

  function renderHighSignalFlairs(flairs) {
    dom.highSignalFlairs.innerHTML = '';
    const uniqueFlairs = Array.isArray(flairs) ? flairs : [];
    if (uniqueFlairs.length === 0) {
      dom.highSignalFlairs.textContent = 'No high-signal flairs detected yet.';
      return;
    }

    for (const flair of uniqueFlairs) {
      const chip = document.createElement('span');
      chip.className = 'signal-chip';
      chip.textContent = flair;
      dom.highSignalFlairs.appendChild(chip);
    }
  }

  function renderRescueKeywords() {
    dom.rescueKeywordsList.innerHTML = '';
    if (state.rescueKeywords.length === 0) {
      const empty = document.createElement('span');
      empty.className = 'muted-text';
      empty.textContent = 'No domain-specific keywords yet. Auto-Detect will suggest 5–8.';
      dom.rescueKeywordsList.appendChild(empty);
      return;
    }

    state.rescueKeywords.forEach((keyword, index) => {
      const chip = document.createElement('span');
      chip.className = 'keyword-chip';
      const label = document.createElement('span');
      label.textContent = keyword;
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'keyword-chip-remove';
      remove.setAttribute('aria-label', `Remove rescue keyword ${keyword}`);
      remove.textContent = '×';
      remove.addEventListener('click', () => {
        state.rescueKeywords.splice(index, 1);
        renderRescueKeywords();
        applyRescueKeywordsToCurrentParse();
      });
      chip.append(label, remove);
      dom.rescueKeywordsList.appendChild(chip);
    });
  }

  function addRescueKeywordFromInput() {
    const keyword = dom.rescueKeywordInput.value.trim();
    if (!keyword) return;
    state.rescueKeywords = normalizeRescueKeywords([...state.rescueKeywords, keyword]);
    dom.rescueKeywordInput.value = '';
    renderRescueKeywords();
    applyRescueKeywordsToCurrentParse();
  }

  async function applyRescueKeywordsToCurrentParse() {
    if (state.parsedArchive) {
      try {
        state.parsedArchive = ThreadBench.Adapters.applyRescueKeywords(state.parsedArchive, state.rescueKeywords);
      } catch (err) {
        logMessage(`Could not apply rescue keywords: ${err?.message || err}`, 'err');
        return;
      }
      state.posts = state.parsedArchive.posts;
      state.parseStats = state.parsedArchive.stats;
      updateFunnelKPIs(state.parseStats);
      updateSummaryLine(state.currentFile?.name || 'Reddit archive', state.currentFile?.size || 0, state.parseStats);
      renderPreviewTable();
      renderHighSignalFlairs(state.parseStats.highSignalFlairs);
      enablePostIngestButtons(state.posts.length > 0);

      if (state.activeRunId && state.activeRunRecord) {
        state.activeRunRecord.parseStats = state.parseStats;
        state.activeRunRecord.config = collectCurrentConfig();
        state.activeRunRecord.pass1TotalBatches = Math.ceil(state.posts.length / state.activeRunRecord.config.batchSize);
        try {
          await ThreadBench.Storage.replacePosts(state.activeRunId, state.posts);
          await ThreadBench.Storage.saveRun(state.activeRunRecord);
        } catch (err) {
          logMessage(`Could not save updated rescue-filter results: ${err?.message || err}`, 'err');
        }
      }
    }
    persistConfigToActiveRun();
    updateSurvivorCounts();
    if (!state.parsedArchive && state.posts.length > 0) {
      dom.survivorBatchSummary.textContent += ' • Re-upload the archive to apply edited keywords to this saved run.';
    }
  }

  function updateSummaryLine(fileLabel, fileSize, stats) {
    if (!stats) {
      dom.parseSummaryLine.classList.add('hidden');
      return;
    }
    const surviving = (stats.bucketACount || 0) + (stats.bucketBCount || 0);
    const subPart = stats.subreddit ? ` • Subreddit: ${stats.subreddit}` : '';
    const datePart = formatDateRange(stats.minUtc, stats.maxUtc);
    dom.parseSummaryLine.textContent =
      `${fileLabel} (${formatBytes(fileSize)})${subPart} • ${formatNumber(surviving)} surviving posts ` +
      `from ${formatNumber(stats.uniqueAuthors || 0)} unique authors • Span: ${datePart} ` +
      `(Tier floor: ${formatNumber(stats.belowWordFloor || 0)}, noise flairs: ${formatNumber(stats.noiseFlairFiltered || 0)}, ` +
      `off-topic: ${formatNumber(stats.noStage1Match || 0)})`;
    dom.parseSummaryLine.classList.remove('hidden');
  }

  /* ---------------- File Ingestion & Persistence ---------------- */

  let configSaveTimer = null;
  function persistConfigToActiveRun() {
    if (!state.activeRunRecord || !ThreadBench.Storage) return;
    clearTimeout(configSaveTimer);
    configSaveTimer = setTimeout(async () => {
      try {
        state.activeRunRecord.config = collectCurrentConfig();
        await ThreadBench.Storage.saveRun(state.activeRunRecord);
      } catch (_err) {
        // Ignore background auto-save failures
      }
    }, 300);
  }

  async function refreshSavedRunsBadge() {
    try {
      const runs = await ThreadBench.Storage.listRuns();
      dom.savedRunsBadge.textContent = String(runs.length);
      return runs;
    } catch (_err) {
      dom.savedRunsBadge.textContent = '0';
      return [];
    }
  }

  function enablePostIngestButtons(hasPosts) {
    dom.btnAutoDetect.disabled = !hasPosts || state.pipelineRunning;
    dom.btnRunPipeline.disabled = !hasPosts || state.pipelineRunning;
  }

  async function ingestFile(file) {
    if (!file) return;
    if (state.parseAbortController) {
      state.parseAbortController.abort();
    }

    state.currentFile = file;
    state.parsedArchive = null;
    dom.btnReparse.disabled = false;
    dom.btnCancelParse.classList.remove('hidden');
    dom.parseProgressWrap.classList.remove('hidden');
    dom.parseProgressBar.style.width = '0%';
    dom.parseProgressPct.textContent = '0%';
    dom.parseProgressLabel.textContent = `Streaming ${file.name}…`;
    setPipelineStage('Parsing Archive', 'pill-active');

    const abortController = new AbortController();
    state.parseAbortController = abortController;

    try {
      const meta = await ThreadBench.Adapters.validateRedditFile(file);
      dom.fileFormatPill.textContent = meta.hint;
      dom.fileFormatPill.className = 'pill pill-active';
      logMessage(`${meta.hint}: "${file.name}" (${formatBytes(file.size)}).`, 'info');

      const fingerprint = ThreadBench.Storage.computeFingerprint(file);
      try {
        const existingRuns = await ThreadBench.Storage.findRunsByFingerprint(fingerprint);
        if (existingRuns.length > 0 && existingRuns[0].pass1CompletedBatches > 0) {
          logMessage(
            `Found a previous saved run (${existingRuns[0].pass1CompletedBatches}/${existingRuns[0].pass1TotalBatches || '?'} batches) for this file in IndexedDB — click "Resume Previous Run" to restore it.`,
            'warn'
          );
        }
      } catch (_err) {
        // Ignore lookup error
      }

      const result = await ThreadBench.Adapters.parseRedditJsonl(
        file,
        {
          bypassStage1: dom.bypassStage1Toggle.checked,
          legacyStage1: dom.legacyStage1Toggle.checked,
          rescueKeywords: state.rescueKeywords,
          signal: abortController.signal
        },
        (prog) => {
          dom.parseProgressBar.style.width = `${prog.pct}%`;
          dom.parseProgressPct.textContent = `${prog.pct}%`;
          dom.parseProgressLabel.textContent = `Streaming ${file.name} (${formatBytes(prog.bytesRead)} / ${formatBytes(prog.totalBytes)})…`;
          updateFunnelKPIs(prog.stats);
        }
      );

      state.parsedArchive = result;
      state.posts = result.posts;
      state.parseStats = result.stats;
      state.pass1Map = new Map();
      state.pass2Map = new Map();
      state.taxonomy = null;
      state.statsDigest = null;
      state.eliteInfo = null;
      state.finalReportText = '';
      dom.eliteMatchCount.textContent = '0';

      if (result.stats.subreddit && !dom.domainContextInput.value.trim()) {
        dom.domainContextInput.value = result.stats.subreddit;
      }

      updateFunnelKPIs(result.stats);
      updateSummaryLine(file.name, file.size, result.stats);
      renderPreviewTable();
      renderHighSignalFlairs(result.stats.highSignalFlairs);
      dom.previewDrawer.open = true;

      const runId = state.activeRunId && state.activeRunRecord?.fileFingerprint === fingerprint
        ? state.activeRunId
        : ThreadBench.Storage.createRunId('tb');

      const runRecord = {
        runId,
        fileName: file.name,
        fileSize: file.size,
        fileFingerprint: fingerprint,
        sourceType: 'reddit_jsonl',
        status: 'parsed',
        config: collectCurrentConfig(),
        parseStats: result.stats,
        pass1TotalBatches: 0,
        pass1CompletedBatches: 0,
        pass2TotalBatches: 0,
        pass2CompletedBatches: 0,
        eliteCount: 0,
        taxonomy: null,
        statsDigest: null,
        finalReport: ''
      };

      await ThreadBench.Storage.saveRun(runRecord);
      await ThreadBench.Storage.replacePosts(runId, result.posts);

      state.activeRunId = runId;
      state.activeRunRecord = runRecord;
      await refreshSavedRunsBadge();

      dom.parseProgressLabel.textContent = `Completed streaming ${file.name}`;
      dom.fileFormatPill.className = 'pill pill-ok';
      setPipelineStage('Parsed & Checkpointed', 'pill-ok');
      enablePostIngestButtons(result.posts.length > 0);
      setPipelineProgress(0, `${formatNumber(result.posts.length)} Stage-1 posts ready (${formatNumber(result.stats.bucketACount)} progress, ${formatNumber(result.stats.bucketBCount)} stall).`);

      logMessage(
        `Ingest complete: ${formatNumber(result.stats.totalScanned)} scanned -> ` +
        `${formatNumber(result.stats.bucketACount)} Bucket A + ${formatNumber(result.stats.bucketBCount)} Bucket B surviving. Saved checkpoint ${runId}.`,
        'ok'
      );
    } catch (err) {
      if (err && err.name === 'AbortError') {
        logMessage('Archive parsing cancelled by user.', 'warn');
        setPipelineStage('Cancelled', 'pill-warn');
      } else {
        logMessage(`Parse error: ${err?.message || err}`, 'err');
        dom.fileFormatPill.textContent = 'Parse Error';
        dom.fileFormatPill.className = 'pill pill-warn';
        setPipelineStage('Error', 'pill-warn');
      }
    } finally {
      state.parseAbortController = null;
      dom.btnCancelParse.classList.add('hidden');
    }
  }

  function initUploadControls() {
    dom.btnBrowseFile.addEventListener('click', (e) => {
      e.stopPropagation();
      dom.fileInput.click();
    });

    dom.dropzone.addEventListener('click', () => {
      dom.fileInput.click();
    });

    dom.dropzone.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        dom.fileInput.click();
      }
    });

    dom.fileInput.addEventListener('change', () => {
      const file = dom.fileInput.files && dom.fileInput.files[0];
      if (file) ingestFile(file);
    });

    ['dragenter', 'dragover'].forEach((evtName) => {
      dom.dropzone.addEventListener(evtName, (e) => {
        e.preventDefault();
        e.stopPropagation();
        dom.dropzone.classList.add('drag-over');
      });
    });

    ['dragleave', 'drop'].forEach((evtName) => {
      dom.dropzone.addEventListener(evtName, (e) => {
        e.preventDefault();
        e.stopPropagation();
        dom.dropzone.classList.remove('drag-over');
      });
    });

    dom.dropzone.addEventListener('drop', (e) => {
      const file = e.dataTransfer?.files && e.dataTransfer.files[0];
      if (file) ingestFile(file);
    });

    dom.btnReparse.addEventListener('click', () => {
      if (state.currentFile) ingestFile(state.currentFile);
    });

    dom.btnCancelParse.addEventListener('click', () => {
      if (state.parseAbortController) state.parseAbortController.abort();
    });

    document.querySelectorAll('[data-bucket-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('[data-bucket-filter]').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        state.bucketFilter = btn.getAttribute('data-bucket-filter') || 'all';
        renderPreviewTable();
      });
    });
  }

  /* ---------------- Chart.js Visualizations & Outputs ---------------- */

  function destroyCharts() {
    for (const key of Object.keys(state.chartInstances)) {
      try {
        state.chartInstances[key]?.destroy();
      } catch (_ignore) {
        // Ignore chart destroy cleanup
      }
    }
    state.chartInstances = {};
  }

  function renderCharts(digest) {
    if (!digest || typeof global.Chart !== 'function') {
      dom.chartsGrid.classList.add('hidden');
      return;
    }

    destroyCharts();
    dom.chartsGrid.classList.remove('hidden');

    const isLight = document.documentElement.getAttribute('data-theme') === 'light';
    const textColor = isLight ? '#334155' : '#cbd5e1';
    const gridColor = isLight ? 'rgba(148, 163, 184, 0.25)' : 'rgba(148, 163, 184, 0.14)';

    const baseScaleOpts = {
      ticks: { color: textColor },
      grid: { color: gridColor }
    };

    // Chart 1: Sentiment Across Tiers (All Reports vs Repeat Authors)
    const tiers = digest.tier_breakdown || [];
    state.chartInstances.sentiment = new global.Chart($('chart-sentiment-tiers'), {
      type: 'line',
      data: {
        labels: tiers.map((t) => `${t.tier_label} (n=${t.n_reports})`),
        datasets: [
          {
            label: 'All Reports (Mean Sentiment)',
            data: tiers.map((t) => t.mean_sentiment_all),
            borderColor: '#6366f1',
            backgroundColor: 'rgba(99, 102, 241, 0.18)',
            tension: 0.25,
            spanGaps: true
          },
          {
            label: 'Repeat Authors (2+ Posts)',
            data: tiers.map((t) => t.mean_sentiment_repeat),
            borderColor: '#10b981',
            backgroundColor: 'rgba(16, 185, 129, 0.18)',
            borderDash: [5, 4],
            tension: 0.25,
            spanGaps: true
          }
        ]
      },
      options: {
        responsive: true,
        plugins: { legend: { labels: { color: textColor } } },
        scales: {
          x: baseScaleOpts,
          y: { ...baseScaleOpts, min: 1, max: 10, title: { display: true, text: 'Sentiment (1–10)', color: textColor } }
        }
      }
    });

    // Chart 2: Method & Stack Comparison
    const mc = digest.method_comparison || {};
    const methodLabels = [];
    const methodVals = [];
    if (mc.single_method_purists?.n_authors) {
      methodLabels.push(`Single-Method Purists (n=${mc.single_method_purists.n_authors})`);
      methodVals.push(mc.single_method_purists.mean_sentiment);
    }
    if (mc.supplemented_stack?.n_authors) {
      methodLabels.push(`Supplemented Stack (n=${mc.supplemented_stack.n_authors})`);
      methodVals.push(mc.supplemented_stack.mean_sentiment);
    }
    for (const m of (mc.top_primary_methods || []).slice(0, 4)) {
      methodLabels.push(`${m.method} (n=${m.n_authors})`);
      methodVals.push(m.mean_sentiment);
    }

    state.chartInstances.methods = new global.Chart($('chart-methods'), {
      type: 'bar',
      data: {
        labels: methodLabels,
        datasets: [{
          label: 'Mean Sentiment (1–10)',
          data: methodVals,
          backgroundColor: ['#6366f1', '#10b981', '#8b5cf6', '#3b82f6', '#06b6d4', '#f59e0b']
        }]
      },
      options: {
        responsive: true,
        plugins: { legend: { display: false } },
        scales: {
          x: baseScaleOpts,
          y: { ...baseScaleOpts, min: 0, max: 10 }
        }
      }
    });

    // Chart 3: Median Timeline Across Tiers
    state.chartInstances.timelines = new global.Chart($('chart-timelines'), {
      type: 'bar',
      data: {
        labels: tiers.map((t) => t.tier_label),
        datasets: [{
          label: 'Median Months Reported',
          data: tiers.map((t) => t.median_duration_months),
          backgroundColor: 'rgba(139, 92, 246, 0.72)',
          borderColor: '#8b5cf6',
          borderWidth: 1
        }]
      },
      options: {
        responsive: true,
        plugins: { legend: { labels: { color: textColor } } },
        scales: {
          x: baseScaleOpts,
          y: { ...baseScaleOpts, beginAtZero: true, title: { display: true, text: 'Months', color: textColor } }
        }
      }
    });

    // Chart 4: Top Elite Struggles & Bucket B Stall Drivers
    const eliteStruggles = (digest.elite_cohort_deep_dive?.remaining_struggles || []).slice(0, 5);
    const stallDrivers = (digest.stall_and_recovery?.top_stall_reasons || []).slice(0, 4);
    const combinedLabels = [
      ...eliteStruggles.map((s) => `Elite Struggle: ${s.label}`),
      ...stallDrivers.map((s) => `Stall Driver: ${s.label}`)
    ];
    const combinedValues = [
      ...eliteStruggles.map((s) => s.pct),
      ...stallDrivers.map((s) => s.pct)
    ];
    const combinedColors = [
      ...eliteStruggles.map(() => 'rgba(99, 102, 241, 0.75)'),
      ...stallDrivers.map(() => 'rgba(245, 158, 11, 0.78)')
    ];

    state.chartInstances.struggles = new global.Chart($('chart-struggles-stalls'), {
      type: 'bar',
      data: {
        labels: combinedLabels,
        datasets: [{
          label: '% of Cohort',
          data: combinedValues,
          backgroundColor: combinedColors
        }]
      },
      options: {
        indexAxis: 'y',
        responsive: true,
        plugins: { legend: { display: false } },
        scales: {
          x: { ...baseScaleOpts, beginAtZero: true, max: 100, title: { display: true, text: '% Share', color: textColor } },
          y: baseScaleOpts
        }
      }
    });
  }

  function renderOutputs({ reportText, statsDigest }) {
    state.finalReportText = reportText || '';
    state.statsDigest = statsDigest || null;

    if (reportText) {
      dom.plaintextReport.value = reportText;
      dom.renderedReport.innerHTML = ThreadBench.Reporter
        ? ThreadBench.Reporter.renderMarkdownToHtml(reportText)
        : `<pre>${escapeHtml(reportText)}</pre>`;
    }

    if (statsDigest) {
      renderCharts(statsDigest);
    }

    const hasReport = Boolean(reportText && reportText.length > 0);
    const hasExtractions = state.pass1Map.size > 0;
    dom.btnCopyReport.disabled = !hasReport;
    dom.btnDownloadMd.disabled = !hasReport;
    dom.btnDownloadCsv.disabled = !hasExtractions;
    dom.btnDownloadCsvParts.disabled = !hasExtractions;
  }

  /* ---------------- Pipeline Execution (Phase 2) ---------------- */

  async function runAutoDetect() {
    const apiKey = getApiKey();
    if (!apiKey) {
      logMessage('Please enter your Google AI Studio Gemini API key in Step 1 first.', 'warn');
      dom.apiKeyInput.focus();
      return;
    }
    if (!state.posts.length) {
      logMessage('Upload a Reddit .jsonl file first so ThreadBench can sample 50 posts.', 'warn');
      return;
    }

    ThreadBench.Gemini.resetOutageRecovery();
    const selectedModel = dom.modelSelect.value || 'auto_waterfall';
    const modelChain = ThreadBench.Gemini.resolveModelChain({
      extractionModel: selectedModel,
      manualModelOverride: selectedModel !== 'auto_waterfall'
    }, 'bulk');
    const model = modelChain[0];
    const rpmLimit = Number(dom.rpmLimitInput.value) || 15;
    dom.btnAutoDetect.disabled = true;
    setPipelineStage('Auto-Detecting Schema…', 'pill-active');
    logMessage(`Sampling up to 50 posts (1,500 chars each) using ${modelSelectionLabel(selectedModel)} to detect domain metrics…`, 'info');

    try {
      const suggestion = await ThreadBench.Gemini.autoDetectDomainMetrics(state.posts, {
        apiKey,
        model,
        modelChain,
        rpmLimit
      });

      const detectedKeywords = Array.isArray(suggestion.rescue_keywords) ? suggestion.rescue_keywords : [];
      state.rescueKeywords = normalizeRescueKeywords([...state.rescueKeywords, ...detectedKeywords]);
      renderRescueKeywords();
      await applyRescueKeywordsToCurrentParse();

      if (suggestion.domain_context) {
        dom.domainContextInput.value = suggestion.domain_context;
      }
      if (suggestion.recommended_tier_breakpoints) {
        dom.tierBreakpointsInput.value = suggestion.recommended_tier_breakpoints;
      }

      const suggestedMetrics = Array.isArray(suggestion.metrics) ? suggestion.metrics : [];
      if (suggestedMetrics.length > 0) {
        state.metrics = suggestedMetrics.map((m, idx) => ({
          name: sanitizeMetricName(m.name),
          type: m.type || 'number',
          direction: m.direction || 'neutral',
          description: m.description || '',
          isPrimary: sanitizeMetricName(m.name) === sanitizeMetricName(suggestion.recommended_primary_metric) || idx === 0
        }));
        renderMetricsBuilder();
      }

      if (suggestion.elite_cutoff) {
        setEliteMode(suggestion.elite_cutoff.mode === 'custom_rule' ? 'custom_rule' : 'auto_top10');
        if (suggestion.elite_cutoff.mode === 'custom_rule') {
          syncEliteMetricDropdown(sanitizeMetricName(suggestion.elite_cutoff.metric));
          dom.eliteRuleOp.value = suggestion.elite_cutoff.op || '>=';
          dom.eliteRuleValue.value = String(suggestion.elite_cutoff.value || '');
        }
      }

      persistConfigToActiveRun();
      setPipelineStage('Schema Ready', 'pill-ok');
      logMessage(`Auto-Detect populated ${state.metrics.length} metrics for "${dom.domainContextInput.value}".`, 'ok');
    } catch (err) {
      logMessage(`Auto-Detect failed: ${err?.message || err}`, 'err');
      setPipelineStage('Auto-Detect Error', 'pill-warn');
    } finally {
      dom.btnAutoDetect.disabled = state.posts.length === 0;
    }
  }

  async function runFullPipeline() {
    const apiKey = getApiKey();
    if (!apiKey) {
      logMessage('Please enter your Google AI Studio Gemini API key in Step 1 before running extraction.', 'warn');
      dom.apiKeyInput.focus();
      return;
    }
    if (!state.posts.length) {
      logMessage('Please upload a Reddit .jsonl archive first.', 'warn');
      return;
    }

    const config = collectCurrentConfig();
    if (config.eliteMode === 'custom_rule' && (!config.eliteRule.metric || !config.eliteRule.value)) {
      logMessage('Custom Elite Cutoff selected, but Target Value is empty. Enter a value or switch to Auto Top 10%.', 'warn');
      return;
    }

    ThreadBench.Gemini.resetOutageRecovery();
    state.pipelineRunning = true;
    state.pipelineAbortController = new AbortController();
    const signal = state.pipelineAbortController.signal;

    dom.btnRunPipeline.disabled = true;
    dom.btnAutoDetect.disabled = true;
    dom.btnPausePipeline.disabled = false;

    try {
      // Ensure we have a run record
      if (!state.activeRunId) {
        state.activeRunId = ThreadBench.Storage.createRunId('tb');
        state.activeRunRecord = {
          runId: state.activeRunId,
          fileName: state.currentFile?.name || 'reddit_archive.jsonl',
          fileSize: state.currentFile?.size || 0,
          fileFingerprint: state.currentFile ? ThreadBench.Storage.computeFingerprint(state.currentFile) : '',
          sourceType: 'reddit_jsonl',
          status: 'pass1_running',
          config,
          parseStats: state.parseStats || {},
          pass1TotalBatches: Math.ceil(state.posts.length / config.batchSize),
          pass1CompletedBatches: 0,
          pass2TotalBatches: 0,
          pass2CompletedBatches: 0,
          eliteCount: 0
        };
        await ThreadBench.Storage.saveRun(state.activeRunRecord);
        await ThreadBench.Storage.replacePosts(state.activeRunId, state.posts);
      } else {
        state.activeRunRecord.config = config;
        state.activeRunRecord.status = 'pass1_running';
        state.activeRunRecord.pass1TotalBatches = Math.ceil(state.posts.length / config.batchSize);
        await ThreadBench.Storage.saveRun(state.activeRunRecord);
      }

      // Load existing Pass 1 / Pass 2 checkpoints from IndexedDB
      const savedP1 = await ThreadBench.Storage.getExtractions(state.activeRunId, 'pass1');
      state.pass1Map = new Map(savedP1.map((r) => [r.post_id, r]));
      const savedP2 = await ThreadBench.Storage.getExtractions(state.activeRunId, 'pass2');
      state.pass2Map = new Map(savedP2.map((r) => [r.post_id, r]));
      dom.btnDownloadCsv.disabled = state.pass1Map.size === 0;
      dom.btnDownloadCsvParts.disabled = state.pass1Map.size === 0;

      // ---- PASS 1: Batched Extraction ----
      setPipelineStage('Pass 1: Extracting', 'pill-active');
      const remainingP1 = state.posts.length - state.pass1Map.size;
      logMessage(
        `Starting Pass 1 (${modelSelectionLabel(config.extractionModel)}, batch size ${config.batchSize}, ${config.rpmLimit} RPM): ` +
        `${state.pass1Map.size} cached in IndexedDB, ${remainingP1} remaining.`,
        'info'
      );

      state.pass1Map = await ThreadBench.Gemini.runPass1Extraction({
        runId: state.activeRunId,
        posts: state.posts,
        existingMap: state.pass1Map,
        config,
        apiKey,
        signal,
        onLog: logGeminiTelemetry,
        onBatchDone: async (info) => {
          state.pass1Map = new Map(info.resultsMap);
          dom.btnDownloadCsv.disabled = state.pass1Map.size === 0;
          dom.btnDownloadCsvParts.disabled = state.pass1Map.size === 0;
          const pct = (info.completedCount / Math.max(1, info.totalPosts)) * 65;
          setPipelineProgress(
            pct,
            `Pass 1: ${info.completedCount}/${info.totalPosts} posts extracted (batch ${info.completedBatchesAll}/${info.totalBatchesAll})`
          );

          // Live Elite Match Counter update
          const liveElite = ThreadBench.Aggregator.isolateEliteCohort(state.posts, info.resultsMap, config);
          dom.eliteMatchCount.textContent = formatNumber(liveElite.elitePosts.length);

          state.activeRunRecord.pass1CompletedBatches = info.completedBatchesAll;
          state.activeRunRecord.pass1TotalBatches = info.totalBatchesAll;
          state.activeRunRecord.eliteCount = liveElite.elitePosts.length;
          await ThreadBench.Storage.saveRun(state.activeRunRecord);

          logMessage(
            `Pass 1 batch ${info.batchIndex}/${info.pendingBatches} saved (${info.completedCount}/${info.totalPosts} total; live elite matches: ${liveElite.elitePosts.length}).`,
            'info'
          );
        }
      });

      dom.btnDownloadCsv.disabled = state.pass1Map.size === 0;
      dom.btnDownloadCsvParts.disabled = state.pass1Map.size === 0;

      // ---- PASS 2: Elite Cohort Isolation & Deep-Dive ----
      const eliteInfo = ThreadBench.Aggregator.isolateEliteCohort(state.posts, state.pass1Map, config);
      state.eliteInfo = eliteInfo;
      dom.eliteMatchCount.textContent = formatNumber(eliteInfo.elitePosts.length);

      if (eliteInfo.elitePosts.length > 0) {
        setPipelineStage('Pass 2: Elite Deep-Dive', 'pill-active');
        const pass2Model = config.pass2Model || 'auto_waterfall';
        const pass2Config = { ...config, pass2Model };
        const priorPass2Model = state.activeRunRecord.pass2ModelUsed || 'auto_waterfall';
        if (state.pass2Map.size > 0 && priorPass2Model !== pass2Model) {
          logMessage(
            `Pass 2 model changed from ${modelSelectionLabel(priorPass2Model)} to ${modelSelectionLabel(pass2Model)}; rerunning cached deep-dive results.`,
            'warn'
          );
          state.pass2Map = new Map();
        }
        const pass2TotalBatches = Math.ceil(eliteInfo.elitePosts.length / Math.min(20, config.batchSize));
        state.activeRunRecord.status = 'pass2_running';
        state.activeRunRecord.eliteCount = eliteInfo.elitePosts.length;
        state.activeRunRecord.pass2TotalBatches = pass2TotalBatches;
        state.activeRunRecord.pass2ModelUsed = pass2Model;
        await ThreadBench.Storage.saveRun(state.activeRunRecord);

        logMessage(
          `Isolated ${eliteInfo.elitePosts.length} unique Elite Cohort author(s) [${eliteInfo.cutoffDescription}]. Running Pass 2 on ${modelSelectionLabel(pass2Model)}…`,
          'info'
        );

        state.pass2Map = await ThreadBench.Gemini.runPass2EliteDeepDive({
          runId: state.activeRunId,
          elitePosts: eliteInfo.elitePosts,
          existingPass2Map: state.pass2Map,
          config: pass2Config,
          apiKey,
          signal,
          onLog: logGeminiTelemetry,
          onModelUsed: (model) => logMessage(`Pass 2 is using ${model}.`, 'info'),
          onBatchDone: async (info) => {
            const pct = 65 + (info.completedCount / Math.max(1, info.totalPosts)) * 15;
            setPipelineProgress(pct, `Pass 2 Elite Deep-Dive: ${info.completedCount}/${info.totalPosts} elite authors`);
            state.activeRunRecord.pass2CompletedBatches = info.batchIndex;
            await ThreadBench.Storage.saveRun(state.activeRunRecord);
          }
        });
      } else {
        logMessage('0 unique authors matched the Elite Cohort rule; skipping Pass-2 Deep-Dive.', 'warn');
      }

      // ---- PASS 3: Taxonomy Clustering ----
      setPipelineStage('Clustering Tags', 'pill-active');
      setPipelineProgress(83, 'Normalizing free-text struggles, advice, regrets & stall reasons…');
      logMessage('Running taxonomy clustering pass across extracted reason/struggle/advice tags…', 'info');

      state.taxonomy = await ThreadBench.Gemini.clusterReasonTags({
        pass1List: Array.from(state.pass1Map.values()),
        pass2List: Array.from(state.pass2Map.values()),
        config,
        apiKey,
        signal
      });
      state.activeRunRecord.taxonomy = state.taxonomy;
      await ThreadBench.Storage.saveRun(state.activeRunRecord);

      // ---- PASS 4: Deterministic Math Engine ----
      setPipelineStage('Computing Stats Digest', 'pill-active');
      setPipelineProgress(90, 'Computing deterministic medians, survivor bias & correlations…');
      const aggResult = ThreadBench.Aggregator.computeStatsDigest({
        posts: state.posts,
        pass1Map: state.pass1Map,
        pass2Map: state.pass2Map,
        taxonomy: state.taxonomy,
        config,
        parseStats: state.parseStats || {}
      });
      state.statsDigest = aggResult.statsDigest;
      state.eliteInfo = aggResult.eliteInfo;
      logMessage(
        `Stats Digest computed: ${aggResult.statsDigest.dataset_summary.validation.valid_progress_reports} valid progress, ` +
        `${aggResult.statsDigest.dataset_summary.validation.valid_stall_reports} valid stalls, ` +
        `${aggResult.statsDigest.dataset_summary.authors.repeat_authors_2plus} repeat authors.`,
        'ok'
      );

      // ---- PASS 5: Narrative Writer ----
      setPipelineStage('Writing Report', 'pill-active');
      const writerModel = config.pass2Model || 'auto_waterfall';
      const useWriterWaterfall = writerModel === 'auto_waterfall';
      const reportConfig = {
        ...config,
        extractionModel: useWriterWaterfall ? config.extractionModel : writerModel,
        manualModelOverride: !useWriterWaterfall,
        upgradeWriterToNeon: useWriterWaterfall
      };
      setPipelineProgress(94, `Generating narrative report via ${modelSelectionLabel(writerModel)}…`);
      logMessage(`Generating community meta-analysis narrative via ${modelSelectionLabel(writerModel)}…`, 'info');

      const reportOut = await ThreadBench.Reporter.generateReport({
        statsDigest: aggResult.statsDigest,
        notableQuotes: aggResult.notableQuotes,
        config: reportConfig,
        apiKey,
        signal,
        onModelUsed: (model) => logMessage(`Report writer is using ${model}.`, 'info')
      });
      (reportOut.validationWarnings || []).forEach((warning) => {
        logMessage(`Reddit Post Maker output check: ${warning}`, 'warn');
      });

      state.activeRunRecord.status = 'complete';
      state.activeRunRecord.statsDigest = aggResult.statsDigest;
      state.activeRunRecord.finalReport = reportOut.reportText;
      await ThreadBench.Storage.saveRun(state.activeRunRecord);
      await refreshSavedRunsBadge();

      renderOutputs({
        reportText: reportOut.reportText,
        statsDigest: aggResult.statsDigest
      });

      setPipelineProgress(100, `Analysis complete (${reportOut.modelUsed})`);
      setPipelineStage('Complete', 'pill-ok');
      logMessage(`Full report generated successfully with ${reportOut.modelUsed}. Ready to export (.txt / .md / .csv).`, 'ok');
    } catch (err) {
      if (err && err.name === 'AbortError') {
        if (state.activeRunRecord) {
          state.activeRunRecord.status = 'paused';
          await ThreadBench.Storage.saveRun(state.activeRunRecord).catch(() => {});
        }
        setPipelineStage('Paused (Saved)', 'pill-warn');
        logMessage('Pipeline paused cleanly. Completed batches are saved in IndexedDB — click Run or Resume Previous Run to continue.', 'warn');
      } else {
        if (err instanceof ThreadBench.Gemini.ModelQuotaError && state.activeRunRecord) {
          state.activeRunRecord.status = 'paused';
          try {
            await ThreadBench.Storage.saveRun(state.activeRunRecord);
          } catch (saveErr) {
            logMessage(`Could not save paused checkpoint status: ${saveErr?.message || saveErr}`, 'err');
          }
        }
        setPipelineStage('Error', 'pill-warn');
        logMessage(`Pipeline error: ${err?.message || err}`, 'err');
      }
    } finally {
      state.pipelineRunning = false;
      state.pipelineAbortController = null;
      dom.btnPausePipeline.disabled = true;
      enablePostIngestButtons(state.posts.length > 0);
      await refreshSavedRunsBadge();
    }
  }

  /* ---------------- Saved Runs Modal ---------------- */

  async function openRunsModal() {
    dom.runsModal.classList.remove('hidden');
    dom.runsList.innerHTML = '<p class="muted-text">Loading saved runs from IndexedDB…</p>';

    try {
      const runs = await ThreadBench.Storage.listRuns();
      dom.savedRunsBadge.textContent = String(runs.length);

      if (runs.length === 0) {
        dom.runsList.innerHTML = '<div class="summary-line">No saved runs in IndexedDB yet. Upload a Reddit .jsonl archive to create a checkpoint automatically.</div>';
        return;
      }

      dom.runsList.innerHTML = '';
      for (const run of runs) {
        const item = document.createElement('div');
        item.className = 'run-item';
        const updatedStr = run.updatedAt ? new Date(run.updatedAt).toLocaleString() : '—';
        const stats = run.parseStats || {};
        const totalSurviving = (stats.bucketACount || 0) + (stats.bucketBCount || 0);
        const batchInfo = run.pass1TotalBatches
          ? `Pass 1: ${run.pass1CompletedBatches || 0}/${run.pass1TotalBatches} batches`
          : 'Stage-1 parsed';

        item.innerHTML = `
          <div class="run-item-meta">
            <h4>${escapeHtml(run.fileName || run.runId)}</h4>
            <p>
              ${escapeHtml(stats.subreddit || 'Reddit JSONL')} • ${formatBytes(run.fileSize || 0)} •
              ${formatNumber(totalSurviving)} posts (${formatNumber(stats.bucketACount || 0)} A / ${formatNumber(stats.bucketBCount || 0)} B)
            </p>
            <p>Status: <strong>${escapeHtml(run.status || 'parsed')}</strong> • ${escapeHtml(batchInfo)} • Saved ${escapeHtml(updatedStr)}</p>
          </div>
          <div class="run-item-actions">
            <button type="button" class="btn btn-primary btn-sm" data-action="load">Load / Resume</button>
            <button type="button" class="btn btn-danger btn-sm" data-action="delete">Delete</button>
          </div>
        `;

        item.querySelector('[data-action="load"]').addEventListener('click', async () => {
          await loadSavedRun(run.runId);
          closeRunsModal();
        });

        item.querySelector('[data-action="delete"]').addEventListener('click', async () => {
          await ThreadBench.Storage.deleteRun(run.runId);
          if (state.activeRunId === run.runId) {
            state.activeRunId = null;
            state.activeRunRecord = null;
          }
          logMessage(`Deleted saved run ${run.runId}.`, 'info');
          openRunsModal();
        });

        dom.runsList.appendChild(item);
      }
    } catch (err) {
      dom.runsList.innerHTML = `<div class="summary-line">IndexedDB error: ${escapeHtml(err?.message || err)}</div>`;
    }
  }

  async function loadSavedRun(runId) {
    try {
      const run = await ThreadBench.Storage.getRun(runId);
      if (!run) {
        logMessage(`Saved run ${runId} was not found.`, 'warn');
        return;
      }

      const [posts, savedP1, savedP2] = await Promise.all([
        ThreadBench.Storage.getPosts(runId),
        ThreadBench.Storage.getExtractions(runId, 'pass1'),
        ThreadBench.Storage.getExtractions(runId, 'pass2')
      ]);

      state.activeRunId = runId;
      state.activeRunRecord = run;
      state.parsedArchive = null;
      state.posts = posts;
      state.parseStats = run.parseStats || null;
      state.pass1Map = new Map(savedP1.map((r) => [r.post_id, r]));
      state.pass2Map = new Map(savedP2.map((r) => [r.post_id, r]));
      state.taxonomy = run.taxonomy || null;

      restoreConfigToUI(run.config);
      updateFunnelKPIs(run.parseStats || {});
      updateSummaryLine(run.fileName || runId, run.fileSize || 0, run.parseStats);
      renderHighSignalFlairs(run.parseStats?.highSignalFlairs);
      renderPreviewTable();
      dom.previewDrawer.open = true;

      dom.fileFormatPill.textContent = `Restored: ${run.parseStats?.subreddit || 'Reddit (.jsonl)'}`;
      dom.fileFormatPill.className = 'pill pill-ok';
      dom.eliteMatchCount.textContent = formatNumber(run.eliteCount || 0);
      enablePostIngestButtons(posts.length > 0);
      setPipelineStage(`Loaded (${run.status || 'parsed'})`, 'pill-ok');

      if (run.finalReport && run.statsDigest) {
        renderOutputs({ reportText: run.finalReport, statsDigest: run.statsDigest });
        setPipelineProgress(100, `Restored completed analysis for "${run.fileName}".`);
      } else {
        destroyCharts();
        dom.chartsGrid.classList.add('hidden');
        dom.plaintextReport.value = '';
        dom.renderedReport.innerHTML = '<div class="empty-report">Run or resume the extraction pipeline to generate the report.</div>';
        dom.btnDownloadCsv.disabled = state.pass1Map.size === 0;
        dom.btnDownloadCsvParts.disabled = state.pass1Map.size === 0;
        const pct = posts.length > 0 ? Math.round((state.pass1Map.size / posts.length) * 65) : 0;
        setPipelineProgress(pct, `Restored ${formatNumber(posts.length)} posts (${formatNumber(state.pass1Map.size)} Pass-1 cached).`);
      }

      logMessage(
        `Restored saved run "${run.fileName}" (${formatNumber(posts.length)} posts, ${formatNumber(state.pass1Map.size)} Pass-1 extractions cached).`,
        'ok'
      );
    } catch (err) {
      logMessage(`Failed to restore run: ${err?.message || err}`, 'err');
    }
  }

  function closeRunsModal() {
    dom.runsModal.classList.add('hidden');
  }

  function initRunsModal() {
    dom.btnOpenRuns.addEventListener('click', openRunsModal);
    dom.btnResumeLatest.addEventListener('click', openRunsModal);
    dom.btnCloseRuns.addEventListener('click', closeRunsModal);
    dom.btnCloseRunsFooter.addEventListener('click', closeRunsModal);

    dom.runsModal.addEventListener('click', (e) => {
      if (e.target === dom.runsModal) closeRunsModal();
    });

    dom.btnWipeAllRuns.addEventListener('click', async () => {
      await ThreadBench.Storage.clearAll();
      state.activeRunId = null;
      state.activeRunRecord = null;
      await refreshSavedRunsBadge();
      openRunsModal();
      logMessage('Cleared all saved runs from IndexedDB.', 'warn');
    });
  }

  /* ---------------- Output Tabs & File Downloads ---------------- */

  function triggerDownload(filename, content, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function getExportSlug() {
    const raw = (state.parseStats?.subreddit || dom.domainContextInput.value || 'threadbench_report')
      .toLowerCase()
      .replace(/^r\//, '')
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '');
    return raw || 'threadbench';
  }

  const CSV_PART_MAX_BYTES = 45 * 1000 * 1000;
  const CSV_TOTAL_MAX_BYTES = 144 * 1000 * 1000;

  function getCsvRecordRanges(csvText) {
    const records = [];
    let start = 0;
    let inQuotes = false;

    for (let i = 0; i < csvText.length; i++) {
      if (csvText[i] === '"') {
        if (inQuotes && csvText[i + 1] === '"') {
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (!inQuotes && (csvText[i] === '\r' || csvText[i] === '\n')) {
        let end = i + 1;
        if (csvText[i] === '\r' && csvText[i + 1] === '\n') {
          end++;
          i++;
        }
        records.push([start, end]);
        start = end;
      }
    }

    if (inQuotes) {
      throw new Error('Cannot split the checkpoint CSV because it contains an unterminated quoted field.');
    }
    if (start < csvText.length) records.push([start, csvText.length]);
    return records;
  }

  function splitCsvIntoParts(csvText) {
    const records = getCsvRecordRanges(csvText);
    if (records.length === 0) return [];

    const header = `\uFEFF${csvText.slice(records[0][0], records[0][1])}`;
    const headerBytes = new Blob([header]).size;

    const parts = [];
    let content = header;
    let contentBytes = headerBytes;
    let hasRows = false;

    for (let i = 1; i < records.length; i++) {
      const [start, end] = records[i];
      const row = csvText.slice(start, end);
      const rowBytes = new Blob([row]).size;

      if (rowBytes + headerBytes > CSV_PART_MAX_BYTES) {
        throw new Error('A single CSV record is larger than the 45 MB maximum and cannot be split safely.');
      }

      if (hasRows && contentBytes + rowBytes > CSV_PART_MAX_BYTES) {
        parts.push(content);
        content = header;
        contentBytes = headerBytes;
        hasRows = false;
      }

      content += row;
      contentBytes += rowBytes;
      hasRows = true;
    }

    if (hasRows || parts.length === 0) parts.push(content);
    if (parts.length > 3) {
      throw new Error('This CSV needs more than three parts at the 45 MB maximum, exceeding the three-file ChatGPT Free limit.');
    }
    return parts;
  }

  async function buildCheckpointCsv() {
    const [savedP1, savedP2] = state.activeRunId
      ? await Promise.all([
        ThreadBench.Storage.getExtractions(state.activeRunId, 'pass1'),
        ThreadBench.Storage.getExtractions(state.activeRunId, 'pass2')
      ])
      : [Array.from(state.pass1Map.values()), Array.from(state.pass2Map.values())];
    const pass1Map = new Map(savedP1.map((record) => [record.post_id, record]));
    const pass2Map = new Map(savedP2.map((record) => [record.post_id, record]));
    if (pass1Map.size === 0) return null;

    const config = collectCurrentConfig();
    return ThreadBench.Aggregator.buildCsvExport({
      posts: state.posts,
      pass1Map,
      pass2Map,
      eliteAuthorSet: state.eliteInfo?.eliteAuthorSet || new Set(),
      config,
      checkpointMetadata: {
        fileName: state.activeRunRecord?.fileName || state.currentFile?.name || 'reddit_archive.jsonl',
        fileSize: state.activeRunRecord?.fileSize || state.currentFile?.size || 0,
        parseStats: state.parseStats || {},
        config,
        eliteCount: state.eliteInfo?.elitePosts?.length || state.activeRunRecord?.eliteCount || 0
      }
    });
  }

  async function importCheckpointCsv(file) {
    if (state.pipelineRunning || state.parseAbortController) {
      throw new Error('Wait for or pause the active pipeline/file parse before importing a checkpoint.');
    }

    const checkpoint = ThreadBench.Aggregator.parseCheckpointCsv(await file.text());
    const metadata = checkpoint.metadata;
    const importedConfig = metadata.config;
    restoreConfigToUI(importedConfig);
    const config = collectCurrentConfig();
    const runId = ThreadBench.Storage.createRunId('tb_import');
    const parseStats = metadata.parseStats || {};
    const batchSize = config.batchSize;
    const pass1Map = new Map(checkpoint.pass1.map((record) => [String(record.post_id), record]));
    const pass2Map = new Map(checkpoint.pass2.map((record) => [String(record.post_id), record]));
    const pass1TotalBatches = Math.ceil(checkpoint.posts.length / batchSize);
    const pass2TotalBatches = Math.ceil((metadata.eliteCount || checkpoint.pass2.length) / batchSize);
    const runRecord = {
      runId,
      fileName: metadata.fileName || file.name,
      fileSize: Number(metadata.fileSize) || file.size,
      fileFingerprint: '',
      sourceType: 'reddit_checkpoint_csv',
      importedFromCsv: true,
      status: 'paused',
      config,
      parseStats,
      pass1TotalBatches,
      pass1CompletedBatches: Math.min(pass1TotalBatches, Math.ceil(pass1Map.size / batchSize)),
      pass2TotalBatches,
      pass2CompletedBatches: Math.min(pass2TotalBatches, Math.ceil(pass2Map.size / batchSize)),
      eliteCount: Number(metadata.eliteCount) || pass2Map.size
    };

    await ThreadBench.Storage.replacePosts(runId, checkpoint.posts);
    await ThreadBench.Storage.saveExtractions(runId, 'pass1', checkpoint.pass1);
    await ThreadBench.Storage.saveExtractions(runId, 'pass2', checkpoint.pass2);
    await ThreadBench.Storage.saveRun(runRecord);

    state.activeRunId = runId;
    state.activeRunRecord = runRecord;
    state.currentFile = null;
    state.posts = checkpoint.posts;
    state.parseStats = parseStats;
    state.pass1Map = pass1Map;
    state.pass2Map = pass2Map;
    state.taxonomy = null;
    state.statsDigest = null;
    state.finalReportText = '';
    state.eliteInfo = ThreadBench.Aggregator.isolateEliteCohort(state.posts, state.pass1Map, config);

    updateFunnelKPIs(parseStats);
    updateSummaryLine(runRecord.fileName, runRecord.fileSize, parseStats);
    renderPreviewTable();
    dom.previewDrawer.open = true;
    dom.fileInput.value = '';
    dom.btnReparse.disabled = true;
    dom.btnCancelParse.classList.add('hidden');
    dom.parseProgressWrap.classList.add('hidden');
    dom.fileFormatPill.textContent = `Checkpoint imported: ${checkpoint.posts.length.toLocaleString()} posts`;
    dom.fileFormatPill.className = 'pill pill-ok';
    dom.eliteMatchCount.textContent = formatNumber(state.eliteInfo.elitePosts.length);
    dom.btnDownloadCsv.disabled = pass1Map.size === 0;
    dom.btnDownloadCsvParts.disabled = pass1Map.size === 0;
    dom.btnCopyReport.disabled = true;
    dom.btnDownloadMd.disabled = true;
    dom.plaintextReport.value = '';
    dom.renderedReport.innerHTML = '<div class="empty-report">Checkpoint imported. Run the pipeline to regenerate the report.</div>';
    dom.chartsGrid.classList.add('hidden');
    enablePostIngestButtons(checkpoint.posts.length > 0);
    setPipelineProgress(0, 'Checkpoint imported — click Run to continue the analysis.');
    setPipelineStage('Checkpoint Imported', 'pill-ok');
    await refreshSavedRunsBadge();
    logMessage(
      `Imported checkpoint CSV with ${checkpoint.posts.length.toLocaleString()} posts, ` +
      `${pass1Map.size.toLocaleString()} Pass-1 records, and ${pass2Map.size.toLocaleString()} Pass-2 records. Click Run to continue.`,
      'ok'
    );
  }

  function initOutputAndExports() {
    document.querySelectorAll('[data-output-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.getAttribute('data-output-tab');
        document.querySelectorAll('[data-output-tab]').forEach((b) => {
          const active = b.getAttribute('data-output-tab') === target;
          b.classList.toggle('active', active);
          b.setAttribute('aria-selected', active ? 'true' : 'false');
        });
        $('tab-rendered').classList.toggle('active', target === 'rendered');
        $('tab-plaintext').classList.toggle('active', target === 'plaintext');
      });
    });

    dom.btnCopyReport.addEventListener('click', async () => {
      if (!state.finalReportText) return;
      try {
        await navigator.clipboard.writeText(state.finalReportText);
        const orig = dom.btnCopyReport.textContent;
        dom.btnCopyReport.textContent = 'Copied!';
        setTimeout(() => { dom.btnCopyReport.textContent = orig; }, 1500);
      } catch (_err) {
        dom.plaintextReport.value = state.finalReportText;
        dom.plaintextReport.select();
        dom.plaintextReport.setSelectionRange(0, state.finalReportText.length);
        document.execCommand('copy');
      }
    });

    dom.btnDownloadMd.addEventListener('click', () => {
      if (!state.finalReportText) return;
      triggerDownload(`${getExportSlug()}_meta_analysis.md`, state.finalReportText, 'text/markdown;charset=utf-8');
    });

    dom.btnDownloadCsv.addEventListener('click', async () => {
      try {
        const csv = await buildCheckpointCsv();
        if (csv) triggerDownload(`${getExportSlug()}_dataset.csv`, '\uFEFF' + csv, 'text/csv;charset=utf-8');
      } catch (err) {
        logMessage(`Checkpoint CSV export failed: ${err?.message || err}`, 'err');
      }
    });

    dom.btnDownloadCsvParts.addEventListener('click', async () => {
      try {
        const csv = await buildCheckpointCsv();
        if (!csv) return;

        const csvWithBom = `\uFEFF${csv}`;
        const totalBytes = new Blob([csvWithBom]).size;
        if (totalBytes > CSV_TOTAL_MAX_BYTES) {
          const sizeMb = (totalBytes / (1000 * 1000)).toFixed(1);
          const warning = `This CSV is ${sizeMb} MB and will not work with ChatGPT Free's three-file, 45 MB-per-file limit. No split files were downloaded. Use Download Checkpoint CSV to download the complete file instead.`;
          logMessage(warning, 'warn');
          window.alert(warning);
          return;
        }

        let parts;
        try {
          parts = splitCsvIntoParts(csv);
        } catch (err) {
          const warning = `${err?.message || err} No split files were downloaded. Use Download Checkpoint CSV to save the complete file instead.`;
          logMessage(warning, 'warn');
          window.alert(warning);
          return;
        }

        const slug = getExportSlug();
        parts.forEach((part, index) => {
          const suffix = parts.length > 1 ? `_part_${index + 1}_of_${parts.length}` : '_for_chatgpt';
          triggerDownload(`${slug}_dataset${suffix}.csv`, part, 'text/csv;charset=utf-8');
        });
      } catch (err) {
        logMessage(`ChatGPT CSV export failed: ${err?.message || err}`, 'err');
      }
    });

    dom.btnImportCsv.addEventListener('click', () => dom.csvImportInput.click());
    dom.csvImportInput.addEventListener('change', async () => {
      const file = dom.csvImportInput.files?.[0];
      if (!file) return;
      try {
        await importCheckpointCsv(file);
      } catch (err) {
        logMessage(`Checkpoint CSV import failed: ${err?.message || err}`, 'err');
      } finally {
        dom.csvImportInput.value = '';
      }
    });
  }

  function initPipelineButtons() {
    global.addEventListener('threadbench:model-failover', (event) => {
      const failover = event.detail || {};
      if (!failover.fromModel || !failover.toModel) return;

      const limitType = failover.dailyQuota ? 'Daily quota exhausted' : 'Quota/availability limit';
      const message = `${limitType} on ${failover.fromModel} (${failover.reason}); failing over to ${failover.toModel}.`;
      const lastMessage = dom.batchLog.lastElementChild?.querySelector('.log-msg')?.textContent;
      if (lastMessage !== message) logMessage(message, 'warn');
    });

    dom.btnClearLog.addEventListener('click', () => {
      dom.batchLog.innerHTML = '';
    });

    dom.btnAutoDetect.addEventListener('click', runAutoDetect);
    dom.btnRunPipeline.addEventListener('click', runFullPipeline);
    dom.btnPausePipeline.addEventListener('click', () => {
      if (state.pipelineAbortController) {
        state.pipelineAbortController.abort();
      }
    });
  }

  /* ---------------- Bootstrap ---------------- */

  function initPageNavigation() {
    const tabs = Array.from(document.querySelectorAll('[data-page-tab]'));
    const panels = Array.from(document.querySelectorAll('[data-page-panel]'));

    tabs.forEach((tab) => {
      tab.addEventListener('click', () => {
        const target = tab.getAttribute('data-page-tab');
        tabs.forEach((pageTab) => {
          const active = pageTab === tab;
          pageTab.classList.toggle('active', active);
          pageTab.setAttribute('aria-selected', String(active));
        });
        panels.forEach((panel) => {
          const active = panel.getAttribute('data-page-panel') === target;
          panel.hidden = !active;
          panel.classList.toggle('active', active);
        });
      });
    });
  }

  function initExamples() {
    const renderMarkdown = ThreadBench.Reporter.renderMarkdownToHtml;
    [
      ['example-chess-source', 'example-chess-content'],
      ['example-duolingo-source', 'example-duolingo-content']
    ].forEach(([sourceId, targetId]) => {
      const source = document.getElementById(sourceId);
      const target = document.getElementById(targetId);
      target.innerHTML = renderMarkdown(source.textContent);
    });
  }

  async function init() {
    initPageNavigation();
    initExamples();
    cacheDom();
    initTheme();
    initApiControls();
    initUploadControls();
    initSchemaConfigurator();
    initRunsModal();
    initOutputAndExports();
    initPipelineButtons();

    await refreshSavedRunsBadge();
    logMessage('ThreadBench initialized (Reddit-only pipeline ready). Upload mock-data/sample_chess_reddit.jsonl or mock-data/sample_fitness_reddit.jsonl to run end-to-end.', 'info');
  }

  ThreadBench.AppState = state;
  ThreadBench.collectCurrentConfig = collectCurrentConfig;
  ThreadBench.logMessage = logMessage;

  document.addEventListener('DOMContentLoaded', init);
})(window);
