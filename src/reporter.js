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
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/\*([^*\n]+)\*/g, '<em>$1</em>');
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
  async function generateReport({ statsDigest, notableQuotes, config, apiKey, signal }) {
    if (!ThreadBench.Gemini) {
      throw new Error('Gemini client module is not loaded.');
    }

    const model = config?.upgradeWriterToNeon
      ? 'gemini-4-neon'
      : (config?.extractionModel || 'gemini-3.5-flash-lite');

    const systemPrompt = [
      'You are a sharp, engaging data journalist and UX researcher writing in the style of The Pudding or FiveThirtyEight.',
      'Your prose is engaging, clear, conversational, and analytical. You NEVER use Reddit slang ("TL;DR", "left on read", "Every week on r/...").',
      'You NEVER expose raw schema field names or operators like `daily_study_minutes >= 1500` in prose; always translate them naturally (e.g., "1,500+ rapid rating" or "daily study sessions exceeding 1,500 minutes").',
      'Target an overall length of ~800 to 1,200 words. Make every paragraph earn its place without redundant restatements of identical numbers in both prose and bullets.',
      'Strictly deduplicate quotes: no quote may ever be used more than once in the report.',
      '',
      'STRICT GROUNDING RULES (NON-NEGOTIABLE):',
      '1. NEVER invent, guess, extrapolate, or alter any number, percentage, median, average, count, date range, or quote.',
      '2. Every single statistic you cite MUST appear directly in the provided STATS_DIGEST JSON.',
      '3. When a subgroup or slice is empty or very small, explicitly note the small sample or absence rather than smoothing it over or inventing percentages.',
      '4. Every quote you include MUST be copied verbatim from NOTABLE_QUOTES and used exactly once.',
      '5. Output clean, publication-ready Markdown with crisp Markdown pipe tables (| Col | Col |).'
    ].join('\n');

    const structureBlueprint = [
      'You must structure your report using EXACTLY these 10 section headers, formatted as Markdown level-2 headers (e.g., ## 1. Executive Summary):',
      '',
      '## 1. Executive Summary',
      '(Provide 3–4 punchy bullet points followed by a concise 1-sentence corpus overview).',
      '',
      '## 2. Methodology & Corpus Attrition',
      '(Provide a compact breakdown of scanned vs. valid reports, date span, unique authors, and upfront sample-size caveats).',
      '',
      '## 3. Sentiment & Survivor Bias',
      '(Analyze sentiment patterns across tiers and compare all reports vs repeat authors).',
      '',
      '## 4. What Drives Progress vs. Friction Across Tiers',
      '(Include a clean Markdown table comparing progress drivers across tiers. Collapse or omit empty tiers rather than repeating "No data available").',
      '',
      '## 5. Training Stacks & Methods',
      '(Examine primary methods, supplemental tools, and associations with success).',
      '',
      '## 6. Progression Timelines & Pacing',
      '(Break down duration, milestones, and longitudinal pacing).',
      '',
      '## 7. Plateaus, Burnout & Recovery',
      '(Analyze stall reports, burnout triggers, and recovery pathways).',
      '',
      '## 8. High-Performer Deep-Dive',
      '(Analyze the elite cohort, remaining struggles, advice, and regrets with strictly deduplicated verbatim quotes).',
      '',
      '## 9. Engagement vs. Sentiment',
      '(Provide an analytical look at upvote correlation with sentiment, avoiding cheesy jokes).',
      '',
      '## 10. Methodological Limitations',
      '(List key methodological limitations and data self-selection caveats).'
    ].join('\n');

    const userPrompt = [
      structureBlueprint,
      '',
      'STATS_DIGEST (ground truth — use ONLY these numbers):',
      JSON.stringify(statsDigest, null, 2),
      '',
      'NOTABLE_QUOTES (verbatim excerpts you may weave in):',
      JSON.stringify(notableQuotes, null, 2)
    ].join('\n');

    const reportText = await ThreadBench.Gemini.callGenerateContent({
      apiKey,
      model,
      systemPrompt,
      userPrompt,
      responseSchema: null,
      responseMimeType: 'text/plain',
      temperature: 0.45,
      maxOutputTokens: 8192,
      rpmLimit: config?.rpmLimit || 15,
      signal
    });

    return {
      reportText: String(reportText || '').trim(),
      modelUsed: model
    };
  }

  ThreadBench.Reporter = {
    renderMarkdownToHtml,
    generateReport
  };
})(window);
