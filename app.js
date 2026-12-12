/* =====================================================================
   META-TRADING - all logic lives in this file; index.html is only the UI.
   1 CONFIG  2 TIME  3 DATA  4 REPLAY  5 VIEW  6 INDICATORS
   7 DRAWING TOOLS  8 NEWS  9 RENDER  10 UI
   ===================================================================== */
"use strict";
const $ = (id) => document.getElementById(id),
  p2 = (n) => String(n).padStart(2, "0");

/* ---------- 1. CONFIG: defaults. Everything you change in the UI is saved automatically in
   localStorage (key rc_prefs_v2). After editing defaults here, press "Reset saved settings". ---------- */
const CONFIG = {
  tz: "Africa/Kampala", // display timezone
  dataOffset: 0, // hours: how far the CSV clock is ahead of UTC (broker time)
  backfill: 300, // candles of history shown before the start time
  theme: "light", // 'light' | 'dark'
  grid: false, // grid lines on the chart
  up: "#089981",
  down: "#f23645",
  drawColor: "#2962ff",
  fractals: true,
  ma: [
    { on: true, type: "EMA", n: 20, color: "#e67e00" },
    { on: false, type: "SMA", n: 50, color: "#8e24aa" }
  ],
  periodHL: [
    { on: true, label: "Day", min: 1440, color: "#607d8b" },
    { on: false, label: "4H", min: 240, color: "#00897b" },
    { on: false, label: "1H", min: 60, color: "#5c6bc0" },
    { on: false, label: "30m", min: 30, color: "#d81b60" }
  ],
  // Vertical lines. tz is an IANA zone, so US spring/fall and UK clock changes are handled automatically.
  sessions: [
    { on: true, label: "London open", tz: "Europe/London", time: "08:00", color: "#f57c00" },
    { on: true, label: "NY open", tz: "America/New_York", time: "09:30", color: "#1976d2" },
    { on: false, label: "NY close", tz: "America/New_York", time: "16:00", color: "#8e24aa" },
    { on: false, label: "Kampala 9am", tz: "Africa/Kampala", time: "09:00", color: "#388e3c" }
  ],
  news: [],
  // remembered between visits
  tf: "1m",
  speed: 1,
  start: null,
  ticker: "",
  bw: 8,
  tab: "t1"
};
const TZLIST = {
  UTC: "UTC",
  Kampala: "Africa/Kampala",
  Lagos: "Africa/Lagos",
  Johannesburg: "Africa/Johannesburg",
  London: "Europe/London",
  "New York": "America/New_York",
  Chicago: "America/Chicago",
  Dubai: "Asia/Dubai",
  Mumbai: "Asia/Kolkata",
  Singapore: "Asia/Singapore",
  Tokyo: "Asia/Tokyo",
  Sydney: "Australia/Sydney"
};
const THEMES = {
  light: {
    bg: "#ffffff",
    text: "#434651",
    axis: "#d1d4dc",
    cross: "#9598a1",
    tag: "#131722",
    tagText: "#ffffff",
    grid: "#eceff3"
  },
  dark: {
    bg: "#131722",
    text: "#b2b5be",
    axis: "#2e3441",
    cross: "#787b86",
    tag: "#363a45",
    tagText: "#ffffff",
    grid: "#222733"
  }
};
const STORE = "rc_prefs_v2";
const TICKS_PER_BAR = 12; // each 1-min bar becomes 12 synthetic ticks (5s apart) -> smallest timeframe 5s
const MIN_TF = 6e4 / TICKS_PER_BAR;
const GAP_JUMP = 120000; // skip idle gaps (weekends) longer than 2 min of data time
const MAX_BARS = 200000; // safety cap on how many 1-min bars a backfill may rebuild
const ALIGN_MIN = 18e5; // timeframes >= 30 min align to the DISPLAY timezone, smaller ones to UTC (identical for 15-min-multiple zones)

let S = JSON.parse(JSON.stringify(CONFIG));
try {
  const sv = JSON.parse(localStorage.getItem(STORE) || "{}");
  for (const k in sv) if (k in CONFIG) S[k] = sv[k];
} catch (e) {}
["ma", "periodHL", "sessions", "news"].forEach((k) => {
  if (!Array.isArray(S[k])) S[k] = JSON.parse(JSON.stringify(CONFIG[k]));
});
if (!THEMES[S.theme]) S.theme = "light";
if (!(S.backfill >= 0)) S.backfill = CONFIG.backfill;
if (!(S.speed > 0)) S.speed = 1;
S.bw = Math.max(2, Math.min(40, +S.bw || 8));
try {
  new Intl.DateTimeFormat("en", { timeZone: S.tz });
} catch (e) {
  S.tz = "UTC";
}
const save = () => {
  try {
    localStorage.setItem(STORE, JSON.stringify(S));
  } catch (e) {}
};
let saveT = 0;
const saveSoon = () => {
  clearTimeout(saveT);
  saveT = setTimeout(save, 300);
};
window.addEventListener("beforeunload", save);
const T = () => THEMES[S.theme] || THEMES.light;
const applyTheme = () => {
  document.documentElement.dataset.theme = S.theme;
};
applyTheme();

/* ---------- 2. TIME: timezone helpers built on Intl (handles DST) ---------- */
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
  DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const fmts = {},
  pc = new Map(),
  offC = {};
function parts(ts, tz) {
  // {year,month,day,hour,minute,second} of ts in tz
  ts = Math.floor(ts / 1000) * 1000;
  const k = tz + "|" + ts;
  let o = pc.get(k);
  if (o) return o;
  if (pc.size > 5e4) pc.clear();
  const f =
    fmts[tz] ||
    (fmts[tz] = new Intl.DateTimeFormat("en-GB", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit"
    }));
  o = {};
  f.formatToParts(ts).forEach((x) => (o[x.type] = +x.value));
  pc.set(k, o);
  return o;
}
const tzOffset = (ts, tz) => {
  const o = parts(ts, tz);
  return Date.UTC(o.year, o.month - 1, o.day, o.hour, o.minute, o.second) - Math.floor(ts / 1000) * 1000;
};
function zonedToEpoch(s, tz) {
  // "2024-03-12T09:30" typed in tz -> epoch ms
  const m = s.match(/\d+/g).map(Number),
    g0 = Date.UTC(m[0], m[1] - 1, m[2], m[3] || 0, m[4] || 0, m[5] || 0);
  return g0 - tzOffset(g0 - tzOffset(g0, tz), tz);
}
const offAt = (t, tz = S.tz) => {
  const m = offC[tz] || (offC[tz] = new Map()),
    k = Math.floor(t / 18e5);
  let v = m.get(k);
  if (v === undefined) {
    v = tzOffset(k * 18e5, tz);
    m.set(k, v);
  }
  return v;
};
/* Candle bucket start for time t. Timeframes of 30 min and up are aligned to the display timezone, so a 4h or 1d candle
   opens at 00:00 / 04:00 ... on YOUR clock (not UTC) and its label matches the time you set. DST-safe. */
