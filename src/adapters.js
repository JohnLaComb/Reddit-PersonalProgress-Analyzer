(function (global) {
  'use strict';

  const ThreadBench = (global.ThreadBench = global.ThreadBench || {});

  const REDDIT_WORD_FLOOR = 100;
  const GENERAL_WORD_FLOOR = 200;
  const YIELD_INTERVAL = 1500;

  const IGNORED_REDDIT_AUTHORS = new Set([
    '[deleted]',
    '[removed]',
    'AutoModerator',
    'RemindMeBot',
    'WikiSummarizerBot'
  ]);

  const BUCKET_A_FLAIR_RE = /\b(progress|update|milestone|report|success|retrospective|journey|achievement|level\s*\d+|rank\s*up|victory|pr\b|pb\b)\b/i;
  const BUCKET_B_FLAIR_RE = /\b(rant|vent|burnout|quit|quitting|plateau|struggle|stuck|tilt|motivation|help|slump|regression)\b/i;
  const AUTO_DROP_FLAIR_RE = /meme|shitpost|announcement|meta|weekly thread/i;
  const HIGH_SIGNAL_FLAIR_RE = /progress|report|win|achievement|milestone|update|success|before.*after|victory/i;
  const UNIVERSAL_MILESTONE_RE = /\b(progress\s*report|update|milestone|level\s*\d+|w\d+d\d+|before\s*(&|and)\s*after|race\s*report)\b|\b\d+(\.\d+)?\s*(hrs?|hours?|days?|weeks?|months?|years?|elo|rating|wpm|lbs?|kg|k|miles?|streak)\b|\b(hit|reached|crossed|passed|broke|completed|finished)\s+\d+/i;
  const QUESTION_TITLE_RE = /^(how|what|should|can|anyone|does|why|is it)\b/i;

  const PROGRESS_TIMEFRAME_RE = /\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten|twelve|eighteen|twenty)\s+(months?|years?|yrs?|weeks?|wks?|days?|hours?|hrs?)\b/i;
  const PROGRESS_MILESTONE_RE = /\b(progress\s*(?:report|update)|milestone(?:\s*update)?|(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|twelve|eighteen|twenty)[\s-]+(?:months?|years?|yrs?|weeks?|days?)(?:\s+[\w-]+){0,2}\s+update|retrospective|journey|routine|check[\s-]?in|before\s+and\s+after|(?:from\s+)?\d{2,}[\w.:/]*\s+to\s+\d{2,}[\w.:/]*|finally\s+(hit|broke|crossed|reached)|started\s+(at|from|back\s+in)|takeaways?|what\s+worked)\b/i;
  const PROGRESS_METRIC_RE = /\b(elo|rating|pr|pb|1rm|wpm|pace|streak|level\s*\d+|tier|section|km|miles?|mpw|hours?\s+logged|study\s+hours?|lbs|kg)\b/i;

  const STALL_KEYWORD_RE = /\b(quit|quitting|give\s+up|giving\s+up|burned?\s*out|burnt\s*out|burnout|burn\s*out|plateau|plateaued|plateaus|stuck\s+(at|in|around)|hit(?:ting)?\s+a\s+wall|tilt|tilted|slump|regression|taking\s+(?:a|some|two|\d+)\s+(?:break|weeks?\s+off|days?\s+off|months?\s+off)|time\s+off|pausing|paused|hiatus|lost\s+motivation|demotivated|discouraged|thinking\s+of\s+(stopping|quitting)|fell\s+off|losing\s+interest)\b/gi;

  function parseTimestampSec(val) {
    if (val === undefined || val === null || val === '') return 0;
    const asNum = Number(val);
    if (Number.isFinite(asNum) && asNum > 0) return Math.floor(asNum);
    const parsedMs = Date.parse(String(val));
    return Number.isFinite(parsedMs) ? Math.floor(parsedMs / 1000) : 0;
  }

  function yieldToMain() {
    return new Promise((resolve) => setTimeout(resolve, 0));
  }

  /**
   * Strips markdown links/URLs before counting prose words.
   * @param {string} text
   * @returns {number}
   */
  function countWords(text) {
    if (!text) return 0;
    const cleaned = text
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '$1')
      .replace(/https?:\/\/\S+/gi, ' ')
      .replace(/[`*_~>#|]/g, ' ')
      .trim();
    if (!cleaned) return 0;
    return cleaned.split(/\s+/).filter(Boolean).length;
  }

  /**
   * Counts non-overlapping regex matches for Stage-1 scoring.
   * @param {string} text
   * @param {RegExp} regex
   * @returns {number}
   */
  function countRegexHits(text, regex) {
    const globalRe = new RegExp(regex.source, regex.flags.includes('g') ? regex.flags : `${regex.flags}g`);
    const matches = text.match(globalRe);
    return matches ? matches.length : 0;
  }

  function isHighSignalFlair(flair) {
    return HIGH_SIGNAL_FLAIR_RE.test(String(flair || ''));
  }

  function isQuestionTitle(title) {
    const trimmed = String(title || '').trim();
    return trimmed.endsWith('?') || QUESTION_TITLE_RE.test(trimmed);
  }

  function titleMatchesRescueKeywords(title, rescueKeywords) {
    if (!Array.isArray(rescueKeywords)) return false;
    return rescueKeywords.some((keyword) => {
      const normalized = String(keyword || '').trim();
      if (!normalized || normalized.length > 40) return false;
      const escaped = normalized.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
      return new RegExp(`\\b${escaped}\\b`, 'i').test(title);
    });
  }

  /**
   * Classifies a normalized Reddit post into Bucket A ('progress'), Bucket B ('stall'), or rejects it.
   * @param {object} post
   * @param {object} options
   * @returns {{ accepted: boolean, bucket?: 'progress'|'stall', reason?: string, stage1Signals?: string[] }}
   */
  function classifyStage1(post, options = {}) {
    const bypass = Boolean(options.bypassStage1);
    const legacy = Boolean(options.legacyStage1);
    const combinedText = `${post.title ? post.title + '\n' : ''}${post.text || ''}`;
    const flair = (post.flair || '').trim();

    const stallFlair = flair ? BUCKET_B_FLAIR_RE.test(flair) : false;
    const highSignalFlair = isHighSignalFlair(flair);
    const progressFlair = highSignalFlair || (flair ? BUCKET_A_FLAIR_RE.test(flair) : false);

    if (AUTO_DROP_FLAIR_RE.test(flair)) {
      return { accepted: false, reason: 'auto_drop_flair' };
    }

    const inMilestoneRescueRange = !legacy && post.word_count >= REDDIT_WORD_FLOOR && post.word_count < GENERAL_WORD_FLOOR && !highSignalFlair;
    const rescueMatch = inMilestoneRescueRange &&
      !isQuestionTitle(post.title) &&
      (UNIVERSAL_MILESTONE_RE.test(post.title || '') || titleMatchesRescueKeywords(post.title || '', options.rescueKeywords));

    if (!bypass && (post.word_count < REDDIT_WORD_FLOOR ||
      (!legacy && post.word_count < GENERAL_WORD_FLOOR && !highSignalFlair && !rescueMatch))) {
      return { accepted: false, reason: 'below_word_floor' };
    }

    const timeframeHits = countRegexHits(combinedText, PROGRESS_TIMEFRAME_RE);
    const milestoneHits = countRegexHits(combinedText, PROGRESS_MILESTONE_RE);
    const metricHits = countRegexHits(combinedText, PROGRESS_METRIC_RE);
    const stallHits = countRegexHits(combinedText, STALL_KEYWORD_RE);

    const progressScore = (progressFlair ? 2 : 0) + (milestoneHits * 2) + (timeframeHits > 0 ? 1 : 0) +
      (metricHits > 0 ? 1 : 0) + (rescueMatch ? 2 : 0);
    const stallScore = (stallFlair ? 2 : 0) + stallHits;

    const signals = [];
    if (progressFlair) signals.push(`flair:${flair}`);
    if (milestoneHits > 0) signals.push(`milestone(${milestoneHits})`);
    if (timeframeHits > 0) signals.push(`timeframe(${timeframeHits})`);
    if (metricHits > 0) signals.push(`metric(${metricHits})`);
    if (rescueMatch) signals.push(titleMatchesRescueKeywords(post.title || '', options.rescueKeywords) ? 'rescue_keyword' : 'milestone_rescue');
    if (stallFlair) signals.push(`stall_flair:${flair}`);
    if (stallHits > 0) signals.push(`stall_kw(${stallHits})`);

    if (stallScore > 0 && (stallFlair || (!progressFlair && stallHits >= 2 && (milestoneHits === 0 || stallHits > milestoneHits)) || progressScore === 0)) {
      return {
        accepted: true,
        bucket: 'stall',
        stage1Signals: signals
      };
    }

    if (progressScore >= 1) {
      return {
        accepted: true,
        bucket: 'progress',
        stage1Signals: signals
      };
    }

    if (stallScore >= 1) {
      return {
        accepted: true,
        bucket: 'stall',
        stage1Signals: signals
      };
    }

    if (!legacy && post.word_count >= GENERAL_WORD_FLOOR) {
      return {
        accepted: true,
        bucket: 'progress',
        stage1Signals: ['word_floor_200']
      };
    }

    if (bypass) {
      return {
        accepted: true,
        bucket: 'progress',
        stage1Signals: ['bypass_stage1']
      };
    }

    return { accepted: false, reason: 'no_stage1_match' };
  }

  function buildFilteredResult(basePosts, rescueCandidates, baseStats, options = {}) {
    const stats = { ...baseStats, highSignalFlairs: baseStats.highSignalFlairs.slice() };
    const posts = basePosts.slice();

    for (const candidate of rescueCandidates) {
      const verdict = classifyStage1(candidate, options);
      if (!verdict.accepted) {
        if (verdict.reason === 'below_word_floor') stats.belowWordFloor++;
        else stats.noStage1Match++;
        continue;
      }

      candidate.bucket = verdict.bucket;
      candidate.stage1_signals = verdict.stage1Signals;
      if (verdict.bucket === 'progress') stats.bucketACount++;
      else stats.bucketBCount++;
      posts.push(candidate);
    }

    posts.sort((a, b) => (a.created_utc || 0) - (b.created_utc || 0));
    const authorSet = new Set(posts.map((post) => post.author_id));
    stats.uniqueAuthors = authorSet.size;
    stats.minUtc = null;
    stats.maxUtc = null;
    for (const post of posts) {
      if (post.created_utc > 0) {
        stats.minUtc = stats.minUtc === null ? post.created_utc : Math.min(stats.minUtc, post.created_utc);
        stats.maxUtc = stats.maxUtc === null ? post.created_utc : Math.max(stats.maxUtc, post.created_utc);
      }
    }

    return { posts, stats };
  }

  function applyRescueKeywords(parseResult, rescueKeywords) {
    if (!parseResult || !Array.isArray(parseResult.basePosts) || !Array.isArray(parseResult.rescueCandidates)) {
      throw new Error('This parsed archive does not include re-filterable milestone candidates. Re-parse the archive first.');
    }

    const options = {
      bypassStage1: Boolean(parseResult.bypassStage1),
      legacyStage1: Boolean(parseResult.legacyStage1),
      rescueKeywords
    };
    const filtered = buildFilteredResult(
      parseResult.basePosts,
      parseResult.rescueCandidates,
      parseResult.baseStats,
      options
    );
    return { ...parseResult, ...filtered, rescueKeywords: Array.isArray(rescueKeywords) ? rescueKeywords.slice() : [] };
  }

  /**
   * Validates that the uploaded file looks like an Arctic Shift Reddit .jsonl dump.
   * @param {File} file
   * @returns {Promise<{ format: 'reddit_jsonl', hint: string }>}
   */
  async function validateRedditFile(file) {
    const headText = await file.slice(0, 16384).text();
    const lines = headText.split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (lines.length === 0) {
      throw new Error('Selected file appears to be empty.');
    }

    try {
      const firstObj = JSON.parse(lines[0]);
      if (!firstObj || typeof firstObj !== 'object' || Array.isArray(firstObj)) {
        throw new Error('Expected newline-delimited JSON objects from an Arctic Shift Reddit .jsonl dump.');
      }
      return {
        format: 'reddit_jsonl',
        hint: firstObj.subreddit ? `Detected Arctic Shift Reddit JSONL (r/${firstObj.subreddit})` : 'Detected Arctic Shift Reddit JSONL'
      };
    } catch (err) {
      if (lines[0].trim().startsWith('{') && !lines[0].trim().endsWith('}')) {
        throw new Error('This looks like a multi-line JSON file rather than newline-delimited Reddit .jsonl.');
      }
      throw new Error(`Invalid .jsonl header: ${err.message}`);
    }
  }

  /**
   * Streams and normalizes an Arctic Shift Reddit .jsonl archive line-by-line.
   * @param {File} file
   * @param {object} options
   * @param {(progress: object) => void} [onProgress]
   * @returns {Promise<{ format: 'reddit_jsonl', posts: object[], stats: object }>}
   */
  async function parseRedditJsonl(file, options = {}, onProgress) {
    await validateRedditFile(file);

    const signal = options.signal;
    let bytesRead = 0;
    const totalBytes = file.size || 1;

    const byteCounter = new TransformStream({
      transform(chunk, controller) {
        bytesRead += chunk.byteLength;
        controller.enqueue(chunk);
      }
    });

    const reader = file
      .stream()
      .pipeThrough(byteCounter)
      .pipeThrough(new TextDecoderStream('utf-8'))
      .getReader();

    const stats = {
      sourceType: 'reddit_jsonl',
      subreddit: '',
      totalScanned: 0,
      deletedOrBotFiltered: 0,
      noiseFlairFiltered: 0,
      belowWordFloor: 0,
      noStage1Match: 0,
      malformedLines: 0,
      bucketACount: 0,
      bucketBCount: 0,
      uniqueAuthors: 0,
      highSignalFlairs: [],
      minUtc: null,
      maxUtc: null
    };

    const baseStats = stats;
    const basePosts = [];
    const rescueCandidates = [];
    const highSignalFlairs = new Set();
    let lineBuffer = '';
    let linesSinceYield = 0;

    function processLine(rawLine) {
      const trimmed = rawLine.trim();
      if (!trimmed) return;

      stats.totalScanned++;
      let raw;
      try {
        raw = JSON.parse(trimmed);
      } catch (_err) {
        stats.malformedLines++;
        return;
      }

      if (!raw || typeof raw !== 'object') {
        stats.malformedLines++;
        return;
      }

      if (!stats.subreddit && raw.subreddit) {
        stats.subreddit = `r/${raw.subreddit}`;
      }

      const author = String(raw.author || '').trim();
      const title = String(raw.title || '').trim();
      const bodyRaw = raw.selftext !== undefined && raw.selftext !== null ? raw.selftext : (raw.body || '');
      const body = String(bodyRaw || '').trim();
      const flair = String(raw.link_flair_text || '').trim();

      if (AUTO_DROP_FLAIR_RE.test(flair)) {
        stats.noiseFlairFiltered++;
        return;
      }

      if (isHighSignalFlair(flair)) {
        highSignalFlairs.add(flair);
        stats.highSignalFlairs = Array.from(highSignalFlairs);
      }

      if (
        !author ||
        IGNORED_REDDIT_AUTHORS.has(author) ||
        raw.removed_by_category ||
        body === '[deleted]' ||
        body === '[removed]'
      ) {
        stats.deletedOrBotFiltered++;
        return;
      }

      const combinedDisplay = title && body ? `${title}\n\n${body}` : (title || body);
      if (!combinedDisplay) {
        stats.deletedOrBotFiltered++;
        return;
      }

      const wordCount = countWords(combinedDisplay);
      const createdUtc = parseTimestampSec(raw.created_utc);

      const candidate = {
        post_id: String(raw.id || `r_${stats.totalScanned}`),
        source: 'reddit',
        subreddit: raw.subreddit ? String(raw.subreddit) : '',
        author,
        author_id: author,
        created_utc: createdUtc,
        created_iso: createdUtc ? new Date(createdUtc * 1000).toISOString() : '',
        title,
        text: body || title,
        full_text: combinedDisplay,
        flair,
        upvotes: Number(raw.score ?? raw.ups ?? 0) || 0,
        num_comments: Number(raw.num_comments || 0) || 0,
        word_count: wordCount,
        permalink: raw.permalink ? String(raw.permalink) : ''
      };

      if (!options.bypassStage1 && !options.legacyStage1 && wordCount >= REDDIT_WORD_FLOOR &&
        wordCount < GENERAL_WORD_FLOOR && !isHighSignalFlair(flair)) {
        rescueCandidates.push(candidate);
        return;
      }

      const verdict = classifyStage1(candidate, options);
      if (!verdict.accepted) {
        if (verdict.reason === 'below_word_floor') stats.belowWordFloor++;
        else if (verdict.reason === 'auto_drop_flair') stats.noiseFlairFiltered++;
        else stats.noStage1Match++;
        return;
      }

      candidate.bucket = verdict.bucket;
      candidate.stage1_signals = verdict.stage1Signals;

      if (verdict.bucket === 'progress') stats.bucketACount++;
      else stats.bucketBCount++;

      basePosts.push(candidate);
    }

    try {
      while (true) {
        if (signal?.aborted) {
          await reader.cancel();
          throw new DOMException('Parsing aborted by user.', 'AbortError');
        }

        const { value, done } = await reader.read();
        if (done) break;

        lineBuffer += value;
        const lines = lineBuffer.split('\n');
        lineBuffer = lines.pop() || '';

        for (let i = 0; i < lines.length; i++) {
          processLine(lines[i]);
          linesSinceYield++;
          if (linesSinceYield >= YIELD_INTERVAL) {
            linesSinceYield = 0;
            if (onProgress) {
              onProgress({
                pct: Math.min(99, Math.round((bytesRead / totalBytes) * 100)),
                bytesRead,
                totalBytes,
                stats: { ...stats, uniqueAuthors: new Set(basePosts.map((post) => post.author_id)).size }
              });
            }
            await yieldToMain();
          }
        }
      }

      if (lineBuffer.trim()) {
        processLine(lineBuffer);
      }
    } finally {
      reader.releaseLock();
    }

    stats.highSignalFlairs = Array.from(highSignalFlairs);
    const filtered = buildFilteredResult(basePosts, rescueCandidates, baseStats, options);

    if (onProgress) {
      onProgress({
        pct: 100,
        bytesRead: totalBytes,
        totalBytes,
        stats: { ...filtered.stats }
      });
    }

    return {
      format: 'reddit_jsonl',
      ...filtered,
      basePosts,
      rescueCandidates,
      baseStats: { ...baseStats },
      bypassStage1: Boolean(options.bypassStage1),
      legacyStage1: Boolean(options.legacyStage1),
      rescueKeywords: Array.isArray(options.rescueKeywords) ? options.rescueKeywords.slice() : []
    };
  }

  ThreadBench.Adapters = {
    REDDIT_WORD_FLOOR,
    GENERAL_WORD_FLOOR,
    countWords,
    classifyStage1,
    applyRescueKeywords,
    validateRedditFile,
    parseRedditJsonl,
    parseArchiveFile: parseRedditJsonl
  };
})(window);
