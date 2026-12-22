const crypto = require("crypto");
const express = require("express");
const bcrypt = require("bcryptjs");
const db = require("../db");
const auth = require("../auth");
const push = require("../push");
const oefb = require("../oefb");
const i18n = require("../i18n-server");

const app = express();
app.disable("x-powered-by");

// Express 4 faengt Fehler in async-Funktionen nicht ab: die Anfrage wuerde haengen bleiben oder der Server abstuerzen.
// Deshalb wird jeder Handler hier einmal zentral abgesichert - Fehler landen beim Fehler-Handler ganz unten.
for (const method of ["get", "post", "put", "delete"]) {
  const original = app[method].bind(app);
  app[method] = (path, ...handlers) =>
    handlers.length === 0
      ? original(path) // app.get("einstellung")
      : original(path, ...handlers.map((h) => (req, res, next) => Promise.resolve(h(req, res, next)).catch(next)));
}

app.use(express.json({ limit: "1mb" })); // genug fuer eine hochgeladene Kalenderdatei
app.use((req, res, next) => {
  if (!req.body || typeof req.body !== "object") req.body = {};
  res.setHeader("Cache-Control", "no-store"); // persoenliche Daten nie zwischenspeichern
  next();
});

// Sprache des Browsers (Header X-Lang): Fehlermeldungen werden auf Englisch uebersetzt, wenn gewuenscht.
app.use((req, res, next) => {
  req.lang = req.headers["x-lang"] === "en" ? "en" : "de";
  if (req.lang === "en") {
    const originalJson = res.json.bind(res);
    res.json = (body) => {
      if (body && typeof body.error === "string") body = Object.assign({}, body, { error: i18n.translateError(body.error) });
      return originalJson(body);
    };
  }
  next();
});

// Datenbank-Tabellen bei Bedarf anlegen (einmalig pro kaltem Start der Funktion,
// bei warmen Aufrufen wird das gecachte Promise sofort aufgeloest)
app.use(async (req, res, next) => {
  if (!db.configured) {
    return res.status(500).json({ error: "Dieser Version fehlen die Zugangsdaten zur Datenbank (TURSO_DATABASE_URL in Vercel)." });
  }
  try {
    await db.initSchema();
    next();
  } catch (e) {
    console.error("Datenbank-Fehler:", e);
    res.status(500).json({ error: "Datenbank ist gerade nicht erreichbar." });
  }
});

// ---------- Hilfsfunktionen ----------

// Prueft Cookie UND ob es den Spieler noch gibt (geloeschte Spieler und alte Passwoerter verlieren sofort den Zugang).
async function requireLogin(req, res, next) {
  const player = await playerFromSession(req);
  if (!player) return res.status(401).json({ error: "Nicht angemeldet." });
  req.playerId = player.id;
  req.player = player;
  next();
}

async function playerFromSession(req) {
  const session = auth.getSession(req);
  if (!session || !Number.isInteger(session.playerId)) return null;
  const player = await db.get("SELECT * FROM players WHERE id = ?", [session.playerId]);
  if (!player || Number(player.session_version || 0) !== session.version) return null;
  req.sessionIssuedAt = session.issuedAt;
  return player;
}

function requireAdmin(req, res, next) {
  if (!req.player || !req.player.is_admin) return res.status(403).json({ error: "Nur fuer Trainer verfuegbar." });
  next();
}

function publicPlayer(row) {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    isAdmin: !!row.is_admin,
    lang: row.lang === "en" ? "en" : "de",
    mustChangePassword: !!row.must_change_password,
  };
}

// ---------- Eingaben pruefen ----------

const str = (v, max = 500) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "").trim().slice(0, max);

