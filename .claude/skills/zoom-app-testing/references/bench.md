# Colour benchmark: how long a card colour and the readout take to show on the video

The number we optimise (#266, PostHog dashboard 2522274) is how long after a threshold the
colour shows on the speaker's video. Zoom's reply to the SDK call is the closest the app can
see. This bench measures the video itself, on demand, on the Mac and on machine B, so a change
can be judged in one sitting instead of weeks of field data.

## What it measures

The bench panel (`apps/zoom-app/src/components/ColorBenchPanel.jsx`, logic in
`utils/colorBench.js`) plays a speech's worth of pushes on a fixed schedule:
- the readout once a second;
- a card colour change every N seconds (default 6), green → yellow → red → blue → …, each sent
  through `applyOverlay` tagged as a threshold, exactly as TimerContext sends one.

In the same turn as each push it repaints a **reference swatch** and **readout** in the panel.
A screen capture takes the swatch and a patch of the video from **the same frames**, so the delay
is just how many frames the video trails the swatch. No clock has to be synced.

With the app's records (`--records`, step 5), each delay runs from the moment the app sent the
change instead. That is some 80 ms earlier than the swatch, so compare only runs measured the same
way; the report's first row says which one it used.

Per change it reports:

| | Where from |
|---|---|
| Colour delay on the video | capture: the app's send (or the swatch change, without records) → video change to that colour |
| Readout stall during the change | capture: longest gap between readout updates on the video (#266 AC-1: ≤ 1200 ms) |
| `settle`, `total_ms`, `bg_reply_ms`, `fg_reply_ms`, `color_frame_ms`, `readout_lag_ms_max` | the app (`card_color_applied`, the same fields as the dashboard) |

Resolution is one capture frame: 33 ms at 30 fps on the Mac. On machine B, it's whatever rate
the agent reaches; the report gives the frame interval.

## Prerequisites

- A dev build with the panel: `VITE_ENABLE_COLOR_BENCH=true npm run cf:deploy:dev` (standing
  approval: deploying the branch to dev). The panel is off on the dev server and in every
  other build, tests included.
- The old look. The panel sits at the top of the LIVE tab, above the speaker.
- Timer + Camera, or Timer Only to compare. Camera on, nobody covering the card patch.
- Variants: the panel's "Readout lane" picks `off`, `on`, or "as the flag says". Run each one
  you compare in the same sitting.
- The panel's "Colour frame" does the same for the frame that shows a colour ahead of its card
  (`color_frame`). It needs the lane on, or "as the flag says". See "Measuring the colour
  frame" below for where to put the `video` region.
- Machine B runs agent version 3 or later (`b.sh ping` → `"version":"3"`; `b.sh install` otherwise).

## Run on the Mac

1. `zoom-up.sh`, open the app, switch to the old look and Timer + Camera.
2. `snap.sh bench-layout` (whole screen). Read four regions off the view image and convert
   each corner with `to-pt.sh` into screen points:
   - `swatch`: inside the panel's colour swatch;
   - `label`: around the panel's readout digits;
   - `video`: a patch of card background on the self-view, away from the person and the readout;
   - `readout`: around the readout digits on the self-view.
3. Start the capture in the background, a little longer than the run (24 changes × 6 s + 4 s
   warm-up ≈ 150 s, so ask for 170 s):

   ```bash
   node $S/bench-capture.mjs --swatch X,Y,W,H --video … --label … --readout … \
     --secs 170 --out "$RUN/bench-mac-lane-off.jsonl"
   ```
4. Click **Start** in the panel with `click.sh`. Wait for the result table to appear.
5. Get the app's numbers. Zoom for Mac has no DevTools port, so the panel also sends the run
   to PostHog as `color_bench_run`: read the newest one (PostHog MCP, `execute-sql` on
   `events` where `event = 'color_bench_run'`) and save its `properties` as JSON for
   `--records`. A deploy from a `.claude/worktrees` checkout has no PostHog key unless you pass
   `VITE_PUBLIC_POSTHOG_KEY` on the command line.
6. Analyse:

   ```bash
   node scripts/bench/analyze-color-bench.mjs "$RUN/bench-mac-lane-off.jsonl" \
     --records "$RUN/bench-mac-lane-off.records.json" --title "Mac, lane off" \
     --out "$RUN/bench-mac-lane-off.md"
   ```

## Run on machine B (Zoom for Windows)

Same panel, in B's own Timer + Camera (B has the dev app since 2026-12-17).
1. `b.sh snap bench-layout`. Regions are in B's screen pixels, read straight off the full-size
   shot (no `to-pt.sh`).
2. `b.sh bench-start '{"swatch":[x,y,w,h],"video":[…],"label":[…],"readout":[…]}' 170 30`.
3. Click **Start** on B's panel (`b.sh click`).
4. After the run: `b.sh bench-result "$RUN/bench-b-lane-off.jsonl"` (exit 5 = still sampling),
   and the app's records over DevTools:
   `b.sh js 'JSON.stringify(window.__colorBench)' > "$RUN/bench-b-lane-off.records.json"`.
5. Analyse as above.

## Measuring the colour frame

With the frame on, the new colour is first on the video at its **edge**, and the card follows.
Put `video` inside the frame: a thin strip along the top edge of the self-view, no taller than
5 % of it, clear of the card's logo (the frame is 7.5 % of the height). The strip turns the new
colour when the frame lands and keeps it when the card does, so the colour delay is the time to
the first new colour.

Always pass `--records` here. Encoding a full frame keeps the page busy, so the swatch repaints
with the video or after it, and against the swatch the delays come out as 0 or as a whole round
(12 s, on 2026-12-22). Zoom for Mac that day, 18 changes each, p50 / p90 from the app's send:
168 / 208 ms with the frame off, 134 / 167 with it on.

Run the same strip with the frame off to compare: the card's own edge is
that colour too. The card's arrival is `bg_reply_ms`, which the baseline runs showed to match
the video.

Switch the camera off and on once after opening or refreshing the app. Zoom reports the camera
size only when it changes; until then the colour is a bar across the top (the strip still sees
it), and the count-up may sit in the wrong place at the wrong size, which moves the `readout`
region. Seen on 2026-12-22: 640x360 saved, 1280x720 on the video.

## Reading the result

- Compare variants in the same sitting and on the same machine. Zoom's own speed moves between
  days and Zoom versions (`zoom_client_version` on the events).
- "on video" − `bg_reply_ms` tells whether the time after Zoom's reply is significant (Zoom
  replies before the picture shows, or after).
- A change that never shows in its own colour before the swatch asks for it again stays
  unmatched and is counted under the table.
- Put each run in `test-runs/<date>-bench-<what>/` with the captures, records and reports.