const bucket = (t, ms) => {
  if (ms < ALIGN_MIN) return Math.floor(t / ms) * ms;
  const o = offAt(t),
    bl = Math.floor((t + o) / ms) * ms;
  return bl - offAt(bl - o);
};
const fmtFull = (t, sec) => {
  const o = parts(t, S.tz),
    d = new Date(Date.UTC(o.year, o.month - 1, o.day)).getUTCDay();
  return `${DAYS[d]} ${o.day} ${MONTHS[o.month - 1]} ${o.year} ${p2(o.hour)}:${p2(o.minute)}${sec || tfMs < 6e4 ? ":" + p2(o.second) : ""}`;
};
const fmtInput = (t) => {
  const o = parts(t, S.tz);
  return `${o.year}-${p2(o.month)}-${p2(o.day)}T${p2(o.hour)}:${p2(o.minute)}:${p2(o.second)}`;
};
const fmtP = (p) => p.toFixed(p < 10 ? 5 : p < 1000 ? 3 : 2);
const OFF = () => S.dataOffset * 36e5; // data clock -> UTC; applied when data is READ, so changing it needs no reload
const rawEpoch = (d, tm) => {
  tm = tm.padStart(6, "0");
  return Date.UTC(
    +d.slice(0, 4),
    +d.slice(4, 6) - 1,
    +d.slice(6, 8),
    +tm.slice(0, 2),
    +tm.slice(2, 4),
    +tm.slice(4, 6)
  );
};
const lb = (a, f) => {
  let lo = 0,
    hi = a.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    f(a[m]) ? (hi = m) : (lo = m + 1);
  }
  return lo;
}; // first index where f is true
function parseTF(s) {
  // "10s" "1m" "4h" "1d" (no unit = minutes) -> ms, or null if invalid
  const m = /^(\d+(?:\.\d+)?)\s*([smhd]?)$/i.exec(String(s).trim());
  if (!m) return null;
  const v = +m[1] * { s: 1e3, m: 6e4, h: 36e5, d: 864e5 }[(m[2] || "m").toLowerCase()];
  return v > 0 ? Math.max(MIN_TF, Math.round(v)) : null;
}
const tfLabel = (ms) =>
  ms % 864e5 === 0
    ? ms / 864e5 + "d"
    : ms % 36e5 === 0
      ? ms / 36e5 + "h"
      : ms % 6e4 === 0
        ? ms / 6e4 + "m"
        : ms / 1e3 + "s";
const tzOk = (s) => {
  try {
    new Intl.DateTimeFormat("en", { timeZone: s });
    return true;
  } catch (e) {
    return false;
  }
};
let loadMsg = "",
  msgT = 0;
const note = (m, ms = 4000) => {
  loadMsg = m;
  clearTimeout(msgT);
  msgT = setTimeout(() => (loadMsg = ""), ms);
};

/* ---------- 3. DATA: CSV -> bars, bars -> synthetic ticks ---------- */
const DB = {}; // ticker -> column store {n, t: Uint32Array (RAW epoch seconds, offset NOT applied), o,h,l,c: Float32Array}
const dayCache = new Map(); // "YYYYMMDD" -> raw epoch seconds of that day
const newStore = (cap) => ({
  n: 0,
  t: new Uint32Array(cap),
  o: new Float32Array(cap),
  h: new Float32Array(cap),
  l: new Float32Array(cap),
  c: new Float32Array(cap)
});
function grow(s) {
  const m = newStore(s.t.length * 2);
  for (const k of "tohlc") m[k].set(s[k]);
  m.n = s.n;
  return m;
}
function trim(s) {
  if (s.t.length === s.n) return s;
  const m = newStore(s.n);
  for (const k of "tohlc") m[k].set(s[k].subarray(0, s.n));
  m.n = s.n;
  return m;
}
function sortStore(s) {
  // only used if a file is not already in time order
  const idx = new Uint32Array(s.n).map((_, i) => i).sort((x, y) => s.t[x] - s.t[y]),
    m = newStore(s.n);
  idx.forEach((k, i) => {
    for (const f of "tohlc") m[f][i] = s[f][k];
  });
  m.n = s.n;
  return m;
}
function mergeStores(a, b) {
  // linear merge of two time-sorted stores; same timestamp -> newer file (b) wins
  const m = newStore(a.n + b.n);
  let i = 0,
    j = 0;
  while (i < a.n || j < b.n) {
    let src, k;
    if (j >= b.n || (i < a.n && a.t[i] < b.t[j])) {
      src = a;
      k = i++;
    } else {
      src = b;
      k = j++;
      if (i < a.n && a.t[i] === b.t[k]) i++;
    }
    for (const f of "tohlc") m[f][m.n] = src[f][k];
    m.n++;
  }
  return trim(m);
}
async function loadFile(file) {
  // STREAMS the file in chunks, so 500 MB+ files load without hitting browser string/memory limits
  const rd = file.stream().getReader(),
    dec = new TextDecoder(),
    add = {},
    unsorted = {};
  let rest = "",
    done = 0,
    rows = 0,
    lastYield = performance.now();
  const feed = (line) => {
    const f = line.split(",");
    if (f.length < 7 || f[1].length !== 8) return; // skips header / junk
    let day = dayCache.get(f[1]);
    if (day === undefined) {
      if (!/^\d{8}$/.test(f[1])) return;
      day = rawEpoch(f[1], "0") / 1000;
      dayCache.set(f[1], day);
    }
    const o = +f[3],
      h = +f[4],
      l = +f[5],
      c = +f[6];
    if (o !== o || h !== h || l !== l || c !== c) return; // skip rows with bad numbers
    const tm = f[2].padStart(6, "0"),
      t = day + tm.slice(0, 2) * 3600 + tm.slice(2, 4) * 60 + +tm.slice(4, 6),
      tk = f[0].trim();
    let s = add[tk] || (add[tk] = newStore(1 << 20));
    if (s.n === s.t.length) s = add[tk] = grow(s);
    if (s.n && t < s.t[s.n - 1]) unsorted[tk] = 1;
    const i = s.n++;
    s.t[i] = t;
    s.o[i] = o;
    s.h[i] = h;
    s.l[i] = l;
    s.c[i] = c;
    rows++;
  };
  try {
    for (;;) {
      const { value, done: end } = await rd.read();
      if (end) break;
      done += value.length;
      rest += dec.decode(value, { stream: true });
      const lines = rest.split("\n");
      rest = lines.pop();
      for (const l of lines) feed(l);
      if (performance.now() - lastYield > 60) {
        loadMsg = `Loading ${file.name} ${Math.round((done / file.size) * 100)}%`;
        await new Promise((r) => setTimeout(r));
        lastYield = performance.now();
      }
    }
    if (rest) feed(rest);
    loadMsg = "Merging...";
    await new Promise((r) => setTimeout(r));
    for (const k in add) {
      let s = trim(add[k]);
      if (unsorted[k]) s = sortStore(s);
      DB[k] = DB[k] ? mergeStores(DB[k], s) : s;
    }
    refreshTickers();
    note(`Loaded ${rows.toLocaleString()} rows`, 5000);
  } catch (e) {
    loadMsg = "";
    alert("Could not load " + file.name + ": " + e.message);
  }
}
const firstT = (k) => DB[k].t[0] * 1000 - OFF(),
  lastT = (k) => DB[k].t[DB[k].n - 1] * 1000 - OFF();
function setStartInput() {
  // keep the remembered start time if it lies inside the data, else use the first bar
  const k = $("ticker").value;
  if (!k || !DB[k]) {
    $("start").value = "";
    return;
  }
  const f = firstT(k),
    l = lastT(k);
  $("start").value = fmtInput(S.start != null && S.start >= f && S.start <= l ? S.start : f);
}
function refreshTickers() {
  const sel = $("ticker"),
    cur = sel.value || S.ticker;
  sel.innerHTML = Object.keys(DB)
    .map((k) => `<option>${k}</option>`)
    .join("");
  sel.value = cur in DB ? cur : sel.options[0] ? sel.options[0].value : "";
  S.ticker = sel.value;
  save();
  setStartInput();
  loadDrawings();
}
const barAt = (s, i) => ({ t: s.t[i] * 1000 - OFF(), o: s.o[i], h: s.h[i], l: s.l[i], c: s.c[i] });
function lbStore(s, ms) {
  const raw = (ms + OFF()) / 1000;
  let lo = 0,
    hi = s.n;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    s.t[m] > raw ? (hi = m) : (lo = m + 1);
  }
  return lo;
} // first bar with time > ms
function* barTicks(b) {
  // O -> first extreme -> second extreme -> C, so H and L are always hit
  const N = TICKS_PER_BAR,
    st = 6e4 / N,
    up = b.c >= b.o,
    P = [
      [0, b.o],
      [(N / 3) | 0, up ? b.l : b.h],
      [((N * 2) / 3) | 0, up ? b.h : b.l],
      [N - 1, b.c]
    ];
  for (let i = 0, s = 0; i < N; i++) {
    while (s < 2 && i > P[s + 1][0]) s++;
    const [a, pa] = P[s],
      [e, pe] = P[s + 1];
    yield { t: b.t + i * st, p: pa + ((pe - pa) * (i - a)) / (e - a || 1) };
  }
}

