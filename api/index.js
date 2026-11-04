const express = require("express");
const bcrypt = require("bcryptjs");
const db = require("../db");
const auth = require("../auth");
const push = require("../push");
const i18n = require("../i18n-server");

const app = express();
app.use(express.json());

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
  try {
    await db.initSchema();
    next();
  } catch (e) {
    console.error("Datenbank-Fehler:", e);
    res.status(500).json({ error: "Datenbank ist gerade nicht erreichbar." });
  }
});

// ---------- Hilfsfunktionen ----------

async function requireLogin(req, res, next) {
  const playerId = auth.getPlayerIdFromReq(req);
  if (!playerId) return res.status(401).json({ error: "Nicht angemeldet." });
  req.playerId = playerId;
  next();
}

async function requireAdmin(req, res, next) {
  const p = await db.get("SELECT is_admin FROM players WHERE id = ?", [req.playerId]);
  if (!p || !p.is_admin) return res.status(403).json({ error: "Nur fuer Trainer verfuegbar." });
  next();
}

function publicPlayer(row) {
  return { id: row.id, name: row.name, email: row.email, isAdmin: !!row.is_admin, lang: row.lang === "en" ? "en" : "de" };
}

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
  if (!req || !req.playerId) return { id: null, name: null };
  try {
    const p = await db.get("SELECT name FROM players WHERE id = ?", [req.playerId]);
    return { id: req.playerId, name: p ? p.name : null };
  } catch (e) {
    return { id: req.playerId, name: null };
  }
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

// Der Vercel-Server laeuft intern in UTC, Trainingszeiten sind aber als Wiener Ortszeit
// gemeint. Diese Funktion rechnet "Datum + Uhrzeit in Wien" in den tatsaechlichen
// UTC-Zeitpunkt um (beruecksichtigt Sommer-/Winterzeit automatisch).
function viennaDateTimeToUtc(dateStr, timeStr) {
  const naive = new Date(`${dateStr}T${timeStr}:00Z`);
  const fmt = new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Vienna", timeZoneName: "shortOffset" });
  const part = fmt.formatToParts(naive).find((p) => p.type === "timeZoneName");
  const match = part && part.value.match(/GMT([+-]\d+)/);
  const offsetHours = match ? parseInt(match[1], 10) : 1;
  return new Date(naive.getTime() - offsetHours * 3600 * 1000);
}

// ---------- Auth ----------

app.post("/api/register", async (req, res) => {
  const { name, email, password, clubWord } = req.body || {};
  // Vereinswort zuerst pruefen: Fremde erfahren so nicht einmal, ob eine E-Mail schon registriert ist.
  const requiredWord = await readClubWord();
  if (requiredWord && normalizeWord(clubWord) !== normalizeWord(requiredWord)) {
    await logActivity(
      { id: null, name: null },
      "konto",
      `Registrierung mit falschem Vereinswort versucht (Name: ${clip(name, 40) || "–"}, E-Mail: ${clip(email, 60) || "–"})`
    );
    return res.status(403).json({ error: "Das Vereinswort stimmt nicht. Bitte beim Trainer nachfragen." });
  }
  if (!name || !name.trim() || !email || !email.includes("@") || !password || password.length < 6) {
    return res.status(400).json({ error: "Bitte Name, gueltige E-Mail und ein Passwort mit mind. 6 Zeichen angeben." });
  }
  const cleanEmail = email.trim().toLowerCase();
  const existing = await db.get("SELECT id FROM players WHERE email = ?", [cleanEmail]);
  if (existing) return res.status(409).json({ error: "Diese E-Mail ist bereits registriert." });

  const countRow = await db.get("SELECT COUNT(*) AS c FROM players", []);
  const isFirst = countRow.c === 0;
  const hash = bcrypt.hashSync(password, 10);
  const result = await db.run(
    "INSERT INTO players (name, email, password_hash, is_admin) VALUES (?, ?, ?, ?)",
    [name.trim(), cleanEmail, hash, isFirst ? 1 : 0]
  );
  const playerId = Number(result.lastInsertRowid);
  auth.setAuthCookie(res, playerId);
  if (req.lang === "en") await db.run("UPDATE players SET lang = 'en' WHERE id = ?", [playerId]);
  const player = await db.get("SELECT * FROM players WHERE id = ?", [playerId]);
  await logActivity({ id: playerId, name: player.name }, "konto", isFirst ? "Neu registriert (erster Spieler, automatisch Trainer)" : "Neu registriert");
  res.json({ player: publicPlayer(player) });
});

