# Mega-analysis of 3,690 progress reports on r/chess (2022–2026)

The same questions come up on this sub every single month:
- Does hitting 1500 or 2000 actually make chess more fun, or just more stressful?
- Which study tools, books, and creators actually show up among higher-rated players?
- Why do people hit walls, and what actually gets them unstuck?

Each gets plenty of anecdotal answers in individual threads, so I wanted to look at the whole picture. I scanned **236,519 raw posts** on r/chess between January 1, 2022 and December 16, 2026, filtered out bots and non-reports, and ended up with **3,690 validated reports** (3,246 progress reports + 444 stall reports). Then I used an LLM pipeline to read each one, score sentiment (1–10), extract Elo milestones, tools, stall triggers, and recovery steps, and take a closer look at the **332 authors** who reached **2,000+ Elo**.

Just to flag upfront: this analysis is not perfect. It relies on what people chose to write, and AI extraction isn't flawless. See the limitations section at the end.

## TL;DR

- **Higher-rated players look happier, but there is a catch.** Average sentiment climbs steadily from **4.56/10** (<1,000 Elo) to **6.93/10** (2,400+), yet authors who post multiple updates stay basically flat (**+0.03** average shift).
- **Frustration makes people stop posting.** Authors logging a sentiment score of ≤5 follow up **13.3%** of the time (1,719 scored reports), compared to **18.2%** for scores ≥8 (853 scored reports).
- **Burnout dominates stalls.** Mental exhaustion and burnout lead stall triggers at **29.5%** across 444 validated stall posts, ahead of tilt (**22.1%**) and flat rating stagnation (**16.7%**).
- **The 2,000+ club isn't stress-free.** **98.2%** of the 332 elite authors still mention at least one ongoing struggle, most often opening prep gaps, rating plateaus, and mental fatigue.

## More positive at higher ratings?

Sentiment reflects how the author feels about their own chess overall, from 1 (burned out, ready to quit) to 10 (euphoric). A score of 7–8 usually means happy with caveats, so a positive post and a list of frustrations often live side by side.

| Tier (End Elo) | Authors | Mean Sentiment (1–10) | Low Sentiment (≤ 5) |
| :--- | :---: | :---: | :---: |
| < 1,000 | 506 | 4.56 | 70.4% |
| 1,000–1,500 | 624 | 5.39 | 55.8% |
| 1,500–2,000 | 706 | 5.59 | 50.6% |
| 2,000–2,400 | 292 | 6.18 | 41.4% |
| 2,400+ | 40 | 6.93 | 30.0% |

On paper, climbing looks like it guarantees a better time: low-sentiment posts drop from **70.4%** below 1,000 Elo to **30.0%** at 2,400+. But looking at the *same author* across repeat posts tells a different story: the mean within-author shift is just **+0.03 points**. In other words, climbing the ladder doesn't magically make you happier; players who already enjoy the grind are simply more likely to stick around and keep posting.

> "I finally hit 2000 blitz on chesscom. Thought I’d post my ratings graph and some thoughts on what type of improvement is possible for adults."

## Which actual study tools, books, and creators show up most?

Rather than listing generic playing sites like Chess.com or Lichess (almost everyone uses one of them), I grouped the specific study tools, books, courses, and YouTube educators authors credited across both their primary method and supplemental tools:

