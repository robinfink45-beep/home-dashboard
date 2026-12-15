// API fuer Apple/iCloud-Kalender (veroeffentlichte .ics-Feeds), nur lesend.
// Eigener .ics-Parser ohne externe Abhaengigkeit (Vercel-Build bleibt schlank).
// GET /api/ical                 -> kommende Termine (~60 Tage)
// GET /api/ical?date=YYYY-MM-DD -> Termine eines Tages
// GET /api/ical?debug=1         -> Diagnose
// Links aus Umgebungsvariablen (nicht im Code):
//   ICAL_URLS = "https://feed1 , https://feed2"   oder ICAL_URL_1, ICAL_URL_2, ...

const pad = (n) => String(n).padStart(2, "0");
const DAYMAP = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };

function feeds() {
  const raw = [
    process.env.ICAL_URLS,
    process.env.ICAL_URL_1, process.env.ICAL_URL_2,
    process.env.ICAL_URL_3, process.env.ICAL_URL_4,
  ].filter(Boolean).join("\n");
  return raw.split(/[\s,]+/).map(s => s.trim()).filter(Boolean)
    .map(u => u.replace(/^webcal:\/\//i, "https://"));
}

async function holeText(url, ms = 9000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    const r = await fetch(url, { signal: ctrl.signal, headers: { "User-Agent": "home-dashboard" } });
    if (!r.ok) return null;
    return await r.text();
  } catch (e) { return null; }
  finally { clearTimeout(t); }
}

function calName(text, fallback) {
  const m = /X-WR-CALNAME:(.+)/i.exec(text || "");
  return (m ? m[1].trim().replace(/\\,/g, ",") : "") || fallback;
}

const unesc = (s) => (s || "").replace(/\\n/gi, " ").replace(/\\,/g, ",").replace(/\\;/g, ";").replace(/\\\\/g, "\\").trim();

// --- Datum/Zeit ---
function berlinComps(dt) {
  const f = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hour12: false,
  });
  const p = {}; for (const part of f.formatToParts(dt)) p[part.type] = part.value;
  let H = p.hour === "24" ? 0 : +p.hour;
  return { y: +p.year, m: +p.month, d: +p.day, H, M: +p.minute, allDay: false };
}
// parst einen DTSTART/DTEND-Wert in Berliner Wanduhr-Teile
function parseDT(value, params) {
  value = (value || "").trim();
  const isDate = (params && params.VALUE === "DATE") || /^\d{8}$/.test(value);
  if (isDate) return { y: +value.slice(0, 4), m: +value.slice(4, 6), d: +value.slice(6, 8), allDay: true };
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z)?$/.exec(value);
  if (!m) return { y: +value.slice(0, 4), m: +value.slice(4, 6), d: +value.slice(6, 8), allDay: true };
  const [, Y, Mo, D, H, Mi, S, Z] = m;
  if (Z) return berlinComps(new Date(Date.UTC(+Y, +Mo - 1, +D, +H, +Mi, +(S || 0))));
  return { y: +Y, m: +Mo, d: +D, H: +H, M: +Mi, allDay: false }; // TZID/floating: als Berlin behandeln
}
const ci = (y, m, d) => y * 10000 + m * 100 + d;
const ymdIntFromValue = (v) => { v = (v || "").trim().slice(0, 8); return +v.slice(0, 4) * 10000 + +v.slice(4, 6) * 100 + +v.slice(6, 8); };
const dayNumOf = (c) => Math.floor(Date.UTC(Math.floor(c / 10000), Math.floor((c % 10000) / 100) - 1, c % 100) / 86400000);
const compsFromDayNum = (n) => { const d = new Date(n * 86400000); return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate() }; };
const daysInMonth = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const weekStartMon = (dayNum) => { const wd = new Date(dayNum * 86400000).getUTCDay(); return dayNum - ((wd + 6) % 7); };

function parseRRULE(s) {
  const o = {}; (s || "").split(";").forEach(kv => { const i = kv.indexOf("="); if (i > 0) o[kv.slice(0, i).toUpperCase()] = kv.slice(i + 1); });
  return o;
}

