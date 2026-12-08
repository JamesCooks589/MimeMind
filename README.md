# MimeMind

A charades game in the browser. You get a prompt (a sport), act it out in front of your webcam, and I try to guess it live from your body movement. We're on the same team: you score when I guess right.

Everything runs on your device. The webcam video never leaves the browser. Pose detection and my guesses run client-side.

> Status: **Milestone 4**: play-to-record. Rounds become training data, with opt-in upload. See [PLAN.md](PLAN.md) for the full roadmap.

## Running locally

Requires Node 20+.

```bash
npm install      # also copies MediaPipe's WASM runtime into public/mediapipe/
npm run dev      # http://localhost:5173
npm run build    # type-check + production build into dist/
npm run lint
npm test         # unit tests (Vitest)
npm run eval:knn # leave-one-out accuracy of the kNN + DTW guesser on the seed clips
```

Uploads are optional. To enable them, create a Supabase project, run [supabase/schema.sql](supabase/schema.sql) in its SQL editor, and copy [.env.example](.env.example) to `.env.local` with your project URL and anon key. Without those, the game works the same and clips stay in the browser.

The browser only allows camera access on `localhost` or over HTTPS.

## How it works

### Pose detection

Each webcam frame goes through [MediaPipe Pose Landmarker](https://ai.google.dev/edge/mediapipe/solutions/vision/pose_landmarker), which returns 33 body landmarks (x, y, depth and a visibility score). The rest of the project works on **these landmarks, not raw pixels**. That makes the input tiny (about 30 numbers per frame for the upper body instead of ~1 million pixels), and it doesn't depend on lighting, clothing or background. It's also cheap enough to train a model in the browser.

Decisions so far:

- **Lite model.** MediaPipe ships lite, full and heavy pose models. The lite one (~5.5 MB) is the fastest and smallest download. Mime gestures are big, clear movements, so the extra precision of the larger models isn't worth the cost.
- **Self-hosted files.** The WASM runtime and model are served from this site (`public/`) rather than Google's CDN. That keeps versions locked to the installed npm package and avoids depending on a third-party host.
- **GPU first, CPU fallback.** MediaPipe runs on WebGL where available and falls back to CPU otherwise.
- **Only new frames are processed.** The loop uses `requestVideoFrameCallback`, which fires once per new camera frame (~30 fps). An earlier version used `requestAnimationFrame` and checked `video.currentTime` for changes. That fires at the display's refresh rate (60–165 Hz), and some browsers advance `currentTime` continuously for live streams. The result was the same frame being processed about 5 times on a 165 Hz monitor, which would also have put duplicate frames into recordings. The old approach is kept only as a fallback for browsers without the API.
- **No finger or palm detail (tested).** The Pose model gives only 3 points per hand (thumb, index, pinky). I tested whether those 3 points could tell which way the palm faces, using the winding direction of the wrist → thumb → pinky triangle, which should flip when the hand turns round. It couldn't: palm-to-camera and back-to-camera gave almost the same value (+0.42 vs +0.37 on a −1…1 scale), and one hand flickered randomly between the two. The Pose model places these points roughly and doesn't track hand rotation. MediaPipe's separate 21-point Hand Landmarker could read palm orientation reliably, but it's left out for now: these actions are about arm movement over time, and it would double the per-frame work and lose hands during fast movement. It gets revisited if two actions turn out to differ only in hand shape.
- **Upper-body focus.** The highlighted joints (head, shoulders, elbows, wrists, hands) will be the model's features, because they're readable when sitting. Joints below the visibility threshold are hidden, just as the model will treat them as missing.

### Turning poses into model input

Raw landmarks aren't ready for a model. The same punch produces different numbers depending on your webcam, where you sit and how close you are. Every 2-second window goes through two steps to remove those differences, so the model only has to learn the movement itself.

**1. Resample to a fixed 30 Hz** ([src/ml/resample.ts](src/ml/resample.ts)).
Webcams don't deliver a steady frame rate. The same camera can run at 30 fps in daylight and drop to 15 fps in the evening, because it needs longer exposures in dim light. Without resampling, a 2-second action would be 60 frames on one camera and 30 on another. To a model that compares frame by frame, those look like two different speeds. Every real frame keeps its capture timestamp, and the window is rebuilt at exactly 30 Hz by linear interpolation: an output frame halfway between two real frames gets the halfway position. A window is then always 60 frames, whatever the camera did.

A joint is marked **missing** rather than guessed when:
- MediaPipe's visibility score is below 0.5 in either neighbouring real frame (e.g. your legs when sitting, or a hand that left the frame), or
- the two real frames are more than 250 ms apart, which means tracking was lost and anything in between would be invented.

Missing joints are stored as 0 with a separate mask (1 = seen, 0 = missing). The models will receive the mask too, so they can tell "joint at the centre" from "joint not seen".

The x coordinate is also multiplied by the video's aspect ratio. MediaPipe gives x as a fraction of the width and y as a fraction of the height, so on a 16:9 camera, 0.1 in x is a longer distance than 0.1 in y. After this correction both axes share the same units, and distances and angles come out right.

**2. Normalise by body size and position** ([src/ml/normalise.ts](src/ml/normalise.ts)).
Every point becomes `(point − centre) / scale`. The centre is the midpoint between your shoulders and the scale is your shoulder width. Afterwards your shoulders sit at about (±0.5, 0), and a hand at x = 2 means "two shoulder widths to the side", for any player at any distance.

Centre and scale use the **median over the whole window**, not a value per frame:
- Per-frame centring would pin your shoulders in place and erase torso movement, like leaning back while rowing or ducking while boxing. That's useful signal.
- Turning sideways (archery, a tennis serve) makes your shoulders look narrower on camera, because the 2D picture loses depth. A per-frame scale would then suddenly make your arms look huge. The median ignores those few frames, as long as you faced the camera for most of the window.

The median rather than the mean is deliberate: a handful of bad frames, such as a turn or a tracking glitch, barely moves the median but would drag the mean.

The debug view on the main screen ("Show what the model sees") draws the result. The grid squares are one shoulder width, and the skeleton should stay the same size as you lean towards or away from the camera.

### Framing check

Before a round, the guide box checks that I can read you ([src/pose/framing.ts](src/pose/framing.ts)): your head, both shoulders and both hands must be in frame, and you can't be too close or too far away. Distance is judged by shoulder width as a fraction of the frame height. A softer warning asks for more room above your head when overhead moves (swimming, tennis serve) would leave the frame. The box only turns green after the framing has been good for half a second, so it doesn't flicker.

**Sitting or standing** is detected from whether your hips and a knee are visible. It's decided by a majority vote over the last second of frames, so one glitchy frame can't flip it. It's stored with every recording, so later analysis can compare how well each framing works.

### Recording data

The seed dataset is recorded in a hidden dev screen at `/record`. Pick an action, press <kbd>Space</kbd> for a 3-second countdown, act it out, then watch the replay of what was captured and keep it (<kbd>Enter</kbd>) or discard it (<kbd>Backspace</kbd>). The targets are 10 clips per action and 20 for idle. Idle covers many different non-actions (thinking, scratching your head, looking away, resting), so it needs more variety.

Design choices:

- **Raw landmarks are stored, not model input.** Each clip keeps all 33 MediaPipe landmarks (x, y, z, visibility) with their real capture timestamps, before any resampling or normalisation. If the pipeline changes later (a different sample rate, extra joints, a new normalisation), every existing recording can simply be reprocessed. Storing the processed version would lock today's choices into the dataset.
- **Metadata for later analysis.** Each clip also records its framing mode (sitting or standing), the real capture frame rate, the video aspect ratio, a random anonymous device ID and the app version. That makes it possible to ask questions later, like "is accuracy worse at 15 fps?" or "does sitting hurt archery?".
- **IndexedDB via Dexie.** Clips stay in the browser's own database, so recording works offline and nothing is uploaded yet. Clips are packed as `Float32Array`s: one 3-second clip is about 50 KB.
- **Export/import as JSON.** Each browser and each site keeps its own separate storage, so `localhost` and the live site can't see each other's clips. Export writes a portable JSON file, with positions rounded to 4 decimals (≈0.1 px at 720p), and import merges a file back in, skipping clips it already has. That covers backups, moving seed data between machines, and friends sending their clips by hand.
- **Quality check on review.** The replay shows the capture rate and how many joints were missing. Clips where the shoulders were never seen can't be kept, because they can't be normalised.

### Guessing model, stage 1: kNN + DTW

The plan is staged: kNN + Dynamic Time Warping first, then a 1D CNN trained in the browser, then per-player personalisation, then a GRU comparison. Stage 1 needs no training at all. It guesses by comparing your movement against recorded examples. That got the game playable with only 170 seed clips.

**The idea in one line:** "your last 2 seconds look most like these examples, which were boxing, so you're probably boxing."

**How it works** ([src/ml/knnDtw.ts](src/ml/knnDtw.ts), [src/ml/dtw.ts](src/ml/dtw.ts)):

1. **Templates.** Every seed clip is cut into overlapping 2-second windows (one every 0.5 s), the same length the live game looks at. Each window is normalised as described above. Each one also gets a **mirrored** copy (x flipped, left/right joints swapped), so my right-handed tennis serve also matches a left-handed player. 170 clips become about 1,050 templates.
2. **DTW distance.** Two people rarely act at the same speed. Comparing frame 10 with frame 10 would line up the wrong moments. Dynamic Time Warping finds the best alignment: it builds a grid comparing every frame of one sequence with every frame of the other, then finds the cheapest path through it, letting either sequence "wait" so a slow punch can line up with a fast one. Two speed-ups:
   - **Sakoe-Chiba band:** frames more than 0.4 s apart are never matched. It's faster, and it rules out nonsense alignments.
   - **15 Hz:** DTW compares every other frame, which is 4× less work. Mime movements are slow enough that nothing is lost.
3. **Joint weights.** Each frame comparison is a weighted average of joint distances, in shoulder widths: wrists ×1.5, elbows ×1, head and shoulders ×0.5. The Pose model's 3 hand points are left out, because they're noisy and mostly repeat the wrist (see the palm test). Joints missing in either frame are skipped.
4. **k-nearest neighbours.** The live window is compared against every template. Each action's score is the average distance of its **2 closest clips**. Only the best window per clip counts, so one clip's overlapping windows can't outvote the others. A softmax turns distances into probabilities: closer means likelier.
5. **Idle shortcut.** If your wrists and elbows are barely moving (motion energy below 0.25 shoulder widths per second), the answer is "idle" straight away, without running DTW.

**Results** (leave-one-out on the 170 seed clips, all recorded by one person: each clip is guessed using all the *other* clips as examples):

| | |
|---|---|
| Accuracy (16 classes, 526 windows) | **88.8%** (89.5% with the idle shortcut) |
| Perfect | archery, rowing, golf swing, darts, F1 driving |
| Weakest | skiing 70% (confused with idle), fishing 77%, cricket bowling 77% (confused with archery), idle 77% (mistaken for darts and jump rope, the two smallest movements) |
| Time per guess | ~11 ms in Node for ~1,050 DTW comparisons |

This number is optimistic. Every clip comes from the same person, so it measures "can I recognise *this* person doing it again", not a stranger. Real accuracy will be measured with friends' data in milestone 5.

**A confound I checked for.** Six actions happened to be recorded only at 30 fps (daylight), and the other nine plus idle only at 15 fps (evening). A model could cheat by learning "smooth-looking clip, so it's one of those nine". To test this, I converted the 30 fps clips to 15 fps (dropping every other frame) and re-ran the evaluation: 93.7% before vs 93.2% after. So the guesser isn't relying on frame rate. Comparing at 15 Hz helps, because every clip ends up at the same effective rate.

**A speed lesson.** The first version took 40 ms per guess. Profiling pointed at `Math.hypot`, which is much slower in V8 than `Math.sqrt(dx*dx + dy*dy)`. Swapping it in brought the time down to 11.6 ms, with identical results. The guesser also runs in a **Web Worker** (a background thread), so comparisons never compete with the camera feed.

Reproduce with `npm run eval:knn`.

### From guesses to the game

Raw guesses arrive 5 times a second and are noisy, so the game smooths them ([src/game/smoothing.ts](src/game/smoothing.ts)):
- **Averaging** over the last 4 guesses (~0.8 s), so one odd window can't flip the answer.
- **Committing** only when an action has a smoothed probability of at least 35% *and* has been top two times in a row. Below that, a probability above 20% shows as a hunch ("I sense… archery?").

  These bars came from measurement, not guesswork. The first version used 55%, and in play the hunch was often right well before it committed. The evaluation script now checks calibration: if I only commit above a confidence level, how often am I right, and how often do I commit?

  | Commit when p ≥ | Windows committed | Right when committed |
  |---|---|---|
  | 0.20 | 95% | 95.5% |
  | **0.35** | **81%** | **98.3%** |
  | 0.55 | 55% | 98.8% |

  Above about 0.3, accuracy barely changes, while waiting for a higher bar just makes me hesitate. When the top guess is right, its typical confidence is 0.64; when it's wrong, it's 0.23.
- **Idle is never announced.** It just means "not acting yet".
- **No nagging.** A wrong guess isn't repeated for 3 seconds.

Each round shows only the prompt label, never instructions on how to act it, because interpreting the prompt is the game. Rounds last 15, 20 or 30 seconds (chosen in the lobby, default 20: while I can only read some players, a long fruitless round is frustrating). A correct guess scores 100 points plus a speed bonus of up to 100, shrinking to 0 at the buzzer. Skipping costs 25.

### Play-to-record: every round is training data

The plan's biggest data problem is that 170 clips from one person don't cover how other people act ([first outside playtest](PLAN.md#open-items): a new player's skiing and table tennis weren't recognised). So the game collects data while you play, with **no questions asked**. The prompt *is* the label ([src/game/roundCapture.ts](src/game/roundCapture.ts)):

| Round outcome | Saved | Trusted? |
|---|---|---|
| I guessed it | the 3 s before my correct guess | **confirmed**: the movement proved the label, so it joins my examples straight away |
| Time ran out | the last 3 s | **unconfirmed**: kept and uploaded, but I don't learn from it until it's reviewed |
| Skipped | nothing from the acting phase | a skip usually means "no idea how to act this" |
| Every round | the end of the countdown, as `idle` | unconfirmed: people think and fidget while reading the prompt |

Asking "Did I get it?" would be redundant: if I guessed correctly, the round already ended on it. The unconfirmed timeouts matter most. A guesser that only learns from clips it already got right just becomes more confident about what it already knows (confirmation bias). The timeouts are exactly the styles I *can't* read yet, like someone else's skiing. They're also the clips most likely to be junk, so they wait for review in `/lab` instead of going straight in. An optional **Bad acting** button on the results screen lets players remove a round they know they flubbed.

### Teach me mode: friends record too

Play data has a blind spot: it's skewed towards what I can already read, and only covers the prompts a player happened to get. So players can also do a short guided session at `/teach` (linked from the lobby): every action, 3 takes each plus 3 idle takes, in random order, about 7 minutes ([src/teach/plan.ts](src/teach/plan.ts)).

- **Prompt only, no hint text**, so I learn *their* interpretation instead of a copy of mine.
- **The first take of each action is always plain**, to capture their natural version first.
- **Optional variety challenges**: later takes may ask them to stand up, turn left or right, or use their other hand. "Other hand" is only suggested for actions with a lead side (archery, darts…), never for symmetric ones like rowing. Players can switch challenges off, or skip any single one, and each clip records which twist was used, so its effect can be measured.
- **The labels are trusted** (the player chose the action), so teach clips join the player's own guesser straight away and upload like play clips.

The suggested order for each new player: **one cold match** (the honest "stranger" test), **Teach me**, then **another match** (the before/after shows how much personal examples help). With several people's teach clips, the honest metric becomes possible: *leave-one-person-out*, where the guesser is tested on someone whose clips it has never seen.

**Sharing** is opt-in on first visit ("Help me get better at guessing? … never video") and can be changed any time in the lobby. Uploads go to a Supabase table ([supabase/schema.sql](supabase/schema.sql)) in the background: when the app opens, when the connection returns, and when you leave the results screen. Uploading only after the results screen leaves time to flag a bad round first. The browser's key is public by design, so the table's row-level security allows **inserts only**: nothing can be read, changed or deleted through the public API, and CHECK constraints reject malformed or oversized payloads. Uploads use plain `fetch` against Supabase's REST API instead of the supabase-js library, because one insert-only POST doesn't justify the dependency.

The local database gained two fields in this milestone (`confirmed` and `outcome`). Dexie's versioned schema upgrades existing databases in place, and a test builds a milestone-2 database and checks every clip survives the upgrade.

## Project structure

```
src/
  config/actions.ts   # single source of truth for actions (id, name, prompt, category)
  config/pipeline.ts  # sample rate, window length and gap settings
  pose/               # MediaPipe setup, webcam, pose loop, framing check, skeleton drawing
  ml/                 # resampling, normalisation, DTW, kNN guesser (+ Web Worker)
  data/               # IndexedDB (Dexie), clip storage format, export/import
  game/               # match flow and scoring, guess smoothing, voice lines
  components/         # shared UI (CameraView, FramingOverlay, ClipPreview, GuessMeter)
  screens/            # Game (/), Record (/record, dev), Framing check (/framing, dev)
scripts/              # build helpers, kNN evaluation
public/seed/          # seed clips bundled with the app
public/models/        # pose model file
```

## Tech

Vite · React · TypeScript (strict) · MediaPipe Tasks Vision · hosted on Vercel
