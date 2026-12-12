// API fuer Apple/iCloud-Kalender (veroeffentlichte .ics-Feeds), nur lesend.
// GET /api/ical            -> kommende Termine (Fenster ~60 Tage)
// GET /api/ical?date=YYYY-MM-DD -> Termine eines Tages
// Links kommen aus Umgebungsvariablen (nicht im Code):
//   ICAL_URLS = "https://...feed1 , https://...feed2"   (Komma/Leerzeichen/Zeile getrennt)
//   oder einzeln ICAL_URL_1, ICAL_URL_2, ...
// node-ical wird dynamisch geladen (robust gegen Import-/ESM-Probleme)
async function ladeIcal() {
  const mod = await import("node-ical");
  return mod.default || mod;
}

function feeds() {
  const raw = [
    process.env.ICAL_URLS,
    process.env.ICAL_URL_1, process.env.ICAL_URL_2,
    process.env.ICAL_URL_3, process.env.ICAL_URL_4,
  ].filter(Boolean).join("\n");
  return raw.split(/[\s,]+/).map(s => s.trim()).filter(Boolean)
    .map(u => u.replace(/^webcal:\/\//i, "https://"));
}

const pad = (n) => String(n).padStart(2, "0");
// Datum/Zeit in Berliner Wanduhrzeit
const dateBerlin = (d) => new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit",
}).format(d);
const timeBerlin = (d) => new Intl.DateTimeFormat("de-DE", {
  timeZone: "Europe/Berlin", hour: "2-digit", minute: "2-digit", hour12: false,
}).format(d);
// Ganztags-Werte speichert node-ical als UTC-Mitternacht -> UTC-Teile lesen
const dateUTC = (d) => d.getUTCFullYear() + "-" + pad(d.getUTCMonth() + 1) + "-" + pad(d.getUTCDate());
// Wiederkehrende Vorkommen liefert rrule als "schwebende" UTC-Zeit -> UTC-Teile = Wanduhr
const floatDate = (d) => dateUTC(d);
const floatTime = (d) => pad(d.getUTCHours()) + ":" + pad(d.getUTCMinutes());

function istGanztags(ev) {
  if (ev.datetype === "date") return true;
  // Fallback: kein Zeitanteil + Dauer in vollen Tagen
  return false;
}

async function holeText(url, ms = 9000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    const r = await fetch(url, { signal: ctrl.signal, headers: { "User-Agent": "home-dashboard" } });
    if (!r.ok) return null;
    return await r.text();
  } catch (e) {
    return null;
  } finally {
    clearTimeout(t);
  }
}

function calName(text, fallback) {
  const m = /X-WR-CALNAME:(.+)/i.exec(text || "");
  return (m ? m[1].trim().replace(/\\,/g, ",") : "") || fallback;
}