function parseICS(text) {
  const raw = (text || "").split(/\r?\n/);
  const lines = [];
  for (const l of raw) {
    if ((l.startsWith(" ") || l.startsWith("\t")) && lines.length) lines[lines.length - 1] += l.slice(1);
    else lines.push(l);
  }
  const events = []; let cur = null; let skip = 0;
  for (const line of lines) {
    if (line === "BEGIN:VEVENT") { cur = { ex: [] }; continue; }
    if (line === "END:VEVENT") { if (cur) events.push(cur); cur = null; continue; }
    if (!cur) continue;
    if (line.startsWith("BEGIN:")) { skip++; continue; }       // VALARM o.ae. ueberspringen
    if (line.startsWith("END:")) { if (skip > 0) skip--; continue; }
    if (skip > 0) continue;
    const idx = line.indexOf(":"); if (idx < 0) continue;
    const left = line.slice(0, idx), value = line.slice(idx + 1);
    const segs = left.split(";"); const name = segs[0].toUpperCase();
    const params = {}; for (let i = 1; i < segs.length; i++) { const e = segs[i].indexOf("="); if (e > 0) params[segs[i].slice(0, e).toUpperCase()] = segs[i].slice(e + 1); }
    if (name === "SUMMARY") cur.summary = unesc(value);
    else if (name === "UID") cur.uid = value.trim();
    else if (name === "DTSTART") cur.start = parseDT(value, params);
    else if (name === "DTEND") cur.end = parseDT(value, params);
    else if (name === "RRULE") cur.rrule = parseRRULE(value);
    else if (name === "RECURRENCE-ID") cur.recId = parseDT(value, params);
    else if (name === "EXDATE") value.split(",").forEach(v => cur.ex.push(ymdIntFromValue(v)));
  }
  return events;
}

// erzeugt Vorkommen-Datumswerte (nur Datum) im Fenster; Zeit kommt aus base
function expand(base, R, winStart, winEnd) {
  const freq = (R.FREQ || "").toUpperCase();
  const INT = Math.max(1, parseInt(R.INTERVAL || "1", 10) || 1);
  const count = R.COUNT ? parseInt(R.COUNT, 10) : null;
  const until = R.UNTIL ? ymdIntFromValue(R.UNTIL) : null;
  const res = [];
  const baseInt = ci(base.y, base.m, base.d);

  if (freq === "DAILY" || freq === "WEEKLY") {
    const baseDay = dayNumOf(baseInt);
    const daySet = new Set((R.BYDAY ? R.BYDAY.split(",") : []).map(x => DAYMAP[x.replace(/[^A-Za-z]/g, "").slice(-2).toUpperCase()]).filter(v => v !== undefined));
    if (freq === "WEEKLY" && !daySet.size) daySet.add(new Date(baseDay * 86400000).getUTCDay());
    const baseWeek = weekStartMon(baseDay);
    let dn = baseDay, emitted = 0, it = 0;
    while (it++ < 7000) {
      const c = compsFromDayNum(dn); const cc = ci(c.y, c.m, c.d);
      if (until && cc > until) break;
      let inc;
      if (freq === "DAILY") inc = ((dn - baseDay) % INT) === 0;
      else { const dw = (weekStartMon(dn) - baseWeek) / 7; inc = dw >= 0 && dw % INT === 0 && daySet.has(new Date(dn * 86400000).getUTCDay()); }
      if (inc) { if (count && emitted >= count) break; emitted++; if (cc >= winStart && cc <= winEnd) res.push(c); }
      if (cc > winEnd) break;
      dn++;
    }
  } else if (freq === "MONTHLY") {
    let y = base.y, mo = base.m, emitted = 0, it = 0;
    while (it++ < 1200) {
      const d = base.d;
      if (d <= daysInMonth(y, mo)) {
        const cc = ci(y, mo, d);
        if (until && cc > until) break;
        if (count && emitted >= count) break;
        emitted++;
        if (cc >= winStart && cc <= winEnd) res.push({ y, m: mo, d });
        if (cc > winEnd) break;
      }
      mo += INT; while (mo > 12) { mo -= 12; y++; }
    }
  } else if (freq === "YEARLY") {
    let y = base.y, emitted = 0, it = 0;
    while (it++ < 400) {
      const cc = ci(y, base.m, base.d);
      if (until && cc > until) break;
      if (count && emitted >= count) break;
      emitted++;
      if (cc >= winStart && cc <= winEnd) res.push({ y, m: base.m, d: base.d });
      if (cc > winEnd) break;
      y += INT;
    }
  } else {
    if (baseInt >= winStart && baseInt <= winEnd) res.push({ y: base.y, m: base.m, d: base.d });
  }
  return res;
}