// Akzeptiert 2027-03-14 und 14.3.2027, liefert immer JJJJ-MM-TT oder null (auch bei 31.02.)
function cleanDate(v) {
  const t = str(v, 20);
  let m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  let y, mo, d;
  if (m) [, y, mo, d] = m;
  else if ((m = t.match(/^(\d{1,2})\.\s?(\d{1,2})\.\s?(\d{4})$/))) [, d, mo, y] = m;
  else return null;
  const iso = `${y}-${mo.padStart(2, "0")}-${d.padStart(2, "0")}`;
  const parsed = new Date(`${iso}T12:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== iso) return null;
  return Number(y) >= 2000 && Number(y) <= 2100 ? iso : null;
}

// Akzeptiert 9:00, 09:00, 9.00, "16:00 Uhr", liefert immer SS:MM oder null
function cleanTime(v) {
  const m = str(v, 20).match(/^(\d{1,2})[:.](\d{2})(?::\d{2})?(?:\s*(?:Uhr|h))?$/i);
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return null;
  return `${m[1].padStart(2, "0")}:${m[2]}`;
}

function cleanBool(v) {
  if (typeof v === "string") return !["", "0", "false", "nein", "no", "auswärts", "auswaerts", "away"].includes(v.trim().toLowerCase());
  return !!v;
}

const cleanUrl = (v) => {
  const t = str(v, 1000);
  return /^(https?:\/\/|\/)/i.test(t) ? t : null;
};

// ---------- Schutz vor Passwort-Erraten ----------
// Gezaehlt wird pro Anschluss (IP) und E-Mail, damit niemand ein fremdes Konto aussperren kann.

const FAIL_WINDOW_MS = 15 * 60 * 1000;
const clientIp = (req) => String(req.headers["x-forwarded-for"] || (req.socket && req.socket.remoteAddress) || "").split(",")[0].trim();

async function tooManyFailures(key, max) {
  const row = await db.get("SELECT COUNT(*) AS c FROM login_failures WHERE key = ? AND at > ?", [key, Date.now() - FAIL_WINDOW_MS]);
  return Number(row.c) >= max;
}
async function noteFailure(key) {
  await db.batch([
    ["DELETE FROM login_failures WHERE at < ?", [Date.now() - FAIL_WINDOW_MS]],
    ["INSERT INTO login_failures (key, at) VALUES (?, ?)", [key, Date.now()]],
  ]);
}
const clearFailures = (key) => db.run("DELETE FROM login_failures WHERE key = ?", [key]);
const TOO_MANY = "Zu viele Versuche. Bitte in 15 Minuten noch einmal probieren.";

// ---------- Protokoll ----------
const LOG_RETENTION_DAYS = 7;
const WEEKDAYS = ["So.", "Mo.", "Di.", "Mi.", "Do.", "Fr.", "Sa."];
const STATUS_LABEL = { zusage: "Zusage", vielleicht: "Vielleicht", absage: "Absage" };
let lastLogPrune = 0;

function fmtDate(dateStr) {
  if (!dateStr) return "";
  const [y, m, d] = String(dateStr).split("-");
  const wd = WEEKDAYS[new Date(`${dateStr}T12:00:00Z`).getUTCDay()];
  return `${wd} ${d}.${m}.${y}`;
}
const fmtDateTime = (dateStr, timeStr) => `${fmtDate(dateStr)} ${timeStr || ""}`.trim();
const clip = (v, n = 60) => {
  const t = String(v == null ? "" : v).trim();
  return t.length > n ? t.slice(0, n - 1) + "…" : t;
};

async function actorOf(req) {
  return req && req.player ? { id: req.player.id, name: req.player.name } : { id: null, name: null };
}

async function pruneLog() {
  await db.run(`DELETE FROM activity_log WHERE created_at < datetime('now', '-${LOG_RETENTION_DAYS} days')`, []);
}

// Schreibt einen Protokoll-Eintrag. Ein Fehler hier darf die eigentliche Aktion NIE verhindern.
async function logActivity(actor, category, text, tag) {
  try {
    await db.run(
      "INSERT INTO activity_log (actor_id, actor_name, category, tag, text) VALUES (?, ?, ?, ?, ?)",
      [actor && actor.id ? actor.id : null, actor && actor.name ? actor.name : null, category, tag || null, text]
    );
    if (Date.now() - lastLogPrune > 60 * 60 * 1000) {
      lastLogPrune = Date.now();
      await pruneLog();
    }
  } catch (e) {
    console.error("Protokoll-Eintrag fehlgeschlagen:", e);
  }
}

push.setLogger(logActivity);

// Vergleicht alt/neu und liefert z. B. "Ort: Platz A → Halle; Notiz geändert" (leer = keine Änderung)
function diffText(pairs) {
  return pairs
    .filter(([, a, b]) => String(a == null ? "" : a).trim() !== String(b == null ? "" : b).trim())
    .map(([label, a, b]) => `${label}: ${clip(a) || "–"} → ${clip(b) || "–"}`)
    .join("; ");
}

const matchLabel = (m) =>
  `Spiel ${m.is_home ? "(Heim)" : "(Auswärts)"} gegen ${m.opponent}, ${fmtDateTime(m.date, m.time)}`;

// Der Server laeuft in UTC, Trainingszeiten sind Wiener Ortszeit (Umrechnung inkl. Sommerzeit in push.js)
const { viennaDateTimeToUtc, viennaDateStr } = push;
const todayInVienna = () => viennaDateStr(new Date());

// ---------- Auth ----------

app.post("/api/register", async (req, res) => {
  const name = str(req.body.name, 60);
  const cleanEmail = str(req.body.email, 200).toLowerCase();
  const password = typeof req.body.password === "string" ? req.body.password : "";
  // Vereinswort zuerst pruefen: Fremde erfahren so nicht einmal, ob eine E-Mail schon registriert ist.
  const requiredWord = await readClubWord();
  const failKey = `word|${clientIp(req)}`;
  if (requiredWord) {
    if (await tooManyFailures(failKey, 20)) return res.status(429).json({ error: TOO_MANY });
    if (normalizeWord(req.body.clubWord) !== normalizeWord(requiredWord)) {
      await noteFailure(failKey);
      await logActivity(
        { id: null, name: null },
        "konto",
        `Registrierung mit falschem Vereinswort versucht (Name: ${clip(name, 40) || "–"}, E-Mail: ${clip(cleanEmail, 60) || "–"})`
      );
      return res.status(403).json({ error: "Das Vereinswort stimmt nicht. Bitte beim Trainer nachfragen." });
    }
  }
  if (!name || !/^[^\s@]+@[^\s@]+$/.test(cleanEmail) || password.length < 6) {
    return res.status(400).json({ error: "Bitte Name, gueltige E-Mail und ein Passwort mit mind. 6 Zeichen angeben." });
  }
  const existing = await db.get("SELECT id FROM players WHERE email = ?", [cleanEmail]);
  if (existing) return res.status(409).json({ error: "Diese E-Mail ist bereits registriert." });

  const countRow = await db.get("SELECT COUNT(*) AS c FROM players", []);
  const isFirst = Number(countRow.c) === 0;
  const hash = await bcrypt.hash(password, 10);
  let result;
  try {
    result = await db.run(
      "INSERT INTO players (name, email, password_hash, is_admin, lang) VALUES (?, ?, ?, ?, ?)",
      [name, cleanEmail, hash, isFirst ? 1 : 0, req.lang]
    );
  } catch (e) {
    // Doppelklick auf "Registrieren": die zweite Anfrage scheitert an der eindeutigen E-Mail
    if (/unique/i.test(String(e && e.message))) return res.status(409).json({ error: "Diese E-Mail ist bereits registriert." });
    throw e;
  }
  const player = await db.get("SELECT * FROM players WHERE id = ?", [Number(result.lastInsertRowid)]);
  auth.setAuthCookie(res, player.id, 0);
  await logActivity({ id: player.id, name: player.name }, "konto", isFirst ? "Neu registriert (erster Spieler, automatisch Trainer)" : "Neu registriert");
  res.json({ player: publicPlayer(player) });
});

app.post("/api/login", async (req, res) => {
  const email = str(req.body.email, 200).toLowerCase();
  const password = typeof req.body.password === "string" ? req.body.password : "";
  if (!email || !password) return res.status(400).json({ error: "Bitte E-Mail und Passwort angeben." });
  const failKey = `login|${clientIp(req)}|${email}`;
  if (await tooManyFailures(failKey, 10)) return res.status(429).json({ error: TOO_MANY });
  const player = await db.get("SELECT * FROM players WHERE email = ?", [email]);
  if (!player || !(await bcrypt.compare(password, player.password_hash))) {
    await noteFailure(failKey);
    await logActivity({ id: null, name: null }, "konto", `Fehlgeschlagene Anmeldung (E-Mail: ${clip(email, 60)})`);
    return res.status(401).json({ error: "E-Mail oder Passwort ist falsch." });
  }
  await clearFailures(failKey);
  auth.setAuthCookie(res, player.id, Number(player.session_version || 0));
  await logActivity({ id: player.id, name: player.name }, "konto", "Angemeldet");
  res.json({ player: publicPlayer(player) });
});

app.post("/api/logout", async (req, res) => {
  const player = await playerFromSession(req);
  if (player) await logActivity({ id: player.id, name: player.name }, "konto", "Abgemeldet");
  auth.clearAuthCookie(res);
  res.json({ ok: true });
});

app.get("/api/me", async (req, res) => {
  const player = await playerFromSession(req);
  if (!player) return res.json({ player: null });
  // Anmeldung verlaengert sich beim Benutzen (hoechstens 1x taeglich ein neues Cookie)
  if (Date.now() / 1000 - (req.sessionIssuedAt || 0) > 24 * 3600) auth.setAuthCookie(res, player.id, Number(player.session_version || 0));
  res.json({ player: publicPlayer(player) });
});

// ---------- Eigenes Konto ----------

app.post("/api/me/name", requireLogin, async (req, res) => {
  const name = str(req.body.name, 60);
  if (!name) return res.status(400).json({ error: "Bitte einen Namen angeben." });
  if (name !== req.player.name) {
    await db.run("UPDATE players SET name = ? WHERE id = ?", [name, req.playerId]);
    await logActivity(await actorOf(req), "konto", `Name geändert: ${req.player.name} → ${name}`);
  }
  res.json({ ok: true, name });
});

app.post("/api/me/password", requireLogin, async (req, res) => {
  const current = typeof req.body.current === "string" ? req.body.current : "";
  const next = typeof req.body.next === "string" ? req.body.next : "";
  if (next.length < 6) return res.status(400).json({ error: "Das neue Passwort braucht mindestens 6 Zeichen." });
  const failKey = `password|${req.playerId}`;
  if (await tooManyFailures(failKey, 10)) return res.status(429).json({ error: TOO_MANY });
  if (!(await bcrypt.compare(current, req.player.password_hash))) {
    await noteFailure(failKey);
    return res.status(400).json({ error: "Das bisherige Passwort stimmt nicht." });
  }
  const version = Number(req.player.session_version || 0) + 1;
  await db.run("UPDATE players SET password_hash = ?, session_version = ?, must_change_password = 0 WHERE id = ?", [
    await bcrypt.hash(next, 10),
    version,
    req.playerId,
  ]);
  auth.setAuthCookie(res, req.playerId, version); // dieses Geraet bleibt angemeldet, alle anderen nicht
  await logActivity(await actorOf(req), "konto", "Passwort geändert");
  res.json({ ok: true });
});

// ---------- Einstellungen (z. B. Spielvorschau ein-/ausblendbar) ----------

// Vereinswort: Wer sich neu registrieren will, muss es eingeben (Trainer legen es in der Verwaltung
// fest). Leer = kein Vereinswort noetig. Schuetzt vor Fremden, die nur den Link kennen.
// Bereits registrierte Spieler sind davon nicht betroffen (Anmelden geht weiter nur mit E-Mail + Passwort).
async function readClubWord() {
  const row = await db.get("SELECT value FROM settings WHERE key = 'club_word'", []);
  return row && row.value ? String(row.value).trim() : "";
}
const normalizeWord = (w) => String(w || "").trim().toLowerCase();

// Oeffentlich (ohne Login): nur die Info, OB ein Vereinswort verlangt wird - nie das Wort selbst.
app.get("/api/public-info", async (req, res) => {
  res.json({ clubWordRequired: !!(await readClubWord()) });
});

// Globale Schalter (gelten fuer alle Trainings):
// - show_match_banner: Spielvorschau im Trainingsplan anzeigen (Standard: an)
// - reasons_trainer_only: Gruende bei Vielleicht/Absage nur fuer Trainer sichtbar (Standard: aus)
async function readSettings() {
  const rows = await db.all("SELECT key, value FROM settings", []);
  const map = {};
  rows.forEach((r) => { map[r.key] = r.value; });
  return {
    showMatchBanner: map.show_match_banner === undefined ? true : map.show_match_banner === "1",
    reasonsTrainerOnly: map.reasons_trainer_only === "1",
  };
}

async function saveSetting(key, flag) {
  await db.run(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    [key, flag ? "1" : "0"]
  );
}

app.get("/api/settings", requireLogin, async (req, res) => {
  const settings = await readSettings();
  if (req.player.is_admin) settings.clubWord = await readClubWord(); // nur Trainer sehen das Wort
  res.json(settings);
});

// Es duerfen einzelne Schalter gesendet werden - nicht mitgeschickte bleiben unveraendert.
app.post("/api/settings", requireLogin, requireAdmin, async (req, res) => {
  const { showMatchBanner, reasonsTrainerOnly, clubWord } = req.body || {};
  const actor = await actorOf(req);
  const before = await readSettings();
  const wordBefore = await readClubWord();
  if (clubWord !== undefined) {
    const word = typeof clubWord === "string" ? clubWord.trim() : "";
    if (word.length > 40) return res.status(400).json({ error: "Das Vereinswort darf höchstens 40 Zeichen lang sein." });
    if (word !== wordBefore) {
      // Das Wort selbst steht bewusst NICHT im Protokoll
      await logActivity(actor, "verwaltung", word ? (wordBefore ? "Vereinswort geändert" : "Vereinswort festgelegt") : "Vereinswort entfernt");
    }
    await db.run(
      `INSERT INTO settings (key, value) VALUES ('club_word', ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      [word]
    );
  }
  if (showMatchBanner !== undefined) {
    await saveSetting("show_match_banner", !!showMatchBanner);
    if (!!showMatchBanner !== before.showMatchBanner) {
      await logActivity(actor, "verwaltung", `Einstellung: Spielvorschau im Trainingsplan ${showMatchBanner ? "eingeschaltet" : "ausgeschaltet"}`);
    }
  }
  if (reasonsTrainerOnly !== undefined) {
    await saveSetting("reasons_trainer_only", !!reasonsTrainerOnly);
    if (!!reasonsTrainerOnly !== before.reasonsTrainerOnly) {
      await logActivity(actor, "verwaltung", `Einstellung: Gründe nur für Trainer sichtbar ${reasonsTrainerOnly ? "eingeschaltet" : "ausgeschaltet"}`);
    }
  }
  res.json({ ok: true });
});

