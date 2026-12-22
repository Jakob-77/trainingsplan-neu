// Datenbankzugriff ueber Turso (SQLite-kompatibel, aber ueber das Netzwerk erreichbar).
// Anders als eine lokale Datei passt das zur "serverless"-Welt von Vercel: der Code hier
// laeuft bei jedem Aufruf ggf. in einer neuen, kurzlebigen Umgebung - nur die Datenbank
// selbst ist dauerhaft, nicht der Server drumherum.

const { createClient } = require("@libsql/client");

const url = process.env.TURSO_DATABASE_URL;
const authToken = process.env.TURSO_AUTH_TOKEN;

if (!url) {
  console.warn(
    "TURSO_DATABASE_URL ist nicht gesetzt. Ohne diese Umgebungsvariable kann die App keine Daten speichern."
  );
}

// Ohne Adresse wuerde createClient sofort abstuerzen und die App nur "Fehler" zeigen. Stattdessen startet der Server
// und meldet bei jeder Anfrage verstaendlich, was fehlt (typisch fuer Vercel-Vorschauen ohne Umgebungsvariablen).
const client = url ? createClient({ url, authToken }) : null;

async function run(sql, args = []) {
  return client.execute({ sql, args });
}

async function get(sql, args = []) {
  const result = await client.execute({ sql, args });
  return result.rows[0] || null;
}

async function all(sql, args = []) {
  const result = await client.execute({ sql, args });
  return result.rows;
}

// Mehrere Abfragen in EINEM Netzwerk-Aufruf (schneller) und - bei "write" - ganz oder gar nicht.
async function batch(statements, mode = "write") {
  return client.batch(statements.map((x) => (typeof x === "string" ? x : { sql: x[0], args: x[1] || [] })), mode);
}