// alle Termin-Vorkommen eines Feeds im Fenster [von, bis]
function sammle(data, calLabel, von, bis, out) {
  for (const k in data) {
    const ev = data[k];
    if (!ev || ev.type !== "VEVENT") continue;
    const titel = (ev.summary || "(ohne Titel)").toString().trim();
    const ganztags = istGanztags(ev);

    if (!ev.rrule) {
      // Einzeltermin (ggf. mehrtaegig, v.a. ganztags)
      const start = ev.start instanceof Date ? ev.start : new Date(ev.start);
      let ende = ev.end instanceof Date ? ev.end : (ev.end ? new Date(ev.end) : null);
      if (ganztags) {
        // ICS-Ende ist exklusiv -> ueber alle abgedeckten Tage verteilen
        const tage = [];
        let cur = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate()));
        const last = ende ? new Date(ende.getTime() - 1) : cur;
        let guard = 0;
        while (cur <= last && guard++ < 400) {
          tage.push(new Date(cur));
          cur = new Date(cur.getTime() + 86400000);
        }
        for (const d of tage) {
          const iso = dateUTC(d);
          if (iso >= dateBerlin(von) && iso <= dateBerlin(bis))
            out.push({ date: iso, time: null, allDay: true, title: titel, cal: calLabel });
        }
      } else if (start >= von && start <= bis) {
        out.push({ date: dateBerlin(start), time: timeBerlin(start), allDay: false, title: titel, cal: calLabel });
      }
      continue;
    }

    // Wiederkehrender Termin
    const ueberschrieben = new Set();
    if (ev.recurrences) {
      for (const rk in ev.recurrences) {
        const r = ev.recurrences[rk];
        if (!r || !r.start) continue;
        ueberschrieben.add(dateUTC(r.start instanceof Date ? r.start : new Date(r.start)));
        const rs = r.start instanceof Date ? r.start : new Date(r.start);
        const rGanz = istGanztags(r);
        if (rs >= von && rs <= bis) {
          out.push(rGanz
            ? { date: dateUTC(rs), time: null, allDay: true, title: (r.summary || titel).toString().trim(), cal: calLabel }
            : { date: dateBerlin(rs), time: timeBerlin(rs), allDay: false, title: (r.summary || titel).toString().trim(), cal: calLabel });
        }
      }
    }
    const exSet = new Set();
    if (ev.exdate) for (const ek in ev.exdate) {
      const ed = ev.exdate[ek];
      if (ed) exSet.add(dateUTC(ed instanceof Date ? ed : new Date(ed)));
    }

    let vorkommen = [];
    try { vorkommen = ev.rrule.between(von, bis, true) || []; } catch (e) { vorkommen = []; }
    for (const occ of vorkommen) {
      const iso = floatDate(occ);
      if (exSet.has(iso) || ueberschrieben.has(iso)) continue;
      out.push(ganztags
        ? { date: iso, time: null, allDay: true, title: titel, cal: calLabel }
        : { date: iso, time: floatTime(occ), allDay: false, title: titel, cal: calLabel });
    }
  }
}

export default async function handler(req, res) {
  const debug = req.query && (req.query.debug === "1" || req.query.debug === "true");
  const diag = { importOk: false, urlCount: 0, feeds: [], events: 0, error: null };
  const urls = feeds();
  diag.urlCount = urls.length;

  const von = new Date(Date.now() - 36 * 3600 * 1000);      // ab gestern
  const bis = new Date(Date.now() + 60 * 24 * 3600 * 1000); // 60 Tage voraus
  const out = [];

  try {
    if (urls.length) {
      const ical = await ladeIcal();
      diag.importOk = !!(ical && ical.sync && typeof ical.sync.parseICS === "function");
      await Promise.all(urls.map(async (url) => {
        const f = { host: (() => { try { return new URL(url).host; } catch { return "?"; } })(), bytes: 0, vevents: 0, err: null };
        try {
          const text = await holeText(url);
          if (!text) { f.err = "kein Text/Abruf fehlgeschlagen"; diag.feeds.push(f); return; }
          f.bytes = text.length;
          const data = ical.sync.parseICS(text);
          f.vevents = Object.values(data).filter(v => v && v.type === "VEVENT").length;
          sammle(data, calName(text, "Apple"), von, bis, out);
        } catch (e) { f.err = String((e && e.message) || e); }
        diag.feeds.push(f);
      }));
    }
  } catch (e) {
    diag.error = String((e && e.stack) || (e && e.message) || e);
  }

  let ergebnis = out;
  const tag = req.query && req.query.date;
  if (tag) ergebnis = ergebnis.filter(e => e.date === tag);
  ergebnis.sort((a, b) =>
    a.date.localeCompare(b.date) ||
    (a.time || "").localeCompare(b.time || "") ||
    a.title.localeCompare(b.title));
  if (ergebnis.length > 300) ergebnis = ergebnis.slice(0, 300);
  diag.events = ergebnis.length;

  res.setHeader("Cache-Control", "no-store");
  if (debug) return res.status(200).json({ diag, sample: ergebnis.slice(0, 5) });
  res.setHeader("Cache-Control", "public, s-maxage=120, stale-while-revalidate=300");
  return res.status(200).json(ergebnis);
}
