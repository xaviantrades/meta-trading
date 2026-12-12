# Meta-Trading

Replays historical data like a live feed. Previous history stays on the chart (backfill), then new candles form tick by tick.

**Files:** `index.html` (UI only) · `app.js` (all logic, commented in 10 sections) · `README.md`

## Run
Open `index.html` in a browser (no server needed). To host it, upload the files to your site.

## Use
1. **Load CSV** (top-left). Format: `TICKER,YYYYMMDD,HHMMSS,OPEN,HIGH,LOW,CLOSE,VOL`. Header line is ignored.
2. Pick **start time** (in the display timezone, shown next to the box), choose a **timeframe** (type `10s`, `20s`, `1m`, `15m`, `4h`, `1d` or use the quick buttons) and press **Start**.
3. Change the timeframe any time: the chart rebuilds at the same replay position.
4. **Speed**: drag the slider (0.1x to 1000x, log scale; 1x = real time, 60x = one minute of data per second). Space = pause/play. The skip icon = jump to latest.
5. **Touch**: one finger drags to pan (or moves a selected drawing), two fingers pinch-zoom, double-tap = latest. With a drawing tool on, drag to aim and lift to place each point. The level-lock icon replaces Shift. The menu icon opens the settings drawer.
   Mouse: drag = pan (you can drag **left** to leave empty space on the right), wheel = zoom, double-click = jump to latest. Arrow keys also pan.
6. **Tools** (icons; hover for names): Line, Arrow, H-Line, H-Ray (horizontal ray, extends right from the click), Rectangle, Fib, Triangle. Click the points; Esc cancels.
   Hold **Shift** (or switch on the level-lock icon) while placing the next point of a Line / Arrow / Triangle to keep it perfectly horizontal.
   With no tool active, click a drawing to select it, drag to move it, press Delete to remove it. Undo / Clear. Drawings are saved per ticker.
7. **Settings tab**: theme (light/dark), display timezone, data offset, backfill, grid lines, colours.
8. **Indicators tab**: fractals, EMA/SMA, high/low of Day/4H/1H/30m or any minutes (solid = current period, dashed = previous).
9. **Lines tab**: vertical lines at session times. Each has its own IANA timezone, so DST changes happen automatically.
10. **News tab**: add manually or load a CSV (`YYYYMMDD,HHMMSS,CUR,IMPACT,TITLE`). News only appears once the replay clock passes it.

## Saved automatically (localStorage)
Theme, timezone, data offset, backfill, grid, colours, timeframe, speed, ticker, start time, zoom, indicators, session lines, news, open tab, and drawings. "Reset saved settings" clears the settings (not drawings). CSV data itself is not stored; reload your file after a refresh.

## Time handling
- Everything on the chart (axis, crosshair, clock, start box) uses the **display timezone**.
- Candles of 30 min and above are aligned to the display timezone: in Kampala a 4h candle opens at 00:00, 04:00, 08:00... and a 1d candle at 00:00. Same for the Day/4H/1H high-low lines.
- Changing the timezone keeps the same moment: the start box is converted and the chart is rebuilt.
- **Data time offset** (broker clock vs UTC) now applies instantly (the chart restarts at the Start time); no reload needed.
- Changing **Backfill** or the timeframe rebuilds the history immediately. Backfill counts real candles, so weekends/gaps don't reduce it.

## Big files
Files are streamed in chunks and stored in compact typed arrays (about 20 bytes per row, so a 544 MB CSV needs roughly 200 MB of RAM). Use desktop Chrome/Edge/Firefox. Prices are 32-bit floats (about 7 significant digits).

## Important notes
- Your file has 1-minute bars, so ticks are **synthetic**: each bar becomes 12 ticks (O → low/high → high/low → C). Smallest timeframe is 5s. Raise `TICKS_PER_BAR` for finer detail.
- Next step for very large files: keep them in IndexedDB so you don't re-load after refresh. Only `loadFile()`/`addData` in section 3 need to change.

## Customising (where to edit in app.js)
- New indicator: push `{name, draw(A)}` into `Indicators` (section 6).
- New drawing tool: add an entry to `TOOLS` (section 7; give it `draw`, `hit`, and `shiftH:true` if Shift should keep it level).
- Defaults, timezones, colours, themes: `CONFIG` / `THEMES` (section 1). Press "Reset saved settings" afterwards.

## Mobile
The layout is responsive: top rows scroll sideways, the side panel becomes a slide-in drawer under 900px, controls are 44px touch targets, and safe-area insets are respected. For very large CSV files use a desktop browser.
