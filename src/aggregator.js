(function (global) {
  'use strict';

  const ThreadBench = (global.ThreadBench = global.ThreadBench || {});

  /* ---------------- Deterministic Math Helpers ---------------- */

  function toFinite(val) {
    if (val === null || val === undefined || val === '') return null;
    const n = Number(val);
    return Number.isFinite(n) ? n : null;
  }

  function round(val, decimals = 1) {
    if (val === null || val === undefined || !Number.isFinite(val)) return null;
    const factor = Math.pow(10, decimals);
    return Math.round(val * factor) / factor;
  }

  function mean(arr) {
    if (!arr || arr.length === 0) return null;
    let sum = 0;
    for (let i = 0; i < arr.length; i++) sum += arr[i];
    return sum / arr.length;
  }

  function median(arr) {
    if (!arr || arr.length === 0) return null;
    const sorted = arr.slice().sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 0
      ? (sorted[mid - 1] + sorted[mid]) / 2
      : sorted[mid];
  }

  function stdDev(arr) {
    if (!arr || arr.length < 2) return null;
    const m = mean(arr);
    let sq = 0;
    for (let i = 0; i < arr.length; i++) {
      const d = arr[i] - m;
      sq += d * d;
    }
    return Math.sqrt(sq / arr.length);
  }

  function quantile(sortedAsc, p) {
    if (!sortedAsc || sortedAsc.length === 0) return null;
    if (sortedAsc.length === 1) return sortedAsc[0];
    const idx = (sortedAsc.length - 1) * p;
    const lo = Math.floor(idx);
    const hi = Math.ceil(idx);
    if (lo === hi) return sortedAsc[lo];
    return sortedAsc[lo] + (sortedAsc[hi] - sortedAsc[lo]) * (idx - lo);
  }

  function pct(part, total, decimals = 1) {
    if (!total || total <= 0) return 0;
    return round((part / total) * 100, decimals);
  }

  function linearRegression(xs, ys) {
    const n = Math.min(xs.length, ys.length);
    if (n < 3) return null;
    const mx = mean(xs);
    const my = mean(ys);
    let num = 0;
    let denX = 0;
    let denY = 0;
    for (let i = 0; i < n; i++) {
      const dx = xs[i] - mx;
      const dy = ys[i] - my;
      num += dx * dy;
      denX += dx * dx;
      denY += dy * dy;
    }
    if (denX === 0) return null;
    const slope = num / denX;
    const r = denY > 0 ? num / Math.sqrt(denX * denY) : 0;
    return { slope, r, n };
  }

  function mapTag(taxonomy, category, rawTag) {
    const cleaned = String(rawTag || '').trim();
    if (!cleaned) return '';
    const norm = cleaned.toLowerCase();
    const mapped = taxonomy?.[category]?.[norm];
    if (mapped) return mapped;
    return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
  }

  function tallyTags(records, field, taxonomy, denominator) {
    const counts = new Map();
    for (const rec of records) {
      const arr = Array.isArray(rec?.[field]) ? rec[field] : [];
      const seenInRecord = new Set();
      for (const raw of arr) {
        const label = mapTag(taxonomy, field, raw);
        if (!label || seenInRecord.has(label)) continue;
        seenInRecord.add(label);
        counts.set(label, (counts.get(label) || 0) + 1);
      }
    }
    const denom = denominator !== undefined ? denominator : records.length;
    return Array.from(counts.entries())
      .map(([label, count]) => ({
        label,
        count,
        pct: pct(count, denom)
      }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  }

  function getPrimaryMetricConfig(config) {
    const metrics = Array.isArray(config?.metrics) ? config.metrics : [];
    const primaryName = config?.primaryMetric;
    return (
      metrics.find((m) => m.name === primaryName) ||
      metrics.find((m) => m.isPrimary && m.type === 'number') ||
      metrics.find((m) => m.type === 'number') ||
      null
    );
  }

  /* ---------------- Elite Cohort Isolation ---------------- */

  function evaluateCustomRule(value, op, targetRaw, metricType) {
    if (value === null || value === undefined || value === '') return false;
    if (metricType === 'number') {
      const numVal = Number(value);
      const targetNum = Number(targetRaw);
      if (!Number.isFinite(numVal) || !Number.isFinite(targetNum)) return false;
      if (op === '>=') return numVal >= targetNum;
      if (op === '<=') return numVal <= targetNum;
      return numVal === targetNum;
    }
    if (metricType === 'boolean') {
      const bVal = Boolean(value);
      const targetBool = String(targetRaw).trim().toLowerCase() === 'true';
      return bVal === targetBool;
    }
    const sVal = String(value).trim().toLowerCase();
    const sTarget = String(targetRaw).trim().toLowerCase();
    return op === '==' ? sVal === sTarget : sVal.includes(sTarget);
  }

  /**
   * Isolates unique elite-tier authors (latest valid report per author).
   */
  function isolateEliteCohort(posts, pass1Map, config) {
    const validProgress = [];
    for (const post of posts) {
      if (post.bucket !== 'progress') continue;
      const ext = pass1Map.get(post.post_id);
      if (!ext || ext.is_valid_progress_report !== true) continue;
      validProgress.push({ post, ext });
    }

    // Deduplicate to each author's latest chronological valid progress report
    const latestByAuthor = new Map();
    for (const pair of validProgress) {
      const key = pair.post.author_id || pair.post.author;
      const prev = latestByAuthor.get(key);
      if (!prev || (pair.post.created_utc || 0) >= (prev.post.created_utc || 0)) {
        latestByAuthor.set(key, pair);
      }
    }

    const authorLatestList = Array.from(latestByAuthor.values());
    const mode = config?.eliteMode || 'custom_rule';
    const metrics = Array.isArray(config?.metrics) ? config.metrics : [];

    if (mode === 'custom_rule' && config?.eliteRule?.metric && config?.eliteRule?.value !== '') {
      const rule = config.eliteRule;
      const metricDef = metrics.find((m) => m.name === rule.metric);
      const metricType = metricDef?.type || 'number';

      const matched = authorLatestList.filter((pair) => {
        const val = pair.ext?.metrics?.[rule.metric];
        return evaluateCustomRule(val, rule.op || '>=', rule.value, metricType);
      });

      return {
        elitePosts: matched.map((p) => p.post),
        eliteAuthorSet: new Set(matched.map((p) => p.post.author_id || p.post.author)),
        cutoffDescription: `${rule.metric} ${rule.op} ${rule.value}`,
        thresholdValue: rule.value,
        totalUniqueProgressAuthors: authorLatestList.length
      };
    }

    // Auto Top 10% of unique authors using Primary Progress Metric (fallback to duration_days)
    const primaryDef = getPrimaryMetricConfig(config);
    const metricName = primaryDef ? primaryDef.name : null;
    const lowerIsBetter = primaryDef?.direction === 'lower_is_better';

    const ranked = [];
    for (const pair of authorLatestList) {
      const rawVal = metricName ? pair.ext?.metrics?.[metricName] : pair.ext?.duration_days;
      const val = toFinite(rawVal);
      if (val !== null) {
        ranked.push({ pair, val });
      }
    }

    ranked.sort((a, b) => (lowerIsBetter ? a.val - b.val : b.val - a.val));
    if (ranked.length === 0) {
      return {
        elitePosts: [],
        eliteAuthorSet: new Set(),
        cutoffDescription: 'Auto Top 10% (no numeric primary metric extracted)',
        thresholdValue: null,
        totalUniqueProgressAuthors: authorLatestList.length
      };
    }

    const targetCount = Math.max(1, Math.ceil(ranked.length * 0.1));
    const cutoffVal = ranked[Math.min(targetCount - 1, ranked.length - 1)].val;
    const matched = ranked.filter((item) =>
      lowerIsBetter ? item.val <= cutoffVal : item.val >= cutoffVal
    );

    const axisLabel = metricName || 'duration_days';
    const opStr = lowerIsBetter ? '<=' : '>=';

    return {
      elitePosts: matched.map((m) => m.pair.post),
      eliteAuthorSet: new Set(matched.map((m) => m.pair.post.author_id || m.pair.post.author)),
      cutoffDescription: `Auto Top 10% (${axisLabel} ${opStr} ${cutoffVal})`,
      thresholdValue: cutoffVal,
      totalUniqueProgressAuthors: authorLatestList.length
    };
  }

  /* ---------------- Milestone Tiering ---------------- */

  function parseCustomBreakpoints(rawStr, lowerIsBetter) {
    if (!rawStr || !String(rawStr).trim()) return [];
    const nums = String(rawStr)
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isFinite(n));
    const unique = Array.from(new Set(nums));
    unique.sort((a, b) => (lowerIsBetter ? b - a : a - b));
    return unique;
  }

  function buildTierSpec(records, config) {
    const primaryDef = getPrimaryMetricConfig(config);
    const metricName = primaryDef ? primaryDef.name : null;
    const lowerIsBetter = primaryDef?.direction === 'lower_is_better';
    const axisName = metricName || 'duration_days';

    const vals = records
      .map((r) => toFinite(metricName ? r.metrics?.[metricName] : r.duration_days))
      .filter((v) => v !== null);

    if (vals.length === 0) {
      return {
        axisName: 'none',
        lowerIsBetter: false,
        tiers: [{ index: 0, label: 'All Reports' }],
        assignTier: () => 0
      };
    }

    let breaks = parseCustomBreakpoints(config?.tierBreakpoints, lowerIsBetter);
    if (breaks.length === 0) {
      const sortedAsc = vals.slice().sort((a, b) => a - b);
      const rawBounds = lowerIsBetter
        ? [quantile(sortedAsc, 0.75), quantile(sortedAsc, 0.5), quantile(sortedAsc, 0.25)]
        : [quantile(sortedAsc, 0.25), quantile(sortedAsc, 0.5), quantile(sortedAsc, 0.75)];
      const rounded = rawBounds
        .filter((v) => v !== null)
        .map((v) => (Math.abs(v) >= 50 ? Math.round(v) : round(v, 1)));
      breaks = Array.from(new Set(rounded)).sort((a, b) => (lowerIsBetter ? b - a : a - b));

      // Guard against degenerate single-value distributions
      const minVal = sortedAsc[0];
      const maxVal = sortedAsc[sortedAsc.length - 1];
      if (minVal === maxVal) breaks = [];
    }

    if (breaks.length === 0) {
      return {
        axisName,
        lowerIsBetter,
        tiers: [{ index: 0, label: 'All Reports' }],
        assignTier: () => 0
      };
    }

    const tiers = [];
    if (!lowerIsBetter) {
      tiers.push({ index: 0, label: `< ${breaks[0]}` });
      for (let i = 0; i < breaks.length - 1; i++) {
        tiers.push({ index: i + 1, label: `${breaks[i]}–${breaks[i + 1]}` });
      }
      tiers.push({ index: breaks.length, label: `${breaks[breaks.length - 1]}+` });
    } else {
      tiers.push({ index: 0, label: `> ${breaks[0]}` });
      for (let i = 0; i < breaks.length - 1; i++) {
        tiers.push({ index: i + 1, label: `${breaks[i + 1]}–${breaks[i]}` });
      }
      tiers.push({ index: breaks.length, label: `<= ${breaks[breaks.length - 1]}` });
    }

    function assignTier(val) {
      const v = toFinite(val);
      if (v === null) return -1;
      if (!lowerIsBetter) {
        for (let i = 0; i < breaks.length; i++) {
          if (v < breaks[i]) return i;
        }
        return breaks.length;
      } else {
        for (let i = 0; i < breaks.length; i++) {
          if (v > breaks[i]) return i;
        }
        return breaks.length;
      }
    }

    return { axisName, lowerIsBetter, tiers, assignTier };
  }

  /* ---------------- Main Deterministic Stats Engine ---------------- */

  function computeStatsDigest({
    posts = [],
    pass1Map = new Map(),
    pass2Map = new Map(),
    taxonomy = {},
    config = {},
    parseStats = {}
  }) {
    const records = posts.map((post) => {
      const p1 = pass1Map.get(post.post_id) || {};
      const p2 = pass2Map.get(post.post_id) || null;
      return {
        post,
        p1,
        p2,
        post_id: post.post_id,
        author: post.author_id || post.author,
        created_utc: post.created_utc || 0,
        created_iso: post.created_iso || '',
        upvotes: Number(post.upvotes || 0),
        word_count: Number(post.word_count || 0),
        bucket: post.bucket || 'progress',
        is_valid: p1.is_valid_progress_report === true,
        sentiment: toFinite(p1.sentiment_1_to_10),
        duration_days: toFinite(p1.duration_days),
        primary_method: String(p1.primary_method || '').trim(),
        supplemental_tools: Array.isArray(p1.supplemental_tools) ? p1.supplemental_tools.filter(Boolean) : [],
        hit_plateau: Boolean(p1.hit_plateau),
        did_recover: p1.did_recover === true ? true : p1.did_recover === false ? false : null,
        positive_reasons: Array.isArray(p1.positive_reasons) ? p1.positive_reasons : [],
        struggle_reasons: Array.isArray(p1.struggle_reasons) ? p1.struggle_reasons : [],
        stall_reasons: Array.isArray(p1.stall_reasons) ? p1.stall_reasons : [],
        recovery_actions: Array.isArray(p1.recovery_actions) ? p1.recovery_actions : [],
        notable_quote: String(p1.notable_quote || '').trim(),
        metrics: p1.metrics || {}
      };
    });

    const validProgress = records.filter((r) => r.bucket === 'progress' && r.is_valid);
    const validStalls = records.filter((r) => r.bucket === 'stall' && r.is_valid);
    const rejected = records.filter((r) => !r.is_valid);

    // Rejection breakdown
    const rejectCounts = new Map();
    for (const r of rejected) {
      const reason = String(r.p1?.rejection_reason || 'non_progress_or_offtopic').trim() || 'non_progress_or_offtopic';
      rejectCounts.set(reason, (rejectCounts.get(reason) || 0) + 1);
    }

    // Group valid progress records by author chronologically
    const progressByAuthor = new Map();
    for (const r of validProgress) {
      if (!progressByAuthor.has(r.author)) progressByAuthor.set(r.author, []);
      progressByAuthor.get(r.author).push(r);
    }
    for (const list of progressByAuthor.values()) {
      list.sort((a, b) => a.created_utc - b.created_utc);
    }

    const repeatAuthors = Array.from(progressByAuthor.entries()).filter(([, list]) => list.length >= 2);
    const repeatAuthorSet = new Set(repeatAuthors.map(([a]) => a));
    const repeatReports = validProgress.filter((r) => repeatAuthorSet.has(r.author));
    const latestAuthorReports = Array.from(progressByAuthor.values()).map((list) => list[list.length - 1]);

    // Date range across valid reports
    const allValidDates = [...validProgress, ...validStalls].map((r) => r.created_utc).filter((t) => t > 0);
    const minUtc = allValidDates.length ? Math.min(...allValidDates) : parseStats?.minUtc || null;
    const maxUtc = allValidDates.length ? Math.max(...allValidDates) : parseStats?.maxUtc || null;

    // Tiering & Elite Cohort
    const primaryDef = getPrimaryMetricConfig(config);
    const tierSpec = buildTierSpec(validProgress, config);
    const eliteInfo = isolateEliteCohort(posts, pass1Map, config);

    function getPrimaryValue(rec) {
      if (tierSpec.axisName === 'none') return null;
      return toFinite(primaryDef ? rec.metrics?.[primaryDef.name] : rec.duration_days);
    }

    // Assign tiers
    for (const r of validProgress) {
      r.tierIndex = tierSpec.assignTier(getPrimaryValue(r));
    }
    for (const r of validStalls) {
      r.tierIndex = tierSpec.assignTier(getPrimaryValue(r));
    }

    // 1. Overall Sentiment
    const allSentiments = latestAuthorReports.map((r) => r.sentiment).filter((s) => s !== null);
    const scoreDist = {};
    for (let s = 1; s <= 10; s++) scoreDist[s] = 0;
    for (const s of allSentiments) {
      const bucket = Math.max(1, Math.min(10, Math.round(s)));
      scoreDist[bucket]++;
    }

    const overallSentiment = {
      n: allSentiments.length,
      mean: round(mean(allSentiments), 2),
      median: round(median(allSentiments), 2),
      sd: round(stdDev(allSentiments), 2),
      pct_le_5: pct(allSentiments.filter((s) => s <= 5).length, allSentiments.length),
      pct_9_to_10: pct(allSentiments.filter((s) => s >= 9).length, allSentiments.length),
      distribution: scoreDist
    };

    // 2. Cross-sectional vs Repeat-Author Sentiment across Tiers (Survivor Bias)
    const tierBreakdown = tierSpec.tiers.map((tier) => {
      const inTier = latestAuthorReports.filter((r) => r.tierIndex === tier.index);
      const sentAll = inTier.map((r) => r.sentiment).filter((s) => s !== null);
      const inTierRepeat = inTier.filter((r) => repeatAuthorSet.has(r.author));
      const sentRepeat = inTierRepeat.map((r) => r.sentiment).filter((s) => s !== null);
      const durations = inTier.map((r) => r.duration_days).filter((d) => d !== null && d >= 0);
      const metricVals = inTier.map((r) => getPrimaryValue(r)).filter((v) => v !== null);
      const uniqueInTier = new Set(inTier.map((r) => r.author)).size;

      return {
        tier_index: tier.index,
        tier_label: tier.label,
        n_reports: inTier.length,
        n_unique_authors: uniqueInTier,
        mean_sentiment_all: round(mean(sentAll), 2),
        median_sentiment_all: round(median(sentAll), 2),
        pct_9_to_10_all: pct(sentAll.filter((s) => s >= 9).length, sentAll.length),
        pct_le_5_all: pct(sentAll.filter((s) => s <= 5).length, sentAll.length),
        n_repeat_reports: inTierRepeat.length,
        mean_sentiment_repeat: round(mean(sentRepeat), 2),
        median_duration_days: round(median(durations), 1),
        median_duration_months: durations.length ? round(median(durations) / 30.4, 1) : null,
        median_primary_metric: round(median(metricVals), 1)
      };
    });

    // Repeat-author longitudinal delta & early sentiment divergence
    const maxTierIdx = Math.max(0, tierSpec.tiers.length - 1);
    const earlyMaxIdx = maxTierIdx >= 2 ? 1 : 0;

    const repeatDeltas = [];
    const earlyReachersSent = [];
    const earlyDropoutsSent = [];

    for (const [author, list] of progressByAuthor.entries()) {
      const first = list[0];
      const last = list[list.length - 1];

      if (list.length >= 2 && first.sentiment !== null && last.sentiment !== null) {
        repeatDeltas.push(last.sentiment - first.sentiment);
      }

      if (first.tierIndex >= 0 && first.tierIndex <= earlyMaxIdx && first.sentiment !== null) {
        const everEliteOrTop = eliteInfo.eliteAuthorSet.has(author) || list.some((r) => r.tierIndex === maxTierIdx);
        if (everEliteOrTop && list.length >= 2) {
          earlyReachersSent.push(first.sentiment);
        } else if (!everEliteOrTop && list.length === 1) {
          earlyDropoutsSent.push(first.sentiment);
        }
      }
    }

    // Follow-up rate after low vs high sentiment
    let lowFollowed = 0;
    let lowTotal = 0;
    let highFollowed = 0;
    let highTotal = 0;
    for (const list of progressByAuthor.values()) {
      for (let i = 0; i < list.length; i++) {
        const s = list[i].sentiment;
        if (s === null) continue;
        const hasNext = i < list.length - 1;
        if (s <= 5) {
          lowTotal++;
          if (hasNext) lowFollowed++;
        } else if (s >= 8) {
          highTotal++;
          if (hasNext) highFollowed++;
        }
      }
    }

    const survivorBias = {
      repeat_authors_n: repeatAuthors.length,
      repeat_reports_n: repeatReports.length,
      mean_within_author_sentiment_change: round(mean(repeatDeltas), 2),
      early_sentiment_of_future_elite: {
        n: earlyReachersSent.length,
        mean: round(mean(earlyReachersSent), 2)
      },
      early_sentiment_of_single_post_authors: {
        n: earlyDropoutsSent.length,
        mean: round(mean(earlyDropoutsSent), 2)
      },
      follow_up_rate_after_low_sentiment_le5: {
        n: lowTotal,
        followed_n: lowFollowed,
        pct: pct(lowFollowed, lowTotal)
      },
      follow_up_rate_after_high_sentiment_ge8: {
        n: highTotal,
        followed_n: highFollowed,
        pct: pct(highFollowed, highTotal)
      }
    };

    // 3. Reason shifts across tiers (top positive + struggle themes)
    const overallPosTags = tallyTags(validProgress, 'positive_reasons', taxonomy).slice(0, 6).map((t) => t.label);
    const overallStrugTags = tallyTags(validProgress, 'struggle_reasons', taxonomy).slice(0, 6).map((t) => t.label);

    const reasonShiftsByTier = tierSpec.tiers.map((tier) => {
      const inTier = validProgress.filter((r) => r.tierIndex === tier.index);
      const posMap = new Map(tallyTags(inTier, 'positive_reasons', taxonomy).map((x) => [x.label, x.pct]));
      const strMap = new Map(tallyTags(inTier, 'struggle_reasons', taxonomy).map((x) => [x.label, x.pct]));

      const positive = {};
      for (const lbl of overallPosTags) positive[lbl] = posMap.get(lbl) || 0;
      const struggles = {};
      for (const lbl of overallStrugTags) struggles[lbl] = strMap.get(lbl) || 0;

      return {
        tier_label: tier.label,
        n_reports: inTier.length,
        positive_pct_by_theme: positive,
        struggle_pct_by_theme: struggles
      };
    });

    // 4. Method & Supplemental Tool Comparison (Unique Authors, latest report)
    const purists = latestAuthorReports.filter((r) => r.primary_method && r.supplemental_tools.length === 0);
    const supplemented = latestAuthorReports.filter((r) => r.primary_method && r.supplemental_tools.length > 0);

    function summarizeGroup(items) {
      const sents = items.map((r) => r.sentiment).filter((s) => s !== null);
      const vals = items.map((r) => getPrimaryValue(r)).filter((v) => v !== null);
      const durs = items.map((r) => r.duration_days).filter((d) => d !== null && d >= 0);
      return {
        n_authors: items.length,
        mean_sentiment: round(mean(sents), 2),
        median_sentiment: round(median(sents), 2),
        median_primary_metric: round(median(vals), 1),
        median_duration_months: durs.length ? round(median(durs) / 30.4, 1) : null
      };
    }

    const byPrimaryMethod = new Map();
    for (const r of latestAuthorReports) {
      if (!r.primary_method) continue;
      const key = r.primary_method.toLowerCase();
      if (!byPrimaryMethod.has(key)) byPrimaryMethod.set(key, { label: r.primary_method, items: [] });
      byPrimaryMethod.get(key).items.push(r);
    }

    const topPrimaryMethods = Array.from(byPrimaryMethod.values())
      .map((grp) => ({ method: grp.label, ...summarizeGroup(grp.items) }))
      .sort((a, b) => b.n_authors - a.n_authors)
      .slice(0, 8);

    const byTool = new Map();
    for (const r of latestAuthorReports) {
      const seen = new Set();
      for (const tool of r.supplemental_tools) {
        const key = String(tool).trim().toLowerCase();
        if (!key || seen.has(key)) continue;
        seen.add(key);
        if (!byTool.has(key)) byTool.set(key, { label: String(tool).trim(), items: [] });
        byTool.get(key).items.push(r);
      }
    }
    const topSupplementalTools = Array.from(byTool.values())
      .map((grp) => ({ tool: grp.label, ...summarizeGroup(grp.items) }))
      .sort((a, b) => b.n_authors - a.n_authors)
      .slice(0, 8);

    const methodComparison = {
      single_method_purists: summarizeGroup(purists),
      supplemented_stack: summarizeGroup(supplemented),
      top_primary_methods: topPrimaryMethods,
      top_supplemental_tools: topSupplementalTools
    };

    // 5. Longitudinal Pace (Consecutive-Report Pairs)
    const pacePairs = [];
    for (const [author, list] of repeatAuthors) {
      for (let i = 0; i < list.length - 1; i++) {
        const a = list[i];
        const b = list[i + 1];
        const va = getPrimaryValue(a);
        const vb = getPrimaryValue(b);
        if (va === null || vb === null) continue;

        const rawDeltaMetric = tierSpec.lowerIsBetter ? (va - vb) : (vb - va);
        let deltaDays = null;
        if (a.duration_days !== null && b.duration_days !== null && b.duration_days > a.duration_days) {
          deltaDays = b.duration_days - a.duration_days;
        } else if (a.created_utc > 0 && b.created_utc > a.created_utc) {
          deltaDays = (b.created_utc - a.created_utc) / 86400;
        }

        if (deltaDays !== null && deltaDays >= 7) {
          const monthlyGain = (rawDeltaMetric / deltaDays) * 30.4;
          pacePairs.push({
            author,
            from_tier: a.tierIndex >= 0 ? tierSpec.tiers[a.tierIndex].label : 'N/A',
            to_tier: b.tierIndex >= 0 ? tierSpec.tiers[b.tierIndex].label : 'N/A',
            delta_metric: round(rawDeltaMetric, 2),
            delta_days: round(deltaDays, 1),
            gain_per_30d: round(monthlyGain, 2)
          });
        }
      }
    }

    const timelinesAndPace = {
      axis_name: tierSpec.axisName,
      lower_is_better: tierSpec.lowerIsBetter,
      cross_sectional_by_tier: tierBreakdown.map((t) => ({
        tier_label: t.tier_label,
        n_reports: t.n_reports,
        median_duration_days: t.median_duration_days,
        median_duration_months: t.median_duration_months
      })),
      consecutive_pairs_n: pacePairs.length,
      median_pair_delta_days: round(median(pacePairs.map((p) => p.delta_days)), 1),
      median_gain_per_30_days: round(median(pacePairs.map((p) => p.gain_per_30d)), 2),
      mean_gain_per_30_days: round(mean(pacePairs.map((p) => p.gain_per_30d)), 2)
    };

    // 6. Stall & Recovery Analysis (Bucket B + plateau mentions)
    const allStallSources = [...validStalls, ...validProgress.filter((r) => r.hit_plateau && r.stall_reasons.length > 0)];
    const stallReasonStats = tallyTags(
      validStalls.length > 0 ? validStalls : allStallSources,
      'stall_reasons',
      taxonomy
    ).slice(0, 10);

    const recoveryPool = [...validStalls, ...validProgress].filter(
      (r) => r.did_recover === true || r.recovery_actions.length > 0
    );
    const recoveryActionStats = tallyTags(recoveryPool, 'recovery_actions', taxonomy).slice(0, 10);

    const stallTierCounts = new Map();
    for (const r of validStalls) {
      const lbl = r.tierIndex >= 0 ? tierSpec.tiers[r.tierIndex].label : 'Unstated';
      stallTierCounts.set(lbl, (stallTierCounts.get(lbl) || 0) + 1);
    }

    const stallAndRecovery = {
      valid_stall_posts_n: validStalls.length,
      progress_posts_reporting_plateau_n: validProgress.filter((r) => r.hit_plateau).length,
      pct_progress_reporting_plateau: pct(
        validProgress.filter((r) => r.hit_plateau).length,
        validProgress.length
      ),
      top_stall_reasons: stallReasonStats,
      stalls_by_tier: Array.from(stallTierCounts.entries()).map(([tier_label, count]) => ({
        tier_label,
        count,
        pct: pct(count, validStalls.length)
      })),
      recovery_mentions_n: recoveryPool.length,
      recovery_rate_among_stalls_pct: pct(
        validStalls.filter((r) => r.did_recover === true || r.recovery_actions.length > 0).length,
        validStalls.length
      ),
      top_recovery_actions: recoveryActionStats
    };

    // 7. Elite Cohort Deep-Dive (Deduplicated by author, latest report)
    const eliteLatestRecords = eliteInfo.elitePosts
      .map((p) => records.find((r) => r.post_id === p.post_id))
      .filter(Boolean);
    const elitePass2Records = eliteLatestRecords.filter((r) => r.p2);

    const methodWorksKnown = elitePass2Records.filter((r) => typeof r.p2.method_works === 'boolean');
    const methodWorksTrue = methodWorksKnown.filter((r) => r.p2.method_works === true);

    const anyStruggleElite = elitePass2Records.filter(
      (r) => Array.isArray(r.p2.remaining_struggles) && r.p2.remaining_struggles.length > 0
    );

    const adviceGivers = elitePass2Records.filter(
      (r) => Array.isArray(r.p2.advice_given) && r.p2.advice_given.length > 0
    );
    const regretMentioners = elitePass2Records.filter(
      (r) => Array.isArray(r.p2.regrets_mentioned) && r.p2.regrets_mentioned.length > 0
    );

    const expCounts = { exceeds: 0, meets: 0, falls_short: 0, not_mentioned: 0 };
    for (const r of elitePass2Records) {
      const k = r.p2.meets_expectations || 'not_mentioned';
      expCounts[k] = (expCounts[k] || 0) + 1;
    }

    const customMetricSummary = {};
    for (const m of (config?.metrics || [])) {
      if (m.type === 'number') {
        const vals = eliteLatestRecords.map((r) => toFinite(r.metrics?.[m.name])).filter((v) => v !== null);
        if (vals.length > 0) {
          customMetricSummary[m.name] = {
            n: vals.length,
            median: round(median(vals), 2),
            mean: round(mean(vals), 2)
          };
        }
      } else if (m.type === 'boolean') {
        const bools = eliteLatestRecords.map((r) => r.metrics?.[m.name]).filter((v) => typeof v === 'boolean');
        if (bools.length > 0) {
          customMetricSummary[m.name] = {
            n: bools.length,
            pct_true: pct(bools.filter(Boolean).length, bools.length)
          };
        }
      }
    }

    const eliteCohortDeepDive = {
      cutoff_description: eliteInfo.cutoffDescription,
      elite_authors_n: eliteLatestRecords.length,
      pct_of_unique_progress_authors: pct(eliteLatestRecords.length, progressByAuthor.size),
      deep_dive_analyzed_n: elitePass2Records.length,
      method_works_pct_of_stated: pct(methodWorksTrue.length, methodWorksKnown.length),
      method_works_true_n: methodWorksTrue.length,
      method_works_stated_n: methodWorksKnown.length,
      pct_mentioning_any_struggle: pct(anyStruggleElite.length, elitePass2Records.length),
      expectations_breakdown: expCounts,
      what_they_do_well: tallyTags(
        elitePass2Records.map((r) => r.p2),
        'what_they_do_well',
        taxonomy,
        elitePass2Records.length
      ).slice(0, 12),
      remaining_struggles: tallyTags(
        elitePass2Records.map((r) => r.p2),
        'remaining_struggles',
        taxonomy,
        elitePass2Records.length
      ).slice(0, 15),
      advice_givers_n: adviceGivers.length,
      advice_given: tallyTags(
        adviceGivers.map((r) => r.p2),
        'advice_given',
        taxonomy,
        adviceGivers.length
      ).slice(0, 12),
      regret_mentioners_n: regretMentioners.length,
      regrets_mentioned: tallyTags(
        regretMentioners.map((r) => r.p2),
        'regrets_mentioned',
        taxonomy,
        regretMentioners.length
      ).slice(0, 12),
      custom_metric_summary: customMetricSummary
    };

    // 8. Cheeky Side Observation: Upvotes vs Sentiment
    const upvotePairs = latestAuthorReports.filter((r) => r.sentiment !== null && r.upvotes >= 0);
    const logUpReg = linearRegression(
      upvotePairs.map((r) => r.sentiment),
      upvotePairs.map((r) => Math.log(r.upvotes + 1))
    );
    const pctUpvoteGainPerPoint = logUpReg ? round((Math.exp(logUpReg.slope) - 1) * 100, 1) : null;

    const highSentUp = upvotePairs.filter((r) => r.sentiment >= 8).map((r) => r.upvotes);
    const lowSentUp = upvotePairs.filter((r) => r.sentiment <= 6).map((r) => r.upvotes);

    const cheekySideObservation = {
      n: upvotePairs.length,
      pearson_r_log_upvotes_vs_sentiment: logUpReg ? round(logUpReg.r, 3) : null,
      pct_upvote_change_per_sentiment_point: pctUpvoteGainPerPoint,
      median_upvotes_sentiment_ge8: round(median(highSentUp), 1),
      median_upvotes_sentiment_le6: round(median(lowSentUp), 1),
      mean_upvotes_sentiment_ge8: round(mean(highSentUp), 1),
      mean_upvotes_sentiment_le6: round(mean(lowSentUp), 1)
    };

    // 9. Representative Curated Quotes (15-20 diverse quotes)
    const quotesPool = [...validProgress, ...validStalls].filter((r) => r.notable_quote.length >= 15);
    const chosenQuotes = [];
    const seenQuoteIds = new Set();

    function pickQuotes(list, limit) {
      const sorted = list.slice().sort((a, b) => b.upvotes - a.upvotes);
      let added = 0;
      for (const r of sorted) {
        if (added >= limit) break;
        if (seenQuoteIds.has(r.post_id)) continue;
        seenQuoteIds.add(r.post_id);
        chosenQuotes.push({
          post_id: r.post_id,
          bucket: r.bucket,
          tier: r.tierIndex >= 0 ? tierSpec.tiers[r.tierIndex].label : 'N/A',
          sentiment: r.sentiment,
          primary_metric_value: getPrimaryValue(r),
          upvotes: r.upvotes,
          is_elite: eliteInfo.eliteAuthorSet.has(r.author),
          quote: r.notable_quote
        });
        added++;
      }
    }

    pickQuotes(quotesPool.filter((r) => eliteInfo.eliteAuthorSet.has(r.author)), 6);
    pickQuotes(quotesPool.filter((r) => r.bucket === 'stall' || r.hit_plateau), 4);
    pickQuotes(quotesPool.filter((r) => r.sentiment !== null && r.sentiment <= 6), 4);
    pickQuotes(quotesPool, 20 - chosenQuotes.length);

    const statsDigest = {
      domain_context: config?.domainContext || parseStats?.subreddit || 'Reddit Community',
      dataset_summary: {
        subreddit: parseStats?.subreddit || config?.domainContext || '',
        min_date: minUtc ? new Date(minUtc * 1000).toISOString().slice(0, 10) : null,
        max_date: maxUtc ? new Date(maxUtc * 1000).toISOString().slice(0, 10) : null,
        min_year: minUtc ? new Date(minUtc * 1000).getUTCFullYear() : null,
        max_year: maxUtc ? new Date(maxUtc * 1000).getUTCFullYear() : null,
        funnel: {
          total_scanned: parseStats?.totalScanned || posts.length,
          deleted_or_bot_filtered: parseStats?.deletedOrBotFiltered || 0,
          below_word_floor: parseStats?.belowWordFloor || 0,
          no_stage1_match: parseStats?.noStage1Match || 0,
          stage1_bucket_a: parseStats?.bucketACount || posts.filter((p) => p.bucket === 'progress').length,
          stage1_bucket_b: parseStats?.bucketBCount || posts.filter((p) => p.bucket === 'stall').length
        },
        validation: {
          valid_progress_reports: validProgress.length,
          valid_stall_reports: validStalls.length,
          rejected_reports: rejected.length,
          top_rejection_reasons: Array.from(rejectCounts.entries())
            .map(([reason, count]) => ({ reason, count }))
            .sort((a, b) => b.count - a.count)
            .slice(0, 5)
        },
        authors: {
          progress_unique_authors: progressByAuthor.size,
          stall_unique_authors: new Set(validStalls.map((r) => r.author)).size,
          repeat_authors_2plus: repeatAuthors.length,
          repeat_author_reports: repeatReports.length
        }
      },
      overall_sentiment: overallSentiment,
      tier_breakdown: tierBreakdown,
      survivor_bias: survivorBias,
      primary_progression: {
        label: primaryDef?.description || '',
        unit: primaryDef?.unit || null,
        top_milestone_bucket: tierBreakdown.length > 1
          ? tierBreakdown[tierBreakdown.length - 1].tier_label
          : null,
        top_milestone_authors: tierBreakdown.length > 1
          ? tierBreakdown[tierBreakdown.length - 1].n_unique_authors
          : null
      },
      reason_shifts_by_tier: reasonShiftsByTier,
      method_comparison: methodComparison,
      timelines_and_pace: timelinesAndPace,
      stall_and_recovery: stallAndRecovery,
      elite_cohort_deep_dive: eliteCohortDeepDive,
      cheeky_side_observation: cheekySideObservation
    };

    return {
      statsDigest,
      notableQuotes: chosenQuotes.slice(0, 20),
      eliteInfo
    };
  }

  /* ---------------- Safe RFC-4180 CSV Export ---------------- */

  function sanitizeCsvCell(raw) {
    if (raw === null || raw === undefined) return '';
    let s = Array.isArray(raw) ? raw.join('; ') : String(raw);
    if (/^[=+\-@\t\r]/.test(s)) {
      s = `'${s}`;
    }
    if (/[",\r\n]/.test(s)) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  }

  function buildCsvExport({
    posts = [],
    pass1Map = new Map(),
    pass2Map = new Map(),
    eliteAuthorSet = new Set(),
    config = {},
    checkpointMetadata = {}
  }) {
    const customMetrics = (config?.metrics || []).filter((m) => m && m.name);
    const headers = [
      'post_id',
      'subreddit',
      'author',
      'created_date',
      'bucket',
      'word_count',
      'upvotes',
      'flair',
      'is_valid_progress_report',
      'rejection_reason',
      'is_elite_author',
      'primary_method',
      'supplemental_tools',
      'duration_days',
      'sentiment_1_to_10',
      'hit_plateau',
      'did_recover',
      'positive_reasons',
      'struggle_reasons',
      'stall_reasons',
      'recovery_actions',
      ...customMetrics.map((m) => `metric_${m.name}`),
      'elite_method_works',
      'elite_what_they_do_well',
      'elite_remaining_struggles',
      'elite_advice_given',
      'elite_regrets_mentioned',
      'notable_quote',
      'threadbench_record_type',
      'threadbench_record_json'
    ];

    const lines = [headers.join(',')];
    const manifestRow = new Array(headers.length).fill('');
    manifestRow[headers.length - 2] = 'manifest';
    manifestRow[headers.length - 1] = JSON.stringify({
      format: 'threadbench-checkpoint-csv',
      version: 1,
      metadata: checkpointMetadata
    });
    lines.push(manifestRow.map(sanitizeCsvCell).join(','));

    for (const post of posts) {
      const p1 = pass1Map.get(post.post_id) || {};
      const p2 = pass2Map.get(post.post_id) || {};
      const isElite = eliteAuthorSet.has(post.author_id || post.author);

      const row = [
        post.post_id,
        post.subreddit || '',
        post.author,
        post.created_iso ? post.created_iso.slice(0, 10) : '',
        post.bucket,
        post.word_count,
        post.upvotes,
        post.flair || '',
        p1.is_valid_progress_report ?? '',
        p1.rejection_reason ?? '',
        isElite,
        p1.primary_method ?? '',
        p1.supplemental_tools || [],
        p1.duration_days ?? '',
        p1.sentiment_1_to_10 ?? '',
        p1.hit_plateau ?? '',
        p1.did_recover ?? '',
        p1.positive_reasons || [],
        p1.struggle_reasons || [],
        p1.stall_reasons || [],
        p1.recovery_actions || [],
        ...customMetrics.map((m) => p1.metrics?.[m.name] ?? ''),
        p2.method_works ?? '',
        p2.what_they_do_well || [],
        p2.remaining_struggles || [],
        p2.advice_given || [],
        p2.regrets_mentioned || [],
        p1.notable_quote ?? '',
        'post',
        JSON.stringify({
          post,
          pass1: Object.keys(p1).length > 0 ? p1 : null,
          pass2: Object.keys(p2).length > 0 ? p2 : null
        })
      ];

      lines.push(row.map(sanitizeCsvCell).join(','));
    }

    return lines.join('\r\n');
  }

  function parseCsvTable(csvText) {
    const text = String(csvText || '').replace(/^\uFEFF/, '');
    const rows = [];
    let row = [];
    let field = '';
    let inQuotes = false;

    for (let i = 0; i < text.length; i++) {
      const char = text[i];
      if (inQuotes) {
        if (char === '"') {
          if (text[i + 1] === '"') {
            field += '"';
            i++;
          } else {
            inQuotes = false;
          }
        } else {
          field += char;
        }
      } else if (char === '"' && field.length === 0) {
        inQuotes = true;
      } else if (char === ',') {
        row.push(field);
        field = '';
      } else if (char === '\r' || char === '\n') {
        row.push(field);
        if (row.some((cell) => cell !== '')) rows.push(row);
        row = [];
        field = '';
        if (char === '\r' && text[i + 1] === '\n') i++;
      } else {
        field += char;
      }
    }

    if (inQuotes) {
      throw new Error('CSV checkpoint contains an unterminated quoted field.');
    }
    row.push(field);
    if (row.some((cell) => cell !== '')) rows.push(row);
    return rows;
  }

  function parseCheckpointCsv(csvText) {
    const rows = parseCsvTable(csvText);
    if (rows.length < 2) {
      throw new Error('CSV is empty or missing checkpoint rows.');
    }

    const headers = rows[0].map((header) => header.trim());
    const typeIndex = headers.indexOf('threadbench_record_type');
    const jsonIndex = headers.indexOf('threadbench_record_json');
    if (typeIndex < 0 || jsonIndex < 0) {
      throw new Error('This CSV does not contain resumable checkpoint data. Export a fresh dataset CSV from ThreadBench first.');
    }

    let manifest = null;
    const records = [];
    const seenPostIds = new Set();
    for (let rowIndex = 1; rowIndex < rows.length; rowIndex++) {
      const row = rows[rowIndex];
      const recordType = row[typeIndex] || '';
      const recordJson = row[jsonIndex] || '';
      if (!recordType && !recordJson) continue;

      let parsed;
      try {
        parsed = JSON.parse(recordJson);
      } catch (err) {
        throw new Error(`Invalid checkpoint JSON on CSV row ${rowIndex + 1}: ${err.message}`);
      }

      if (recordType === 'manifest') {
        if (manifest) throw new Error('CSV checkpoint contains more than one manifest row.');
        manifest = parsed;
        continue;
      }
      if (recordType !== 'post') {
        throw new Error(`Unknown checkpoint row type "${recordType}" on CSV row ${rowIndex + 1}.`);
      }
      if (!parsed?.post || !parsed.post.post_id) {
        throw new Error(`Checkpoint row ${rowIndex + 1} is missing its post data.`);
      }

      const postId = String(parsed.post.post_id);
      if (seenPostIds.has(postId)) {
        throw new Error(`Checkpoint CSV contains duplicate post ID "${postId}".`);
      }
      if (parsed.pass1 && String(parsed.pass1.post_id) !== postId) {
        throw new Error(`Pass-1 data does not match post ID "${postId}".`);
      }
      if (parsed.pass2 && String(parsed.pass2.post_id) !== postId) {
        throw new Error(`Pass-2 data does not match post ID "${postId}".`);
      }

      seenPostIds.add(postId);
      records.push({
        post: { ...parsed.post, post_id: postId },
        pass1: parsed.pass1 || null,
        pass2: parsed.pass2 || null
      });
    }

    if (!manifest || manifest.format !== 'threadbench-checkpoint-csv' || manifest.version !== 1) {
      throw new Error('CSV checkpoint manifest is missing or uses an unsupported format version.');
    }
    if (!manifest.metadata || !manifest.metadata.config) {
      throw new Error('CSV checkpoint is missing its analysis configuration.');
    }
    if (records.length === 0) {
      throw new Error('CSV checkpoint contains no Reddit posts.');
    }

    return {
      metadata: manifest.metadata || {},
      records,
      posts: records.map((record) => record.post),
      pass1: records.filter((record) => record.pass1).map((record) => record.pass1),
      pass2: records.filter((record) => record.pass2).map((record) => record.pass2)
    };
  }

  ThreadBench.Aggregator = {
    mean,
    median,
    stdDev,
    pct,
    isolateEliteCohort,
    buildTierSpec,
    computeStatsDigest,
    buildCsvExport,
    parseCheckpointCsv
  };
})(window);