// ---------- Saisonen ----------
//
// Trainings/Spiele werden ueber ihr Datum einer Saison zugerechnet (kein festes Feld auf der
// Trainings-/Spiele-Tabelle) - dadurch funktioniert das auch rueckwirkend fuer laengst
// bestehende Eintraege, ohne Migration.

function findCurrentSeason(seasons, todayStr) {
  return seasons.find((s) => s.start_date <= todayStr && todayStr <= s.end_date) || null;
}

app.get("/api/seasons", requireLogin, async (req, res) => {
  const seasons = await db.all("SELECT * FROM seasons ORDER BY start_date DESC", []);
  const todayStr = todayInVienna();
  const current = findCurrentSeason(seasons, todayStr);
  res.json({
    seasons: seasons.map((s) => ({ id: s.id, name: s.name, startDate: s.start_date, endDate: s.end_date })),
    currentSeasonId: current ? current.id : null,
  });
});

app.post("/api/seasons", requireLogin, requireAdmin, async (req, res) => {
  const name = str(req.body.name, 80);
  const startDate = cleanDate(req.body.startDate);
  const endDate = cleanDate(req.body.endDate);
  if (!name || !startDate || !endDate) {
    return res.status(400).json({ error: "Bitte Name, Start- und Enddatum angeben." });
  }
  if (endDate < startDate) {
    return res.status(400).json({ error: "Das Enddatum darf nicht vor dem Startdatum liegen." });
  }
  const existing = await db.all("SELECT * FROM seasons", []);
  const overlap = existing.find((s) => startDate <= s.end_date && endDate >= s.start_date);
  if (overlap) {
    return res.status(400).json({ error: `Der Zeitraum überschneidet sich mit "${overlap.name}".` });
  }
  const result = await db.run(
    "INSERT INTO seasons (name, start_date, end_date) VALUES (?, ?, ?)",
    [name.trim(), startDate, endDate]
  );
  await logActivity(await actorOf(req), "verwaltung", `Saison angelegt: ${name.trim()} (${fmtDate(startDate)} – ${fmtDate(endDate)})`);
  res.json({ id: Number(result.lastInsertRowid) });
});

// Zeitraum/Name einer bestehenden Saison aendern (z. B. Saison verlaengern, weil doch noch ein
// Training im Jaenner stattfindet). Trainings/Spiele haengen nicht fest an einer Saison, sondern
// werden ueber ihr Datum zugerechnet - die Statistik passt sich dadurch automatisch an.
app.put("/api/seasons/:id", requireLogin, requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  const name = str(req.body.name, 80);
  const startDate = cleanDate(req.body.startDate);
  const endDate = cleanDate(req.body.endDate);
  if (!name || !startDate || !endDate) {
    return res.status(400).json({ error: "Bitte Name, Start- und Enddatum angeben." });
  }
  if (endDate < startDate) {
    return res.status(400).json({ error: "Das Enddatum darf nicht vor dem Startdatum liegen." });
  }
  const existing = await db.all("SELECT * FROM seasons", []);
  if (!existing.some((s) => s.id === id)) return res.status(404).json({ error: "Saison nicht gefunden." });
  const overlap = existing.find((s) => s.id !== id && startDate <= s.end_date && endDate >= s.start_date);
  if (overlap) {
    return res.status(400).json({ error: `Der Zeitraum überschneidet sich mit "${overlap.name}".` });
  }
  const oldSeason = existing.find((x) => x.id === id);
  await db.run("UPDATE seasons SET name = ?, start_date = ?, end_date = ? WHERE id = ?", [name.trim(), startDate, endDate, id]);
  const changes = diffText([
    ["Name", oldSeason.name, name.trim()],
    ["Start", fmtDate(oldSeason.start_date), fmtDate(startDate)],
    ["Ende", fmtDate(oldSeason.end_date), fmtDate(endDate)],
  ]);
  if (changes) await logActivity(await actorOf(req), "verwaltung", `Saison bearbeitet (${oldSeason.name}): ${changes}`);
  res.json({ ok: true });
});

app.delete("/api/seasons/:id", requireLogin, requireAdmin, async (req, res) => {
  const old = await db.get("SELECT * FROM seasons WHERE id = ?", [Number(req.params.id)]);
  await db.run("DELETE FROM seasons WHERE id = ?", [Number(req.params.id)]);
  if (old) await logActivity(await actorOf(req), "verwaltung", `Saison gelöscht: ${old.name} (${fmtDate(old.start_date)} – ${fmtDate(old.end_date)})`);
  res.json({ ok: true });
});

// ---------- Spieler (nur fuer Trainer/Verwaltung sichtbar) ----------

app.get("/api/players", requireLogin, requireAdmin, async (req, res) => {
  const players = await db.all("SELECT * FROM players ORDER BY name COLLATE NOCASE", []);
  res.json({ players: players.map(publicPlayer) });
});

app.post("/api/players/:id/admin", requireLogin, requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  const p = await db.get("SELECT * FROM players WHERE id = ?", [id]);
  if (!p) return res.status(404).json({ error: "Spieler nicht gefunden." });
  if (p.is_admin) {
    // Verhindert, dass der letzte verbleibende Trainer sich (oder ein anderer Trainer sich
    // gegenseitig) die Rolle entzieht und dadurch niemand mehr Zugriff auf die Verwaltung hat.
    const adminCountRow = await db.get("SELECT COUNT(*) AS c FROM players WHERE is_admin = 1", []);
    if (adminCountRow.c <= 1) {
      return res.status(400).json({ error: "Das ist der letzte verbleibende Trainer - mindestens einer muss bestehen bleiben." });
    }
  }
  await db.run("UPDATE players SET is_admin = ? WHERE id = ?", [p.is_admin ? 0 : 1, id]);
  await logActivity(await actorOf(req), "verwaltung", p.is_admin ? `Trainer-Rolle entzogen: ${p.name}` : `Zum Trainer ernannt: ${p.name}`);
  res.json({ ok: true, isAdmin: !p.is_admin });
});

// Passwort vergessen: Trainer erzeugt ein vorlaeufiges Passwort und gibt es dem Spieler weiter. Alle Rueckmeldungen
// und die Statistik bleiben erhalten (frueher musste der Spieler dafuer geloescht werden).
const PW_WORDS = ["ball", "tor", "pass", "feld", "rasen", "anpfiff", "abseits", "flanke", "ecke", "elfer", "joker", "kapitaen", "libero", "stuermer", "sechser", "zehner", "forelle", "wimpel", "trikot", "stutzen", "kabine", "tribuene", "pokal", "tabelle", "derby", "heimsieg", "freistoss", "einwurf", "kopfball", "dribbling", "konter", "volley"];
function temporaryPassword() {
  const word = () => PW_WORDS[crypto.randomInt(PW_WORDS.length)];
  return `${word()}-${crypto.randomInt(1000, 10000)}-${word()}`;
}

app.post("/api/players/:id/reset-password", requireLogin, requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  if (id === req.playerId) return res.status(400).json({ error: "Dein eigenes Passwort änderst du unter „Profil“." });
  const p = await db.get("SELECT id, name, email FROM players WHERE id = ?", [id]);
  if (!p) return res.status(404).json({ error: "Spieler nicht gefunden." });
  const password = temporaryPassword();
  await db.run(
    "UPDATE players SET password_hash = ?, session_version = session_version + 1, must_change_password = 1 WHERE id = ?",
    [await bcrypt.hash(password, 10), id]
  );
  await logActivity(await actorOf(req), "verwaltung", `Passwort zurückgesetzt: ${p.name}`);
  res.json({ ok: true, password, email: p.email });
});