app.post("/api/login", async (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) return res.status(400).json({ error: "Bitte E-Mail und Passwort angeben." });
  const player = await db.get("SELECT * FROM players WHERE email = ?", [email.trim().toLowerCase()]);
  if (!player || !bcrypt.compareSync(password, player.password_hash)) {
    await logActivity({ id: null, name: null }, "konto", `Fehlgeschlagene Anmeldung (E-Mail: ${clip(email, 60)})`);
    return res.status(401).json({ error: "E-Mail oder Passwort ist falsch." });
  }
  auth.setAuthCookie(res, player.id);
  await logActivity({ id: player.id, name: player.name }, "konto", "Angemeldet");
  res.json({ player: publicPlayer(player) });
});

app.post("/api/logout", async (req, res) => {
  const pid = auth.getPlayerIdFromReq(req);
  if (pid) await logActivity(await actorOf({ playerId: pid }), "konto", "Abgemeldet");
  auth.clearAuthCookie(res);
  res.json({ ok: true });
});

app.get("/api/me", async (req, res) => {
  const playerId = auth.getPlayerIdFromReq(req);
  if (!playerId) return res.json({ player: null });
  const player = await db.get("SELECT * FROM players WHERE id = ?", [playerId]);
  if (!player) return res.json({ player: null });
  res.json({ player: publicPlayer(player) });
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
  const me = await db.get("SELECT is_admin FROM players WHERE id = ?", [req.playerId]);
  if (me && me.is_admin) settings.clubWord = await readClubWord(); // nur Trainer sehen das Wort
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
  const todayStr = new Date().toISOString().slice(0, 10);
  const current = findCurrentSeason(seasons, todayStr);
  res.json({
    seasons: seasons.map((s) => ({ id: s.id, name: s.name, startDate: s.start_date, endDate: s.end_date })),
    currentSeasonId: current ? current.id : null,
  });
});

app.post("/api/seasons", requireLogin, requireAdmin, async (req, res) => {
  const { name, startDate, endDate } = req.body || {};
  if (!name || !name.trim() || !startDate || !endDate) {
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
  const { name, startDate, endDate } = req.body || {};
  if (!name || !name.trim() || !startDate || !endDate) {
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
  res.json({ ok: true });
});

// Spieler loeschen - z. B. bei vergessenem Passwort (Spieler kann sich danach mit
// derselben oder einer anderen E-Mail neu registrieren) oder wenn jemand den Verein
// verlassen hat. Ein Admin kann sich nicht selbst loeschen (Schutz vor versehentlichem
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
  await db.run("DELETE FROM push_subscriptions WHERE player_id = ?", [id]);
  await db.run("DELETE FROM notify_prefs WHERE player_id = ?", [id]);
  await db.run("DELETE FROM players WHERE id = ?", [id]);
  await logActivity(await actorOf(req), "verwaltung", `Spieler gelöscht: ${p.name} (${respCount ? respCount.c : 0} Rückmeldungen mit entfernt)`);
  res.json({ ok: true });
});

// ---------- Trainings ----------