| Tool / Resource | Authors | Median End Elo | Mean Sentiment (1–10) |
| :--- | :---: | :---: | :---: |
| **Books** (all mentions) | 279 | 1,512 | 5.46 |
| **YouTube** (all mentions) | 207 | 1,400 | 5.56 |
| **Stockfish / Engine analysis** | 184 | 1,534 | 5.58 |
| **Coaching / 1-on-1 Coach** | 112 | 1,650 | 5.72 |
| **Chessable** | 84 | 1,700 | 5.55 |
| **Jeremy Silman books** (*Amateur's Mind / Reassess*) | 59 | 1,500 | 5.52 |
| **Daniel Naroditsky** | 58 | 1,772 | 7.28 |
| **GothamChess (Levy Rozman)** | 56 | 1,250 | 5.96 |
| **Woodpecker Method** | 39 | 1,700 | 6.04 |
| **ChessTempo** | 29 | 1,650 | 5.62 |
| **Lichess Studies** | 21 | 1,700 | 7.00 |
| **100 Endgames You Must Know** | 17 | 1,850 | 6.53 |
| **Logical Chess: Move by Move** | 13 | 1,225 | 5.71 |
| **Chessly** | 11 | 1,400 | 6.45 |

*Smaller mentions (under 10 authors each): John Bartholomew (8 authors, 1,900 median Elo), Aimchess (7, 1,332), Eric Rosen (7, 1,525), ChessDojo (5, 1,350), Ben Finegold (4, 2,050), ChessMood (3, 1,928), and ChessNetwork (2, 2,300).*

A couple of neat patterns stand out:
- **There's a clear handoff from beginner to intermediate resources.** GothamChess (1,250 median Elo) and *Logical Chess: Move by Move* (1,225) cluster around players breaking through beginner milestones, while Daniel Naroditsky (1,772), Chessable (1,700), Woodpecker Method (1,700), and *100 Endgames You Must Know* (1,850) skew solidly intermediate-to-advanced.
- **Not all study feels the same.** Players citing Daniel Naroditsky (7.28 sentiment) and Lichess Studies (7.00) report noticeably higher satisfaction than those grinding general engine analysis (5.58) or books (5.46). That's correlation, not causation; players who already enjoy the process may just gravitate toward those resources.

## Why people stall, and what gets them going again

Progress reports mostly come from people who are still climbing, so we also separated out **444 validated stall posts** (plus 1,405 progress reports that mentioned hitting a wall, or **43.3%** overall).

- **Burnout & mental exhaustion** top the list at **29.5%** of valid stall posts.
- **Tilt & frustration** come in second at **22.1%**.
- **Flat rating stagnation** drives **16.7%**.
- On the recovery side, **taking a proper break** is the single most common fix (**17.7%** of 600 recorded recovery actions), beating out grinding more games or switching openings.

## What life actually looks like at 2,000+ Elo

To see whether the grind ever really "ends," we looked specifically at the **332 authors** who reached **2,000+ Elo**. Almost all of them (**98.2%**) still report at least one ongoing struggle:
- **Opening theory & prep gaps (5.4%)** and **rating plateaus (5.4%)** lead the pack, alongside **burnout & mental fatigue (4.5%)** and **anxiety/stress (3.6%)**.
- **Top recurring advice (249 authors gave advice):** Play games with increment, focus on longer time controls over bullet, study classic master games, analyze your own losses, and take breaks when losing.
- **Common regrets (78 authors mentioned one):** Playing way too much bullet / no-increment chess, ignoring structured opening study, developing bad habits early, playing in a bad mood, and taking chess too seriously.

> "Chess taught me how to take something complex, and analyze it in its parts. I learnt how to train for a defined objective with discipline."

## How the dataset was built & limitations

| Filtering Step | Post Count | What Was Filtered / Kept |
| :--- | :---: | :--- |
| Total Scanned Posts | 236,519 | Posts considered before filtering |
| Excluded Noise / Bots | -61,764 | Removed or ineligible posts |
| Non-Reports Rejected | -8,224 | Candidates rejected during validation |
| **Validated Reports** | **3,690** | 3,246 progress + 444 stall reports |

1. **Self-selection bias:** Redditors who write milestone posts tend to be either unusually motivated or freshly burned out.
2. **People who quit quietly:** Low-sentiment players drop off and stop posting, which makes higher rating brackets look happier than the average player actually feels.
3. **Unverified self-reports & AI classification:** Ratings and categories are self-reported and extracted by LLMs without an independent human error-rate audit.
4. **Correlation, not causation:** Seeing *100 Endgames You Must Know* or Chessable next to higher Elo doesn't prove the resource caused the jump.

**One side observation:** High-sentiment posts (8+) average **61.9 upvotes**, compared to **25.7 upvotes** for posts at 6 or below.