// Spieler loeschen - z. B. wenn jemand den Verein verlassen hat. Fuer ein vergessenes Passwort gibt es
// "Passwort zuruecksetzen" (oben). Ein Admin kann sich nicht selbst loeschen (Schutz vor versehentlichem
// Aussperren, falls er der einzige Trainer ist) - dafuer stattdessen die Trainer-Rolle
// abgeben und einen anderen Trainer bitten, den Account zu entfernen.
app.delete("/api/players/:id", requireLogin, requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  if (id === req.playerId) {
    return res.status(400).json({ error: "Du kannst dich nicht selbst löschen." });
  }
  const p = await db.get("SELECT id, name FROM players WHERE id = ?", [id]);
  if (!p) return res.status(404).json({ error: "Spieler nicht gefunden." });
  const respCount = await db.get("SELECT COUNT(*) AS c FROM responses WHERE player_id = ?", [id]);
  await db.batch([
    ["DELETE FROM push_subscriptions WHERE player_id = ?", [id]],
    ["DELETE FROM notify_prefs WHERE player_id = ?", [id]],
    ["DELETE FROM responses WHERE player_id = ?", [id]],
    ["DELETE FROM players WHERE id = ?", [id]],
  ]);
  await logActivity(await actorOf(req), "verwaltung", `Spieler gelöscht: ${p.name} (${respCount ? respCount.c : 0} Rückmeldungen mit entfernt)`);
  res.json({ ok: true });
});

// ---------- Trainings ----------

// Zaehlt nur Rueckmeldungen von Spielern, die es noch gibt
const COUNTS_SQL = `SELECT r.training_id, r.status, COUNT(*) AS c FROM responses r
   JOIN players p ON p.id = r.player_id JOIN trainings t ON t.id = r.training_id`;

// ?from=JJJJ-MM-TT: nur Trainings ab diesem Tag (fuer das automatische Nachladen - spart Datenbank-Zugriffe)
app.get("/api/trainings", requireLogin, async (req, res) => {
  const from = cleanDate(req.query.from) || "0000-00-00";
  const [trainings, counts, mine, guests] = (
    await db.batch(
      [
        ["SELECT * FROM trainings WHERE date >= ? ORDER BY date, time", [from]],
        [`${COUNTS_SQL} WHERE t.date >= ? GROUP BY r.training_id, r.status`, [from]],
        ["SELECT training_id, status, reason FROM responses WHERE player_id = ?", [req.playerId]],
        ["SELECT g.id, g.training_id, g.name FROM training_guests g JOIN trainings t ON t.id = g.training_id WHERE t.date >= ? ORDER BY g.name COLLATE NOCASE", [from]],
      ],
      "read"
    )
  ).map((x) => x.rows);

  const countOf = {};
  counts.forEach((r) => { countOf[`${r.training_id}|${r.status}`] = Number(r.c); });
  const myOf = {};
  mine.forEach((r) => { myOf[r.training_id] = r; });
  const guestsOf = {};
  guests.forEach((g) => { (guestsOf[g.training_id] = guestsOf[g.training_id] || []).push({ id: g.id, name: g.name }); });

  res.json({
    trainings: trainings.map((t) => ({
      id: t.id,
      date: t.date,
      time: t.time,
      ort: t.ort,
      note: t.note,
      cancelled: !!t.cancelled,
      cancelReason: t.cancel_reason || null,
      myStatus: myOf[t.id] ? myOf[t.id].status : null,
      myReason: myOf[t.id] ? myOf[t.id].reason : null,
      guests: guestsOf[t.id] || [],
      zusageCount: countOf[`${t.id}|zusage`] || 0,
      vielleichtCount: countOf[`${t.id}|vielleicht`] || 0,
      absageCount: countOf[`${t.id}|absage`] || 0,
    })),
  });
});

function cleanTraining(body) {
  return { date: cleanDate(body.date), time: cleanTime(body.time), ort: str(body.ort, 120), note: str(body.note, 500) || null };
}

app.post("/api/trainings", requireLogin, requireAdmin, async (req, res) => {
  const { date, time, ort, note } = cleanTraining(req.body);
  if (!date || !time || !ort) {
    return res.status(400).json({ error: "Bitte Datum, Uhrzeit und Ort angeben." });
  }
  // Verhindert doppelte Trainings am selben Datum/Uhrzeit - wichtig, damit beim Anlegen
  // von Serienterminen (oder versehentlichem Doppelklick) nichts doppelt entsteht.
  const existing = await db.get("SELECT id FROM trainings WHERE date = ? AND time = ?", [date, time]);
  if (existing) {
    return res.json({ id: existing.id, inserted: false });
  }
  const result = await db.run(
    "INSERT INTO trainings (date, time, ort, note) VALUES (?, ?, ?, ?)",
    [date, time, ort, note]
  );
  // Bei Serientermine-Anlage (Header X-Log-Batch) schreibt das Frontend am Ende EINEN Sammel-Eintrag.
  if (req.headers["x-log-batch"] !== "1") {
    await logActivity(await actorOf(req), "verwaltung", `Training angelegt: ${fmtDateTime(date, time)} Uhr, ${ort.trim()}`);
  }
  res.json({ id: Number(result.lastInsertRowid), inserted: true });
});

// Serientermine: alle Termine in einem Aufruf anlegen (schnell, und bricht nicht mittendrin ab, wenn das Handy schlafen geht)
app.post("/api/trainings/series", requireLogin, requireAdmin, async (req, res) => {
  const time = cleanTime(req.body.time);
  const ort = str(req.body.ort, 120);
  const note = str(req.body.note, 500) || null;
  const dates = [...new Set((Array.isArray(req.body.dates) ? req.body.dates : []).map(cleanDate).filter(Boolean))].sort();
  if (!time || !ort || dates.length === 0) return res.status(400).json({ error: "Bitte Datum, Uhrzeit und Ort angeben." });
  if (dates.length > 150) return res.status(400).json({ error: "Höchstens 150 Termine auf einmal." });
  const results = await db.batch(
    dates.map((date) => [
      "INSERT INTO trainings (date, time, ort, note) SELECT ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM trainings WHERE date = ? AND time = ?)",
      [date, time, ort, note, date, time],
    ])
  );
  const created = results.reduce((n, r) => n + Number(r.rowsAffected), 0);
  const skipped = dates.length - created;
  if (created > 0) {
    await logActivity(
      await actorOf(req),
      "verwaltung",
      `Serientermine angelegt: ${created} Trainings (${fmtDate(dates[0])} – ${fmtDate(dates[dates.length - 1])}, ${time} Uhr, ${clip(ort, 40)})` +
        (skipped ? `, ${skipped} bereits vorhanden übersprungen` : "")
    );
  }
  res.json({ created, skipped });
});

app.put("/api/trainings/:id", requireLogin, requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  const { date, time, ort, note } = cleanTraining(req.body);
  if (!date || !time || !ort) {
    return res.status(400).json({ error: "Bitte Datum, Uhrzeit und Ort angeben." });
  }
  const existing = await db.get("SELECT * FROM trainings WHERE id = ?", [id]);
  if (!existing) return res.status(404).json({ error: "Training nicht gefunden." });
  // Duplikat-Schutz wie beim Anlegen: kein anderes Training am selben Datum/Uhrzeit
  const clash = await db.get("SELECT id FROM trainings WHERE date = ? AND time = ? AND id != ?", [date, time, id]);
  if (clash) {
    return res.status(400).json({ error: "Es gibt bereits ein anderes Training an diesem Datum/Uhrzeit." });
  }
  await db.run(
    "UPDATE trainings SET date = ?, time = ?, ort = ?, note = ? WHERE id = ?",
    [date, time, ort, note, id]
  );
  const changes = diffText([
    ["Termin", fmtDateTime(existing.date, existing.time), fmtDateTime(date, time)],
    ["Ort", existing.ort, ort.trim()],
    ["Notiz", existing.note, note],
  ]);
  if (changes) {
    await logActivity(await actorOf(req), "verwaltung", `Training bearbeitet (${fmtDateTime(existing.date, existing.time)}): ${changes}`);
  }
  // Wurde der Zeitpunkt verschoben, sollen Erinnerung/Uebersicht fuer den NEUEN Termin wieder gesendet werden
  if (existing.date !== date || existing.time !== time) {
    await db.run("DELETE FROM notification_sent WHERE training_id = ?", [id]);
  }
  if (!existing.cancelled) try {
    await push.notifyTrainingChanged({
      before: existing,
      after: { id, date, time, ort, note, cancelled: 0 },
      actorId: req.playerId,
    });
  } catch (e) {
    console.error("Benachrichtigung (Änderung) fehlgeschlagen:", e);
  }
  res.json({ ok: true });
});

app.delete("/api/trainings/:id", requireLogin, requireAdmin, async (req, res) => {
  const old = await db.get("SELECT * FROM trainings WHERE id = ?", [Number(req.params.id)]);
  const respCount = old ? await db.get("SELECT COUNT(*) AS c FROM responses WHERE training_id = ?", [old.id]) : null;
  if (old) {
    await db.batch([
      ["DELETE FROM responses WHERE training_id = ?", [old.id]],
      ["DELETE FROM training_guests WHERE training_id = ?", [old.id]],
      ["DELETE FROM notification_sent WHERE training_id = ?", [old.id]],
      ["DELETE FROM trainings WHERE id = ?", [old.id]],
    ]);
    await logActivity(
      await actorOf(req),
      "verwaltung",
      `Training gelöscht: ${fmtDateTime(old.date, old.time)} Uhr, ${old.ort} (${respCount ? respCount.c : 0} Rückmeldungen mit entfernt)`
    );
    if (!old.cancelled) try {
      await push.notifyTrainingCancelled({ training: old, actorId: req.playerId });
    } catch (e) {
      console.error("Benachrichtigung (Absage) fehlgeschlagen:", e);
    }
  }
  res.json({ ok: true });
});

