// API fuer die Termine. Laeuft als Vercel-Serverless-Funktion.
// GET  /api/events?date=YYYY-MM-DD  -> Termine eines Tages (ohne date: alle ab heute)
// POST /api/events  { date, time, title, who }  -> neuen Termin anlegen
// DELETE /api/events?id=123  -> Termin loeschen
import { neon } from "@neondatabase/serverless";

// Verbindungszeichenfolge aus den Umgebungsvariablen (von Vercel/Neon gesetzt)
const connectionString =
  process.env.DATABASE_URL ||
  process.env.POSTGRES_URL ||
  process.env.POSTGRES_PRISMA_URL ||
  process.env.NEON_DATABASE_URL;

const sql = neon(connectionString);

// Tabelle anlegen, falls es sie noch nicht gibt
async function ensureTable() {
  await sql`
    CREATE TABLE IF NOT EXISTS events (
      id         SERIAL PRIMARY KEY,
      date       DATE NOT NULL,
      time       TEXT,
      title      TEXT NOT NULL,
      who        TEXT,
      created_at TIMESTAMPTZ DEFAULT now()
    )`;
}

export default async function handler(req, res) {
  if (!connectionString) {
    return res.status(500).json({ error: "Keine Datenbank verbunden (DATABASE_URL fehlt)." });
  }
  try {
    await ensureTable();

    if (req.method === "GET") {
      const date = req.query.date;
      const rows = date
        ? await sql`SELECT * FROM events WHERE date = ${date} ORDER BY time NULLS FIRST, id`
        : await sql`SELECT * FROM events WHERE date >= CURRENT_DATE ORDER BY date, time NULLS FIRST, id`;
      return res.status(200).json(rows);
    }

    if (req.method === "POST") {
      const { date, time, title, who } = req.body || {};
      if (!date || !title) {
        return res.status(400).json({ error: "date und title sind nötig" });
      }
      const rows = await sql`
        INSERT INTO events (date, time, title, who)
        VALUES (${date}, ${time || null}, ${title}, ${who || null})
        RETURNING *`;
      return res.status(201).json(rows[0]);
    }

    if (req.method === "PUT") {
      const { id, date, time, title, who } = req.body || {};
      if (!id || !date || !title) {
        return res.status(400).json({ error: "id, date und title sind nötig" });
      }
      const rows = await sql`
        UPDATE events SET date = ${date}, time = ${time || null}, title = ${title}, who = ${who || null}
        WHERE id = ${id} RETURNING *`;
      return res.status(200).json(rows[0] || {});
    }

    if (req.method === "DELETE") {
      const id = req.query.id;
      if (!id) return res.status(400).json({ error: "id ist nötig" });
      await sql`DELETE FROM events WHERE id = ${id}`;
      return res.status(200).json({ ok: true });
    }

    return res.status(405).json({ error: "Methode nicht erlaubt" });
  } catch (e) {
    return res.status(500).json({ error: String((e && e.message) || e) });
  }
}
