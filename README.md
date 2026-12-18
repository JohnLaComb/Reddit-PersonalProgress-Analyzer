# ThreadBench

A browser-based tool that turns a Reddit post archive into a readable summary of how people progress, stall, and succeed in a community.

## Why This Project Exists

Subreddits are full of thousands of personal progress reports, but keyword search misses context and reading every post manually takes forever. ThreadBench lets you scan an entire archive for any hobby or goal (chess, running, language learning, fitness, programming, etc.), uses AI to read the posts, and does all the math locally so the numbers stay accurate.

## Example Reports

See what ThreadBench produces on real subreddit archives:
- [r/chess Progress & Stall Report (2022–2026)](./examples/chess_report.md) — 3,690 validated reports from 236,519 posts
- [r/duolingo Progress & Stall Report (2023–2026)](./examples/duolingo_report.md) — 3,354 validated reports from 184,077 posts

## How The Engine Works

1. **Reads the file in your browser (`src/adapters.js`):** Streams an unzipped Reddit `.jsonl` file without freezing your tab. It skips bots, deleted posts, and memes, keeping real progress and burnout posts based on word count and keywords. *(If your download ends in `.zst`, unzip it first with 7-Zip or `zstd -d`.)*
2. **Sets what to track (`src/app.js`):** Pick a preset (chess or running), enter your own metrics (like Elo or mile time), or let the AI sample a few posts and suggest what to track for you.
3. **Reads every post (`src/gemini.js`):** Sends posts in small batches to Google Gemini or Gemma (using your own free API key). It checks if each post is a real update, rates how positive or frustrated the author sounds (1–10), and pulls out their methods, plateaus, and quotes. If one model hits a rate limit, it automatically switches to another.
4. **Zooms in on top performers (`src/gemini.js`):** Pulls the latest post from everyone who hit your top milestone (like 1500+ Elo, or the top 10%) and summarizes what worked, what they still struggle with, and their advice or regrets.
5. **Does the math locally (`src/aggregator.js`):** Calculates all averages, medians, tier breakdowns, and trends in plain JavaScript instead of asking the AI to add things up.
6. **Builds the report (`src/reporter.js`, `src/storage.js`):** Generates a Reddit like Post with charts. Progress saves automatically in your browser so you can pause and resume, and you can export or import your results as a CSV.
7. **Better Responses:** You can also download the CSV file and import it into a Chat Bot, if you have a paid subscription put it into that. If you don't we have a CSV download that works on the ChatGPT free tier. Both options use stronger models than the API leading to a better report. 

## Caveats & Data Limitations

- **Self-selection:** People who post milestones tend to be either very excited or very burned out; people who quit rarely post about it.
- **Self-reported data:** Ratings, timelines, and flair tags depend on what users chose to write.
- **Correlation, not causation:** Seeing a tool or method next to higher results doesn't prove it caused them.
- **AI mistakes:** Extraction accuracy depends on the model and the metrics you set up.

## Built With

- **Archives:** [Arctic Shift](https://github.com/ArthurHeitmann/arctic_shift) Reddit `.jsonl` dumps
- **Tech:** Plain HTML, CSS, JavaScript, Chart.js, and the Google Gemini / Gemma API (bring your own key)
