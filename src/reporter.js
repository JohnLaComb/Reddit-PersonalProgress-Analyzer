(function (global) {
  'use strict';

  const ThreadBench = (global.ThreadBench = global.ThreadBench || {});

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatInlineMarkdown(escapedText) {
    return escapedText
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/\*([^*\n]+)\*/g, '<em>$1</em>');
  }

  function plainMathExpression(expression) {
    const plain = expression
      .replace(/\\frac\{([^{}]+)\}\{([^{}]+)\}/g, '$1/$2')
      .replace(/\\sqrt\{([^{}]+)\}/g, '√($1)')
      .replace(/\\(?:leq?|geq?|times|rightarrow|to|cdot|pm|neq|approx)\b/g, (operator) => ({
        '\\le': '≤',
        '\\leq': '≤',
        '\\ge': '≥',
        '\\geq': '≥',
        '\\times': '×',
        '\\rightarrow': '→',
        '\\to': '→',
        '\\cdot': '·',
        '\\pm': '±',
        '\\neq': '≠',
        '\\approx': '≈'
      })[operator] || operator)
      .replace(/\\(?:left|right)\b/g, '')
      .replace(/\\(?:text|mathrm|mathbf)\{([^{}]*)\}/g, '$1')
      .replace(/\\,/g, ' ')
      .replace(/\\%/g, '%')
      .replace(/\\([a-zA-Z]+)/g, '$1')
      .replace(/[{}]/g, '')
      .replace(/\s+/g, ' ')
      .trim();

    if (!plain) return '';
    return /^[≤≥=<>×→·±≠≈+−*/(),.;:%\s]+$/.test(plain) ? plain : `(${plain})`;
  }

  function normalizeRedditPostMarkdown(markdown, warnings = [], postMakerContext = null) {
    const mathSafe = String(markdown || '')
      .replace(/\$\$([^$]+)\$\$/g, (_match, expression) => plainMathExpression(expression))
      .replace(/\$([^$\r\n]+)\$/g, (_match, expression) => plainMathExpression(expression))
      .replace(/\\\(([\s\S]*?)\\\)/g, (_match, expression) => plainMathExpression(expression))
      .replace(/\\\[([\s\S]*?)\\\]/g, (_match, expression) => plainMathExpression(expression))
      .replace(/\\(?:leq?|geq?|times|rightarrow|to|cdot|pm|neq|approx)\b/g, (operator) => ({
        '\\le': '≤',
        '\\leq': '≤',
        '\\ge': '≥',
        '\\geq': '≥',
        '\\times': '×',
        '\\rightarrow': '→',
        '\\to': '→',
        '\\cdot': '·',
        '\\pm': '±',
        '\\neq': '≠',
        '\\approx': '≈'
      })[operator] || operator)
      .split(/\r?\n/);

    function cellsFromPipeRow(line) {
      const escapedPipe = '\u0000';
      const withoutOuterPipes = line.trim()
        .replace(/^\|/, '')
        .replace(/\|$/, '')
        .replace(/\\\|/g, escapedPipe);
      return withoutOuterPipes.split('|')
        .map((cell) => cell.replace(new RegExp(escapedPipe, 'g'), '|').trim());
    }

    function makeSeparator(columnCount) {
      return `| ${Array(columnCount).fill(':---').join(' | ')} |`;
    }

    function normalizeHeader(header) {
      const key = String(header || '').toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
      const unit = postMakerContext?.primary_progression?.unit;
      const standardHeaders = {
        'tier label': 'Tier',
        'category label': 'Tool / Method',
        'pct sentiment 9 10': '9–10 Rating',
        'pct sentiment 9–10': '9–10 Rating',
        'funnel stage': 'Step',
        'deleted or bot excluded': 'Deleted / Bots',
        'mean sentiment': 'Mean Rating',
        'median sentiment': 'Median Rating',
        'n unique authors': 'Authors',
        'unique authors': 'Authors',
        'pct le 5 all': '5-or-Below Rating',
        'pct le 5': '5-or-Below Rating'
      };
      if (key === 'median progression value') {
        return { label: unit ? `Median ${humanizeMetricName(unit)}` : 'Median Progress', percentage: false };
      }
      const label = standardHeaders[key]
        || humanizeMetricName(key).replace(/\bPct\b/gi, 'Percent');
      return {
        label,
        percentage: /(?:%|\bpct\b|\bpercent\b|\bshare\b)/i.test(header)
      };
    }

    function isGfmSeparator(line) {
      return /^\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?$/.test(line.trim());
    }

    function hasPipeDelimiter(line) {
      return (line.replace(/\\\|/g, '').match(/\|/g) || []).length >= 1;
    }

    function appendCompactTable(header, bodyRows) {
      const maxColumns = 4;
      const maxDataRows = 7;
      const columnCount = Math.min(header.length, maxColumns);
      if (header.length > maxColumns || bodyRows.some((row) => row.length > maxColumns)) {
        warnings.push('A table exceeded four columns; extra columns were omitted for mobile readability.');
      }
      if (bodyRows.length > maxDataRows) {
        warnings.push('A table exceeded seven data rows; middle rows were omitted while preserving the first and last rows.');
      }
      const selectedRows = bodyRows.length > maxDataRows
        ? [bodyRows[0], ...bodyRows.slice(1, maxDataRows - 1), bodyRows[bodyRows.length - 1]]
        : bodyRows;
      const headerInfo = header.slice(0, columnCount).map(normalizeHeader);
      normalized.push(`| ${headerInfo.map((entry) => entry.label).join(' | ')} |`);
      normalized.push(makeSeparator(columnCount));
      selectedRows.forEach((row) => {
        const cells = row.slice(0, columnCount).map((cell, index) => {
          const value = String(cell ?? '').trim();
          return headerInfo[index]?.percentage && /^-?\d+(?:\.\d+)?$/.test(value)
            ? `${value}%`
            : value;
        });
        normalized.push(`| ${cells.join(' | ')} |`);
      });
    }

    function splitAlignedRow(line) {
      return line.trim().split(/\s{2,}/).map((cell) => cell.trim());
    }

    function isAlignedTableStart(lines, start) {
      const rows = [];
      let index = start;
      while (
        index < lines.length
        && lines[index].trim()
        && !/[|\t]/.test(lines[index])
        && !/^(?:#{1,6}\s|>\s?|[-*•]\s|\d+\.\s)/.test(lines[index].trim())
        && /\s{2,}/.test(lines[index])
      ) {
        rows.push(splitAlignedRow(lines[index]));
        index++;
      }

      if (rows.length < 2 || rows.some((row) => row.length !== rows[0].length || row.length < 2)) {
        return null;
      }
      if (rows.slice(1).filter((row) => row.join(' ').match(/\d/)).length < 1) {
        return null;
      }
      return rows;
    }

    const normalized = [];
    for (let i = 0; i < mathSafe.length;) {
      if (mathSafe[i].trim() && hasPipeDelimiter(mathSafe[i])) {
        const tableLines = [];
        while (i < mathSafe.length && mathSafe[i].trim() && hasPipeDelimiter(mathSafe[i])) {
          tableLines.push(mathSafe[i]);
          i++;
        }

        if (tableLines.length >= 2) {
          const header = cellsFromPipeRow(tableLines[0]);
          const separatorIndex = tableLines.findIndex(isGfmSeparator);
          const dataLines = tableLines.filter((_line, index) => index !== 0 && index !== separatorIndex);
          appendCompactTable(header, dataLines.map(cellsFromPipeRow));
        } else {
          normalized.push(mathSafe[i - 1]);
        }
        continue;
      }

      const alignedRows = isAlignedTableStart(mathSafe, i);
      if (alignedRows) {
        appendCompactTable(alignedRows[0], alignedRows.slice(1));
        i += alignedRows.length;
        continue;
      }

      if (mathSafe[i].includes('\t') && i + 2 < mathSafe.length) {
        const tsvLines = [];
        while (i < mathSafe.length && mathSafe[i].trim() && mathSafe[i].includes('\t')) {
          tsvLines.push(mathSafe[i]);
          i++;
        }
        if (tsvLines.length >= 2) {
          const rows = tsvLines.map((line) => line.split('\t').map((cell) => cell.trim()));
          appendCompactTable(rows[0], rows.slice(1));
        } else {
          normalized.push(tsvLines[0]);
        }
        continue;
      }

      normalized.push(mathSafe[i]);
      i++;
    }

    return normalized.join('\n')
      .split('\n')
      .map((line, index, lines) => {
        if (isGfmSeparator(line)) {
          const previous = lines[index - 1] || '';
          const columnCount = Math.max(1, cellsFromPipeRow(previous).length);
          return makeSeparator(columnCount);
        }
        return line;
      })
      .join('\n')
      .replace(/\$(?!\d)/g, '');
  }

  function normalizeRedditBlockquotes(markdown) {
    const output = [];
    for (const rawLine of String(markdown || '').replace(/\r\n/g, '\n').split('\n')) {
      const inlineQuote = rawLine.match(/^(.*?)\s+>\s*(["“].*)$/);
      if (inlineQuote && inlineQuote[1].trim()) {
        output.push(`${inlineQuote[1].trimEnd()}`, '', `> ${inlineQuote[2].trim()}`);
        continue;
      }

      const quoteLine = rawLine.trim().match(/^>\s*(.*)$/);
      if (quoteLine) {
        if (!output.length) output.push('');
        if (output[output.length - 1] !== '') output.push('');
        output.push(`> ${quoteLine[1].trim()}`);
        continue;
      }
      output.push(rawLine);
    }
    return output.join('\n');
  }

  function formatLargeIntegerCounts(markdown) {
    return String(markdown || '').split('\n').map((line) => {
      if (/^\s*>/.test(line)) return line;
      return line.replace(/\b(\d{4,})(\+?)(?![\d.,])/g, (match, digits, plus) => {
        const number = Number(digits);
        if (!plus && digits.length === 4 && number >= 1900 && number <= 2099) return match;
        return `${digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}${plus}`;
      });
    }).join('\n');
  }

  function humanizeMetricName(value) {
    return String(value || '')
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .replace(/[_-]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
  }

  function buildRedditPostMakerContext(statsDigest, config = {}) {
    const digest = statsDigest || {};
    const timeline = digest.timelines_and_pace || {};
    const progression = digest.primary_progression || {};
    const metricName = timeline.axis_name;
    const configuredMetrics = Array.isArray(config.metrics) ? config.metrics : [];
    const metric = configuredMetrics.find((item) => item.name === metricName);
    const progressionLabel = metricName && metricName !== 'none'
      ? humanizeMetricName(metricName)
      : 'reported progression measure';
    const tiers = Array.isArray(digest.tier_breakdown)
      ? digest.tier_breakdown.slice().sort((a, b) => Number(a.tier_index) - Number(b.tier_index))
      : [];
    const topTier = tiers.length > 1 ? tiers[tiers.length - 1] : null;

    const methods = digest.method_comparison || {};
    const primaryMethods = (Array.isArray(methods.top_primary_methods) ? methods.top_primary_methods : [])
      .filter((entry) => entry && Number(entry.n_authors) >= 15)
      .map((entry) => ({
        label: entry.method,
        authors: entry.n_authors,
        mean_sentiment: entry.mean_sentiment,
        median_progression_value: entry.median_primary_metric
      }));
    const externalTools = (Array.isArray(methods.top_supplemental_tools) ? methods.top_supplemental_tools : [])
      .filter((entry) => entry && Number(entry.n_authors) >= 15)
      .map((entry) => ({
        label: entry.tool,
        authors: entry.n_authors,
        mean_sentiment: entry.mean_sentiment,
        median_progression_value: entry.median_primary_metric
      }));
    const distinctCategoryCount = new Set(
      [...primaryMethods, ...externalTools]
        .map((entry) => String(entry.label || '').trim().toLowerCase())
        .filter(Boolean)
    ).size;

    const funnel = digest.dataset_summary?.funnel || {};
    const validation = digest.dataset_summary?.validation || {};
    const validatedProgress = Number(validation.valid_progress_reports) || 0;
    const validatedStalls = Number(validation.valid_stall_reports) || 0;

    return {
      date_range: {
        start: digest.dataset_summary?.min_date || null,
        end: digest.dataset_summary?.max_date || null
      },
      scanned_posts: funnel.total_scanned ?? null,
      validated_progress_reports: validatedProgress,
      validated_stall_reports: validatedStalls,
      total_validated_reports: validatedProgress + validatedStalls,
      primary_progression: {
        label: progressionLabel,
        unit: progression.unit || metric?.unit || null,
        top_milestone_bucket: progression.top_milestone_bucket || topTier?.tier_label || null,
        top_milestone_authors: progression.top_milestone_authors ?? topTier?.n_unique_authors ?? null
      },
      method_tool_comparison: {
        include_section: distinctCategoryCount >= 2,
        minimum_authors_per_category: 15,
        primary_methods: primaryMethods,
        external_tools: externalTools
      },
      filtering_funnel: {
        scanned: funnel.total_scanned ?? null,
        deleted_or_bot_excluded: funnel.deleted_or_bot_filtered ?? null,
        below_word_floor: funnel.below_word_floor ?? null,
        no_stage1_match: funnel.no_stage1_match ?? null,
        stage1_progress_candidates: funnel.stage1_bucket_a ?? null,
        stage1_friction_candidates: funnel.stage1_bucket_b ?? null,
        candidate_posts: Number.isFinite(funnel.stage1_bucket_a) && Number.isFinite(funnel.stage1_bucket_b)
          ? funnel.stage1_bucket_a + funnel.stage1_bucket_b
          : null,
        rejected_non_reports: validation.rejected_reports ?? null,
        validated_progress: validatedProgress,
        validated_friction: validatedStalls
      },
      independent_llm_classification_error_rate: digest.independent_llm_classification_error_rate ?? null
    };
  }

  function makeRedditPostMakerPromptDigest(statsDigest, context) {
    const promptDigest = {
      ...statsDigest,
      primary_progression: context.primary_progression,
      reddit_post_maker_context: context,
      method_comparison: context.method_tool_comparison
    };
    if (promptDigest.timelines_and_pace) {
      const { axis_name: _axisName, ...publicTimeline } = promptDigest.timelines_and_pace;
      promptDigest.timelines_and_pace = publicTimeline;
    }
    return promptDigest;
  }

  function countWords(text) {
    const matches = String(text || '').match(/\S+/g);
    return matches ? matches.length : 0;
  }

  function limitRedditPostWords(markdown, maxWords = 1400) {
    if (countWords(markdown) <= maxWords) return { text: markdown, truncated: false };

    const notice = '[Post shortened to stay within the 1,400-word limit.]';
    const noticeWords = countWords(notice);
    const blocks = String(markdown).split(/\n{2,}/);
    const kept = [];
    let words = 0;
    for (const block of blocks) {
      const blockWords = countWords(block);
      if (words + blockWords + noticeWords > maxWords) break;
      kept.push(block);
      words += blockWords;
    }

    while (kept.length && countWords(`${kept.join('\n\n')}\n\n${notice}`) > maxWords) {
      kept.pop();
    }
    if (!kept.length && blocks.length) {
      const wordsInFirstBlock = blocks[0].match(/\S+/g) || [];
      const allowedWords = Math.max(0, maxWords - noticeWords);
      if (allowedWords > 0) {
        const lastWord = wordsInFirstBlock[allowedWords - 1];
        const endIndex = lastWord ? blocks[0].indexOf(lastWord) + lastWord.length : 0;
        kept.push(blocks[0].slice(0, endIndex));
      }
    }
    return {
      text: `${kept.join('\n\n')}${kept.length ? '\n\n' : ''}${notice}`,
      truncated: true
    };
  }

  function validateRedditPostMarkdown(markdown, postMakerContext = null) {
    const warnings = [];
    let text = normalizeRedditPostMarkdown(markdown, warnings, postMakerContext);
    text = normalizeRedditBlockquotes(text);

    let replacedInvalidValues = false;
    text = text.replace(/\b(?:None|null|NaN)\b/g, () => {
      replacedInvalidValues = true;
      return 'N/A';
    });
    if (replacedInvalidValues) {
      warnings.push('Replaced unavailable-value markers with N/A.');
    }

    let foundSchemaLeak = false;
    const protectedLinks = [];
    text = text.replace(
      /\bhttps?:\/\/[^\s)>\]]+|\b[ru]\/[A-Za-z0-9_-]+\b|\b(?:[A-Za-z0-9-]+\.)+(?:com|org|net|edu|gov|io|dev|app|co|uk)\b/gi,
      (link) => {
        const token = `\u0001${protectedLinks.length}\u0002`;
        protectedLinks.push(link);
        return token;
      }
    );
    text = text.replace(/\b[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+\b/g, (path) => {
      foundSchemaLeak = true;
      return 'N/A';
    });
    text = text.replace(/\b[A-Za-z][A-Za-z0-9]*_[A-Za-z0-9_]+\b/g, () => {
      foundSchemaLeak = true;
      return 'N/A';
    });
    text = text.replace(/\{\{[^{}]+\}\}/g, () => {
      foundSchemaLeak = true;
      return 'N/A';
    });
    text = text.replace(/\u0001(\d+)\u0002/g, (_token, index) => protectedLinks[Number(index)] || '');
    if (foundSchemaLeak) {
      warnings.push('Removed unrendered placeholders or internal field names from the post.');
    }

    text = formatLargeIntegerCounts(text);
    const limited = limitRedditPostWords(text);
    if (limited.truncated) {
      warnings.push('The generated post exceeded 1,400 words and was shortened to stay within the limit.');
    }

    return {
      reportText: limited.text.trim(),
      warnings: Array.from(new Set(warnings)),
      wordCount: countWords(limited.text)
    };
  }

  /**
   * Converts Markdown report text into XSS-safe HTML for the Rendered Report tab.
   * @param {string} mdText
   * @returns {string}
   */
  function renderMarkdownToHtml(mdText) {
    const lines = String(mdText || '').replace(/\r\n/g, '\n').split('\n');
    const html = [];
    let i = 0;

    function isTableSeparator(line) {
      return /^\s*\|?(?:\s*:?-+:?\s*\|)+\s*:?-+:?\s*\|?\s*$/.test(line);
    }

    function splitTableRow(line) {
      let trimmed = line.trim();
      if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
      if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1);
      return trimmed.split('|').map((cell) => formatInlineMarkdown(escapeHtml(cell.trim())));
    }

    while (i < lines.length) {
      const line = lines[i];
      const trimmed = line.trim();

      if (!trimmed) {
        i++;
        continue;
      }

      // Horizontal dividers (--- or *****)
      if (/^(\*{5,}|-{3,}|_{3,})$/.test(trimmed)) {
        html.push('<hr />');
        i++;
        continue;
      }

      // Headings
      const headingMatch = trimmed.match(/^(#{1,3})\s+(.+)$/);
      if (headingMatch) {
        const level = headingMatch[1].length;
        html.push(`<h${level}>${formatInlineMarkdown(escapeHtml(headingMatch[2]))}</h${level}>`);
        i++;
        continue;
      }

      // Markdown pipe tables
      if (trimmed.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
        const headerCells = splitTableRow(trimmed);
        i += 2; // skip header & separator
        const rows = [];
        while (i < lines.length && lines[i].trim().includes('|') && lines[i].trim() !== '') {
          rows.push(splitTableRow(lines[i]));
          i++;
        }
        const thead = `<thead><tr>${headerCells.map((c) => `<th>${c}</th>`).join('')}</tr></thead>`;
        const tbody = `<tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody>`;
        html.push(`<table>${thead}${tbody}</table>`);
        continue;
      }

      // Tab-separated tables (fallback if model uses TSV like the reference snippet)
      if (trimmed.includes('\t') && i + 1 < lines.length && lines[i + 1].includes('\t')) {
        const headerCells = trimmed.split('\t').map((c) => formatInlineMarkdown(escapeHtml(c.trim())));
        i++;
        const rows = [];
        while (i < lines.length && lines[i].includes('\t') && lines[i].trim() !== '') {
          rows.push(lines[i].split('\t').map((c) => formatInlineMarkdown(escapeHtml(c.trim()))));
          i++;
        }
        const thead = `<thead><tr>${headerCells.map((c) => `<th>${c}</th>`).join('')}</tr></thead>`;
        const tbody = `<tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody>`;
        html.push(`<table>${thead}${tbody}</table>`);
        continue;
      }

      // Blockquotes
      if (trimmed.startsWith('>')) {
        const quoteLines = [];
        while (i < lines.length && lines[i].trim().startsWith('>')) {
          quoteLines.push(formatInlineMarkdown(escapeHtml(lines[i].trim().replace(/^>\s?/, ''))));
          i++;
        }
        html.push(`<blockquote>${quoteLines.join('<br />')}</blockquote>`);
        continue;
      }

      // Unordered lists
      if (/^[-*•]\s+/.test(trimmed)) {
        const items = [];
        while (i < lines.length && /^[-*•]\s+/.test(lines[i].trim())) {
          items.push(`<li>${formatInlineMarkdown(escapeHtml(lines[i].trim().replace(/^[-*•]\s+/, '')))}</li>`);
          i++;
        }
        html.push(`<ul>${items.join('')}</ul>`);
        continue;
      }

      // Ordered lists
      if (/^\d+\.\s+/.test(trimmed)) {
        const items = [];
        while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
          items.push(`<li>${formatInlineMarkdown(escapeHtml(lines[i].trim().replace(/^\d+\.\s+/, '')))}</li>`);
          i++;
        }
        html.push(`<ol>${items.join('')}</ol>`);
        continue;
      }

      // Paragraph
      const paraLines = [];
      while (
        i < lines.length &&
        lines[i].trim() !== '' &&
        !/^(#{1,3}\s+|[-*•]\s+|\d+\.\s+|>\s?|(\*{5,}|-{3,})$)/.test(lines[i].trim()) &&
        !(lines[i].includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
      ) {
        paraLines.push(formatInlineMarkdown(escapeHtml(lines[i].trim())));
        i++;
      }
      html.push(`<p>${paraLines.join(' ')}</p>`);
    }

    return html.join('\n');
  }

  /**
   * Generates the human-sounding community meta-analysis report strictly from the computed Stats Digest.
   */
  async function generateReport({ statsDigest, notableQuotes, config, apiKey, signal, onModelUsed }) {
    if (!ThreadBench.Gemini) {
      throw new Error('Gemini client module is not loaded.');
    }

    const model = config?.upgradeWriterToNeon
      ? 'gemini-4-neon'
      : (config?.extractionModel || 'gemini-3.5-flash-lite');

    const reportStyles = {
      data_journalistic: {
        system: [
          'You are a sharp, engaging data journalist and UX researcher writing in the style of The Pudding or FiveThirtyEight.',
          'Your prose is engaging, clear, conversational, and analytical. You NEVER use Reddit slang ("TL;DR", "left on read", "Every week on r/...").',
          'You NEVER expose raw schema field names or operators like `daily_study_minutes >= 1500` in prose; always translate them naturally (e.g., "1,500+ rapid rating" or "daily study sessions exceeding 1,500 minutes").',
          'Target an overall length of ~800 to 1,200 words. Make every paragraph earn its place without redundant restatements of identical numbers in both prose and bullets.',
          'Strictly deduplicate quotes: no quote may ever be used more than once in the report.',
          'Use clean Markdown pipe tables with aligned separator rows and no TSV or broken cells.',
          'Standardize statistical notation as mean, median, SD, $N$, and $n$; complete every methodological limitation in full.',
          'Strengthen narrative flow with concise transitions between sections and distinguish cross-sectional findings from longitudinal findings.'
        ],
        blueprint: [
          'Use EXACTLY this 10-section Markdown structure:',
          '',
          '# Inside the Streak: What the Learner Reports Reveal About Long-Term Use',
          '',
          '### 1. Executive Summary',
          '(Give 3–4 punchy findings on sentiment, methods, friction, and follow-up behavior, followed by one concise corpus overview. Translate every statistic directly from the Stats Digest.)',
          '',
          '### 2. Methodology & Corpus Attrition',
          '(Show the corpus funnel, date span, unique authors, repeat authors, and analytical guardrails. Use a clean Markdown pipe table.)',
          '',
          '### 3. Sentiment & Survivor Bias',
          '(Analyze sentiment across tiers and repeat-author return behavior. Include a clean Markdown pipe table where tier sentiment is available.)',
          '',
          '### 4. What Drives Progress vs. Friction Across Tiers',
          '(Compare thematic drivers across tiers in a clean Markdown pipe table. Collapse or omit empty tiers; never repeat "No data available.")',
          '',
          '### 5. Training Stacks & Methods',
          '(Compare primary methods and supplemental tools with satisfaction and duration.)',
          '',
          '### 6. Progression Timelines & Pacing',
          '(Separate cross-sectional duration and milestone trends from consecutive repeat-author pacing.)',
          '',
          '### 7. Plateaus, Burnout & Recovery',
          '(Analyze plateau prevalence, stall triggers, recovery mentions, and tier patterns.)',
          '',
          '### 8. High-Performer Deep-Dive',
          '(Analyze the elite cohort, outcomes, struggles, advice, and regrets with deduplicated verbatim quotes and explicit sample sizes.)',
          '',
          '### 9. Engagement vs. Sentiment',
          '(Describe upvote and sentiment relationships without implying causation.)',
          '',
          '### 10. Methodological Limitations',
          '(Provide complete bullets covering self-selection and survivorship, sparse tier or elite slices, voluntary metrics, and changing app eras.)'
        ]
      },
      reddit_post_maker: {
        system: [
          'Write like an observant, grounded community member sharing a weekend data project: conversational, clear, concrete, and transparent about flaws. Use active voice.',
          'Ban academic/corporate filler and these words or phrases in the post: "methodology", "cohort", "utilizing", "mitigate", "trajectory", "supplemented stack", "calibrate expectations", "To investigate this trajectory", "adhered strictly to", "met full criteria", "yielding an above-average", "demonstrates that", and "the data illustrates".',
          'Do not assume a particular subreddit, hobby, metric, unit, tool, or milestone. Use the subreddit name, detected metric label/unit, top milestone bucket, and recurring themes supplied in REDDIT_POST_MAKER_CONTEXT and STATS_DIGEST. Never introduce a domain-specific term, named app, unit, or milestone unless the input data supports it.',
          'Mirror the exact section order, Markdown structure, and blank-line blockquote spacing in <output_template>. Replace every bracketed instruction with data-grounded content; never copy placeholder text. Omit only unsupported optional claims or sections, preserving the order of everything that remains.',
          'The opening hook is exactly 2 sentences: ask 1–2 real debates inferred from recurring data themes, then state in past tense that "We scanned..." Include the subreddit, date range, raw posts scanned, and total validated reports. Ask only questions answered by rendered sections; if the optional method/tool section is omitted, do not raise that debate. Keep caveats and funnel out of the hook.',
          'Use no more than 4 TL;DR bullets. Each has one bold takeaway and one concise sentence; include a tenure/completion or within-author trend, friction, or engagement finding only when supported. Lead with the most surprising finding, especially a cross-sectional versus within-author/survivorship gap.',
          'Use natural community-question headings based on actual recurring themes. Keep paragraphs under 3 sentences. Limit each sentence to at most 2 numeric values; move denser counts and percentages into compact bullets or tables.',
          'Target 950–1,250 words and never exceed 1,400 words. Do not repeat a metric table, tier list, or the same exact numeric finding in another section.',
          'For progression, use the primary metric label/unit and top milestone bucket from REDDIT_POST_MAKER_CONTEXT. Translate metric descriptions into natural language; never paste a raw metric definition or schema name verbatim. If no unit is stated, say "reported progression measure" rather than guessing.',
          'If tier sentiment rises, immediately contrast that cross-sectional pattern with survivor_bias.mean_within_author_sentiment_change and the high/low follow-up percentages in survivor_bias.follow_up_rate_after_high_sentiment_ge8.pct and survivor_bias.follow_up_rate_after_low_sentiment_le5.pct. State each follow-up denominator n and clarify it counts scored reports, not necessarily unique authors. Rising tier averages do not show that each individual becomes happier.',
          'Only include the optional method/tool comparison section when REDDIT_POST_MAKER_CONTEXT.method_tool_comparison.include_section is true. Use only its listed primary methods/external tools, each with at least 15 authors. Otherwise omit the section entirely; do not force an ungrounded two-group comparison.',
          'Use 2–3 brief, unedited quotes from NOTABLE_QUOTES as standard Reddit blockquotes (`> "quote"`) when the pool has that many usable quotes. Put each quote on its own new paragraph, with two newlines before the line beginning with >. Never place > inline after a comma or colon. Preserve wording exactly; never invent or paraphrase a quote.',
          'Whenever reporting a subgroup percentage, state its denominator in plain language and use the exact denominator definition from the Stats Digest. Do not compare percentages with different denominators as if they were equivalent.',
          'Put self-selection, unverified self-reports, subjective category/sentiment boundaries, lack of an independent LLM classification error rate (if absent), and correlation-versus-causation caveats beside the findings they qualify. Use 3–4 concise bullets for caveats and for multi-stat plateau/recovery or veteran-struggle summaries instead of dense paragraphs. End with the compact filtering funnel; do not add a generic limitations essay.',
          'Plan every table to fit mobile before writing it: select the highest-value columns, use at most 4 columns and 7 data rows, and do not rely on post-processing to choose rows. Tier tables must retain both the lowest and highest milestone buckets.',
          'Every table MUST be a GitHub-Flavored Markdown table with explicit | at the start and end of every row and a | :--- | header divider. Use natural English headers: Tier, Tool / Method, Median plus the detected unit, 9–10 Rating, Step, and Deleted / Bots where applicable. Put a % sign on every percentage value in a table.',
          'Write integer counts of 1,000 or more with comma separators, except calendar years. Keep multi-stat sentences to at most 2 numbers.',
          'Never use LaTeX, TeX, or dollar-sign math delimiters. Use plain Unicode ≤, ≥, →, and ×, and plain parentheticals such as (r = 0.408) and (n = 17).',
          'Avoid AutoModerator/megathread trigger collisions: do not use compact 12-digit numeric clusters, and do not combine the current year with review, recap, or year-trigger wording.',
          'Never print snake_case field names, JSON dot paths, null-like sentinels, or unfilled {{...}} placeholders in the post.'
        ],
        blueprint: [
          '<output_template>',
          '[Two-sentence hook: Ask 1–2 data-supported community debates; identify the subreddit, date range, raw posts scanned, and final validated report count. Use past tense for completed collection.]',
          '',
          '### TL;DR',
          '* **[Surprising finding].** [One concise sentence with the key evidence.]',
          '* **[Tenure, completion, or within-author trend].** [One concise sentence; include only if supported.]',
          '* **[Main friction or recovery finding].** [One concise sentence; include only if supported.]',
          '* **[Engagement or visibility pattern].** [One concise sentence; include only if supported.]',
          '',
          '### [Natural Community Question 1: primary progression debate]',
          '[2–3 concise sentences interpreting the available progression tiers. Contrast cross-sectional averages with within-author change when those data exist.]',
          '',
          '| [Tier / Metric] | Authors | Mean Sentiment | Low Sentiment (≤ 5) |',
          '| :--- | :--- | :--- | :--- |',
          '| [Lowest tier] | [N] | [Score] | [%] |',
          '| [Middle tier(s), if needed] | [N] | [Score] | [%] |',
          '| [Highest tier] | [N] | [Score] | [%] |',
          '',
          '> "[Brief, verbatim user quote illustrating a turning point]"',
          '',
          '### [Natural Community Question 2: main friction or recovery debate]',
          '[2–3 concise sentences, followed by 3–4 short bullets on data-supported friction, recovery, or practical habits. Give subgroup percentage denominators.]',
          '',
          '{{METHOD_TOOL_COMPARISON_SECTION}}',
          '',
          '### [Natural Community Question 3: what remains difficult at the highest supported milestone?]',
          '[2–3 concise sentences, followed by 3–4 short bullets on data-supported struggles or habits. State each subgroup denominator.]',
          '',
          '> "[Brief, verbatim quote from a user in the highest supported milestone group, when available]"',
          '',
          '### How the Dataset Was Built & Limitations',
          '| Filtering Step | Post Count | What Was Filtered / Kept |',
          '| :--- | :--- | :--- |',
          '| **Total Scanned Posts** | [N] | Posts considered before filtering |',
          '| **Excluded Noise / Bots** | -[N] | Removed or ineligible posts, as recorded |',
          '| **Non-Reports Rejected** | -[N] | Candidates rejected during validation |',
          '| **Validated Reports** | **[N]** | [N] progress + [N] stall reports |',
          '',
          '* **Self-Selection Bias:** [One concise, dataset-relevant caveat.]',
          '* **Unverified Reports / Classification Limits:** [One concise caveat about self-reports and subjective labels; state when no independent classification-error rate is available.]',
          '* **Correlation, Not Causation:** [One concise caveat.]',
          '</output_template>'
        ]
      }
    };

    const reportStyle = config?.reportStyle === 'reddit_overview'
      ? 'reddit_post_maker'
      : config?.reportStyle;
    const selectedStyle = reportStyles[reportStyle] || reportStyles.data_journalistic;
    let promptStatsDigest = statsDigest;
    let postMakerContext = null;
    if (reportStyle === 'reddit_post_maker') {
      postMakerContext = buildRedditPostMakerContext(statsDigest, config);
      promptStatsDigest = makeRedditPostMakerPromptDigest(statsDigest, postMakerContext);
    }
    const systemPrompt = [
      ...selectedStyle.system,
      '',
      'STRICT GROUNDING RULES (NON-NEGOTIABLE):',
      '1. NEVER invent, guess, extrapolate, or alter any number, percentage, median, average, count, date range, or quote.',
      '2. Every single statistic you cite MUST appear directly in the provided STATS_DIGEST JSON.',
      '3. When a subgroup or slice is empty or very small, explicitly note the small sample or absence rather than smoothing it over or inventing percentages.',
      '4. Every quote you include MUST be copied verbatim from NOTABLE_QUOTES and used exactly once.',
      '5. Tier breakdown and sentiment averages use one latest valid report per author; do not present repeat-author reports as independent observations.',
      '6. Timeline and pacing fields are the exception: they intentionally use consecutive reports from repeat authors.',
      '7. Elite-cohort figures summarize deduplicated latest reports from unique elite authors.',
      '8. Output clean, publication-ready Markdown with crisp Markdown pipe tables (| Col | Col |).'
    ].join('\n');

    let structureBlueprint = selectedStyle.blueprint.join('\n');
    if (reportStyle === 'reddit_post_maker') {
      const methodSection = postMakerContext.method_tool_comparison.include_section
        ? [
          '#### Which reported methods or tools show up often enough to compare?',
          'Compare only the eligible primary-method and external-tool categories listed in the context. Give each category’s author count and keep the table within 4 columns and 7 rows. Define the labels as reported categories, not universal types.'
        ].join('\n')
        : '';
      structureBlueprint = structureBlueprint.replace('{{METHOD_TOOL_COMPARISON_SECTION}}', methodSection);
    }

    const userPrompt = [
      structureBlueprint,
      '',
      'STATS_DIGEST (ground truth — use ONLY these numbers):',
      JSON.stringify(promptStatsDigest, null, 2),
      '',
      'NOTABLE_QUOTES (verbatim excerpts you may weave in):',
      JSON.stringify(notableQuotes, null, 2)
    ].join('\n');

    const generatedReport = await ThreadBench.Gemini.callGenerateContent({
      apiKey,
      model,
      systemPrompt,
      userPrompt,
      responseSchema: null,
      responseMimeType: 'text/plain',
      temperature: 0.45,
      maxOutputTokens: reportStyle === 'reddit_post_maker' ? 3000 : 8192,
      rpmLimit: config?.rpmLimit || 15,
      signal,
      onModelUsed
    });
    let reportText = generatedReport;
    let validationWarnings = [];
    if (reportStyle === 'reddit_post_maker') {
      const validated = validateRedditPostMarkdown(generatedReport, postMakerContext);
      reportText = validated.reportText;
      validationWarnings = validated.warnings;
    }

    return {
      reportText: String(reportText || '').trim(),
      modelUsed: model,
      validationWarnings
    };
  }

  ThreadBench.Reporter = {
    renderMarkdownToHtml,
    normalizeRedditPostMarkdown,
    buildRedditPostMakerContext,
    validateRedditPostMarkdown,
    generateReport
  };
})(window);
