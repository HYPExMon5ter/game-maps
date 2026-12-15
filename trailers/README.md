# Game Maps trailer project

[Listen to the new soundtracks](exports/v4/Watch.html) · [Research and editing notes](Research.md) · [Publishing guide](exports/v4/Publishing.md) · [Main video](exports/v4/Game-Maps-Showcase.mp4) · [Prior edit](exports/v3/Watch.html)

Use the 64-second main video for the homepage and YouTube. The individual game films run 42–47 seconds. The [landscape](exports/v4/ads/Game-Maps-15s-Landscape.mp4) and [portrait](exports/v4/ads/Game-Maps-15s-Vertical.mp4) ads run 15 seconds. Each video has its own continuous instrumental track and animated text. The [music credits](exports/v4/Music.md) list the artists and source pages.

Open the player locally. **Mute** checks how a cut reads in silence. Quality changes retain playback position. Switch between **New music** and **Previous music** to compare the audio at the same moment. The earlier picture edits restart because their timings differ. Keep `exports/` together to compare with earlier versions. All videos include an HD master, a compact copy and a poster. The portrait ad uses 1080 × 1920 and 720 × 1280. Other cuts use 1920 × 1080 and 1280 × 720. Sound is 48 kHz stereo AAC with H.264 video at 30 fps.

## Make an edit

The shot list in [edits.py](edits.py) controls the order, text, duration and transition for each shot. A vertical bar marks a headline line break. The main edit in `product_tour()` has its own shot list organized by feature. The titles, descriptions and chapters do not announce a game count. The visible examples still use real maps. If an example becomes outdated, replace that shot with a matching capture.

The individual trailers have different camera passes, opening titles, cut lengths and transitions. [graphics.py](graphics.py) sets the typography and layout. [studio.py](studio.py) controls framing and the transition lengths in frames. [cut.frag](cut.frag) draws the transition on either side of the edit point.

### Replace the soundtrack without rendering the picture again

[Track choices and cue times](arrangement.py) give the exact source, in point and fades for each film. Source MP3s live in `work/v4/music/` under their Mixkit asset number. Their fingerprints guard against fitting a different recording to the same timings. The [mixer](score.py) preserves native tempo, adds subtle interface sounds, adjusts integrated loudness and limits peaks. [Rescore](rescore.py) copies the video streams and posters from v3. It encodes the new audio once per film, then copies it to the compact version.

```powershell
python -X utf8 trailers/score.py
python -X utf8 trailers/rescore.py
python -X utf8 trailers/finish.py
python -X utf8 trailers/verify.py --match-v3
python -X utf8 trailers/player_test.py
```

Add a key after each of the first two commands to update one video. Use the v3 comparison check for an unchanged picture edit. If the footage changes, use the render workflow below. Share the finished videos and keep source audio in the local production folder. See the [Mixkit music license](https://mixkit.co/license/modal/musicFree/).

Use the following keys to choose a cut.

| Key | Video |
| --- | --- |
| `all` | Feature showcase |
| `forest` | Sons of the Forest |
| `norse` | Valheim |
| `park` | Grounded 2 |
| `crew` | Sunkenland |
| `mist` | Enshrouded |
| `raft` | Stranded Deep |
| `dive` | Subnautica 2 |
| `spot` | 15-second landscape ad |
| `vertical` | 15-second portrait ad |

Run the following from the project root to update just the main film from local footage. Rendering replaces the current file for that key inside `exports/v4/`. Save a copy to keep a previous render within this version.

```powershell
python -X utf8 trailers/edits.py
python -X utf8 trailers/studio.py all
python -X utf8 trailers/score.py all
python -X utf8 trailers/render.py all --limit 14
python -X utf8 trailers/render.py all
python -X utf8 trailers/finish.py
python -X utf8 trailers/verify.py
python -X utf8 trailers/player_test.py
```

Scene proofs go in `work/v4/review/`. A limited render writes `work/v4/all-review.mp4`. Omit the keys from the score and render commands to rebuild the collection. Packaging regenerates out-of-date compact copies and thumbnails, then writes the offline player and publishing guide. Verification checks all files, compares compressed audio streams and writes `work/v4/report.json`. Older local scripts are in `work/v1-src/`, `work/v2-src/` and `work/v3-src/`.

## Capture sources

The runner loads the overlay's actual [FullMap component](../apps/overlay/src/ui/FullMap.tsx) using an isolated entry point. It uses local map packs, the most recently modified cached Valheim and Stranded Deep worlds, and temporary selections, notes and checklist entries. It does not connect to a live game or write to saves. The edits also use [existing in-game screenshots](../docs/images/) and short picture-only excerpts of the earlier Sons of the Forest video in `%USERPROFILE%\Videos\Game Maps\game-maps-showcase-44s.mp4`. No audio from that video is reused.

Back up the existing captures before recording. V4 uses the same picture assets in `work/v3/takes/` and `work/v3/broll/`. Keep `work/v4/music/` for the audio mix. The flight recorder skips frames that already exist. Local world data and installed map packs can change, so review the new images before exporting.

```powershell
node trailers/build.mjs
python -X utf8 trailers/features.py
python -X utf8 trailers/flights.py
python -X utf8 trailers/sequences.py
python -X utf8 trailers/takes.py
python -X utf8 trailers/broll.py
```

The production machine used Windows, Python 3.12, NumPy, SciPy, SoundFile, Pillow, OpenCV, ModernGL, FFmpeg with NVENC and libx264, and FFprobe. Rendering uses OpenGL and the Windows fonts Bahnschrift, Segoe UI, Impact, Consolas and Georgia. Recapture also uses the installed overlay dependencies, Node and Playwright Chromium. The player smoke test uses Playwright with Microsoft Edge.

`work/` and `exports/` stay local and are ignored by Git. Keep them with this project for future revisions. The publishing guide describes the source material and the scope of the footage.