/* ---------- 4. REPLAY: aggregate ticks into candles of any timeframe ---------- */
let tfMs = parseTF(S.tf) || 6e4,
  candles = [];
const R = { bars: null, i: 0, q: [], qi: 0, clock: 0, playing: false, last: 0 };
function pushTick(t, p) {
  const k = bucket(t, tfMs),
    c = candles[candles.length - 1];
  if (c && c.t === k) {
    c.h = Math.max(c.h, p);
    c.l = Math.min(c.l, p);
    c.c = p;
  } else candles.push({ t: k, o: p, h: p, l: p, c: p });
}
function nextTick() {
  if (R.qi >= R.q.length) {
    if (!R.bars || R.i >= R.bars.n) return null;
    R.q = [...barTicks(barAt(R.bars, R.i++))];
    R.qi = 0;
  }
  return R.q[R.qi];
}
function step(dt) {
  // advance the replay clock; dt in real ms, S.speed multiplies it
  R.clock += dt * S.speed;
  let k;
  while ((k = nextTick())) {
    if (k.t - R.clock > GAP_JUMP) R.clock = k.t;
    if (k.t > R.clock) break;
    pushTick(k.t, k.p);
    R.qi++;
  }
  if (!k) R.playing = false;
}
function startAt(ep) {
  // rebuild chart: backfill history before ep, then replay from ep
  const bars = DB[$("ticker").value];
  if (!bars) return false;
  tfMs = parseTF($("tf").value) || tfMs;
  R.bars = bars;
  candles = [];
  lastRv = -1;
  const j = lbStore(bars, ep - 6e4),
    off = OFF(),
    need = Math.max(0, S.backfill | 0),
    per = tfMs < 6e4 ? Math.ceil(6e4 / tfMs) : 0;
  let a = j,
    cnt = 0,
    prev = NaN; // walk back until exactly `backfill` candles are covered (gaps/weekends don't eat into it)
  while (a > 0 && j - a < MAX_BARS) {
    const b = a - 1;
    let add = 0;
    if (per) add = per;
    else {
      const k = bucket(bars.t[b] * 1000 - off, tfMs);
      if (k !== prev) {
        add = 1;
        prev = k;
      }
    }
    if (cnt + add > need) break;
    cnt += add;
    a = b;
  }
  for (let i = a; i < j; i++) for (const k of barTicks(barAt(bars, i))) pushTick(k.t, k.p);
  R.i = j;
  R.q = [];
  R.qi = 0;
  R.clock = ep;
  V.off = 0;
  V.lastN = 0;
  step(0);
  return true;
}

/* ---------- 5. VIEW: pan / zoom state ---------- */
const V = { bw: S.bw, off: 0, lastN: 0, mx: -1, my: -1, drag: null, mv: null, shift: false, hi: 1, lo: 0 };
const PAD = 6,
  AX = 64,
  AY = 22; // right padding (bars), axis sizes (px)
let X = (i) => 0,
  Y = (p) => 0,
  W = 0,
  H = 0,
  PW = 0,
  PH = 0,
  tip = null;
const idxAt = (x) => candles.length - 1 + PAD - V.off - (PW - x) / V.bw;
const priceAt = (y) => V.hi - (y / PH) * (V.hi - V.lo);
function tToIdx(t) {
  const n = candles.length,
    i = lb(candles, (c) => c.t > t) - 1;
  return i < 0
    ? (t - candles[0].t) / tfMs
    : i === n - 1
      ? i + (t - candles[i].t) / tfMs
      : i + Math.min(1, (t - candles[i].t) / tfMs);
}
function idxToT(x) {
  const n = candles.length,
    i = Math.floor(x);
  return i < 0
    ? candles[0].t + x * tfMs
    : i >= n - 1
      ? candles[n - 1].t + (x - n + 1) * tfMs
      : candles[i].t + (x - i) * tfMs;
}
const ct = (i) => (i < candles.length ? candles[i].t : candles[candles.length - 1].t + (i - candles.length + 1) * tfMs); // time of candle i (also for future slots)

/* ---------- 6. INDICATORS: plugins. To add one, push {name, draw(A)} (A.a..A.b = visible candle range) ---------- */
const g = $("c").getContext("2d");
const mark = (x, y, col, up) => {
  g.fillStyle = col;
  g.beginPath();
  g.moveTo(x, y + (up ? -4 : 4));
  g.lineTo(x - 4, y + (up ? 4 : -4));
  g.lineTo(x + 4, y + (up ? 4 : -4));
  g.fill();
};
const Indicators = [
  {
    name: "Moving averages",
    draw(A) {
      S.ma.forEach((m) => {
        if (!m.on) return;
        const ema = String(m.type).toUpperCase() === "EMA";
        g.strokeStyle = m.color;
        g.lineWidth = 1.5;
        g.beginPath();
        let e = null,
          go = false;
        const k = 2 / (m.n + 1),
          from = Math.max(0, A.a - (ema ? 5 * m.n : 0));
        for (let i = from; i <= A.b; i++) {
          const c = candles[i].c;
          let v = null;
          if (ema) {
            e = e === null ? c : c * k + e * (1 - k);
            v = i >= m.n - 1 ? e : null;
          } else if (i >= m.n - 1) {
            v = 0;
            for (let j = i - m.n + 1; j <= i; j++) v += candles[j].c;
            v /= m.n;
          }
          if (v !== null && i >= A.a) {
            go ? g.lineTo(X(i), Y(v)) : g.moveTo(X(i), Y(v));
            go = true;
          }
        }
        g.stroke();
        g.lineWidth = 1;
      });
    }
  },
  {
    name: "Fractals (5-bar, confirmed only)",
    draw(A) {
      if (!S.fractals) return;
      for (let i = Math.max(2, A.a); i <= Math.min(A.b, candles.length - 3); i++) {
        const c = candles[i];
        if ([-2, -1, 1, 2].every((d) => candles[i + d].h < c.h)) mark(X(i), Y(c.h) - 9, S.down, true);
        if ([-2, -1, 1, 2].every((d) => candles[i + d].l > c.l)) mark(X(i), Y(c.l) + 9, S.up, false);
      }
    }
  },
  {
    name: "High/low of period",
    draw() {
      // current + previous period high/low; periods follow the DISPLAY timezone
      const L = candles.length - 1;
      if (L < 0) return;
      S.periodHL.forEach((m) => {
        if (!m.on) return;
        const P = m.min * 6e4,
          bk = (t) => bucket(t, P),
          cur = bk(candles[L].t);
        let h = -1e18,
          l = 1e18,
          ph = -1e18,
          pl = 1e18,
          pb = null;
        for (let i = L; i >= 0; i--) {
          const b = bk(candles[i].t),
            c = candles[i];
          if (b === cur) {
            h = Math.max(h, c.h);
            l = Math.min(l, c.l);
          } else {
            if (pb === null) pb = b;
            if (b !== pb) break;
            ph = Math.max(ph, c.h);
            pl = Math.min(pl, c.l);
          }
        }
        g.strokeStyle = g.fillStyle = m.color;
        [
          [h, "H", []],
          [l, "L", []],
          [ph, "pH", [4, 4]],
          [pl, "pL", [4, 4]]
        ].forEach(([v, n, d]) => {
          if (Math.abs(v) > 1e17) return;
          g.setLineDash(d);
          g.beginPath();
          g.moveTo(0, Y(v));
          g.lineTo(PW, Y(v));
          g.stroke();
          g.setLineDash([]);
          g.textAlign = "right";
          g.fillText(m.label + " " + n, PW - 4, Y(v) - 6);
          g.textAlign = "left";
        });
      });
    }
  },
  {
    name: "Session / custom vertical lines",
    draw(A) {
      S.sessions.forEach((s) => {
        if (!s.on) return;
        try {
          const [hh, mm] = s.time.split(":").map(Number),
            Tm = hh * 60 + mm,
            w = Math.max(tfMs / 6e4, 1 / 60);
          g.strokeStyle = g.fillStyle = s.color;
          g.setLineDash([5, 4]);
          for (let i = A.a; i <= A.b; i++) {
            const o = parts(candles[i].t, s.tz),
              m = o.hour * 60 + o.minute + o.second / 60;
            if (m <= Tm && Tm < m + w) {
              g.beginPath();
              g.moveTo(X(i), 0);
              g.lineTo(X(i), PH);
              g.stroke();
              g.fillText(s.label, X(i) + 3, 24);
            }
          }
        } catch (e) {
          console.error("session line", s.label, e);
        }
        g.setLineDash([]);
      });
    }
  }
];