function sammle(events, cal, wer, winStart, winEnd, out) {
  const overridden = new Set(); // uid|ymd -> uebersteuert
  for (const ev of events) if (ev.recId && ev.uid) overridden.add(ev.uid + "|" + ci(ev.recId.y, ev.recId.m, ev.recId.d));

  for (const ev of events) {
    if (!ev.start) continue;
    const titel = (ev.summary || "(ohne Titel)").toString().trim();
    const base = ev.start;
    const timeStr = base.allDay ? null : pad(base.H) + ":" + pad(base.M);
    const push = (y, m, d) => {
      const cc = ci(y, m, d);
      if (cc < winStart || cc > winEnd) return;
      out.push({ date: y + "-" + pad(m) + "-" + pad(d), time: base.allDay ? null : timeStr, allDay: !!base.allDay, title: titel, cal, wer, uid: ev.uid || null });
    };

    if (ev.recId) { // einzelne uebersteuerte Instanz
      push(base.y, base.m, base.d);
      continue;
    }

    if (ev.rrule) {
      const exSet = new Set(ev.ex);
      const occ = expand(base, ev.rrule, winStart, winEnd);
      for (const o of occ) {
        const cc = ci(o.y, o.m, o.d);
        if (exSet.has(cc)) continue;
        if (ev.uid && overridden.has(ev.uid + "|" + cc)) continue;
        push(o.y, o.m, o.d);
      }
      continue;
    }

    // Einzeltermin (ggf. mehrtaegig, v.a. ganztags)
    if (base.allDay && ev.end) {
      let dn = dayNumOf(ci(base.y, base.m, base.d));
      const endDn = dayNumOf(ci(ev.end.y, ev.end.m, ev.end.d)) - 1; // Ende exklusiv
      let g = 0;
      while (dn <= endDn && g++ < 400) { const c = compsFromDayNum(dn); push(c.y, c.m, c.d); dn++; }
    } else {
      push(base.y, base.m, base.d);
    }
  }
}

export default async function handler(req, res) {
  const debug = req.query && (req.query.debug === "1" || req.query.debug === "true");
  const diag = { urlCount: 0, feeds: [], events: 0, error: null };
  const urls = feeds();
  diag.urlCount = urls.length;

  const nowB = berlinComps(new Date());
  const nowDay = dayNumOf(ci(nowB.y, nowB.m, nowB.d));
  const winStart = (() => { const c = compsFromDayNum(nowDay - 45); return ci(c.y, c.m, c.d); })();
  const winEnd = (() => { const c = compsFromDayNum(nowDay + 220); return ci(c.y, c.m, c.d); })();

  const out = [];
  try {
    await Promise.all(urls.map(async (url) => {
      const f = { host: (() => { try { return new URL(url).host; } catch { return "?"; } })(), bytes: 0, vevents: 0, err: null };
      try {
        const text = await holeText(url);
        if (!text) { f.err = "Abruf fehlgeschlagen"; diag.feeds.push(f); return; }
        f.bytes = text.length;
        const events = parseICS(text);
        f.vevents = events.length;
        const name = calName(text, "Apple");
        const wer = /zuhause/i.test(name) ? "Zusammen" : (f.host.indexOf("p65") === 0 ? "Merle" : "Robin");
        sammle(events, name, wer, winStart, winEnd, out);
      } catch (e) { f.err = String((e && e.message) || e); }
      diag.feeds.push(f);
    }));
  } catch (e) { diag.error = String((e && e.stack) || e); }

  let ergebnis = out;
  const tag = req.query && req.query.date;
  if (tag) ergebnis = ergebnis.filter(e => e.date === tag);
  ergebnis.sort((a, b) =>
    a.date.localeCompare(b.date) ||
    (a.time || "").localeCompare(b.time || "") ||
    a.title.localeCompare(b.title));
  if (ergebnis.length > 300) ergebnis = ergebnis.slice(0, 300);
  diag.events = ergebnis.length;

  if (debug) { res.setHeader("Cache-Control", "no-store"); return res.status(200).json({ diag, sample: ergebnis.slice(0, 8) }); }
  res.setHeader("Cache-Control", "public, s-maxage=120, stale-while-revalidate=300");
  return res.status(200).json(ergebnis);
}