// Training absagen (bleibt mit Hinweis "Abgesagt" sichtbar, Rueckmeldungen bleiben erhalten) bzw. wieder ansetzen
app.post("/api/trainings/:id/cancel", requireLogin, requireAdmin, async (req, res) => {
  const t = await db.get("SELECT * FROM trainings WHERE id = ?", [Number(req.params.id)]);
  if (!t) return res.status(404).json({ error: "Training nicht gefunden." });
  const cancelled = req.body.cancelled !== false;
  const reason = cancelled ? str(req.body.reason, 200) || null : null;
  await db.run("UPDATE trainings SET cancelled = ?, cancel_reason = ? WHERE id = ?", [cancelled ? 1 : 0, reason, t.id]);
  if (cancelled !== !!t.cancelled) {
    await logActivity(
      await actorOf(req),
      "verwaltung",
      cancelled
        ? `Training abgesagt: ${fmtDateTime(t.date, t.time)} Uhr, ${t.ort}${reason ? ` – Grund: ${clip(reason, 120)}` : ""}`
        : `Training wieder angesetzt: ${fmtDateTime(t.date, t.time)} Uhr, ${t.ort}`
    );
    try {
      if (cancelled) await push.notifyTrainingCancelled({ training: t, actorId: req.playerId, reason });
      else await push.notifyTrainingChanged({ before: t, after: Object.assign({}, t, { cancelled: 0 }), actorId: req.playerId });
    } catch (e) {
      console.error("Benachrichtigung (Absage) fehlgeschlagen:", e);
    }
  }
  res.json({ ok: true });
});

app.post("/api/trainings/:id/rsvp", requireLogin, async (req, res) => {
  const trainingId = Number(req.params.id);
  const { status } = req.body;
  const reason = str(req.body.reason, 300);
  if (!["zusage", "vielleicht", "absage"].includes(status)) {
    return res.status(400).json({ error: "Ungueltiger Status." });
  }
  if ((status === "vielleicht" || status === "absage") && !reason) {
    return res.status(400).json({ error: "Bitte einen Grund angeben." });
  }
  const training = await db.get("SELECT id, date, time, ort, cancelled FROM trainings WHERE id = ?", [trainingId]);
  if (!training) return res.status(404).json({ error: "Training nicht gefunden." });
  if (training.cancelled) return res.status(400).json({ error: "Dieses Training ist abgesagt." });
  const prevResponse = await db.get("SELECT status, reason FROM responses WHERE training_id = ? AND player_id = ?", [trainingId, req.playerId]);

  const trainingStart = viennaDateTimeToUtc(training.date, training.time);
  const cutoff = new Date(trainingStart.getTime() - 60 * 60 * 1000); // 1 Stunde vorher
  if (Date.now() >= cutoff.getTime()) {
    return res.status(400).json({ error: "Die Abstimmung ist geschlossen (weniger als 1 Stunde bis Trainingsbeginn)." });
  }

  const cleanReason = reason || null;
  await db.run(
    `INSERT INTO responses (training_id, player_id, status, reason, updated_at)
     VALUES (?, ?, ?, ?, datetime('now'))
     ON CONFLICT(training_id, player_id)
     DO UPDATE SET status = excluded.status, reason = excluded.reason, updated_at = datetime('now')`,
    [trainingId, req.playerId, status, cleanReason]
  );
  const unchanged = prevResponse && prevResponse.status === status && (prevResponse.reason || null) === (cleanReason || null);
  if (!unchanged) {
    await logActivity(
      await actorOf(req),
      "rsvp",
      `${STATUS_LABEL[status]} für Training ${fmtDateTime(training.date, training.time)}` +
        (prevResponse && prevResponse.status !== status ? ` (vorher: ${STATUS_LABEL[prevResponse.status]})` : "") +
        (cleanReason ? ` – Grund: ${clip(cleanReason, 120)}` : ""),
      status
    );
  }
  res.json({ ok: true });
});

// Uebersicht: fuer ein Training genau sehen, wer zu-/abgesagt hat (inkl. Gruende) und welche Gaeste zugesagt haben.
app.get("/api/trainings/:id/overview", requireLogin, async (req, res) => {
  const trainingId = Number(req.params.id);
  const training = await db.get("SELECT id FROM trainings WHERE id = ?", [trainingId]);
  if (!training) return res.status(404).json({ error: "Training nicht gefunden." });

  // Ist "Gruende nur fuer Trainer" aktiv, bekommen normale Spieler Gruende anderer gar nicht erst
  // geliefert (nicht nur ausgeblendet) - den eigenen Grund sehen sie weiterhin.
  const isAdmin = !!req.player.is_admin;
  const settings = await readSettings();
  const hideOthersReasons = settings.reasonsTrainerOnly && !isAdmin;

  const players = await db.all("SELECT * FROM players ORDER BY name COLLATE NOCASE", []);
  const responses = await db.all("SELECT * FROM responses WHERE training_id = ?", [trainingId]);
  const guests = await db.all("SELECT * FROM training_guests WHERE training_id = ? ORDER BY name COLLATE NOCASE", [trainingId]);

  const byPlayer = {};
  responses.forEach((r) => { byPlayer[r.player_id] = r; });

  const groups = { zusage: [], vielleicht: [], absage: [], offen: [] };
  players.forEach((p) => {
    const r = byPlayer[p.id];
    const reasonVisible = !hideOthersReasons || p.id === req.playerId;
    const entry = { id: p.id, name: p.name, reason: r && reasonVisible ? r.reason : null };
    if (!r) groups.offen.push(entry);
    else groups[r.status].push(entry);
  });

  res.json({ groups, guests: guests.map((g) => ({ id: g.id, name: g.name })) });
});

// Trainer traegt eine Rueckmeldung stellvertretend fuer einen registrierten Spieler ein -
// z. B. wenn die Abstimmfrist (1 Stunde vor Trainingsbeginn) schon vorbei ist und der Spieler
// telefonisch absagt, oder um rueckwirkend etwas zu korrigieren. Bewusst OHNE die 1-Stunde-Sperre,
// die fuer die Selbst-Abstimmung der Spieler gilt (siehe /api/trainings/:id/rsvp) - das hier ist
// ausdruecklich der Weg, diese Sperre als Trainer zu umgehen.
app.post("/api/trainings/:id/rsvp-for/:playerId", requireLogin, requireAdmin, async (req, res) => {
  const trainingId = Number(req.params.id);
  const playerId = Number(req.params.playerId);
  const { status } = req.body;
  const reason = str(req.body.reason, 300);
  if (!["zusage", "vielleicht", "absage"].includes(status)) {
    return res.status(400).json({ error: "Ungueltiger Status." });
  }
  if ((status === "vielleicht" || status === "absage") && !reason) {
    return res.status(400).json({ error: "Bitte einen Grund angeben." });
  }
  const training = await db.get("SELECT id, date, time, cancelled FROM trainings WHERE id = ?", [trainingId]);
  if (!training) return res.status(404).json({ error: "Training nicht gefunden." });
  if (training.cancelled) return res.status(400).json({ error: "Dieses Training ist abgesagt." });
  const player = await db.get("SELECT id, name FROM players WHERE id = ?", [playerId]);
  if (!player) return res.status(404).json({ error: "Spieler nicht gefunden." });
  const prevResponse = await db.get("SELECT status, reason FROM responses WHERE training_id = ? AND player_id = ?", [trainingId, playerId]);

  const cleanReason = reason || null;
  await db.run(
    `INSERT INTO responses (training_id, player_id, status, reason, updated_at)
     VALUES (?, ?, ?, ?, datetime('now'))
     ON CONFLICT(training_id, player_id)
     DO UPDATE SET status = excluded.status, reason = excluded.reason, updated_at = datetime('now')`,
    [trainingId, playerId, status, cleanReason]
  );
  const unchangedByTrainer = prevResponse && prevResponse.status === status && (prevResponse.reason || null) === (cleanReason || null);
  if (!unchangedByTrainer) {
    await logActivity(
      await actorOf(req),
      "rsvp",
      `Trainer-Eintrag für ${player.name}: ${STATUS_LABEL[status]} für Training ${fmtDateTime(training.date, training.time)}` +
        (prevResponse && prevResponse.status !== status ? ` (vorher: ${STATUS_LABEL[prevResponse.status]})` : "") +
        (cleanReason ? ` – Grund: ${clip(cleanReason, 120)}` : ""),
      status
    );
  }

  res.json(Object.assign({ ok: true }, await countsFor(trainingId)));
});