/* ---------- 7. DRAWING TOOLS: stored as {t, p} (time + price) so they survive timeframe changes.
   To add a tool: add an entry {n: clicks needed, label, draw(P), hit(P,x,y), shiftH?}; P = [{x,y,p}].
   shiftH:true = holding Shift while placing the next point keeps it level with the previous one (like TradingView). ---------- */
let HIT = 6; // enlarged for touch in pointerdown
const seg = (a, b, x, y) => {
  const dx = b.x - a.x,
    dy = b.y - a.y,
    L = dx * dx + dy * dy,
    t = L ? Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / L)) : 0;
  return Math.hypot(x - a.x - t * dx, y - a.y - t * dy);
};
const inPoly = (P, x, y) => {
  let c = false;
  for (let i = 0, j = P.length - 1; i < P.length; j = i++)
    if (P[i].y > y !== P[j].y > y && x < ((P[j].x - P[i].x) * (y - P[i].y)) / (P[j].y - P[i].y) + P[i].x) c = !c;
  return c;
};
const line2 = (P) => {
  g.beginPath();
  g.moveTo(P[0].x, P[0].y);
  g.lineTo(P[1].x, P[1].y);
  g.stroke();
};
const FIB = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
const fibBox = (P) => {
  const xl = Math.min(P[0].x, P[1].x);
  return { xl, xr: Math.max(Math.max(P[0].x, P[1].x), xl + 40) };
}; // fib spans only between its two points
const TOOLS = {
  trend: {
    n: 2,
    label: "Line",
    shiftH: true,
    draw(P) {
      if (P.length > 1) line2(P);
    },
    hit: (P, x, y) => P.length > 1 && seg(P[0], P[1], x, y) < HIT
  },
  arrow: {
    n: 2,
    label: "Arrow",
    shiftH: true,
    draw(P) {
      if (P.length < 2) return;
      line2(P);
      const a = Math.atan2(P[1].y - P[0].y, P[1].x - P[0].x);
      g.beginPath();
      g.moveTo(P[1].x, P[1].y);
      g.lineTo(P[1].x - 11 * Math.cos(a - 0.4), P[1].y - 11 * Math.sin(a - 0.4));
      g.lineTo(P[1].x - 11 * Math.cos(a + 0.4), P[1].y - 11 * Math.sin(a + 0.4));
      g.closePath();
      g.fill();
    },
    hit: (P, x, y) => P.length > 1 && seg(P[0], P[1], x, y) < HIT
  },
  hline: {
    n: 1,
    label: "H-Line",
    draw(P) {
      g.beginPath();
      g.moveTo(0, P[0].y);
      g.lineTo(PW, P[0].y);
      g.stroke();
      g.fillText(fmtP(P[0].p), 4, P[0].y - 6);
    },
    hit: (P, x, y) => Math.abs(y - P[0].y) < HIT
  },
  hray: {
    n: 1,
    label: "H-Ray",
    draw(P) {
      g.beginPath();
      g.moveTo(P[0].x, P[0].y);
      g.lineTo(PW, P[0].y);
      g.stroke();
      g.fillText(fmtP(P[0].p), P[0].x + 4, P[0].y - 6);
    },
    hit: (P, x, y) => Math.abs(y - P[0].y) < HIT && x >= P[0].x - HIT
  },
  rect: {
    n: 2,
    label: "Rectangle",
    draw(P) {
      if (P.length < 2) return;
      const x = Math.min(P[0].x, P[1].x),
        y = Math.min(P[0].y, P[1].y),
        w = Math.abs(P[1].x - P[0].x),
        h = Math.abs(P[1].y - P[0].y);
      g.globalAlpha = 0.12;
      g.fillRect(x, y, w, h);
      g.globalAlpha = 1;
      g.strokeRect(x, y, w, h);
    },
    hit: (P, x, y) =>
      P.length > 1 &&
      x >= Math.min(P[0].x, P[1].x) - HIT &&
      x <= Math.max(P[0].x, P[1].x) + HIT &&
      y >= Math.min(P[0].y, P[1].y) - HIT &&
      y <= Math.max(P[0].y, P[1].y) + HIT
  },
  fib: {
    n: 2,
    label: "Fib",
    draw(P) {
      if (P.length < 2) return;
      const { xl, xr } = fibBox(P);
      FIB.forEach((l) => {
        const p = P[1].p - (P[1].p - P[0].p) * l,
          y = Y(p);
        g.beginPath();
        g.moveTo(xl, y);
        g.lineTo(xr, y);
        g.stroke();
        g.fillText(l + "  " + fmtP(p), xl + 3, y - 6);
      });
      g.setLineDash([3, 3]);
      line2(P);
      g.setLineDash([]);
    },
    hit(P, x, y) {
      if (P.length < 2) return false;
      const { xl, xr } = fibBox(P),
        ys = [Y(P[0].p), Y(P[1].p)];
      return x >= xl - HIT && x <= xr + HIT && y >= Math.min(...ys) - HIT && y <= Math.max(...ys) + HIT;
    }
  },
  tri: {
    n: 3,
    label: "Triangle",
    shiftH: true,
    draw(P) {
      g.beginPath();
      P.forEach((q, i) => (i ? g.lineTo(q.x, q.y) : g.moveTo(q.x, q.y)));
      if (P.length > 2) g.closePath();
      g.stroke();
      if (P.length > 2) {
        g.globalAlpha = 0.12;
        g.fill();
        g.globalAlpha = 1;
      }
    },
    hit(P, x, y) {
      if (P.length < 3) return false;
      return inPoly(P, x, y) || P.some((q, i) => seg(q, P[(i + 1) % P.length], x, y) < HIT);
    }
  }
};
const D = { tool: null, pts: [], list: [], sel: null },
  PX = new WeakMap(); // PX: last on-screen pixel points of each drawing (for clicking on it)
