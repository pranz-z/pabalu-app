# 3.3 Beginner first run on one explained feature: design (approved 2026-12-13)

The owner approved approach A and the recommendations for the three questions at the end.

## Found today
- A fresh install shows a "Choose how to start. Learn / Design" card (`settings.onboarded`). The level (Beginner/Senior) is chosen on the Library screen; Beginner is the default.
- `preferredFeature` already picks the feature Learn opens. Its fallback is "first feature", and it ignores whether a page reaches it.
- `featureStory`, `mainSteps`, `facts.pages[].featureIds`, `triggers`, `groupUnknowns` and "Play the path" give everything the walkthrough needs. No new analysis, no facts change, no AI.

## Approaches
| | What | Trade-off |
|---|---|---|
| **A (recommended)** | Guide panel inside the workspace (where the inspector sits), with the real diagram beside it following each step | Teaches the app on the real screen; must fit narrow widths |
| B | Full-screen story, then drop into the workspace | Simpler and calmer, but the user still doesn't know where anything is |
| C | Tooltips pointing at buttons | Teaches the interface, not their app; breaks easily |

## Picking the feature (deterministic)
Only features Pabalu's readers traced (never agent-drawn ones).
1. Tier 1: has a database write and at most 2 unknowns.
2. Tier 2: reads data or calls a service, at most 2 unknowns.
3. Tier 3: any feature with a read, write or call, fewest unknowns first.
4. None: no walkthrough; show the "nothing to walk through" card.

Ties inside a tier: a page reaches it, then fewer unknowns, then both reads and writes, then 14 main steps or fewer, then file path and name.

## Steps and copy (Beginner wording)
Panel header: "Walk me through" · "Step N of 6" · buttons Back, Next, Skip.

1. **One feature from your app**
   "This is **{feature}**. {what it does, from the existing story}"
   "Pabalu picked it because {it changes your data and Pabalu could follow it | it uses your data | it is the clearest one Pabalu found}. It read your code. It never ran your app."
2. **Where it starts**
   With a page: "Someone uses the page **{route}**. That runs **{handler}** in {file}."
   No page: "Pabalu didn't find the page that starts this. The code is **{handler}** in {file}."
3. **What happens, in order**
   "Each box is one step, from top to bottom. Press Play the path to watch them." [Play the path]
4. **What it reads, changes and calls**
   "Reads: {tables | nothing Pabalu found}"
   "Changes: {adds to / updates / deletes from table | nothing Pabalu found}"
   "Calls: {services | nothing Pabalu found}"
5. **What Pabalu couldn't see**
   With unknowns: "In {n} places Pabalu couldn't follow the code, so this feature may do more than shown." Then one card per cause group (existing title and Beginner sentence) with its file and line.
   Without: "Pabalu found no gaps in this feature. It only reads code, so this is not a promise about what happens when the app runs."
6. **Explore the rest**
   "Your app has {n} features. Pick any one on the left."
   "Unknowns shows everything Pabalu couldn't see. Database shows your tables. Design lets you sketch changes. None of this edits your code."
   "Replay this any time with **Walk me through**." [Start exploring]

## Behaviour
- Opens by itself once, after the first finished scan. Replaces the "Choose how to start" card for that run (starts in Learn).
- **Skip** = never opens by itself again. No second "don't show again" box. Replay button **Walk me through** sits in the workspace bar, for any project.
- Finishing or skipping is stored in preferences (`tourSeen`). Finishing on the bundled sample does not count, so it still opens on the user's own project; Skip always counts.
- People who already used Pabalu (`onboarded: true`) don't get it by itself.
- No project yet: one line on the Library screen: "After your first scan, Pabalu walks you through one feature of your app."
- While scanning: waits for the scan to finish. Stopped at the time limit: runs on what finished and says "The scan stopped early: {t} of {m} features traced."
- No traced features: "Pabalu didn't find a feature it can walk you through." Plus links to Database, Map and Unknowns. Doesn't count as seen.
- Keyboard: non-modal panel, focus moves to the step heading, no focus trap, respects reduced motion.
- Look: existing Blueprint Glow tokens (docs/DESIGN.md). No new colours or motion.

## Build
`src/explain/tour.ts` (pick + step content, pure, vitest), `web/Tour.tsx`, a `tourSeen` preference, `test/first-run-browser.mjs` (fresh run on `sample/`, every step, skip, replay).

## Questions for the owner
1. Approach A?
2. Open by itself (with Skip), as above, or show a small "Walk me through" card and wait?
3. Senior level: proposal is it does **not** open by itself (the button is still there). The 3 senior testers would then start without it. OK?