// Rueckmeldung eines Spielers wieder entfernen (zurueck auf "offen")
app.delete("/api/trainings/:id/rsvp-for/:playerId", requireLogin, requireAdmin, async (req, res) => {
  const trainingId = Number(req.params.id);
  const playerId = Number(req.params.playerId);
  const row = await db.get(
    `SELECT r.status, p.name, t.date, t.time FROM responses r JOIN players p ON p.id = r.player_id
     JOIN trainings t ON t.id = r.training_id WHERE r.training_id = ? AND r.player_id = ?`,
    [trainingId, playerId]
  );
  if (row) {
    await db.run("DELETE FROM responses WHERE training_id = ? AND player_id = ?", [trainingId, playerId]);
    await logActivity(
      await actorOf(req),
      "rsvp",
      `Trainer-Eintrag für ${row.name}: Rückmeldung entfernt für Training ${fmtDateTime(row.date, row.time)} (vorher: ${STATUS_LABEL[row.status]})`
    );
  }
  res.json(Object.assign({ ok: true }, await countsFor(trainingId)));
});

// Aktuelle Zaehler gleich mitliefern: das Frontend bleibt ohne zweiten Aufruf richtig
async function countsFor(trainingId) {
  const rows = await db.all(`${COUNTS_SQL} WHERE r.training_id = ? GROUP BY r.training_id, r.status`, [trainingId]);
  const of = (st) => { const x = rows.find((r) => r.status === st); return x ? Number(x.c) : 0; };
  return { zusageCount: of("zusage"), vielleichtCount: of("vielleicht"), absageCount: of("absage") };
}

// ---------- Gastspieler pro Training (nur Zusage, kein eigener Login) ----------

app.post("/api/trainings/:id/guests", requireLogin, requireAdmin, async (req, res) => {
  const trainingId = Number(req.params.id);
  const name = str(req.body.name, 60);
  if (!name) return res.status(400).json({ error: "Bitte einen Namen angeben." });
  const training = await db.get("SELECT id, date, time FROM trainings WHERE id = ?", [trainingId]);
  if (!training) return res.status(404).json({ error: "Training nicht gefunden." });
  const result = await db.run(
    "INSERT INTO training_guests (training_id, name) VALUES (?, ?)",
    [trainingId, name]
  );
  await logActivity(await actorOf(req), "verwaltung", `Gastspieler hinzugefügt: ${clip(name, 40)} (Training ${fmtDateTime(training.date, training.time)})`);
  res.json({ id: Number(result.lastInsertRowid) });
});

app.delete("/api/trainings/:id/guests/:guestId", requireLogin, requireAdmin, async (req, res) => {
  const guest = await db.get(
    `SELECT g.name, t.date, t.time FROM training_guests g JOIN trainings t ON t.id = g.training_id
     WHERE g.id = ? AND g.training_id = ?`,
    [Number(req.params.guestId), Number(req.params.id)]
  );
  if (guest) {
    await logActivity(await actorOf(req), "verwaltung", `Gastspieler entfernt: ${clip(guest.name, 40)} (Training ${fmtDateTime(guest.date, guest.time)})`);
  }
  await db.run(
    "DELETE FROM training_guests WHERE id = ? AND training_id = ?",
    [Number(req.params.guestId), Number(req.params.id)]
  );
  res.json({ ok: true });
});

// ---------- Statistik ----------

app.get("/api/stats", requireLogin, async (req, res) => {
  const players = await db.all("SELECT * FROM players ORDER BY name COLLATE NOCASE", []);
  let trainings = await db.all("SELECT * FROM trainings WHERE cancelled = 0", []); // abgesagte zaehlen nicht
  const responses = await db.all("SELECT * FROM responses", []);

  // Saison-Eingrenzung: per ?seasonId=<id> eine bestimmte Saison anzeigen, per ?all=1
  // ausdruecklich alle Trainings ueber alle Saisonen hinweg. Ohne Angabe: automatisch die
  // Saison, in der "heute" liegt - falls keine definiert ist (z. B. Verein hat noch keine
  // Saisonen angelegt, oder gerade Sommerpause zwischen zwei Saisonen), faellt es auf
  // "alle Trainings" zurueck, damit die Statistik nie einfach leer/verwirrend wird.
  let activeSeason = null;
  if (req.query.all !== "1") {
    const seasons = await db.all("SELECT * FROM seasons", []);
    if (req.query.seasonId) {
      activeSeason = seasons.find((s) => s.id === Number(req.query.seasonId)) || null;
    } else {
      const todayStr = todayInVienna();
      activeSeason = findCurrentSeason(seasons, todayStr);
    }
    if (activeSeason) {
      trainings = trainings.filter((t) => t.date >= activeSeason.start_date && t.date <= activeSeason.end_date);
    }
  }

  const trainingIds = new Set(trainings.map((t) => t.id));
  const trainingCount = trainings.length;
  const scopedResponses = responses.filter((r) => trainingIds.has(r.training_id));

  // Die Quote soll nur auf Basis der bereits stattgefundenen (oder laufenden) Trainings
  // berechnet werden, nicht auf Basis aller inkl. zukuenftiger - sonst wuerde ein noch
  // bevorstehendes, unbeantwortetes Training die Quote kuenstlich nach unten ziehen.
  const now = Date.now();
  const pastTrainingIds = new Set(
    trainings
      .filter((t) => viennaDateTimeToUtc(t.date, t.time).getTime() <= now)
      .map((t) => t.id)
  );
  const pastTrainingCount = pastTrainingIds.size;

  const rows = players.map((p) => {
    // Wichtig: ALLE Spalten (nicht nur die Quote) beziehen sich einheitlich nur auf die
    // bereits stattgefundenen Trainings dieser Saison - sonst waeren "Zusagen" (inkl.
    // zukuenftiger, geplanter Trainings) und "Quote" (nur bisherige) nicht mehr direkt
    // gegeneinander nachvollziehbar, was genau zu Verwirrung fuehrt.
    const minePast = scopedResponses.filter((r) => r.player_id === p.id && pastTrainingIds.has(r.training_id));
    const zusagen = minePast.filter((r) => r.status === "zusage").length;
    const vielleicht = minePast.filter((r) => r.status === "vielleicht").length;
    const absagen = minePast.filter((r) => r.status === "absage").length;
    const offen = pastTrainingCount - zusagen - vielleicht - absagen;
    const quote = pastTrainingCount > 0 ? Math.round((zusagen / pastTrainingCount) * 100) : 0;

    // Tag-fuer-Tag-Uebersicht: pro bereits stattgefundenem Training der Status dieses Spielers
    // (oder null = keine Antwort gegeben) - fuer die scrollbare Matrix-Ansicht im Frontend.
    const byTraining = {};
    minePast.forEach((r) => { byTraining[r.training_id] = r.status; });

    return { id: p.id, name: p.name, zusagen, vielleicht, absagen, offen: Math.max(offen, 0), quote, byTraining };
  });
  rows.sort((a, b) => b.zusagen - a.zusagen || a.absagen - b.absagen);

  // Spalten fuer die Matrix: nur bereits stattgefundene Trainings, neuestes zuerst (wie im
  // Trainings-Tab ueblich chronologisch, hier aber bewusst umgekehrt, damit die aktuellsten
  // Ergebnisse beim Oeffnen sofort sichtbar sind, ohne erst nach rechts scrollen zu muessen).
  const pastTrainingsSorted = trainings
    .filter((t) => pastTrainingIds.has(t.id))
    .sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time))
    .map((t) => ({ id: t.id, date: t.date, time: t.time }));

  res.json({
    trainingCount,
    pastTrainingCount,
    pastTrainings: pastTrainingsSorted,
    rows,
    seasonName: activeSeason ? activeSeason.name : null,
  });
});

// ---------- Spielplan (von Trainern gepflegt, inkl. Logos & Schiedsrichter) ----------
//
// Ein automatischer Abruf von fan.at wurde ausprobiert, ist aber technisch nicht zuverlaessig
// moeglich: die Seite laedt ihre Inhalte erst per JavaScript im Browser nach, das kann ein
// normaler Server-Abruf grundsaetzlich nicht sehen (keine Struktur-Aenderung, sondern eine
// technische Grenze). Deshalb bewusst einfach gehalten: Trainer tragen die Spiele von Hand ein
// (auch als Sammel-Import moeglich, siehe Frontend "Saison-Vorlage importieren").

function publicMatch(row) {
  return {
    id: row.id,
    opponent: row.opponent,
    opponentLogoUrl: row.opponent_logo_url,
    date: row.date,
    time: cleanTime(row.time) || row.time, // aeltere Eintraege wie "9:00" werden sonst nirgends angezeigt
    isHome: !!row.is_home,
    ort: row.ort,
    referee: row.referee,
    round: row.round,
    note: row.note,
    fromOefb: !!row.external_id,
  };
}

app.get("/api/matches", requireLogin, async (req, res) => {
  const rows = await db.all("SELECT * FROM matches ORDER BY date, time", []);
  res.json({ matches: rows.map(publicMatch) });
});