const dKey = () => "rc_d_" + $("ticker").value;
const saveDrawings = () => {
  try {
    localStorage.setItem(dKey(), JSON.stringify(D.list));
  } catch (e) {}
};
function loadDrawings() {
  try {
    D.list = JSON.parse(localStorage.getItem(dKey()) || "[]").filter((d) => TOOLS[d.tool]);
  } catch (e) {
    D.list = [];
  }
  D.pts = [];
  D.sel = null;
}
function curPt(x, y, shift) {
  // chart position -> {t,p}; Shift keeps the point level with the previous one
  const q = { t: idxToT(idxAt(x)), p: priceAt(y) },
    last = D.pts[D.pts.length - 1];
  if (shift && last && TOOLS[D.tool].shiftH) q.p = last.p;
  return q;
}
function addPoint(x, y, shift) {
  if (!candles.length || x > PW || y > PH) return;
  D.pts.push(curPt(x, y, shift));
  if (D.pts.length === TOOLS[D.tool].n) {
    D.list.push({ tool: D.tool, pts: D.pts, color: S.drawColor });
    D.pts = [];
    saveDrawings();
  }
}
function paint(d, pts, sel) {
  const P = pts.map((q) => ({ x: X(tToIdx(q.t)), y: Y(q.p), p: q.p }));
  PX.set(d, P);
  g.strokeStyle = g.fillStyle = d.color;
  g.lineWidth = sel ? 2.5 : 1.5;
  g.setLineDash([]);
  TOOLS[d.tool].draw(P);
  g.lineWidth = 1;
  g.setLineDash([]);
  if (sel) {
    g.fillStyle = T().bg;
    g.strokeStyle = d.color;
    P.forEach((q) => {
      g.beginPath();
      g.rect(q.x - 4, q.y - 4, 8, 8);
      g.fill();
      g.stroke();
    });
  }
}
function drawDrawings() {
  D.list.forEach((d) => paint(d, d.pts, d === D.sel));
  if (D.tool && D.pts.length && V.mx >= 0 && V.mx < PW)
    paint({ tool: D.tool, color: S.drawColor }, [...D.pts, curPt(V.mx, V.my, V.shift)], false);
}
function pick(x, y) {
  for (let i = D.list.length - 1; i >= 0; i--) {
    const d = D.list[i],
      P = PX.get(d);
    if (P && TOOLS[d.tool].hit(P, x, y)) return d;
  }
  return null;
}
function delSel() {
  if (!D.sel) return;
  D.list = D.list.filter((d) => d !== D.sel);
  D.sel = null;
  saveDrawings();
}

/* ---------- 8. NEWS: events revealed only when the replay clock reaches them (no look-ahead) ---------- */
const NEWS_COL = { high: "#f23645", med: "#f57c00", low: "#9e9e9e" };
const newsT = (n) => (n.raw ? n.t - OFF() : n.t); // CSV news uses the data clock (offset applied when read), manual news is real time
const sortNews = () => S.news.sort((a, b) => newsT(a) - newsT(b));
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;");
let lastRv = -1;
function addNews(n) {
  S.news.push(n);
  sortNews();
  save();
  lastRv = -1;
}
function loadNewsCSV(text) {
  // YYYYMMDD,HHMMSS,CUR,IMPACT,TITLE
  for (const line of text.split(/\r?\n/)) {
    const f = line.trim().split(",");
    if (f.length < 5 || !/^\d{8}$/.test(f[0])) continue;
    S.news.push({
      t: rawEpoch(f[0], f[1]),
      raw: 1,
      cur: f[2],
      impact: f[3].toLowerCase(),
      title: f.slice(4).join(",")
    });
  }
  sortNews();
  save();
  lastRv = -1;
}
function renderNews() {
  const v = S.news.filter((n) => newsT(n) <= R.clock);
  if (v.length === lastRv) return;
  lastRv = v.length;
  $("nl").innerHTML = v
    .slice(-60)
    .reverse()
    .map(
      (n) =>
        `<div class="news"><span style="color:${NEWS_COL[n.impact] || "#999"}">●</span> <small>${fmtFull(newsT(n), 1)}</small> ${esc(n.cur || "")} ${esc(n.title)}</div>`
    )
    .join("");
}
function drawNews(A) {
  tip = null;
  if (!candles.length) return;
  S.news.forEach((nw) => {
    const nt = newsT(nw);
    if (nt > R.clock) return;
    const i = tToIdx(nt);
    if (i < A.a - 1 || i > A.b + 1) return;
    const x = X(i),
      c = NEWS_COL[nw.impact] || "#9e9e9e";
    g.strokeStyle = c;
    g.setLineDash([2, 4]);
    g.beginPath();
    g.moveTo(x, 12);
    g.lineTo(x, PH);
    g.stroke();
    g.setLineDash([]);
    g.fillStyle = c;
    g.beginPath();
    g.arc(x, 8, 4, 0, 7);
    g.fill();
    if (Math.abs(V.mx - x) < 6 && V.my < 20) tip = (nw.cur || "") + " " + nw.title + " (" + fmtFull(nt) + ")";
  });
}