app.get("/api/trainings", requireLogin, async (req, res) => {
  const trainings = await db.all("SELECT * FROM trainings ORDER BY date, time", []);
  const responses = await db.all("SELECT * FROM responses", []);
  const guests = await db.all("SELECT * FROM training_guests ORDER BY name COLLATE NOCASE", []);

  const result = trainings.map((t) => {
    const myResp = responses.find((r) => r.training_id === t.id && r.player_id === req.playerId);
    const guestsForTraining = guests
      .filter((g) => g.training_id === t.id)
      .map((g) => ({ id: g.id, name: g.name }));
    // Kompakte Zaehler fuer die Schnellansicht (Daumen hoch/runter) direkt mitliefern, damit
    // sie ohne Extra-Abruf sofort sichtbar sind - die Detailnamen gibt es weiterhin nur ueber
    // "Uebersicht anzeigen" (/api/trainings/:id/overview).
    const trainingResponses = responses.filter((r) => r.training_id === t.id);
    const zusageCount = trainingResponses.filter((r) => r.status === "zusage").length;
    const vielleichtCount = trainingResponses.filter((r) => r.status === "vielleicht").length;
    const absageCount = trainingResponses.filter((r) => r.status === "absage").length;
    return {
      id: t.id,
      date: t.date,
      time: t.time,
      ort: t.ort,
      note: t.note,
      myStatus: myResp ? myResp.status : null,
      myReason: myResp ? myResp.reason : null,
      guests: guestsForTraining,
      zusageCount,
      vielleichtCount,
      absageCount,
    };
  });
  res.json({ trainings: result });
});

app.post("/api/trainings", requireLogin, requireAdmin, async (req, res) => {
  const { date, time, ort, note } = req.body || {};
  if (!date || !time || !ort || !ort.trim()) {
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
    [date, time, ort.trim(), (note || "").trim() || null]
  );
  // Bei Serientermine-Anlage (Header X-Log-Batch) schreibt das Frontend am Ende EINEN Sammel-Eintrag.
  if (req.headers["x-log-batch"] !== "1") {
    await logActivity(await actorOf(req), "verwaltung", `Training angelegt: ${fmtDateTime(date, time)} Uhr, ${ort.trim()}`);
  }
  res.json({ id: Number(result.lastInsertRowid), inserted: true });
});