function cleanMatch(body) {
  const b = body && typeof body === "object" ? body : {};
  return {
    opponent: str(b.opponent, 80),
    opponentLogoUrl: cleanUrl(b.opponentLogoUrl),
    date: cleanDate(b.date),
    time: cleanTime(b.time),
    isHome: cleanBool(b.isHome) ? 1 : 0,
    ort: str(b.ort, 120) || null,
    referee: str(b.referee, 80) || null,
    round: str(b.round, 60) || null,
    note: str(b.note, 300) || null,
  };
}
const INSERT_MATCH = `INSERT OR IGNORE INTO matches
   (opponent, opponent_logo_url, date, time, is_home, ort, referee, round, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`;
const matchArgs = (m) => [m.opponent, m.opponentLogoUrl, m.date, m.time, m.isHome, m.ort, m.referee, m.round, m.note];

app.post("/api/matches", requireLogin, requireAdmin, async (req, res) => {
  const m = cleanMatch(req.body);
  if (!m.opponent || !m.date || !m.time) {
    return res.status(400).json({ error: "Bitte Gegner, Datum und Uhrzeit angeben." });
  }
  const result = await db.run(INSERT_MATCH, matchArgs(m));
  const inserted = result.rowsAffected > 0;
  if (inserted && req.headers["x-log-batch"] !== "1") {
    await logActivity(await actorOf(req), "verwaltung", `Spiel angelegt: ${matchLabel({ is_home: m.isHome, opponent: m.opponent, date: m.date, time: m.time })}`);
  }
  res.json({ ok: true, inserted });
});

// Mehrere Spiele auf einmal (JSON-Liste). Ungueltige Eintraege werden mit ihrer Nummer zurueckgemeldet.
app.post("/api/matches/import", requireLogin, requireAdmin, async (req, res) => {
  const list = Array.isArray(req.body.matches) ? req.body.matches : [];
  if (list.length === 0) return res.status(400).json({ error: "Die Liste ist leer." });
  if (list.length > 100) return res.status(400).json({ error: "Höchstens 100 Spiele auf einmal." });
  const valid = [];
  const invalid = [];
  list.forEach((item, i) => {
    const m = cleanMatch(item);
    const missing = [];
    if (!m.opponent) missing.push("opponent");
    if (!m.date) missing.push("date");
    if (!m.time) missing.push("time");
    if (!item || typeof item !== "object" || item.isHome === undefined) missing.push("isHome");
    if (missing.length) invalid.push({ nr: i + 1, fields: missing });
    else valid.push(m);
  });
  let created = 0;
  if (valid.length) {
    const results = await db.batch(valid.map((m) => [INSERT_MATCH, matchArgs(m)]));
    created = results.reduce((n, r) => n + Number(r.rowsAffected), 0);
  }
  const skipped = valid.length - created;
  if (created > 0) {
    await logActivity(
      await actorOf(req),
      "verwaltung",
      `Spielplan importiert: ${created} Spiele hinzugefügt` + (skipped ? `, ${skipped} bereits vorhanden übersprungen` : "") + (invalid.length ? `, ${invalid.length} ungültig` : "")
    );
  }
  res.json({ created, skipped, invalid });
});

app.put("/api/matches/:id", requireLogin, requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  const m = cleanMatch(req.body);
  if (!m.opponent || !m.date || !m.time) {
    return res.status(400).json({ error: "Bitte Gegner, Datum und Uhrzeit angeben." });
  }
  const existing = await db.get("SELECT * FROM matches WHERE id = ?", [id]);
  if (!existing) return res.status(404).json({ error: "Spiel nicht gefunden." });
  try {
    await db.run(
      `UPDATE matches SET opponent = ?, opponent_logo_url = ?, date = ?, time = ?,
         is_home = ?, ort = ?, referee = ?, round = ?, note = ? WHERE id = ?`,
      [...matchArgs(m), id]
    );
  } catch (e) {
    if (!/unique/i.test(String(e && e.message))) throw e;
    return res.status(400).json({ error: "Konnte Spiel nicht speichern (evtl. gibt es dieses Datum/Uhrzeit/Gegner schon)." });
  }
  const changes = diffText([
    ["Gegner", existing.opponent, m.opponent],
    ["Termin", fmtDateTime(existing.date, existing.time), fmtDateTime(m.date, m.time)],
    ["Heim/Auswärts", existing.is_home ? "Heim" : "Auswärts", m.isHome ? "Heim" : "Auswärts"],
    ["Ort", existing.ort, m.ort],
    ["Schiedsrichter", existing.referee, m.referee],
    ["Runde", existing.round, m.round],
    ["Notiz", existing.note, m.note],
    ["Logo-Link", existing.opponent_logo_url, m.opponentLogoUrl],
  ]);
  if (changes) await logActivity(await actorOf(req), "verwaltung", `Spiel bearbeitet (${matchLabel(existing)}): ${changes}`);
  res.json({ ok: true });
});

app.delete("/api/matches/:id", requireLogin, requireAdmin, async (req, res) => {
  const old = await db.get("SELECT * FROM matches WHERE id = ?", [Number(req.params.id)]);
  if (old && old.external_id) await oefb.ignoreGame(String(old.external_id)); // sonst kaeme es beim naechsten Abgleich wieder
  await db.run("DELETE FROM matches WHERE id = ?", [Number(req.params.id)]);
  if (old) await logActivity(await actorOf(req), "verwaltung", `Spiel gelöscht: ${matchLabel(old)}`);
  res.json({ ok: true });
});

// ---------- Spielplan vom ÖFB (Kalender-Abo, siehe oefb.js) ----------

function syncText(r) {
  const parts = [
    r.added && `${r.added} neu`,
    r.adopted && `${r.adopted} vorhandene übernommen`,
    r.changed && `${r.changed} geändert`,
    r.removed && `${r.removed} entfernt`,
  ].filter(Boolean);
  if (!parts.length) return null;
  const details = r.details.slice(0, 4).map((d) =>
    d.kind === "moved"
      ? `${d.opponent}: ${fmtDateTime(...d.from)} → ${fmtDateTime(...d.to)}`
      : `${d.opponent} entfernt (${fmtDateTime(...d.from)})`
  );
  return `Spielplan vom ÖFB abgeglichen: ${parts.join(", ")}${details.length ? ` – ${details.join("; ")}` : ""}`;
}

async function runSync(res, actor, work) {
  try {
    const r = await work();
    const text = r && syncText(r);
    if (text) await logActivity(actor, "verwaltung", text);
    return res.json({ result: r ? { added: r.added, adopted: r.adopted, changed: r.changed, removed: r.removed } : null, state: oefb.publicState(await oefb.readState()) });
  } catch (e) {
    if (!(e instanceof oefb.UserError)) throw e;
    return res.status(400).json({ error: e.message });
  }
}

app.get("/api/oefb", requireLogin, requireAdmin, async (req, res) => {
  res.json({ state: oefb.publicState(await oefb.readState()) });
});
// { url } = verbinden oder Link aendern, { auto: true } = nur wenn faellig, {} = jetzt abgleichen
app.post("/api/oefb/sync", requireLogin, requireAdmin, async (req, res) => {
  const url = typeof req.body.url === "string" ? req.body.url : undefined;
  await runSync(res, await actorOf(req), () => oefb.sync({ url, auto: !!req.body.auto }));
});
// Reserveweg: Trainer hat die Kalenderdatei selbst heruntergeladen
app.post("/api/oefb/file", requireLogin, requireAdmin, async (req, res) => {
  await runSync(res, await actorOf(req), () => oefb.applyCalendar(String(req.body.text || "")));
});
app.delete("/api/oefb", requireLogin, requireAdmin, async (req, res) => {
  await oefb.writeState({ url: "", team: "", lastTry: null, lastOk: null, error: "", ignored: [] });
  await logActivity(await actorOf(req), "verwaltung", "Verbindung zum ÖFB-Spielplan getrennt");
  res.json({ state: oefb.publicState(await oefb.readState()) });
});

// ---------- Protokoll (nur Trainer) ----------

// Sammel-Eintrag fuer Serientermine / Spiel-Import: das Frontend legt viele Eintraege einzeln an
// (mit Header X-Log-Batch) und meldet am Ende nur das Ergebnis - sonst waere das Protokoll voller Einzelzeilen.
app.post("/api/log/batch", requireLogin, requireAdmin, async (req, res) => {
  const { kind, count, skipped, invalid, from, to, time, ort } = req.body || {};
  const n = Math.max(0, Math.min(1000, Number(count) || 0));
  const sk = Math.max(0, Math.min(1000, Number(skipped) || 0));
  const inv = Math.max(0, Math.min(1000, Number(invalid) || 0));
  let text = null;
  if (kind === "series") {
    text =
      `Serientermine angelegt: ${n} Trainings` +
      (from && to ? ` (${fmtDate(from)} – ${fmtDate(to)}` + (time ? `, ${clip(time, 5)} Uhr` : "") + (ort ? `, ${clip(ort, 40)}` : "") + ")" : "") +
      (sk ? `, ${sk} bereits vorhanden übersprungen` : "");
  } else if (kind === "match-import") {
    text = `Spielplan importiert: ${n} Spiele hinzugefügt` + (sk ? `, ${sk} bereits vorhanden übersprungen` : "") + (inv ? `, ${inv} ungültig` : "");
  }
  if (!text) return res.status(400).json({ error: "Unbekannte Art von Sammel-Eintrag." });
  await logActivity(await actorOf(req), "verwaltung", text);
  res.json({ ok: true });
});