/* ---------- 9. RENDER ---------- */
function resize() {
  const r = $("cv").getBoundingClientRect(),
    d = devicePixelRatio || 1;
  W = r.width;
  H = r.height;
  $("c").width = W * d;
  $("c").height = H * d;
  g.setTransform(d, 0, 0, d, 0, 0);
  PW = Math.max(50, W - AX);
  PH = Math.max(50, H - AY);
}
// time-axis label steps: pick the smallest step that leaves >= 90px between labels
const TSTEPS = [
  [1e3],
  [5e3],
  [15e3],
  [3e4],
  [6e4],
  [3e5],
  [9e5],
  [18e5],
  [36e5],
  [72e5],
  [144e5],
  [432e5],
  [864e5],
  [1728e5],
  [432e6],
  [864e6],
  [0, 1],
  [0, 3],
  [0, 12]
]; // [ms] or [0, months]
function render() {
  const th = T();
  g.fillStyle = th.bg;
  g.fillRect(0, 0, W, H);
  g.font = "11px system-ui, sans-serif";
  g.textBaseline = "middle";
  g.textAlign = "left";
  const n = candles.length;
  if (!n) {
    g.fillStyle = th.text;
    g.fillText("Load a CSV, choose a start time, then press Start.", 20, 30);
    return;
  }
  if (V.off > 0 && n > V.lastN) V.off += n - V.lastN;
  V.lastN = n; // keep view still when scrolled back
  const minOff = Math.min(0, 2 + PAD - PW / V.bw); // negative offset = chart shifted LEFT (empty space on the right)
  V.off = Math.max(minOff, Math.min(V.off, Math.max(0, n - 5)));
  const ia = Math.floor(n - 1 + PAD - V.off - PW / V.bw),
    ib = Math.ceil(n - 1 + PAD - V.off);
  const A = { a: Math.max(0, ia), b: Math.min(n - 1, ib) };
  if (A.a > A.b) A.a = A.b;
  X = (i) => PW - (n - 1 - i + PAD - V.off) * V.bw;
  let hi = -1e18,
    lo = 1e18;
  for (let i = A.a; i <= A.b; i++) {
    hi = Math.max(hi, candles[i].h);
    lo = Math.min(lo, candles[i].l);
  }
  const pad = (hi - lo || Math.abs(hi) * 1e-3 || 1e-3) * 0.08;
  hi += pad;
  lo -= pad;
  V.hi = hi;
  V.lo = lo;
  Y = (p) => ((hi - p) / (hi - lo)) * PH;
  // price axis (+ optional grid)
  const rough = (hi - lo) / 8,
    mag = 10 ** Math.floor(Math.log10(rough)),
    st = [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= rough) || mag;
  for (let p = Math.ceil(lo / st) * st; p < hi; p += st) {
    const y = Y(p);
    if (S.grid) {
      g.strokeStyle = th.grid;
      g.beginPath();
      g.moveTo(0, y);
      g.lineTo(PW, y);
      g.stroke();
    }
    g.fillStyle = th.text;
    g.fillText(fmtP(p), PW + 6, y);
  }
  // time axis: labels on round times in the DISPLAY timezone (dates at midnight), generated for candles and the empty future area
  const it =
    TSTEPS.find((s) =>
      s[0] ? s[0] >= tfMs && (s[0] / tfMs) * V.bw >= 90 : ((s[1] * 30.4 * 864e5) / tfMs) * V.bw >= 90
    ) || TSTEPS[TSTEPS.length - 1];
  const key = (t) =>
    it[0] ? bucket(t, it[0]) : ((o) => Math.floor((o.year * 12 + o.month - 1) / it[1]))(parts(t, S.tz));
  const i0 = Math.max(0, ia);
  let pk = i0 > 0 ? key(ct(i0 - 1)) : null;
  g.textAlign = "center";
  for (let i = i0; i <= ib; i++) {
    const t = ct(i),
      k = key(t);
    if (k === pk) continue;
    pk = k;
    const x = X(i);
    if (x < 10 || x > PW - 10) continue;
    let txt,
      bold = false;
    if (it[0]) {
      const o = parts(bucket(t, it[0]), S.tz);
      if (it[0] >= 864e5 || (!o.hour && !o.minute && !o.second)) {
        txt = o.day === 1 && it[0] >= 864e5 ? MONTHS[o.month - 1] : o.day + " " + MONTHS[o.month - 1];
        bold = true;
      } else txt = p2(o.hour) + ":" + p2(o.minute) + (it[0] < 6e4 ? ":" + p2(o.second) : "");
    } else {
      const o = parts(t, S.tz);
      txt = o.month === 1 || it[1] === 12 ? String(o.year) : MONTHS[o.month - 1];
      bold = true;
    }
    if (S.grid) {
      g.strokeStyle = th.grid;
      g.beginPath();
      g.moveTo(x, 0);
      g.lineTo(x, PH);
      g.stroke();
    }
    g.strokeStyle = th.axis;
    g.beginPath();
    g.moveTo(x, PH);
    g.lineTo(x, PH + 4);
    g.stroke();
    g.font = (bold ? "bold " : "") + "11px system-ui, sans-serif";
    g.fillStyle = th.text;
    g.fillText(txt, x, PH + 13);
  }
  g.textAlign = "left";
  g.font = "11px system-ui, sans-serif";
  g.strokeStyle = th.axis;
  g.beginPath();
  g.moveTo(PW + 0.5, 0);
  g.lineTo(PW + 0.5, PH + 0.5);
  g.lineTo(0, PH + 0.5);
  g.stroke(); // axis borders (no grid)
  // candles + overlays (clipped to the plot area)
  g.save();
  g.beginPath();
  g.rect(0, 0, PW, PH);
  g.clip();
  const bw = Math.max(1, V.bw * 0.7);
  for (let i = A.a; i <= A.b; i++) {
    const c = candles[i],
      x = X(i);
    g.strokeStyle = g.fillStyle = c.c >= c.o ? S.up : S.down;
    g.beginPath();
    g.moveTo(x, Y(c.h));
    g.lineTo(x, Y(c.l));
    g.stroke();
    g.fillRect(x - bw / 2, Math.min(Y(c.o), Y(c.c)), bw, Math.max(1, Math.abs(Y(c.o) - Y(c.c))));
  }
  Indicators.forEach((ind) => {
    try {
      ind.draw(A);
    } catch (e) {
      console.error(ind.name, e);
    }
  });
  drawDrawings();
  drawNews(A);
  g.restore();
  // last price line + tag
  const L = candles[n - 1],
    ly = Y(L.c),
    lc = L.c >= L.o ? S.up : S.down;
  g.strokeStyle = lc;
  g.globalAlpha = 0.5;
  g.setLineDash([2, 3]);
  g.beginPath();
  g.moveTo(0, ly);
  g.lineTo(PW, ly);
  g.stroke();
  g.setLineDash([]);
  g.globalAlpha = 1;
  g.fillStyle = lc;
  g.fillRect(PW, ly - 8, AX, 16);
  g.fillStyle = "#fff";
  g.fillText(fmtP(L.c), PW + 6, ly);
  // crosshair
  let hc = L;
  if (V.mx >= 0 && V.mx < PW && V.my < PH) {
    g.strokeStyle = th.cross;
    g.setLineDash([3, 3]);
    g.beginPath();
    g.moveTo(V.mx, 0);
    g.lineTo(V.mx, PH);
    g.moveTo(0, V.my);
    g.lineTo(PW, V.my);
    g.stroke();
    g.setLineDash([]);
    const ci = Math.round(idxAt(V.mx)),
      tt = fmtFull(idxToT(ci)),
      tw = g.measureText(tt).width + 12,
      tx = Math.max(0, Math.min(PW - tw, V.mx - tw / 2));
    g.fillStyle = th.tag;
    g.fillRect(PW, V.my - 8, AX, 16);
    g.fillRect(tx, PH + 2, tw, 17);
    g.fillStyle = th.tagText;
    g.fillText(fmtP(priceAt(V.my)), PW + 6, V.my);
    g.fillText(tt, tx + 6, PH + 11);
    hc = candles[Math.max(0, Math.min(n - 1, ci))];
  }
  g.fillStyle = th.text;
  g.fillText(
    `${$("ticker").value} ${tfLabel(tfMs)}  O ${fmtP(hc.o)}  H ${fmtP(hc.h)}  L ${fmtP(hc.l)}  C ${fmtP(hc.c)}`,
    8,
    10
  );
  if (tip) {
    const w = g.measureText(tip).width + 12;
    g.fillStyle = th.tag;
    g.fillRect(V.mx - w / 2, 24, w, 18);
    g.fillStyle = th.tagText;
    g.fillText(tip, V.mx - w / 2 + 6, 33);
  }
}
let lastPl = null;
function frame(now) {
  const dt = Math.min(now - R.last, 250);
  R.last = now;
  if (R.playing) step(dt);
  if (R.playing !== lastPl) {
    lastPl = R.playing;
    $("play").innerHTML = ic(R.playing ? "pause" : "play");
  }
  $("clock").textContent = loadMsg || (R.bars ? fmtFull(R.clock, 1) + "  " + S.tz : "");
  renderNews();
  render();
  requestAnimationFrame(frame);
}

/* ---------- ICONS: inline SVG (stroke = currentColor). Tool icons share the key of their TOOLS entry. ---------- */
const ICONS = {
  trend: '<path d="M4 19L20 5"/><circle cx="4" cy="19" r="1.8"/><circle cx="20" cy="5" r="1.8"/>',
  arrow: '<path d="M4 20L19 5M10 5h9v9"/>',
  hline: '<path d="M3 12h18"/>',
  hray: '<circle cx="5" cy="12" r="2"/><path d="M7 12h14"/>',
  rect: '<rect x="4" y="6" width="16" height="12" rx="1"/>',
  fib: '<path d="M4 5h16M4 10h16M4 14h16M4 19h16"/>',
  tri: '<path d="M12 4L21 19H3z"/>',
  lock: '<path d="M3 12h18M7 8l-4 4 4 4M17 8l4 4-4 4"/>',
  undo: '<path d="M9 14L4 9l5-5"/><path d="M4 9h10a6 6 0 010 12h-3"/>',
  trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
  eraser: '<path d="M8 20h12M5 15l9-9 5 5-6 6H8z"/>',
  play: '<path d="M7 4l13 8-13 8z" fill="currentColor"/>',
  pause: '<rect x="6" y="4" width="4" height="16" fill="currentColor"/><rect x="14" y="4" width="4" height="16" fill="currentColor"/>',
  latest: '<path d="M5 5l8 7-8 7M19 5v14"/>',
  speed: '<path d="M12 14l4-5"/><path d="M4 18a9 9 0 1116 0"/>',
  upload: '<path d="M12 16V4m-5 5l5-5 5 5M4 20h16"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  logo: '<path d="M8 3v18M16 3v18"/><rect x="5.5" y="8" width="5" height="7" fill="currentColor"/><rect x="13.5" y="6" width="5" height="9" fill="currentColor"/>'
};
const ic = (n) =>
  `<svg viewBox="0 0 24 24" width="${n === "logo" ? 24 : 20}" height="${n === "logo" ? 24 : 20}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONS[n] || ""}</svg>`;