app.put("/api/trainings/:id", requireLogin, requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  const { date, time, ort, note } = req.body || {};
  if (!date || !time || !ort || !ort.trim()) {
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
    [date, time, ort.trim(), (note || "").trim() || null, id]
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
  try {
    await push.notifyTrainingChanged({
      before: existing,
      after: { id, date, time, ort: ort.trim(), note: (note || "").trim() || null },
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
  await db.run("DELETE FROM trainings WHERE id = ?", [Number(req.params.id)]);
  if (old) {
    await logActivity(
      await actorOf(req),
      "verwaltung",
      `Training gelöscht: ${fmtDateTime(old.date, old.time)} Uhr, ${old.ort} (${respCount ? respCount.c : 0} Rückmeldungen mit entfernt)`
    );
    try {
      await push.notifyTrainingCancelled({ training: old, actorId: req.playerId });
    } catch (e) {
      console.error("Benachrichtigung (Absage) fehlgeschlagen:", e);
    }
  }
  res.json({ ok: true });
});

app.post("/api/trainings/:id/rsvp", requireLogin, async (req, res) => {
  const trainingId = Number(req.params.id);
  const { status, reason } = req.body || {};
  if (!["zusage", "vielleicht", "absage"].includes(status)) {
    return res.status(400).json({ error: "Ungueltiger Status." });
  }
  if ((status === "vielleicht" || status === "absage") && (!reason || !reason.trim())) {
    return res.status(400).json({ error: "Bitte einen Grund angeben." });
  }
  const training = await db.get("SELECT id, date, time, ort FROM trainings WHERE id = ?", [trainingId]);
  if (!training) return res.status(404).json({ error: "Training nicht gefunden." });
  const prevResponse = await db.get("SELECT status, reason FROM responses WHERE training_id = ? AND player_id = ?", [trainingId, req.playerId]);

  const trainingStart = viennaDateTimeToUtc(training.date, training.time);
  const cutoff = new Date(trainingStart.getTime() - 60 * 60 * 1000); // 1 Stunde vorher
  if (Date.now() >= cutoff.getTime()) {
    return res.status(400).json({ error: "Die Abstimmung ist geschlossen (weniger als 1 Stunde bis Trainingsbeginn)." });
  }

  const cleanReason = reason && reason.trim() ? reason.trim() : null;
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
  const me = await db.get("SELECT is_admin FROM players WHERE id = ?", [req.playerId]);
  const isAdmin = !!(me && me.is_admin);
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
  const { status, reason } = req.body || {};
  if (!["zusage", "vielleicht", "absage"].includes(status)) {
    return res.status(400).json({ error: "Ungueltiger Status." });
  }
  if ((status === "vielleicht" || status === "absage") && (!reason || !reason.trim())) {
    return res.status(400).json({ error: "Bitte einen Grund angeben." });
  }
  const training = await db.get("SELECT id, date, time FROM trainings WHERE id = ?", [trainingId]);
  if (!training) return res.status(404).json({ error: "Training nicht gefunden." });
  const player = await db.get("SELECT id, name FROM players WHERE id = ?", [playerId]);
  if (!player) return res.status(404).json({ error: "Spieler nicht gefunden." });
  const prevResponse = await db.get("SELECT status, reason FROM responses WHERE training_id = ? AND player_id = ?", [trainingId, playerId]);

  const cleanReason = reason && reason.trim() ? reason.trim() : null;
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

  // Aktuelle Zaehler gleich mitliefern, damit das Frontend die Schnellansicht (Trainings-Tab)
  // ohne einen zweiten Request synchron halten kann - bleibt dadurch schnell UND korrekt.
  const freshResponses = await db.all("SELECT status FROM responses WHERE training_id = ?", [trainingId]);
  const zusageCount = freshResponses.filter((r) => r.status === "zusage").length;
  const vielleichtCount = freshResponses.filter((r) => r.status === "vielleicht").length;
  const absageCount = freshResponses.filter((r) => r.status === "absage").length;

  res.json({ ok: true, zusageCount, vielleichtCount, absageCount });
});

// ---------- Gastspieler pro Training (nur Zusage, kein eigener Login) ----------

app.post("/api/trainings/:id/guests", requireLogin, requireAdmin, async (req, res) => {
  const trainingId = Number(req.params.id);
  const { name } = req.body || {};
  if (!name || !name.trim()) return res.status(400).json({ error: "Bitte einen Namen angeben." });
  const training = await db.get("SELECT id, date, time FROM trainings WHERE id = ?", [trainingId]);
  if (!training) return res.status(404).json({ error: "Training nicht gefunden." });
  const result = await db.run(
    "INSERT INTO training_guests (training_id, name) VALUES (?, ?)",
    [trainingId, name.trim()]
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
  let trainings = await db.all("SELECT * FROM trainings", []);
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
      const todayStr = new Date().toISOString().slice(0, 10);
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

    return { name: p.name, zusagen, vielleicht, absagen, offen: Math.max(offen, 0), quote, byTraining };
  });
  rows.sort((a, b) => b.zusagen - a.zusagen);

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
    time: row.time,
    isHome: !!row.is_home,
    ort: row.ort,
    referee: row.referee,
    round: row.round,
    note: row.note,
  };
}

app.get("/api/matches", requireLogin, async (req, res) => {
  const rows = await db.all("SELECT * FROM matches ORDER BY date, time", []);
  res.json({ matches: rows.map(publicMatch) });
});

app.post("/api/matches", requireLogin, requireAdmin, async (req, res) => {
  const { opponent, opponentLogoUrl, date, time, isHome, ort, referee, round, note } = req.body || {};
  if (!opponent || !opponent.trim() || !date || !time) {
    return res.status(400).json({ error: "Bitte Gegner, Datum und Uhrzeit angeben." });
  }
  try {
    const result = await db.run(
      `INSERT OR IGNORE INTO matches
         (opponent, opponent_logo_url, date, time, is_home, ort, referee, round, note)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        opponent.trim(),
        (opponentLogoUrl || "").trim() || null,
        date,
        time,
        isHome ? 1 : 0,
        (ort || "").trim() || null,
        (referee || "").trim() || null,
        (round || "").trim() || null,
        (note || "").trim() || null,
      ]
    );
    const inserted = result.rowsAffected > 0;
    if (inserted && req.headers["x-log-batch"] !== "1") {
      await logActivity(
        await actorOf(req),
        "verwaltung",
        `Spiel angelegt: ${matchLabel({ is_home: isHome ? 1 : 0, opponent: opponent.trim(), date, time })}`
      );
    }
    res.json({ ok: true, inserted });
  } catch (e) {
    res.status(400).json({ error: "Konnte Spiel nicht speichern." });
  }
});

app.put("/api/matches/:id", requireLogin, requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  const { opponent, opponentLogoUrl, date, time, isHome, ort, referee, round, note } = req.body || {};
  if (!opponent || !opponent.trim() || !date || !time) {
    return res.status(400).json({ error: "Bitte Gegner, Datum und Uhrzeit angeben." });
  }
  const existing = await db.get("SELECT * FROM matches WHERE id = ?", [id]);
  if (!existing) return res.status(404).json({ error: "Spiel nicht gefunden." });
  try {
    await db.run(
      `UPDATE matches SET opponent = ?, opponent_logo_url = ?, date = ?, time = ?,
         is_home = ?, ort = ?, referee = ?, round = ?, note = ? WHERE id = ?`,
      [
        opponent.trim(),
        (opponentLogoUrl || "").trim() || null,
        date,
        time,
        isHome ? 1 : 0,
        (ort || "").trim() || null,
        (referee || "").trim() || null,
        (round || "").trim() || null,
        (note || "").trim() || null,
        id,
      ]
    );
    const changes = diffText([
      ["Gegner", existing.opponent, opponent.trim()],
      ["Termin", fmtDateTime(existing.date, existing.time), fmtDateTime(date, time)],
      ["Heim/Auswärts", existing.is_home ? "Heim" : "Auswärts", isHome ? "Heim" : "Auswärts"],
      ["Ort", existing.ort, ort],
      ["Schiedsrichter", existing.referee, referee],
      ["Runde", existing.round, round],
      ["Notiz", existing.note, note],
      ["Logo-Link", existing.opponent_logo_url, opponentLogoUrl],
    ]);
    if (changes) await logActivity(await actorOf(req), "verwaltung", `Spiel bearbeitet (${matchLabel(existing)}): ${changes}`);
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: "Konnte Spiel nicht speichern (evtl. gibt es dieses Datum/Uhrzeit/Gegner schon)." });
  }
});

app.delete("/api/matches/:id", requireLogin, requireAdmin, async (req, res) => {
  const old = await db.get("SELECT * FROM matches WHERE id = ?", [Number(req.params.id)]);
  await db.run("DELETE FROM matches WHERE id = ?", [Number(req.params.id)]);
  if (old) await logActivity(await actorOf(req), "verwaltung", `Spiel gelöscht: ${matchLabel(old)}`);
  res.json({ ok: true });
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
  const me = await db.get("SELECT is_admin FROM players WHERE id = ?", [req.playerId]);
  const isAdmin = !!(me && me.is_admin);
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
  try {
    res.json(await push.tick());
  } catch (e) {
    console.error("Tick fehlgeschlagen:", e);
    res.status(500).json({ error: "Tick fehlgeschlagen." });
  }
}
app.get("/api/cron/tick", handleTick);
app.post("/api/cron/tick", handleTick);

module.exports = app;