app.get("/api/log", requireLogin, requireAdmin, async (req, res) => {
  await pruneLog();
  const rows = await db.all(
    "SELECT id, created_at, actor_name, category, tag, text FROM activity_log ORDER BY id DESC LIMIT 1500",
    []
  );
  res.json({
    retentionDays: LOG_RETENTION_DAYS,
    entries: rows.map((r) => ({
      id: r.id,
      createdAt: String(r.created_at).replace(" ", "T") + "Z", // in der DB steht UTC
      actor: r.actor_name || null,
      category: r.category,
      tag: r.tag || null,
      text: req.lang === "en" ? i18n.translateLog(r.text) : r.text,
    })),
  });
});

// Sprache des Spielers merken (de/en) - Benachrichtigungen kommen in dieser Sprache an
app.post("/api/lang", requireLogin, async (req, res) => {
  const lang = (req.body || {}).lang;
  if (lang !== "de" && lang !== "en") return res.status(400).json({ error: "Ungültige Sprache." });
  await db.run("UPDATE players SET lang = ? WHERE id = ?", [lang, req.playerId]);
  res.json({ ok: true, lang });
});

// ---------- Benachrichtigungen ----------

const PREF_COLUMNS = { reminder: "pref_reminder", change: "pref_change", summary: "pref_summary" };

async function readPrefs(playerId) {
  const row = await db.get("SELECT pref_reminder, pref_change, pref_summary FROM notify_prefs WHERE player_id = ?", [playerId]);
  return {
    reminder: row ? !!row.pref_reminder : true,
    change: row ? !!row.pref_change : true,
    summary: row ? !!row.pref_summary : true,
  };
}

// Fuer jeden angemeldeten Spieler: Ist die Funktion nutzbar, welcher Schluessel, welche Arten sind eingeschaltet, eigene Schalter
app.get("/api/push/config", requireLogin, async (req, res) => {
  const cfg = await push.readConfig();
  const isAdmin = !!req.player.is_admin;
  const types = { reminder: cfg.reminder.enabled, change: cfg.change.enabled, summary: cfg.summary.enabled && isAdmin };
  const vapid = await push.getVapid();
  res.json({
    available: !!vapid && (types.reminder || types.change || types.summary),
    publicKey: vapid ? vapid.publicKey : null,
    types,
    isAdmin,
    prefs: await readPrefs(req.playerId),
  });
});

app.post("/api/push/subscribe", requireLogin, async (req, res) => {
  const sub = (req.body || {}).subscription;
  if (!sub || typeof sub.endpoint !== "string" || !sub.keys || !sub.keys.p256dh || !sub.keys.auth) {
    return res.status(400).json({ error: "Ungültige Anmeldung für Benachrichtigungen." });
  }
  if (sub.endpoint.length > 1000) return res.status(400).json({ error: "Ungültige Anmeldung für Benachrichtigungen." });
  // Die App meldet das Geraet bei jedem Start still erneut an - protokolliert wird nur ein wirklich neues Geraet
  // (oder ein Wechsel des Besitzers auf demselben Geraet)
  const existing = await db.get("SELECT player_id FROM push_subscriptions WHERE endpoint = ?", [sub.endpoint]);
  const isNewForPlayer = !existing || existing.player_id !== req.playerId;
  // Pro Geraet (endpoint) genau ein Eintrag - meldet sich auf demselben Geraet jemand anderes an, wechselt der Besitzer
  await db.run(
    `INSERT INTO push_subscriptions (player_id, endpoint, p256dh, auth) VALUES (?, ?, ?, ?)
     ON CONFLICT(endpoint) DO UPDATE SET player_id = excluded.player_id, p256dh = excluded.p256dh, auth = excluded.auth`,
    [req.playerId, sub.endpoint, sub.keys.p256dh, sub.keys.auth]
  );
  await db.run("INSERT OR IGNORE INTO notify_prefs (player_id) VALUES (?)", [req.playerId]);
  if (isNewForPlayer) await logActivity(await actorOf(req), "konto", "Benachrichtigungen auf einem Gerät eingeschaltet");
  res.json({ ok: true });
});

app.post("/api/push/unsubscribe", requireLogin, async (req, res) => {
  const { endpoint } = req.body || {};
  if (typeof endpoint !== "string") return res.status(400).json({ error: "Ungültige Anfrage." });
  const r = await db.run("DELETE FROM push_subscriptions WHERE endpoint = ? AND player_id = ?", [endpoint, req.playerId]);
  if (r.rowsAffected > 0) await logActivity(await actorOf(req), "konto", "Benachrichtigungen auf einem Gerät ausgeschaltet");
  res.json({ ok: true });
});

app.post("/api/push/prefs", requireLogin, async (req, res) => {
  const body = req.body || {};
  await db.run("INSERT OR IGNORE INTO notify_prefs (player_id) VALUES (?)", [req.playerId]);
  for (const kind of Object.keys(PREF_COLUMNS)) {
    if (body[kind] !== undefined) {
      await db.run(`UPDATE notify_prefs SET ${PREF_COLUMNS[kind]} = ? WHERE player_id = ?`, [body[kind] ? 1 : 0, req.playerId]);
    }
  }
  res.json({ ok: true, prefs: await readPrefs(req.playerId) });
});

// Trainer: Einstellungen lesen/aendern (ein/aus, Vorlaufzeit, Texte)
app.get("/api/notifications/config", requireLogin, requireAdmin, async (req, res) => {
  res.json({
    config: await push.readConfig(),
    defaults: push.DEFAULTS,
    placeholders: push.PLACEHOLDERS,
    status: await push.getStatus(),
    available: push.isAvailable(),
  });
});

app.post("/api/notifications/config", requireLogin, requireAdmin, async (req, res) => {
  const { clean, error } = push.validatePatch(req.body || {});
  if (error) return res.status(400).json({ error });
  const before = await push.readConfig();
  const after = await push.saveConfig(clean);
  const LABEL = { reminder: "Erinnerung", change: "Änderung", summary: "Zusagen-Übersicht" };
  const changes = [];
  for (const kind of Object.keys(clean)) {
    for (const key of Object.keys(clean[kind])) {
      if (JSON.stringify(before[kind][key]) === JSON.stringify(after[kind][key])) continue;
      if (key === "enabled") changes.push(`${LABEL[kind]} ${after[kind][key] ? "eingeschaltet" : "ausgeschaltet"}`);
      else if (key === "hoursBefore") changes.push(`${LABEL[kind]}: Vorlaufzeit ${before[kind][key]} → ${after[kind][key]} Std.`);
      else changes.push(`${LABEL[kind]}: Text geändert`);
    }
  }
  if (changes.length) await logActivity(await actorOf(req), "verwaltung", `Benachrichtigungen: ${changes.join("; ")}`);
  res.json({ ok: true, config: after });
});

app.post("/api/notifications/test", requireLogin, requireAdmin, async (req, res) => {
  const result = await push.sendTest(req.playerId, (req.body || {}).kind, req.lang);
  if (result.error) return res.status(400).json({ error: result.error });
  res.json(result);
});

// Wird regelmaessig von aussen aufgerufen (Vercel-Cron taeglich, besser: externer Dienst alle 10-15 Minuten).
// Oeffentlich erreichbar, aber harmlos: es wird nur gesendet, was gerade faellig ist, und jede Benachrichtigung
// hoechstens einmal pro Training. Ohne Aufruf von aussen gibt es keine zeitgesteuerten Benachrichtigungen.
async function handleTick(req, res) {
  // Spielplan mitaktualisieren (hoechstens alle 6 Stunden); ein Fehler dort darf die Benachrichtigungen nie aufhalten
  try {
    const r = await oefb.sync({ auto: true });
    const text = r && syncText(r);
    if (text) await logActivity({ id: null, name: "System" }, "verwaltung", text);
  } catch (e) {
    console.error("ÖFB-Abgleich fehlgeschlagen:", e && e.message);
  }
  try {
    res.json(await push.tick());
  } catch (e) {
    console.error("Tick fehlgeschlagen:", e);
    res.status(500).json({ error: "Tick fehlgeschlagen." });
  }
}
app.get("/api/cron/tick", handleTick);
app.post("/api/cron/tick", handleTick);

app.use("/api", (req, res) => res.status(404).json({ error: "Unbekannte Adresse." }));

// Letztes Netz: unerwartete Fehler werden protokolliert und sauber beantwortet, statt die Anfrage haengen zu lassen
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err && err.type === "entity.parse.failed") return res.status(400).json({ error: "Ungültige Anfrage." });
  console.error("Unerwarteter Fehler:", req.method, req.path, err);
  res.status(500).json({ error: "Da ist etwas schiefgelaufen. Bitte noch einmal versuchen." });
});

module.exports = app;