document.querySelectorAll("[data-ic]").forEach((e) => (e.innerHTML = ic(e.dataset.ic)));
$("play").innerHTML = ic("play");

/* ---------- 10. UI wiring ---------- */
function listUI(box, arr, fields, mk) {
  // generic editable list (MAs, period H/L, session lines); fields = [key, type, width, validator, normaliser]
  box.innerHTML = "";
  arr.forEach((o, i) => {
    const r = document.createElement("div");
    r.className = "row";
    fields.forEach(([k, type, w, ok, norm]) => {
      const e = document.createElement("input");
      e.type = type;
      if (w) e.style.width = w;
      type === "checkbox" ? (e.checked = !!o[k]) : (e.value = o[k]);
      e[type === "color" ? "oninput" : "onchange"] = () => {
        let v = type === "checkbox" ? e.checked : type === "number" ? +e.value : e.value.trim();
        if (norm) v = norm(v);
        if (ok && !ok(v)) {
          e.value = o[k];
          e.style.outline = "2px solid #f23645";
          setTimeout(() => (e.style.outline = ""), 900);
          return;
        } // reject bad input, keep old value
        o[k] = v;
        if (type === "text" || type === "number") e.value = v;
        save();
      };
      r.append(e);
    });
    const x = document.createElement("button");
    x.textContent = "×";
    x.onclick = () => {
      arr.splice(i, 1);
      save();
      listUI(box, arr, fields, mk);
    };
    r.append(x);
    box.append(r);
  });
  if (mk) {
    const a = document.createElement("button");
    a.textContent = "+ add";
    a.onclick = () => {
      arr.push(mk());
      save();
      listUI(box, arr, fields, mk);
    };
    box.append(a);
  }
}
const posNum = (v) => isFinite(v) && v > 0;
listUI(
  $("lma"),
  S.ma,
  [
    ["on", "checkbox"],
    ["type", "text", "44px", (v) => v === "EMA" || v === "SMA", (v) => String(v).toUpperCase()],
    ["n", "number", "54px", posNum],
    ["color", "color"]
  ],
  () => ({ on: true, type: "SMA", n: 100, color: "#000000" })
);
listUI(
  $("lhl"),
  S.periodHL,
  [
    ["on", "checkbox"],
    ["label", "text", "60px"],
    ["min", "number", "64px", posNum],
    ["color", "color"]
  ],
  () => ({ on: true, label: "2H", min: 120, color: "#000000" })
);
listUI(
  $("lse"),
  S.sessions,
  [
    ["on", "checkbox"],
    ["label", "text", "80px"],
    ["tz", "text", "120px", tzOk],
    ["time", "text", "48px", (v) => /^([01]?\d|2[0-3]):[0-5]\d$/.test(v)],
    ["color", "color"]
  ],
  () => ({ on: true, label: "New line", tz: "UTC", time: "12:00", color: "#000000" })
);

// settings tab
const zones = Object.assign({}, TZLIST);
if (!Object.values(zones).includes(S.tz)) zones[S.tz] = S.tz;
$("stz").innerHTML = Object.entries(zones)
  .map(([n, z]) => `<option value="${z}">${n}</option>`)
  .join("");
$("stz").value = S.tz;
const updTz = () => {
  $("tzl").textContent = S.tz;
  $("start").title = "Start time in " + S.tz;
};
const startEpoch = () => ($("start").value ? zonedToEpoch($("start").value, S.tz) : null);
$("stz").onchange = () => {
  // changing timezone keeps the SAME instants: start / news boxes are converted, chart is rebuilt
  const st = startEpoch(),
    nt = $("nt").value ? zonedToEpoch($("nt").value, S.tz) : null;
  S.tz = $("stz").value;
  save();
  updTz();
  if (st != null) $("start").value = fmtInput(st);
  if (nt != null) $("nt").value = fmtInput(nt);
  lastRv = -1;
  if (R.bars) startAt(R.clock);
};
$("sth").value = S.theme;
$("sth").onchange = () => {
  S.theme = $("sth").value;
  save();
  applyTheme();
};
$("sdo").value = S.dataOffset;
$("sdo").onchange = () => {
  S.dataOffset = +$("sdo").value || 0;
  $("sdo").value = S.dataOffset;
  sortNews();
  save();
  lastRv = -1;
  setStartInput();
  if (R.bars) {
    const ep = startEpoch();
    if (ep != null) startAt(ep);
  }
}; // new offset -> chart restarts at the Start time
$("sbf").value = S.backfill;
$("sbf").onchange = () => {
  S.backfill = Math.max(0, Math.round(+$("sbf").value) || 0);
  $("sbf").value = S.backfill;
  save();
  if (R.bars) startAt(R.clock);
}; // rebuild history right away
$("sgr").checked = S.grid;
$("sgr").onchange = () => {
  S.grid = $("sgr").checked;
  save();
};
[
  ["sdc", "drawColor"],
  ["sup", "up"],
  ["sdn", "down"]
].forEach(([id, k]) => {
  $(id).value = S[k];
  $(id).oninput = () => {
    S[k] = $(id).value;
    saveSoon();
  };
});
$("sfr").checked = S.fractals;
$("sfr").onchange = () => {
  S.fractals = $("sfr").checked;
  save();
};
$("reset").onclick = () => {
  try {
    localStorage.removeItem(STORE);
  } catch (e) {}
  location.reload();
}; // drawings are kept
function showTab(id) {
  S.tab = id;
  document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("show", t.id === id));
  document.querySelectorAll("#tabs button").forEach((b) => b.classList.toggle("on", b.dataset.t === id));
  saveSoon();
}
document.querySelectorAll("#tabs button").forEach((b) => (b.onclick = () => showTab(b.dataset.t)));
showTab(document.getElementById(S.tab) ? S.tab : "t1");
updTz();

