// API für Dashboard-eigene Anpassungen an Apple-Terminen (nur hier, ändert Apple nicht).
// GET    /api/overrides           -> alle Anpassungen
// POST   /api/overrides           -> { k, action:"hide"|"edit", title?, date?, time? } (anlegen/ändern)
// DELETE /api/overrides?k=...      -> Anpassung entfernen (Termin wieder im Original)
import { neon } from "@neondatabase/serverless";

const connectionString =
  process.env.DATABASE_URL ||
  process.env.POSTGRES_URL ||
  process.env.POSTGRES_PRISMA_URL ||
  process.env.NEON_DATABASE_URL;

const sql = neon(connectionString);

async function ensureTable() {
  await sql`
    CREATE TABLE IF NOT EXISTS overrides (
      k          TEXT PRIMARY KEY,
      action     TEXT NOT NULL DEFAULT 'edit',
      title      TEXT,
      date       TEXT,
      time       TEXT,
      updated_at TIMESTAMPTZ DEFAULT now()
    )`;
}

export default async function handler(req, res) {
  if (!connectionString) return res.status(500).json({ error: "Keine Datenbank verbunden." });
  try {
    await ensureTable();

    if (req.method === "GET") {
      const rows = await sql`SELECT k, action, title, date, time FROM overrides`;
      return res.status(200).json(rows);
    }

    if (req.method === "POST") {
      const b = req.body || {};
      if (!b.k) return res.status(400).json({ error: "k ist nötig" });
      const action = b.action === "hide" ? "hide" : "edit";
      const rows = await sql`
        INSERT INTO overrides (k, action, title, date, time)
        VALUES (${b.k}, ${action}, ${b.title || null}, ${b.date || null}, ${b.time || null})
        ON CONFLICT (k) DO UPDATE SET action = ${action}, title = ${b.title || null}, date = ${b.date || null}, time = ${b.time || null}, updated_at = now()
        RETURNING *`;
      return res.status(200).json(rows[0]);
    }

    if (req.method === "DELETE") {
      const k = req.query.k;
      if (!k) return res.status(400).json({ error: "k ist nötig" });
      await sql`DELETE FROM overrides WHERE k = ${k}`;
      return res.status(200).json({ ok: true });
    }

    return res.status(405).json({ error: "Methode nicht erlaubt" });
  } catch (e) {
    return res.status(500).json({ error: String((e && e.message) || e) });
  }
}
