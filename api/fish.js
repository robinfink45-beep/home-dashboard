// API fuer die Aquarium-Fische (geteilt ueber die Datenbank).
// GET    /api/fish            -> alle Fische (mit Sekunden seit letzter Fuetterung)
// POST   /api/fish            -> neuen Fisch anlegen { name, color, shape, size, by }
// POST   /api/fish {action:"feed", id?} -> Fisch (oder alle) fuettern
// DELETE /api/fish?id=123     -> Fisch entfernen
import { neon } from "@neondatabase/serverless";

const connectionString =
  process.env.DATABASE_URL ||
  process.env.POSTGRES_URL ||
  process.env.POSTGRES_PRISMA_URL ||
  process.env.NEON_DATABASE_URL;

const sql = neon(connectionString);

async function ensureTable() {
  await sql`
    CREATE TABLE IF NOT EXISTS fish (
      id         SERIAL PRIMARY KEY,
      name       TEXT,
      color      TEXT NOT NULL DEFAULT '#ffaa33',
      shape      TEXT NOT NULL DEFAULT 'klassisch',
      size       REAL NOT NULL DEFAULT 1,
      created_by TEXT,
      charakter  TEXT,
      last_fed   TIMESTAMPTZ DEFAULT now(),
      created_at TIMESTAMPTZ DEFAULT now()
    )`;
  // Fuer bereits bestehende Tabellen die Spalte ergaenzen
  await sql`ALTER TABLE fish ADD COLUMN IF NOT EXISTS charakter TEXT`;
  await sql`ALTER TABLE fish ADD COLUMN IF NOT EXISTS art TEXT`;
}

export default async function handler(req, res) {
  if (!connectionString) return res.status(500).json({ error: "Keine Datenbank verbunden." });
  try {
    await ensureTable();

    if (req.method === "GET") {
      const rows = await sql`
        SELECT id, name, color, shape, size, created_by, charakter, art, created_at,
               EXTRACT(EPOCH FROM (now() - last_fed)) AS seit_fuetterung
        FROM fish ORDER BY id`;
      return res.status(200).json(rows);
    }

    if (req.method === "POST") {
      const b = req.body || {};
      if (b.action === "feed") {
        if (b.id) await sql`UPDATE fish SET last_fed = now(), size = LEAST(COALESCE(size,1) + 0.03, 2.2) WHERE id = ${b.id}`;
        else await sql`UPDATE fish SET last_fed = now()`;
        return res.status(200).json({ ok: true });
      }
      const rows = await sql`
        INSERT INTO fish (name, color, shape, size, created_by, charakter, art)
        VALUES (${b.name || null}, ${b.color || "#ffaa33"}, ${b.shape || "klassisch"}, ${b.size || 1}, ${b.by || null}, ${b.charakter || null}, ${b.art || null})
        RETURNING *`;
      return res.status(201).json(rows[0]);
    }

    if (req.method === "DELETE") {
      const id = req.query.id;
      if (!id) return res.status(400).json({ error: "id ist nötig" });
      await sql`DELETE FROM fish WHERE id = ${id}`;
      return res.status(200).json({ ok: true });
    }

    return res.status(405).json({ error: "Methode nicht erlaubt" });
  } catch (e) {
    return res.status(500).json({ error: String((e && e.message) || e) });
  }
}