async function ensureColumns(wanted) {
  const tables = [...new Set(wanted.map(([t]) => t))];
  const infos = await client.batch(tables.map((t) => `PRAGMA table_info(${t})`), "read");
  for (const [table, column, definition] of wanted) {
    const info = infos[tables.indexOf(table)];
    if (info.rows.some((c) => c.name === column)) continue;
    try {
      await client.execute(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    } catch (e) {
      // Zwei gleichzeitig startende Server koennen dieselbe Spalte anlegen wollen - dann war der andere schneller
      if (!/duplicate column/i.test(String(e && e.message))) throw e;
    }
  }
}

let schemaPromise = null;

function initSchema() {
  if (!schemaPromise) {
    schemaPromise = (async () => {
      const ddl = [];
      ddl.push(`
        CREATE TABLE IF NOT EXISTS players (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          email TEXT NOT NULL UNIQUE,
          password_hash TEXT NOT NULL,
          is_admin INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )
      `);
      ddl.push(`
        CREATE TABLE IF NOT EXISTS trainings (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          date TEXT NOT NULL,
          time TEXT NOT NULL,
          ort TEXT NOT NULL,
          note TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )
      `);
      ddl.push(`
        CREATE TABLE IF NOT EXISTS responses (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          training_id INTEGER NOT NULL REFERENCES trainings(id) ON DELETE CASCADE,
          player_id INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
          status TEXT NOT NULL CHECK(status IN ('zusage','vielleicht','absage')),
          reason TEXT,
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          UNIQUE(training_id, player_id)
        )
      `);
      ddl.push(`
        CREATE TABLE IF NOT EXISTS training_guests (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          training_id INTEGER NOT NULL REFERENCES trainings(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )
      `);
      // Spielplan, von Trainern manuell gepflegt (inkl. Gegner-Logo und optional Schiedsrichter).
      // Automatischer Abruf von fan.at wurde ausprobiert, ist aber technisch nicht zuverlaessig
      // moeglich (die Seite rendert ihre Inhalte per JavaScript im Browser) - siehe README.
      ddl.push(`
        CREATE TABLE IF NOT EXISTS matches (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          opponent TEXT NOT NULL,
          opponent_logo_url TEXT,
          date TEXT NOT NULL,
          time TEXT NOT NULL,
          is_home INTEGER NOT NULL DEFAULT 1,
          ort TEXT,
          referee TEXT,
          round TEXT,
          note TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          UNIQUE(opponent, date, time)
        )
      `);
      // Einfache Schluessel-Wert-Tabelle fuer globale Ein-/Ausschalter, z. B. ob die
      // Spielvorschau im Trainingsplan angezeigt wird.
      ddl.push(`
        CREATE TABLE IF NOT EXISTS settings (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        )
      `);
      // Saisonen (z. B. "Herbstsaison 2026", "Fruehjahrssaison 2027") - dienen dazu, die
      // Statistik automatisch pro Saison neu zu starten und die Verwaltung standardmaessig
      // nicht mit Jahren an Alt-Daten zuzumuellen. Trainings/Spiele werden NICHT fest einer
      // Saison zugeordnet (kein season_id-Feld), sondern ueber ihr Datum einer Saison
      // zugerechnet - dadurch war keine Datenmigration fuer bereits bestehende Eintraege noetig.
      ddl.push(`
        CREATE TABLE IF NOT EXISTS seasons (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          start_date TEXT NOT NULL,
          end_date TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )
      `);
      // Protokoll ("Wer hat wann was gemacht"), nur fuer Trainer sichtbar. Eintraege werden nach
      // ca. 7 Tagen automatisch geloescht. actor_name wird mitgespeichert, damit der Eintrag auch
      // dann lesbar bleibt, wenn der Spieler spaeter geloescht wird.
      ddl.push(`
        CREATE TABLE IF NOT EXISTS activity_log (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          actor_id INTEGER,
          actor_name TEXT,
          category TEXT NOT NULL,
          tag TEXT,
          text TEXT NOT NULL
        )
      `);
      ddl.push("CREATE INDEX IF NOT EXISTS idx_activity_log_created ON activity_log(created_at)");
      // Benachrichtigungen (Web-Push): angemeldete Geraete, persoenliche Schalter und "schon gesendet"-Marken
      ddl.push(`
        CREATE TABLE IF NOT EXISTS push_subscriptions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          player_id INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
          endpoint TEXT NOT NULL UNIQUE,
          p256dh TEXT NOT NULL,
          auth TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )
      `);
      ddl.push(`
        CREATE TABLE IF NOT EXISTS notify_prefs (
          player_id INTEGER PRIMARY KEY REFERENCES players(id) ON DELETE CASCADE,
          pref_reminder INTEGER NOT NULL DEFAULT 1,
          pref_change INTEGER NOT NULL DEFAULT 1,
          pref_summary INTEGER NOT NULL DEFAULT 1
        )
      `);
      ddl.push(`
        CREATE TABLE IF NOT EXISTS notification_sent (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          kind TEXT NOT NULL,
          training_id INTEGER NOT NULL REFERENCES trainings(id) ON DELETE CASCADE,
          sent_at TEXT NOT NULL DEFAULT (datetime('now')),
          UNIQUE(kind, training_id)
        )
      `);
      // Fehlgeschlagene Anmeldungen der letzten Minuten (Schutz vor Passwort-Erraten)
      ddl.push(`
        CREATE TABLE IF NOT EXISTS login_failures (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          key TEXT NOT NULL,
          at INTEGER NOT NULL
        )
      `);
      ddl.push("CREATE INDEX IF NOT EXISTS idx_login_failures_key ON login_failures(key, at)");
      ddl.push("CREATE INDEX IF NOT EXISTS idx_trainings_date ON trainings(date, time)");
      ddl.push("CREATE INDEX IF NOT EXISTS idx_training_guests_training ON training_guests(training_id)");
      await client.batch(ddl, "write");
      // Migration fuer Datenbanken aus der Vor-Vercel-Version (falls per --from-file importiert):
      // is_guest wird nicht mehr gebraucht, macht aber nichts, wenn die Spalte noch existiert.
      await ensureColumns([
        ["players", "is_admin", "INTEGER NOT NULL DEFAULT 0"],
        // Sprache des Spielers (de/en): bestimmt, in welcher Sprache Benachrichtigungen ankommen
        ["players", "lang", "TEXT NOT NULL DEFAULT 'de'"],
        // Wird bei jeder Passwort-Aenderung erhoeht: alte Anmeldungen auf anderen Geraeten gelten dann nicht mehr
        ["players", "session_version", "INTEGER NOT NULL DEFAULT 0"],
        // 1 = Trainer hat ein vorlaeufiges Passwort vergeben, der Spieler soll es aendern
        ["players", "must_change_password", "INTEGER NOT NULL DEFAULT 0"],
        // Abgesagte Trainings bleiben sichtbar (statt geloescht zu werden) und zaehlen nicht in der Statistik
        ["trainings", "cancelled", "INTEGER NOT NULL DEFAULT 0"],
        ["trainings", "cancel_reason", "TEXT"],
        // Spiele vom ÖFB-Kalender: feste Spielnummer und zuletzt gelieferte Daten (siehe oefb.js)
        ["matches", "external_id", "TEXT"],
        ["matches", "feed_data", "TEXT"],
      ]);
    })();
    // Schlaegt der erste Versuch fehl (Datenbank kurz nicht erreichbar), beim naechsten Aufruf neu versuchen -
    // sonst wuerde dieser Server den Fehler dauerhaft behalten.
    schemaPromise.catch(() => { schemaPromise = null; });
  }
  return schemaPromise;
}

module.exports = { configured: !!client, client, run, get, all, batch, initSchema };