// top bar
const toolBtns = [];
for (const k in TOOLS) {
  const b = document.createElement("button");
  b.className = "ib";
  b.innerHTML = ic(k);
  b.setAttribute("aria-label", TOOLS[k].label);
  b.title = TOOLS[k].label + (TOOLS[k].shiftH ? " (Shift or the level-lock button keeps it horizontal)" : "");
  b.onclick = () => {
    D.tool = D.tool === k ? null : k;
    D.pts = [];
    D.sel = null;
    sync();
  };
  toolBtns.push([k, b]);
  $("tools").append(b);
}
const sync = () => toolBtns.forEach(([k, b]) => b.classList.toggle("on", D.tool === k));
let lockH = false;
$("lock").onclick = () => {
  lockH = !lockH;
  V.shift = lockH;
  $("lock").classList.toggle("on", lockH);
};
const drawer = (open) => {
  $("side").classList.toggle("open", open);
  document.body.classList.toggle("drawer", open);
};
$("menu").onclick = () => drawer(!$("side").classList.contains("open"));
$("sclose").onclick = $("scrim").onclick = () => drawer(false);
$("undo").onclick = () => {
  if (D.pts.length) D.pts.pop();
  else {
    D.sel = null;
    D.list.pop();
  }
  saveDrawings();
};
$("del").onclick = delSel;
$("clr").onclick = () => {
  D.list = [];
  D.pts = [];
  D.sel = null;
  saveDrawings();
};
$("file").onchange = async (e) => {
  for (const f of e.target.files) await loadFile(f);
  e.target.value = "";
};
$("ticker").onchange = () => {
  S.ticker = $("ticker").value;
  save();
  setStartInput();
  loadDrawings();
};
$("start").onchange = () => {
  const ep = startEpoch();
  if (ep != null) {
    S.start = ep;
    save();
  }
};
$("go").onclick = () => {
  const tk = $("ticker").value;
  if (!tk) return alert("Load a CSV file first.");
  const ep = startEpoch() ?? firstT(tk);
  S.start = ep;
  save();
  if (ep > lastT(tk)) note("Start time is after the end of the data - showing the last bars", 6000);
  else if (ep < firstT(tk)) note("Start time is before the data begins", 6000);
  startAt(ep);
  R.playing = true;
};
$("tf").value = tfLabel(tfMs);
$("tf").onchange = () => {
  const ms = parseTF($("tf").value);
  if (!ms) {
    $("tf").value = tfLabel(tfMs);
    $("tf").style.outline = "2px solid #f23645";
    setTimeout(() => ($("tf").style.outline = ""), 900);
    return;
  } // bad text -> keep old timeframe
  $("tf").value = tfLabel(ms);
  S.tf = $("tf").value;
  save();
  if (R.bars) startAt(R.clock);
  else tfMs = ms;
}; // same replay position
["5s", "15s", "1m", "5m", "15m", "1h", "4h", "1d"].forEach((v) => {
  const b = document.createElement("button");
  b.textContent = v;
  b.onclick = () => {
    $("tf").value = v;
    $("tf").onchange();
  };
  $("tfq").append(b);
});
$("play").onclick = () => (R.playing = !R.playing);
$("latest").onclick = () => (V.off = 0);
// speed: log slider, 0.1x - 1000x (1x = real time, 60x = one minute of data per second)
const spFromV = (v) => +(10 ** (v / 100 - 1)).toPrecision(2),
  spLabel = () => ($("spl").textContent = (S.speed >= 10 ? Math.round(S.speed) : +S.speed.toFixed(1)) + "x");
S.speed = Math.max(0.1, Math.min(1000, S.speed));
$("speed").value = Math.round((Math.log10(S.speed) + 1) * 100);
spLabel();
$("speed").oninput = () => {
  S.speed = Math.max(0.1, Math.min(1000, spFromV(+$("speed").value)));
  spLabel();
  saveSoon();
};
$("nadd").onclick = () => {
  if (!$("nt").value || !$("nm").value) return;
  addNews({ t: zonedToEpoch($("nt").value, S.tz), cur: "", impact: $("ni").value, title: $("nm").value });
  $("nm").value = "";
};
$("nf").onchange = async (e) => {
  for (const f of e.target.files) loadNewsCSV(await f.text());
  e.target.value = "";
};
$("nclr").onclick = () => {
  S.news = [];
  save();
  lastRv = -1;
};
document.addEventListener("click", (e) => {
  const b = e.target.closest && e.target.closest("button");
  if (b) b.blur();
}); // so Space never re-triggers the last button

// chart pointer input (mouse, touch, pen). 1 finger = pan / move drawing / place points; 2 fingers = pinch-zoom + pan; double-tap = latest
const cv = $("c"),
  ptrs = new Map();
let pinch = null,
  down = null,
  lastTap = 0;
const xy = (e) => {
  const r = cv.getBoundingClientRect();
  return [e.clientX - r.left, e.clientY - r.top];
};
cv.onpointerdown = (e) => {
  if (e.pointerType === "mouse" && e.button !== 0) return;
  try {
    cv.setPointerCapture(e.pointerId);
  } catch (_) {}
  const [x, y] = xy(e),
    touch = e.pointerType !== "mouse";
  HIT = touch ? 14 : 6;
  ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
  V.shift = e.shiftKey || lockH;
  if (ptrs.size === 2) {
    const [a, b] = [...ptrs.values()];
    pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, bw: V.bw, cx: (a.x + b.x) / 2, off: V.off };
    down = V.drag = V.mv = null;
    V.mx = -1;
    return;
  }
  if (ptrs.size > 2) return;
  if (!touch || D.tool) {
    V.mx = x;
    V.my = y;
  }
  down = { x: e.clientX, y: e.clientY, moved: false, touch };
  if (D.tool) {
    if (!touch) addPoint(x, y, V.shift); // mouse: place on press; touch: place where the finger lifts (drag to aim)
    return;
  }
  const d = pick(x, y);
  D.sel = d;
  if (d) V.mv = { d, i0: idxAt(x), p0: priceAt(y), orig: d.pts.map((q) => ({ t: q.t, p: q.p })) };
  else V.drag = { x: e.clientX, off: V.off };
};
cv.onpointermove = (e) => {
  if (ptrs.has(e.pointerId)) ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pinch && ptrs.size >= 2) {
    const [a, b] = [...ptrs.values()];
    V.bw = Math.max(2, Math.min(40, (pinch.bw * Math.hypot(a.x - b.x, a.y - b.y)) / pinch.d));
    V.off = pinch.off + ((a.x + b.x) / 2 - pinch.cx) / V.bw;
    S.bw = V.bw;
    saveSoon();
    return;
  }
  const [x, y] = xy(e);
  if (e.pointerType === "mouse" || D.tool) {
    V.mx = x;
    V.my = y;
  }
  V.shift = e.shiftKey || lockH;
  if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 8) down.moved = true;
  if (V.drag) V.off = V.drag.off + (e.clientX - V.drag.x) / V.bw; // drag left = shift the chart left (blank space on the right is allowed)
  else if (V.mv && candles.length) {
    const di = idxAt(x) - V.mv.i0,
      dp = priceAt(y) - V.mv.p0;
    V.mv.d.pts = V.mv.orig.map((q) => ({ t: idxToT(tToIdx(q.t) + di), p: q.p + dp }));
  }
  cv.style.cursor = D.tool ? "crosshair" : V.drag ? "grabbing" : V.mv || pick(x, y) ? "move" : "default";
};
const ptrUp = (e) => {
  const [x, y] = xy(e);
  ptrs.delete(e.pointerId);
  if (ptrs.size < 2) pinch = null;
  if (ptrs.size) return;
  if (down) {
    if (down.touch && D.tool && e.type === "pointerup") addPoint(x, y, V.shift);
    else if (down.touch && !D.tool && !down.moved && !V.mv) {
      const now = performance.now();
      if (now - lastTap < 300) V.off = 0; // double-tap = jump to latest
      lastTap = now;
    }
  }
  if (V.mv) saveDrawings();
  V.drag = V.mv = down = null;
  if (e.pointerType !== "mouse") V.mx = -1;
};
cv.onpointerup = cv.onpointercancel = ptrUp;
cv.onpointerleave = (e) => {
  if (e.pointerType === "mouse") V.mx = -1;
};
cv.ondblclick = () => (V.off = 0);
cv.onwheel = (e) => {
  e.preventDefault();
  V.bw = Math.max(2, Math.min(40, V.bw * (e.deltaY < 0 ? 1.1 : 0.9)));
  S.bw = V.bw;
  saveSoon();
};
window.addEventListener("keydown", (e) => {
  if (e.key === "Shift") V.shift = true;
  if (/^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) return;
  if (e.key === " ") {
    R.playing = !R.playing;
    e.preventDefault();
  } else if (e.key === "Escape") {
    D.pts = [];
    D.tool = null;
    D.sel = null;
    sync();
  } else if (e.key === "Delete" || e.key === "Backspace") delSel();
  else if (e.key === "ArrowLeft") V.off += 3;
  else if (e.key === "ArrowRight") V.off -= 3; // arrows pan the view
});
window.addEventListener("keyup", (e) => {
  if (e.key === "Shift") V.shift = lockH;
});
window.addEventListener("blur", () => (V.shift = lockH));
new ResizeObserver(resize).observe($("cv"));
resize();
requestAnimationFrame(frame);
