(function (global) {
  'use strict';

  const ThreadBench = (global.ThreadBench = global.ThreadBench || {});

  const BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/models';
  const MAX_POST_CHARS = 3500;
  const AUTO_DETECT_SAMPLE_LIMIT = 50;
  const AUTO_DETECT_CHAR_LIMIT = 1500;
  const MAX_RETRIES = 2;
  const OUTAGE_RETRY_DELAY_MS = 60 * 60 * 1000;
  const MAX_OUTAGE_RECOVERY_CYCLES = 3;
  const RECOVERY_STABILITY_MS = 2 * 60 * 1000;

  const BULK_WATERFALL = ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemma-4-31b-it'];
  const ELITE_WRITER_WATERFALL = ['gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'];

  let lastDispatchMs = 0;
  let outageRecovery = {
    active: false,
    failedCycles: 0,
    recoveredAt: 0
  };

  class BatchParseError extends Error {
    constructor(message) {
      super(message);
      this.name = 'BatchParseError';
    }
  }

  class ModelQuotaError extends Error {
    constructor(model, message, status = 429) {
      super(message);
      this.name = 'ModelQuotaError';
      this.model = model;
      this.status = status;
      this.dailyQuota = isDailyQuotaMessage(message);
    }
  }

  function resetOutageRecovery() {
    outageRecovery = { active: false, failedCycles: 0, recoveredAt: 0 };
  }

  function refreshOutageRecovery() {
    if (
      outageRecovery.active &&
      outageRecovery.recoveredAt &&
      Date.now() - outageRecovery.recoveredAt >= RECOVERY_STABILITY_MS
    ) {
      resetOutageRecovery();
    }
  }

  function noteModelSuccess() {
    if (!outageRecovery.active) return;
    if (!outageRecovery.recoveredAt) outageRecovery.recoveredAt = Date.now();
    refreshOutageRecovery();
  }

  function logModelStatus(message, level, onLog) {
    if (onLog) {
      onLog(message, level);
    } else if (typeof ThreadBench.logMessage === 'function') {
      ThreadBench.logMessage(message, level);
    }
  }

  function getRecoveryChain(modelChain) {
    const bestModelIndex = modelChain.indexOf('gemini-3.5-flash-lite');
    return bestModelIndex >= 0 ? modelChain.slice(bestModelIndex) : modelChain.slice();
  }

  function resolveModelChain(config = {}, role = 'bulk') {
    const manualOverride = Boolean(config.manualModelOverride);
    const selected = config.extractionModel || 'auto_waterfall';

    if (role === 'elite' && config.pass2Model) {
      if (config.pass2Model === 'auto_waterfall' ||
          config.pass2Model === 'gemini-4-neon' ||
          config.pass2Model === 'gemini-4-hydrogen') {
        return ELITE_WRITER_WATERFALL.slice();
      }
      return [config.pass2Model];
    }

    if (role === 'elite' || role === 'writer') {
      if (config.useEliteWaterfall !== false && !manualOverride) {
        return ELITE_WRITER_WATERFALL.slice();
      }
      if (manualOverride && selected !== 'auto_waterfall') {
        if (selected === 'gemini-4-hydrogen') return ELITE_WRITER_WATERFALL.slice();
        if (selected === 'gemini-4-neon') return ELITE_WRITER_WATERFALL.slice();
        return [selected];
      }
      return ELITE_WRITER_WATERFALL.slice();
    }

    if (selected === 'auto_waterfall' || selected === 'gemini-4-neon') {
      return BULK_WATERFALL.slice();
    }
    if (manualOverride) {
      return [selected];
    }
    const idx = BULK_WATERFALL.indexOf(selected);
    return idx >= 0 ? BULK_WATERFALL.slice(idx) : [selected, ...BULK_WATERFALL.filter((m) => m !== selected)];
  }

  function sleepWithSignal(ms, signal) {
    if (ms <= 0) return Promise.resolve();
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(new DOMException('Operation paused or aborted.', 'AbortError'));
        return;
      }
      const timer = setTimeout(() => {
        cleanup();
        resolve();
      }, ms);
      const onAbort = () => {
        clearTimeout(timer);
        cleanup();
        reject(new DOMException('Operation paused or aborted.', 'AbortError'));
      };
      function cleanup() {
        signal?.removeEventListener('abort', onAbort);
      }
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  function trimPostBody(text, limit = MAX_POST_CHARS) {
    const clean = String(text || '').trim();
    if (clean.length <= limit) return clean;
    const marker = '\n\n[...trimmed...]\n\n';
    const headLen = Math.min(2500, Math.max(0, limit - marker.length));
    const tailLen = Math.min(1000, Math.max(0, limit - headLen - marker.length));
    return `${clean.slice(0, headLen)}${marker}${tailLen ? clean.slice(clean.length - tailLen) : ''}`;
  }

  function stripThinkingAndFences(rawText) {
    let s = String(rawText || '').trim();
    s = s.replace(/<(?:thought|thinking|think)>[\s\S]*?<\/(?:thought|thinking|think)>/gi, '');
    return s.replace(/```[a-zA-Z0-9_-]*[ \t]*\r?\n?/g, '').trim();
  }

  function parseFlexibleJson(rawText) {
    const cleaned = stripThinkingAndFences(rawText);
    try {
      return JSON.parse(cleaned);
    } catch (_firstErr) {
      const firstBrace = cleaned.indexOf('{');
      const lastBrace = cleaned.lastIndexOf('}');
      if (firstBrace >= 0 && lastBrace > firstBrace) {
        return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
      }
      throw _firstErr;
    }
  }

  function isDailyQuotaMessage(errMsg) {
    return /quota|exhausted|resource_exhausted|daily|limit.*per.*day|rpd/i.test(String(errMsg || ''));
  }

  /**
   * Executes a single model call, handling schema fallback and retrying 429/5xx responses twice.
   */
  async function callSingleModel({
    apiKey,
    model,
    systemPrompt,
    userPrompt,
    responseSchema = null,
    responseMimeType = 'application/json',
    temperature = 0.1,
    maxOutputTokens = 65536,
    throwOnMaxTokens = false,
    rpmLimit = 15,
    signal = null,
    usePromptSchemaFallback = false,
    omitSystemInstruction = false
  }) {
    const minSpacingMs = Math.ceil(60000 / Math.max(1, Number(rpmLimit) || 15));
    const elapsed = Date.now() - lastDispatchMs;
    if (elapsed < minSpacingMs) {
      await sleepWithSignal(minSpacingMs - elapsed, signal);
    }

    const endpoint = `${BASE_URL}/${encodeURIComponent(model)}:generateContent`;
    const generationConfig = {
      temperature,
      maxOutputTokens
    };

    if (responseMimeType) {
      generationConfig.responseMimeType = responseMimeType;
    }

    let effectiveUserPrompt = userPrompt;
    let effectiveSystem = systemPrompt;

    if (responseSchema && !usePromptSchemaFallback) {
      generationConfig.responseSchema = responseSchema;
    } else if (responseSchema && usePromptSchemaFallback) {
      effectiveUserPrompt = `${userPrompt}\n\nRespond ONLY with a valid JSON object matching this schema:\n${JSON.stringify(responseSchema)}`;
    }

    if (omitSystemInstruction && effectiveSystem) {
      effectiveUserPrompt = `${effectiveSystem}\n\n${effectiveUserPrompt}`;
      effectiveSystem = '';
    }

    const payload = {
      contents: [{ role: 'user', parts: [{ text: effectiveUserPrompt }] }],
      generationConfig
    };

    if (effectiveSystem) {
      payload.systemInstruction = { parts: [{ text: effectiveSystem }] };
    }

    let attempt = 0;
    while (true) {
      if (signal?.aborted) {
        throw new DOMException('Operation paused or aborted.', 'AbortError');
      }

      lastDispatchMs = Date.now();
      let res;
      try {
        res = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey
          },
          body: JSON.stringify(payload),
          signal
        });
      } catch (fetchErr) {
        if (fetchErr?.name === 'AbortError') throw fetchErr;
        if (attempt < MAX_RETRIES) {
          attempt++;
          const waitMs = Math.pow(2, attempt) * 1000 + Math.floor(Math.random() * 500);
          await sleepWithSignal(waitMs, signal);
          continue;
        }
        throw new Error(`Network/CORS failure reaching Gemini API: ${fetchErr.message}`);
      }

      if (res.ok) {
        const data = await res.json();
        const candidate = data?.candidates?.[0];
        if (!candidate) {
          const blockReason = data?.promptFeedback?.blockReason;
          throw new BatchParseError(`Model ${model} returned no candidate${blockReason ? ` (${blockReason})` : ''}.`);
        }

        const finishReason = candidate.finishReason || 'STOP';
        const text = (candidate.content?.parts || []).map((p) => p.text || '').join('');
        if (throwOnMaxTokens && finishReason === 'MAX_TOKENS') {
          throw new BatchParseError(`Model ${model} reached MAX_TOKENS.`);
        }
        if (!text) {
          throw new BatchParseError(`Empty output from ${model} (finishReason: ${finishReason}).`);
        }

        if (responseMimeType === 'application/json') {
          try {
            return parseFlexibleJson(text);
          } catch (jsonErr) {
            throw new BatchParseError(`JSON parse failed on ${model} (${finishReason}): ${jsonErr.message}`);
          }
        }
        return stripThinkingAndFences(text);
      }

      let errMsg = `HTTP ${res.status}`;
      try {
        const errJson = await res.json();
        if (errJson?.error?.message) errMsg = `HTTP ${res.status}: ${errJson.error.message}`;
      } catch (_ignore) {
        // Keep HTTP code
      }

      // Gemma / model schema 400 fallback: retry with prompt-described JSON instead of responseSchema
      if (res.status === 400 && responseSchema && !usePromptSchemaFallback) {
        return callSingleModel({
          apiKey,
          model,
          systemPrompt,
          userPrompt,
          responseSchema,
          responseMimeType,
          temperature,
          maxOutputTokens,
          throwOnMaxTokens,
          rpmLimit,
          signal,
          usePromptSchemaFallback: true,
          omitSystemInstruction: /gemma/i.test(model)
        });
      }

      // Second 400 fallback if a Gemma model also rejects responseMimeType or systemInstruction
      if (res.status === 400 && !omitSystemInstruction && /gemma/i.test(model)) {
        return callSingleModel({
          apiKey,
          model,
          systemPrompt,
          userPrompt,
          responseSchema,
          responseMimeType,
          temperature,
          maxOutputTokens,
          throwOnMaxTokens,
          rpmLimit,
          signal,
          usePromptSchemaFallback: true,
          omitSystemInstruction: true
        });
      }

      if (res.status === 404) {
        throw new ModelQuotaError(model, errMsg, res.status);
      }

      const isRetryable = res.status === 429 || res.status === 500 || res.status === 502 || res.status === 503 || res.status === 504;
      if (isRetryable) {
        if (attempt < MAX_RETRIES) {
          attempt++;
          const retryAfterSec = Number(res.headers.get('Retry-After'));
          const baseMs = Number.isFinite(retryAfterSec) && retryAfterSec > 0
            ? retryAfterSec * 1000
            : Math.pow(2, attempt) * 1400;
          const jitter = Math.floor(Math.random() * 600);
          await sleepWithSignal(baseMs + jitter, signal);
          continue;
        }
        throw new ModelQuotaError(model, errMsg, res.status);
      }

      throw new Error(errMsg);
    }
  }

  /**
   * Executes a Gemini/Gemma call across a model waterfall, retrying transient failures before cascading.
   */
  async function callGenerateContent({
    apiKey,
    model,
    modelChain = null,
    exhaustedModels = null,
    systemPrompt,
    userPrompt,
    responseSchema = null,
    responseMimeType = 'application/json',
    temperature = 0.1,
    maxOutputTokens = 65536,
    throwOnMaxTokens = false,
    failoverOnBatchParseError = false,
    rpmLimit = 15,
    signal = null,
    onLog = null,
    onModelUsed = null,
    onModelFailover = null
  }) {
    if (!apiKey) {
      throw new Error('Missing Gemini API key. Enter your AIza... key in Step 1.');
    }

    const baseChain = Array.isArray(modelChain) && modelChain.length > 0
      ? modelChain
      : model === 'gemini-4-neon'
        ? ELITE_WRITER_WATERFALL
      : [model || 'gemini-3.5-flash-lite'];

    refreshOutageRecovery();
    const exhausted = exhaustedModels instanceof Set ? exhaustedModels : new Set();

    async function runModelCycle(cycleChain, isRecoveryCycle) {
      if (isRecoveryCycle) {
        cycleChain.forEach((candidate) => exhausted.delete(candidate));
      }

      const available = cycleChain.filter((candidate) => !exhausted.has(candidate));
      const candidates = available.length > 0 ? available : cycleChain.slice();

      for (let i = 0; i < candidates.length; i++) {
        const activeModel = candidates[i];
        try {
          const result = await callSingleModel({
            apiKey,
            model: activeModel,
            systemPrompt,
            userPrompt,
            responseSchema,
            responseMimeType,
            temperature,
            maxOutputTokens,
            throwOnMaxTokens,
            rpmLimit,
            signal
          });
          if (isRecoveryCycle) {
            outageRecovery.active = true;
            outageRecovery.recoveredAt = Date.now();
            exhausted.delete(activeModel);
            logModelStatus(`Model recovery succeeded with ${activeModel}; resuming the pipeline.`, 'ok', onLog);
          }
          noteModelSuccess();
          if (onModelUsed) onModelUsed(activeModel);
          return result;
        } catch (err) {
          if (err?.name === 'AbortError') throw err;
          if (err instanceof BatchParseError && failoverOnBatchParseError && i < candidates.length - 1) {
            logModelStatus(
              `Structured output from ${activeModel} was truncated or invalid (${err.message}); failing over to ${candidates[i + 1]}.`,
              'warn',
              onLog
            );
            continue;
          }
          if (!(err instanceof ModelQuotaError)) throw err;

          if (err.dailyQuota || err.status === 404) exhausted.add(activeModel);
          if (i >= candidates.length - 1) throw err;

          const nextModel = candidates[i + 1];
          const failover = {
            fromModel: activeModel,
            toModel: nextModel,
            reason: err.message,
            status: err.status,
            dailyQuota: err.dailyQuota
          };
          const limitType = err.dailyQuota ? 'Daily quota exhausted' : 'Quota/availability limit';
          const message = `${limitType} on ${activeModel} (${err.message}); failing over to ${nextModel}.`;
          if (onModelFailover) onModelFailover(failover);
          logModelStatus(message, 'warn', onLog);
          if (typeof global.dispatchEvent === 'function' && typeof global.CustomEvent === 'function') {
            global.dispatchEvent(new global.CustomEvent('threadbench:model-failover', { detail: failover }));
          }
        }
      }
    }

    let isRecoveryCycle = false;
    let cycleChain = baseChain.slice();
    while (true) {
      try {
        return await runModelCycle(cycleChain, isRecoveryCycle);
      } catch (err) {
        if (err?.name === 'AbortError') throw err;
        if (!(err instanceof ModelQuotaError)) throw err;
        if (err.status === 404) throw err;

        refreshOutageRecovery();
        if (!outageRecovery.active) {
          outageRecovery.active = true;
          outageRecovery.failedCycles = 0;
          outageRecovery.recoveredAt = 0;
        } else if (isRecoveryCycle || outageRecovery.recoveredAt) {
          outageRecovery.failedCycles++;
        }

        if (outageRecovery.failedCycles >= MAX_OUTAGE_RECOVERY_CYCLES) {
          logModelStatus(
            `All model recovery cycles failed (${MAX_OUTAGE_RECOVERY_CYCLES}); automatic retries stopped. Resume the pipeline when you are ready.`,
            'err',
            onLog
          );
          throw err;
        }

        const nextCycle = outageRecovery.failedCycles + 1;
        const recoveryChain = getRecoveryChain(baseChain);
        logModelStatus(
          `All available models failed. Waiting 1 hour before recovery cycle ${nextCycle}/${MAX_OUTAGE_RECOVERY_CYCLES}, starting with ${recoveryChain[0]}.`,
          'warn',
          onLog
        );
        await sleepWithSignal(OUTAGE_RETRY_DELAY_MS, signal);
        cycleChain = recoveryChain;
        isRecoveryCycle = true;
      }
    }
  }

  /**
   * Samples up to 50 diverse posts trimmed to 1,500 chars each to auto-detect domain metrics.
   */
  async function autoDetectDomainMetrics(posts, { apiKey, model, modelChain, exhaustedModels, rpmLimit = 15, signal = null, onLog = null, onModelUsed = null }) {
    if (!posts || posts.length === 0) {
      throw new Error('No posts available to sample for Auto-Detect.');
    }

    const bucketA = posts.filter((p) => p.bucket === 'progress');
    const bucketB = posts.filter((p) => p.bucket === 'stall');
    const chosen = [];

    function pickEvenly(arr, targetCount) {
      if (arr.length <= targetCount) return arr.slice();
      const out = [];
      const step = arr.length / targetCount;
      for (let i = 0; i < targetCount; i++) {
        out.push(arr[Math.floor(i * step)]);
      }
      return out;
    }

    const targetB = Math.min(10, bucketB.length);
    const targetA = Math.min(AUTO_DETECT_SAMPLE_LIMIT - targetB, bucketA.length);
    chosen.push(...pickEvenly(bucketA, targetA), ...pickEvenly(bucketB, targetB));

    const samplePayload = chosen.slice(0, AUTO_DETECT_SAMPLE_LIMIT).map((p) => ({
      post_id: p.post_id,
      bucket: p.bucket,
      flair: p.flair || '',
      excerpt: trimPostBody(p.full_text || p.text, AUTO_DETECT_CHAR_LIMIT)
    }));

    const schema = {
      type: 'OBJECT',
      properties: {
        domain_context: {
          type: 'STRING',
          description: 'Concise domain/subreddit description, e.g. "r/chess rapid rating progression"'
        },
        recommended_primary_metric: {
          type: 'STRING',
          description: 'snake_case name of the cumulative OUTCOME/MILESTONE metric (e.g. end_elo, total_hours, mile_seconds, weight_lost) — NEVER a daily habit metric like daily_minutes.'
        },
        recommended_tier_breakpoints: {
          type: 'STRING',
          description: 'Comma-separated clean round milestone breakpoints matching recommended_primary_metric, e.g. "1000, 1200, 1400, 1500" or "480, 420, 360"'
        },
        rescue_keywords: {
          type: 'ARRAY',
          items: { type: 'STRING' },
          description: '5 to 8 short, domain-specific milestone terms or units likely to appear in successful post titles, not generic words (e.g. ["hours", "level", "roadmap"]).'
        },
        elite_cutoff: {
          type: 'OBJECT',
          properties: {
            mode: { type: 'STRING', enum: ['auto_top10', 'custom_rule'] },
            metric: { type: 'STRING' },
            op: { type: 'STRING', enum: ['>=', '<=', '=='] },
            value: { type: 'STRING' }
          },
          required: ['mode', 'metric', 'op', 'value']
        },
        metrics: {
          type: 'ARRAY',
          items: {
            type: 'OBJECT',
            properties: {
              name: { type: 'STRING', description: 'snake_case field identifier' },
              type: { type: 'STRING', enum: ['number', 'string', 'boolean'] },
              direction: { type: 'STRING', enum: ['higher_is_better', 'lower_is_better', 'neutral'] },
              description: { type: 'STRING', description: 'Clear unit and extraction guidance' }
            },
            required: ['name', 'type', 'direction', 'description']
          }
        }
      },
      required: [
        'domain_context',
        'recommended_primary_metric',
        'recommended_tier_breakpoints',
        'rescue_keywords',
        'elite_cutoff',
        'metrics'
      ]
    };

    const systemPrompt = [
      'You design structured extraction schemas for Reddit community progression meta-analyses.',
      'Given up to 50 sample posts, infer the domain and 3 to 6 concrete, consistently extractable custom metrics.',
      'CRITICAL: Strongly prefer a CUMULATIVE OUTCOME or MILESTONE metric (such as end_elo, target_rating, total_hours, mile_seconds, weight_lost, current_1rm) over daily/weekly input habits (like daily_study_minutes or weekly_runs) when selecting recommended_primary_metric and elite_cutoff.',
      'Generate clean, round, realistic recommended_tier_breakpoints that match that cumulative outcome metric.',
      'Return 5 to 8 short, domain-specific milestone terms or units that commonly appear in successful milestone post titles as rescue_keywords. Prefer specific units, ranks, levels, named milestones, or domain terms; avoid generic words.',
      'Use clean snake_case names. Do NOT duplicate universal fields (sentiment, duration_days, primary_method, supplemental_tools).'
    ].join(' ');

    const userPrompt = `Analyze these ${samplePayload.length} sampled Reddit posts and propose the optimal ThreadBench schema:\n\n${JSON.stringify(samplePayload)}`;

    return callGenerateContent({
      apiKey,
      model,
      modelChain,
      exhaustedModels,
      systemPrompt,
      userPrompt,
      responseSchema: schema,
      temperature: 0.15,
      maxOutputTokens: 65536,
      throwOnMaxTokens: true,
      failoverOnBatchParseError: true,
      rpmLimit,
      signal,
      onLog,
      onModelUsed
    });
  }

  /**
   * Builds dynamic Gemini responseSchema for Pass-1 batched extraction.
   */
  function buildPass1Schema(customMetrics = []) {
    const itemProps = {
      post_id: { type: 'STRING' },
      is_valid_progress_report: {
        type: 'BOOLEAN',
        description: 'True only when the author describes their own personal progress with at least one concrete milestone, metric, or timeline, or explicitly describes a personal plateau/stall/burnout/recovery. False for general encouragement, advice, questions, resource lists, discussion/debate threads, rants/feature requests, memes, or posts without a personal milestone, metric, timeline, or plateau.'
      },
      rejection_reason: {
        type: 'STRING',
        nullable: true,
        enum: ['general_question', 'resource_list', 'discussion_or_debate', 'rant_or_feature_request', 'other_non_report']
      },
      primary_method: {
        type: 'STRING',
        nullable: true,
        description: 'Short standardized label for main routine/method used (e.g. "Tactics puzzles", "80/20 Zone 2", "Comprehensible input").'
      },
      supplemental_tools: {
        type: 'ARRAY',
        items: { type: 'STRING' },
        description: 'Extra tools, apps, coaches, books, or secondary methods used alongside primary_method. Empty array if purist/single-method.'
      },
      duration_days: {
        type: 'NUMBER',
        nullable: true,
        description: 'Total elapsed calendar days of practice/training reported at this checkpoint (months*30.4, years*365). Null if unstated.'
      },
      sentiment_1_to_10: {
        type: 'NUMBER',
        nullable: true,
        description: 'Overall emotional sentiment toward progress from 1 (discouraged/quitting) to 10 (euphoric). 7-8 means positive with caveats.'
      },
      hit_plateau: {
        type: 'BOOLEAN',
        description: 'True if author mentions hitting a plateau, slump, burnout, regression, or taking a break.'
      },
      positive_reasons: {
        type: 'ARRAY',
        items: { type: 'STRING' },
        description: 'Up to 2 concise reasons why author feels positive about progress.'
      },
      struggle_reasons: {
        type: 'ARRAY',
        items: { type: 'STRING' },
        description: 'Up to 3 concise difficulties, frustrations, or weak areas mentioned.'
      },
      stall_reasons: {
        type: 'ARRAY',
        items: { type: 'STRING' },
        description: 'If hit_plateau or Bucket B stall post: up to 2 short reasons for stalling (e.g. burnout, boredom, injury, tilt). Empty array otherwise.'
      },
      recovery_actions: {
        type: 'ARRAY',
        items: { type: 'STRING' },
        description: 'Actions that helped the author recover from a plateau or stall (e.g. took a break, lowered daily goal, switched routine). Empty array if none.'
      },
      did_recover: {
        type: 'BOOLEAN',
        nullable: true,
        description: 'If post describes a stall/plateau, whether the author reports resuming or getting past it. Null if not applicable.'
      },
      notable_quote: {
        type: 'STRING',
        nullable: true,
        description: 'A concise verbatim quote of 1-2 sentences maximum (under 200 chars total) capturing a revealing insight or feeling from the post.'
      }
    };

    const requiredFields = [
      'post_id',
      'is_valid_progress_report',
      'rejection_reason',
      'primary_method',
      'supplemental_tools',
      'duration_days',
      'sentiment_1_to_10',
      'hit_plateau',
      'positive_reasons',
      'struggle_reasons',
      'stall_reasons',
      'recovery_actions',
      'did_recover',
      'notable_quote'
    ];

    const validCustom = (customMetrics || []).filter((m) => m && m.name);
    if (validCustom.length > 0) {
      const metricProps = {};
      const metricReq = [];
      for (const m of validCustom) {
        const schemaType = m.type === 'number' ? 'NUMBER' : m.type === 'boolean' ? 'BOOLEAN' : 'STRING';
        metricProps[m.name] = {
          type: schemaType,
          nullable: true,
          description: String(m.name).trim().toLowerCase() === 'speaking_hours'
            ? 'Number of personal speaking hours reported. Leave null if the author only says they have not started speaking yet; use 0 only for an explicit milestone such as "0 hours speaking at 1,000 hours".'
            : (m.description || `${m.name} (${m.direction || 'neutral'})`)
        };
        metricReq.push(m.name);
      }
      itemProps.metrics = {
        type: 'OBJECT',
        properties: metricProps,
        required: metricReq
      };
      requiredFields.push('metrics');
    }

    return {
      type: 'OBJECT',
      properties: {
        results: {
          type: 'ARRAY',
          items: {
            type: 'OBJECT',
            properties: itemProps,
            required: requiredFields
          }
        }
      },
      required: ['results']
    };
  }

  /**
   * Builds Gemini responseSchema for Pass-2 Elite Cohort Deep-Dive.
   */
  function buildPass2Schema() {
    return {
      type: 'OBJECT',
      properties: {
        results: {
          type: 'ARRAY',
          items: {
            type: 'OBJECT',
            properties: {
              post_id: { type: 'STRING' },
              method_works: {
                type: 'BOOLEAN',
                nullable: true,
                description: 'Whether author concludes their core method/approach works overall.'
              },
              what_they_do_well: {
                type: 'ARRAY',
                items: { type: 'STRING' },
                description: 'Up to 3 things this elite/top-tier author reports doing well or succeeding at.'
              },
              remaining_struggles: {
                type: 'ARRAY',
                items: { type: 'STRING' },
                description: 'Up to 4 remaining weaknesses, difficulties, or limitations even at this top tier.'
              },
              advice_given: {
                type: 'ARRAY',
                items: { type: 'STRING' },
                description: 'Up to 3 concise pieces of advice offered to lower-tier learners/participants.'
              },
              regrets_mentioned: {
                type: 'ARRAY',
                items: { type: 'STRING' },
                description: 'Up to 3 explicit regrets or things they wish they had done differently earlier.'
              },
              meets_expectations: {
                type: 'STRING',
                nullable: true,
                enum: ['exceeds', 'meets', 'falls_short', 'not_mentioned']
              }
            },
            required: [
              'post_id',
              'method_works',
              'what_they_do_well',
              'remaining_struggles',
              'advice_given',
              'regrets_mentioned',
              'meets_expectations'
            ]
          }
        }
      },
      required: ['results']
    };
  }

  /**
   * Runs one batch (or recursively auto-splits on JSON/token failures down to size 1).
   */
  async function executeBatchWithSplit({
    items,
    schema,
    systemPrompt,
    formatBatchPrompt,
    apiKey,
    model,
    modelChain,
    exhaustedModels,
    rpmLimit,
    signal,
    onLog,
    onModelUsed
  }) {
    try {
      const parsed = await callGenerateContent({
        apiKey,
        model,
        modelChain,
        exhaustedModels,
        systemPrompt,
        userPrompt: formatBatchPrompt(items),
        responseSchema: schema,
        temperature: 0.1,
        maxOutputTokens: 65536,
        throwOnMaxTokens: true,
        failoverOnBatchParseError: items.length === 1,
        rpmLimit,
        signal,
        onLog,
        onModelUsed
      });

      const list = Array.isArray(parsed?.results) ? parsed.results : [];
      if (list.length === 0 && items.length > 0) {
        throw new BatchParseError('Model returned an empty results array.');
      }

      const byId = new Map();
      for (const row of list) {
        if (row && row.post_id) byId.set(String(row.post_id), row);
      }

      if (items.length === 1 && byId.size === 0 && list.length === 1) {
        const solo = { ...list[0], post_id: items[0].post_id };
        byId.set(items[0].post_id, solo);
      }

      const matched = [];
      const missing = [];
      for (const post of items) {
        if (byId.has(post.post_id)) matched.push(byId.get(post.post_id));
        else missing.push(post);
      }

      if (missing.length > 0 && items.length > 1) {
        if (onLog) {
          onLog(`Batch returned ${matched.length}/${items.length} posts; retrying ${missing.length} missing item(s)…`, 'warn');
        }
        const recovered = await executeBatchWithSplit({
          items: missing,
          schema,
          systemPrompt,
          formatBatchPrompt,
          apiKey,
          model,
          modelChain,
          exhaustedModels,
          rpmLimit,
          signal,
          onLog,
          onModelUsed
        });
        return matched.concat(recovered);
      }

      return matched;
    } catch (err) {
      if (err?.name === 'AbortError') throw err;
      if (err instanceof BatchParseError && items.length > 1) {
        const mid = Math.ceil(items.length / 2);
        if (onLog) {
          const reason = /MAX_TOKENS/.test(err.message)
            ? 'MAX_TOKENS'
            : /JSON parse failed/.test(err.message)
              ? 'truncated JSON output'
              : null;
          const message = reason
            ? `Batch truncated (${reason}) - auto-splitting ${items.length} posts into ${mid} + ${items.length - mid}...`
            : `Splitting batch (${items.length} -> ${mid} + ${items.length - mid}) after parse/token limit error: ${err.message}`;
          onLog(message, 'warn');
        }
        const left = await executeBatchWithSplit({
          items: items.slice(0, mid),
          schema,
          systemPrompt,
          formatBatchPrompt,
          apiKey,
          model,
          modelChain,
          exhaustedModels,
          rpmLimit,
          signal,
          onLog,
          onModelUsed
        });
        const right = await executeBatchWithSplit({
          items: items.slice(mid),
          schema,
          systemPrompt,
          formatBatchPrompt,
          apiKey,
          model,
          modelChain,
          exhaustedModels,
          rpmLimit,
          signal,
          onLog,
          onModelUsed
        });
        return left.concat(right);
      }
      if (err instanceof BatchParseError && items.length === 1) {
        if (onLog) {
          onLog(`Skipping unparseable post ${items[0].post_id} after split: ${err.message}`, 'warn');
        }
        return [{
          post_id: items[0].post_id,
          is_valid_progress_report: false,
          rejection_reason: 'other_non_report'
        }];
      }
      throw err;
    }
  }

  /**
   * Runs Pass-1 batched extraction across all surviving posts not already saved in IndexedDB.
   */
  async function runPass1Extraction({
    runId,
    posts,
    existingMap = new Map(),
    config,
    apiKey,
    exhaustedModels = new Set(),
    signal,
    onBatchDone,
    onLog,
    onModelUsed
  }) {
    const pending = posts.filter((p) => !existingMap.has(p.post_id));
    const batchSize = Math.max(5, Math.min(25, Number(config.batchSize) || 18));
    const schema = buildPass1Schema(config.metrics || []);
    const modelChain = resolveModelChain(config, 'bulk');

    const batches = [];
    for (let i = 0; i < pending.length; i += batchSize) {
      batches.push(pending.slice(i, i + batchSize));
    }

    const totalBatchesAll = Math.max(1, Math.ceil(posts.length / batchSize));
    const alreadyDoneBatches = Math.floor(existingMap.size / batchSize);

    const systemPrompt = [
      `You are an objective quantitative data extractor analyzing Reddit posts for: "${config.domainContext || 'Community progression'}".`,
      'For every post in the input array, echo the exact post_id and extract structured fields strictly grounded in the text.',
      'Rules:',
      '- Never invent metrics or numbers not stated or clearly implied by the author.',
      '- Convert reported duration (months*30.4, years*365, weeks*7) into duration_days; use null if no duration is stated.',
      '- Set is_valid_progress_report=true only for a personal report containing at least one concrete milestone, metric, timeline, or an explicit personal plateau/stall/burnout/recovery. Reject general encouragement, advice, questions, resource lists, debate/discussion, and rants/feature requests.',
      '- For rejected reports, set rejection_reason only to general_question, resource_list, discussion_or_debate, rant_or_feature_request, or other_non_report.',
      '- When extracting speaking_hours, leave it null if the user merely says they have not started speaking or do not yet have speaking experience. Extract 0 only when the zero is an explicit personal milestone framed with a timeline or comparison (for example, "0 hours speaking at 1,000 hours").',
      '- sentiment_1_to_10 reflects how the author feels about their own progress (1=discouraged/quitting, 5=mixed/neutral, 7-8=positive with caveats, 9-10=euphoric).',
      '- For Bucket B ("stall") posts, mark is_valid_progress_report=true if it is a genuine personal stall/burnout/plateau/recovery account.',
      '- Keep reason tags concise (2-5 words each) so similar themes aggregate cleanly.',
      '- Keep notable_quote concise: 1-2 sentences maximum.'
    ].join('\n');

    const formatBatchPrompt = (items) => {
      const formatted = items.map((p) => ({
        post_id: p.post_id,
        bucket: p.bucket,
        flair: p.flair || '',
        created_date: p.created_iso ? p.created_iso.slice(0, 10) : '',
        text: trimPostBody(p.full_text || p.text)
      }));
      return `Extract structured records for all ${items.length} posts below:\n\n${JSON.stringify(formatted)}`;
    };

    const allResults = new Map(existingMap);

    for (let bIdx = 0; bIdx < batches.length; bIdx++) {
      if (signal?.aborted) {
        throw new DOMException('Paused by user.', 'AbortError');
      }

      const batchPosts = batches[bIdx];
      const extractedRows = await executeBatchWithSplit({
        items: batchPosts,
        schema,
        systemPrompt,
        formatBatchPrompt,
        apiKey,
        modelChain,
        exhaustedModels,
        rpmLimit: config.rpmLimit || 15,
        signal,
        onLog,
        onModelUsed
      });

      const postLookup = new Map(batchPosts.map((p) => [p.post_id, p]));
      const enriched = extractedRows.map((row) => {
        const src = postLookup.get(row.post_id);
        return {
          ...row,
          bucket: src?.bucket || 'progress',
          author: src?.author || '',
          created_utc: src?.created_utc || 0,
          upvotes: src?.upvotes || 0
        };
      });

      if (runId && ThreadBench.Storage) {
        await ThreadBench.Storage.saveExtractions(runId, 'pass1', enriched);
      }

      for (const rec of enriched) {
        allResults.set(rec.post_id, rec);
      }

      if (onBatchDone) {
        await onBatchDone({
          batchIndex: bIdx + 1,
          pendingBatches: batches.length,
          completedCount: allResults.size,
          totalPosts: posts.length,
          totalBatchesAll,
          completedBatchesAll: Math.min(totalBatchesAll, alreadyDoneBatches + bIdx + 1),
          resultsMap: allResults
        });
      }
    }

    return allResults;
  }

  /**
   * Runs Pass-2 Elite Cohort Deep-Dive strictly on deduplicated latest reports of elite authors.
   */
  async function runPass2EliteDeepDive({
    runId,
    elitePosts,
    existingPass2Map = new Map(),
    config,
    apiKey,
    exhaustedModels = new Set(),
    signal,
    onBatchDone,
    onLog,
    onModelUsed
  }) {
    const pending = elitePosts.filter((p) => !existingPass2Map.has(p.post_id));
    const batchSize = Math.max(5, Math.min(20, Number(config.batchSize) || 15));
    const schema = buildPass2Schema();
    const modelChain = resolveModelChain(config, 'elite');

    const batches = [];
    for (let i = 0; i < pending.length; i += batchSize) {
      batches.push(pending.slice(i, i + batchSize));
    }

    const systemPrompt = [
      `You are conducting a qualitative deep-dive on top-tier / elite cohort Reddit reports for: "${config.domainContext || 'Community progression'}".`,
      'Each post is the latest milestone report from a unique top-cohort author.',
      'Extract strictly what the author reports: whether their core method works, what they do well, remaining struggles at the top tier, advice offered, and explicit regrets.',
      'Keep extracted tags concise (2-5 words) so recurring themes cluster cleanly.'
    ].join('\n');

    const formatBatchPrompt = (items) => {
      const formatted = items.map((p) => ({
        post_id: p.post_id,
        flair: p.flair || '',
        text: trimPostBody(p.full_text || p.text)
      }));
      return `Perform an elite cohort deep-dive on these ${items.length} posts:\n\n${JSON.stringify(formatted)}`;
    };

    const allPass2 = new Map(existingPass2Map);
    let lastModelUsed = modelChain[0];

    for (let bIdx = 0; bIdx < batches.length; bIdx++) {
      if (signal?.aborted) {
        throw new DOMException('Paused by user.', 'AbortError');
      }

      const batchPosts = batches[bIdx];
      const rows = await executeBatchWithSplit({
        items: batchPosts,
        schema,
        systemPrompt,
        formatBatchPrompt,
        apiKey,
        modelChain,
        exhaustedModels,
        rpmLimit: config.rpmLimit || 15,
        signal,
        onLog,
        onModelUsed: (m) => {
          lastModelUsed = m;
          if (onModelUsed) onModelUsed(m);
        }
      });

      if (runId && ThreadBench.Storage) {
        await ThreadBench.Storage.saveExtractions(runId, 'pass2', rows);
      }

      for (const rec of rows) {
        allPass2.set(rec.post_id, rec);
      }

      if (onBatchDone) {
        await onBatchDone({
          batchIndex: bIdx + 1,
          totalBatches: batches.length,
          completedCount: allPass2.size,
          totalPosts: elitePosts.length,
          model: lastModelUsed
        });
      }
    }

    return allPass2;
  }

  /**
   * Lightweight single-call taxonomy clustering pass normalizing free-text phrases into canonical themes.
   */
  async function clusterReasonTags({
    pass1List,
    pass2List,
    config,
    apiKey,
    exhaustedModels = new Set(),
    signal,
    onLog,
    onModelUsed
  }) {
    const categories = {
      positive_reasons: new Map(),
      struggle_reasons: new Map(),
      stall_reasons: new Map(),
      recovery_actions: new Map(),
      what_they_do_well: new Map(),
      remaining_struggles: new Map(),
      advice_given: new Map(),
      regrets_mentioned: new Map()
    };

    function collect(list, keys) {
      for (const item of list) {
        for (const k of keys) {
          const arr = Array.isArray(item?.[k]) ? item[k] : [];
          for (const raw of arr) {
            const cleaned = String(raw || '').trim();
            if (!cleaned) continue;
            const norm = cleaned.toLowerCase();
            categories[k].set(norm, (categories[k].get(norm) || 0) + 1);
          }
        }
      }
    }

    collect(pass1List, ['positive_reasons', 'struggle_reasons', 'stall_reasons', 'recovery_actions']);
    collect(pass2List, ['what_they_do_well', 'remaining_struggles', 'advice_given', 'regrets_mentioned']);

    const inputBuckets = {};
    let totalUnique = 0;
    for (const [cat, freqMap] of Object.entries(categories)) {
      if (freqMap.size === 0) continue;
      const sorted = Array.from(freqMap.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 120)
        .map(([tag]) => tag);
      inputBuckets[cat] = sorted;
      totalUnique += sorted.length;
    }

    if (totalUnique === 0) {
      return {};
    }

    const schema = {
      type: 'OBJECT',
      properties: {
        mappings: {
          type: 'ARRAY',
          items: {
            type: 'OBJECT',
            properties: {
              category: { type: 'STRING' },
              raw_tag: { type: 'STRING' },
              canonical_label: { type: 'STRING' }
            },
            required: ['category', 'raw_tag', 'canonical_label']
          }
        }
      },
      required: ['mappings']
    };

    const modelChain = resolveModelChain(config, 'bulk');

    const systemPrompt = [
      `You are normalizing qualitative tags extracted from Reddit posts for: "${config.domainContext || 'Community progression'}".`,
      'Within each category independently, merge synonymous or near-identical raw_tags into 4 to 12 clear, human-readable canonical_label themes (2-6 words each, Title Case or clear phrase).',
      'Preserve the exact category and raw_tag strings so deterministic code can join them back.'
    ].join(' ');

    const tagItems = Object.entries(inputBuckets).flatMap(([category, tags]) =>
      tags.map((raw_tag) => ({ category, raw_tag }))
    );

    async function clusterWithSplit(items) {
      const buckets = {};
      for (const { category, raw_tag } of items) {
        if (!buckets[category]) buckets[category] = [];
        buckets[category].push(raw_tag);
      }

      try {
        return await callGenerateContent({
          apiKey,
          modelChain,
          exhaustedModels,
          systemPrompt,
          userPrompt: `Cluster these extracted tag lists into clean canonical themes per category:\n\n${JSON.stringify(buckets)}`,
          responseSchema: schema,
          temperature: 0.1,
          maxOutputTokens: 65536,
          throwOnMaxTokens: true,
          failoverOnBatchParseError: items.length === 1,
          rpmLimit: config.rpmLimit || 15,
          signal,
          onLog,
          onModelUsed
        });
      } catch (err) {
        if (err?.name === 'AbortError') throw err;
        if (!(err instanceof BatchParseError)) throw err;

        if (items.length > 1) {
          const mid = Math.ceil(items.length / 2);
          const reason = /MAX_TOKENS/.test(err.message) ? 'MAX_TOKENS' : 'truncated JSON output';
          if (onLog) {
            onLog(`Batch truncated (${reason}) - auto-splitting ${items.length} tags into ${mid} + ${items.length - mid}...`, 'warn');
          }
          const left = await clusterWithSplit(items.slice(0, mid));
          const right = await clusterWithSplit(items.slice(mid));
          return {
            mappings: [
              ...(Array.isArray(left?.mappings) ? left.mappings : []),
              ...(Array.isArray(right?.mappings) ? right.mappings : [])
            ]
          };
        }

        if (onLog) {
          onLog(`Skipping unclusterable tag "${items[0]?.raw_tag || ''}" after model failover: ${err.message}`, 'warn');
        }
        return { mappings: [] };
      }
    }

    const res = await clusterWithSplit(tagItems);

    const taxonomy = {};
    for (const cat of Object.keys(categories)) {
      taxonomy[cat] = {};
    }

    const mappings = Array.isArray(res?.mappings) ? res.mappings : [];
    for (const m of mappings) {
      if (!m?.category || !m?.raw_tag || !m?.canonical_label) continue;
      if (!taxonomy[m.category]) taxonomy[m.category] = {};
      taxonomy[m.category][String(m.raw_tag).trim().toLowerCase()] = String(m.canonical_label).trim();
    }

    return taxonomy;
  }

  ThreadBench.Gemini = {
    BULK_WATERFALL,
    ELITE_WRITER_WATERFALL,
    BatchParseError,
    ModelQuotaError,
    resolveModelChain,
    resetOutageRecovery,
    callGenerateContent,
    autoDetectDomainMetrics,
    buildPass1Schema,
    buildPass2Schema,
    runPass1Extraction,
    runPass2EliteDeepDive,
    clusterReasonTags
  };
})(window);
