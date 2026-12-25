# Haleakalā

A minimalist, mobile-first meditation timer designed as a zero-build, offline-capable progressive web app (PWA). Set on the summit of Haleakalā at night, each completed session gently lifts away from the basalt ridge, over Maui and the Hawaiian island chain, into quiet low Earth orbit.

## Highlights

- **Zero-build static stack:** Vanilla HTML, CSS, and JavaScript using strictly relative `./` paths — no frameworks, bundlers, external fonts, media files, analytics, or backend.
- **Unified night-sky canvas:** Continuous summit-to-orbit transition rendered on a single `devicePixelRatio`-scaled `<canvas>` with battery-friendly frame pacing and a 3-stage opacity cross-fade under `prefers-reduced-motion`.
- **Procedural audio:** Synthesized singing-bowl chimes and a ~15-second ambient orbital outro built with the Web Audio API and a generated stereo reverb impulse response.
- **Reliable mobile sessions:** Timestamp-based countdown math (survives tab switches and locked screens), Screen Wake Lock support, configurable settle-in delay, Open-Eyes ("no digits") mode with tap-to-peek, and optional vibration cue.
- **Calm, backward-looking log:** Stores daily minute totals locally (`YYYY-MM-DD` keys in `localStorage`) with a quiet 28-day dot grid, JSON export/import merging, and no streaks or future planning.

## Repository Layout

```text
index.html
styles.css
app.js
manifest.webmanifest
sw.js
icons/
  icon.svg
  icon-maskable.svg
  icon-192.png
  icon-512.png
  icon-maskable-192.png
  icon-maskable-512.png
  apple-touch-icon.png
README.md
```

## Deploy to GitHub Pages

1. Create a public (or Pages-enabled) GitHub repository named **`haleakala`**.
2. Push the contents of this directory directly to the repository root on the `main` branch.
3. In your repository on GitHub, open **Settings → Pages**.
4. Under **Build and deployment**, set **Source** to **Deploy from a branch**.
5. Select branch **`main`** and folder **`/ (root)`**, then click **Save**.
6. After a minute or two, your app will be live at:

   ```text
   https://<username>.github.io/haleakala/
   ```

> **Note on `localStorage` & backups:** Browser history is stored separately per exact site URL (origin). Before renaming the `haleakala` repository, moving hosts, or switching browsers, open **History → Export JSON** to save a backup (`haleakala-history.json`). You can merge it into the new URL later with **Import JSON**.

## Install to Your Phone's Home Screen

### Android (Chrome)
1. Open `https://<username>.github.io/haleakala/` in Chrome and wait a moment for the page to finish loading (this caches it for offline use).
2. Tap the **three-dot menu** (`⋮`) in the top-right corner.
3. Choose **Add to Home screen** or **Install app**, then confirm.

### iOS (Safari)
1. Open `https://<username>.github.io/haleakala/` in Safari.
2. Tap the **Share** button (square with upward arrow).
3. Scroll down and tap **Add to Home Screen**, keep the name `Haleakalā`, and tap **Add**.

Once installed, Haleakalā launches full-screen and runs offline after the first visit.
