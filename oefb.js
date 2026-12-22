// Spielplan vom ÖFB: liest das offizielle Kalender-Abo (.ics), das der ÖFB auf jeder Vereinsseite unter "Termine"
// fuer jede Mannschaft anbietet, und gleicht damit den Spielplan der App ab.
//
// Regeln:
// - Jedes Spiel hat beim ÖFB eine feste Nummer (UID) - daran wird es wiedererkannt, auch wenn es verschoben wird.
// - Schon von Hand eingetragene Spiele werden uebernommen, nicht verdoppelt.
// - Ein Feld wird nur ueberschrieben, wenn es sich beim ÖFB geaendert hat. Eigene Aenderungen, Notizen, Schiedsrichter
//   und Logos bleiben also stehen.
// - Vom Trainer geloeschte ÖFB-Spiele kommen nicht wieder.

const db = require("./db");
const { viennaDateStr } = require("./push");

const SYNC_EVERY_MS = 6 * 3600 * 1000; // so oft aktualisiert der ÖFB den Kalender laut eigener Angabe (PT6H)
const HOSTS = ["fussballoesterreich.at", "oefb.at", "ofv.at"];
const MAX_BYTES = 2 * 1024 * 1024;

// Vereinswappen von den ÖFB-Vereinsseiten. Fehlt ein Gegner, kann das Logo beim Spiel eingetragen werden -
// fuer spaetere Spiele gegen denselben Verein wird es dann automatisch wiederverwendet.
const LOGO = (id) => `https://vereine.oefb.at/vereine3/images/834733022602002384_${id}-1,0-200x200.png`;
const LOGOS = {
  "Diersbach": "6ed43f9340f72b1b915c",
  "Eggelsberg - Moosdorf": "4d7e43e30238a93236bb",
  "FC Stern Bau Münzkirchen": "6b00c8257de20fbe0fd0",
  "Frankenburg": "c65a2e4945c23ce1c61e",
  "Gilgenberg": "a584fc647f5c57f70e32",
  "Jeging": "0fb7b1bc1c23e7b8526f",
  "Pischelsdorf": "0feeab0feaf4348118c1",
  "SPG ATSV Zipf / UVB": "f73f025f0c00c105653e",
  "SPG Esternberg / St. Roman KM": "478be86be1ba0017af8b",
  "SPG Munderfing / Pfaffstätt": "694820972e4a74460e57",
  "SPG Palting / Seeham": "542bdd7e230de9d3ce69",
  "SV Hargassner Weng": "923602055188a55cbe7f",
  "SV Ritterbräu Neumarkt": "386ee4569638a5ca516b",
  "Senftenbach": "aaf9b7b24fa39320a2b8",
  "UFC Peterskirchen / Tumeltsham / Andrichsfurt": "a3b7418da09af77b964c",
  "USV Knoblinger Neuhofen": "abdd37b50be088a77035",
  "Union CAB Rainbach / i.I": "ac8916a4811f66b0ae50",
  "Union Raiffeisen Gurten 1b": "464764ecd71ae09a3547",
};

// "SPG Palting / Seeham" = "SPG Palting/Seeham" = "spg palting seeham KM"
const norm = (name) => String(name || "").toLowerCase().replace(/\s+(km|res|reserve)$/, "").replace(/[^\p{L}\d]/gu, "");
const KNOWN_LOGOS = Object.fromEntries(Object.entries(LOGOS).map(([n, id]) => [norm(n), LOGO(id)]));

class UserError extends Error {} // Fehler mit einem Text, den der Trainer sehen soll

// ---------- Kalenderdatei lesen ----------

const viennaTimeStr = (d) => new Intl.DateTimeFormat("de-AT", { timeZone: "Europe/Vienna", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);

function parseStart(params, value) {
  const m = String(value).match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/);
  if (!m) return null;
  const [, y, mo, d, h, mi, , z] = m;
  if (h === undefined) return null; // nur ein Tag ohne Uhrzeit: kein angesetztes Spiel
  if (z) {
    const utc = new Date(`${y}-${mo}-${d}T${h}:${mi}:00Z`);
    return Number.isNaN(utc.getTime()) ? null : { date: viennaDateStr(utc), time: viennaTimeStr(utc) };
  }
  return { date: `${y}-${mo}-${d}`, time: `${h}:${mi}` }; // Ortszeit
}

// Liefert { teamName, games: [{ uid, opponent, isHome, date, time, ort, round }] }
function parseCalendar(text) {
  if (typeof text !== "string" || !/BEGIN:VCALENDAR/.test(text)) throw new UserError("Das ist keine Kalenderdatei (.ics).");
  const lines = text.replace(/\r\n?/g, "\n").replace(/\n[ \t]/g, "").split("\n");
  const unescape = (v) => v.replace(/\\n/gi, " ").replace(/\\([,;\\])/g, "$1").trim();
  const events = [];
  let teamName = "", ev = null;
  for (const line of lines) {
    if (line === "BEGIN:VEVENT") { ev = {}; continue; }
    if (line === "END:VEVENT") { if (ev) events.push(ev); ev = null; continue; }
    const m = line.match(/^([A-Z][A-Z0-9-]*)((?:;[^:]*)?):(.*)$/i);
    if (!m) continue;
    const key = m[1].toUpperCase();
    if (ev) { if (ev[key] === undefined) { ev[key] = unescape(m[3]); ev[`${key}_P`] = m[2]; } }
    else if (key === "X-WR-CALNAME") teamName = unescape(m[3]);
  }

  // Eigene Vereinsnummer = die Nummer, die bei (fast) jedem Spiel vorkommt
  const seen = {};
  events.forEach((e) => new Set([e["X-HOMENR"], e["X-AWAYNR"]]).forEach((n) => { if (n) seen[n] = (seen[n] || 0) + 1; }));
  const ownNr = Object.keys(seen).sort((a, b) => seen[b] - seen[a])[0];

  const games = [];
  for (const e of events) {
    const start = parseStart(e.DTSTART_P, e.DTSTART || "");
    const sides = (e.SUMMARY || "").match(/^(.+?)\s+:\s+(.+)$/);
    if (!e.UID || !start || !sides || /CANCELLED/i.test(e.STATUS || "")) continue;
    const home = sides[1].trim(), away = sides[2].trim();
    let isHome;
    if (teamName && norm(home) === norm(teamName)) isHome = true;
    else if (teamName && norm(away) === norm(teamName)) isHome = false;
    else if (ownNr && events.length > 1) isHome = e["X-HOMENR"] === ownNr;
    else continue; // nicht erkennbar, welche Mannschaft die eigene ist
    const league = (e.DESCRIPTION || "").match(/(\d+)\.\s*Runde/i);
    games.push({
      uid: e.UID.slice(0, 60),
      opponent: (isHome ? away : home).slice(0, 80),
      isHome: isHome ? 1 : 0,
      date: start.date,
      time: start.time,
      ort: (e.LOCATION || "").slice(0, 120) || null,
      round: league ? `Runde ${league[1]}` : (e.DESCRIPTION || "").slice(0, 60) || null,
    });
  }
  if (games.length === 0) throw new UserError("In diesem Kalender stehen keine Spiele.");
  return { teamName, games };
}

// ---------- Abrufen ----------

// webcal:// -> https://; nur ÖFB-Adressen (der Server soll nicht beliebige Seiten aufrufen)
function cleanFeedUrl(input) {
  let u;
  try { u = new URL(String(input || "").trim().replace(/^webcals?:\/\//i, "https://").replace(/^http:\/\//i, "https://")); } catch (e) { u = null; }
  const okHost = u && HOSTS.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`));
  if (!u || u.protocol !== "https:" || !okHost || u.port || u.username || !/\.ics$/i.test(u.pathname)) {
    throw new UserError("Bitte den Kalender-Link von der ÖFB-Vereinsseite einfügen (Reiter „Termine“, endet auf .ics).");
  }
  return u.href;
}

async function fetchCalendar(url) {
  const unreachable = new UserError("Der ÖFB-Server antwortet gerade nicht. Versuch es später noch einmal oder lade die Kalenderdatei von Hand.");
  let current = cleanFeedUrl(url);
  try {
    for (let hop = 0; hop < 4; hop++) {
      const res = await fetch(current, { redirect: "manual", signal: AbortSignal.timeout(8000), headers: { "User-Agent": "Trainingsplaner (Kalender-Abo)", Accept: "text/calendar" } });
      if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
        current = cleanFeedUrl(new URL(res.headers.get("location"), current).href); // auch Weiterleitungen nur innerhalb des ÖFB
        continue;
      }
      if (res.status === 404 || res.status === 410) throw new UserError("Diesen Kalender gibt es beim ÖFB nicht mehr. Bitte den aktuellen Link eintragen.");
      if (!res.ok) { console.error("ÖFB-Kalender: Status", res.status); throw unreachable; }
      const text = await res.text();
      if (text.length > MAX_BYTES) throw unreachable;
      return text;
    }
  } catch (e) {
    if (e instanceof UserError) throw e;
    console.error("ÖFB-Kalender nicht erreichbar:", e && e.message);
  }
  throw unreachable;
}

// ---------- Einstellungen ----------

async function readState() {
  const row = await db.get("SELECT value FROM settings WHERE key = 'oefb'", []);
  let s = {};
  try { s = row ? JSON.parse(row.value) : {}; } catch (e) { s = {}; }
  return { url: s.url || "", team: s.team || "", lastTry: s.lastTry || null, lastOk: s.lastOk || null, error: s.error || "", ignored: Array.isArray(s.ignored) ? s.ignored : [] };
}
async function writeState(patch) {
  const next = Object.assign(await readState(), patch);
  await db.run("INSERT INTO settings (key, value) VALUES ('oefb', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [JSON.stringify(next)]);
  return next;
}
const publicState = ({ url, team, lastTry, lastOk, error }) => ({ url, team, lastTry, lastOk, error });
const ignoreGame = async (uid) => { const s = await readState(); if (uid && !s.ignored.includes(uid)) await writeState({ ignored: [...s.ignored, uid].slice(-200) }); };

// ---------- Abgleich ----------

const FIELDS = { opponent: "opponent", isHome: "is_home", date: "date", time: "time", ort: "ort", round: "round" };
const daysApart = (a, b) => Math.abs(new Date(`${a}T12:00:00Z`) - new Date(`${b}T12:00:00Z`)) / 864e5;

// Beginn des laufenden Fussballjahres (1. Juli): aeltere Spiele werden nicht importiert
function footballYearStart(today) {
  const [y, m] = today.split("-").map(Number);
  return `${m >= 7 ? y : y - 1}-07-01`;
}

async function applyCalendar(text) {
  const { teamName, games: all } = parseCalendar(text);
  const today = viennaDateStr(new Date());
  const from = footballYearStart(today);
  const { ignored } = await readState();
  const rows = await db.all("SELECT * FROM matches", []);
  const games = all.filter((g) => g.date >= from && !ignored.includes(g.uid));
  const linked = new Map(rows.filter((r) => r.external_id).map((r) => [String(r.external_id), r]));
  const manual = rows.filter((r) => !r.external_id && r.date >= from);
  const ownLogos = {};
  rows.forEach((r) => { if (r.opponent_logo_url) ownLogos[norm(r.opponent)] = r.opponent_logo_url; });
  const logoFor = (name) => ownLogos[norm(name)] || KNOWN_LOGOS[norm(name)] || null;

  const statements = [];
  const result = { added: 0, adopted: 0, changed: 0, removed: 0, details: [] };
  const take = (list, test) => { const i = list.findIndex(test); return i < 0 ? null : list.splice(i, 1)[0]; };

  // Zuerst alle Spiele am selben Tag zuordnen, dann erst nach Gegner suchen - sonst koennte ein
  // Hinspiel dem Rueckspiel gegen denselben Verein zugeschlagen werden.
  const adopted = new Map();
  const fresh = games.filter((g) => !linked.has(g.uid));
  fresh.forEach((g) => { const r = take(manual, (x) => x.date === g.date); if (r) adopted.set(g.uid, r); });
  fresh.forEach((g) => {
    if (adopted.has(g.uid)) return;
    const r = take(manual, (x) => norm(x.opponent) === norm(g.opponent) && !!x.is_home === !!g.isHome && daysApart(x.date, g.date) <= 60);
    if (r) adopted.set(g.uid, r);
  });

  for (const g of games) {
    const feed = JSON.stringify(Object.fromEntries(Object.keys(FIELDS).map((k) => [k, g[k]])));
    const row = linked.get(g.uid);
    if (row) {
      let last = {};
      try { last = JSON.parse(row.feed_data || "{}"); } catch (e) { last = {}; }
      const changed = Object.keys(FIELDS).filter((k) => g[k] !== last[k] && g[k] !== row[FIELDS[k]]);
      const logo = row.opponent_logo_url || logoFor(g.opponent);
      if (feed === row.feed_data && logo === row.opponent_logo_url) continue;
      const next = Object.fromEntries(Object.keys(FIELDS).map((k) => [k, changed.includes(k) ? g[k] : row[FIELDS[k]]]));
      statements.push([
        "UPDATE OR IGNORE matches SET opponent = ?, is_home = ?, date = ?, time = ?, ort = ?, round = ?, opponent_logo_url = ?, feed_data = ? WHERE id = ?",
        [next.opponent, next.isHome, next.date, next.time, next.ort, next.round, logo, feed, row.id],
      ]);
      if (changed.length) {
        result.changed++;
        if (row.date !== next.date || row.time !== next.time) result.details.push({ kind: "moved", opponent: next.opponent, from: [row.date, row.time], to: [next.date, next.time] });
      }
      continue;
    }
    const mine = adopted.get(g.uid);
    if (mine) {
      statements.push([
        "UPDATE OR IGNORE matches SET external_id = ?, feed_data = ?, is_home = ?, date = ?, time = ?, ort = ?, round = ?, opponent_logo_url = ? WHERE id = ?",
        [g.uid, feed, g.isHome, g.date, g.time, mine.ort || g.ort, mine.round || g.round, mine.opponent_logo_url || logoFor(g.opponent), mine.id],
      ]);
      result.adopted++;
      if (mine.date !== g.date || mine.time !== g.time) result.details.push({ kind: "moved", opponent: mine.opponent, from: [mine.date, mine.time], to: [g.date, g.time] });
      continue;
    }
    statements.push([
      `INSERT OR IGNORE INTO matches (opponent, opponent_logo_url, date, time, is_home, ort, round, external_id, feed_data)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [g.opponent, logoFor(g.opponent), g.date, g.time, g.isHome, g.ort, g.round, g.uid, feed],
    ]);
    result.added++;
  }

  // Kuenftige ÖFB-Spiele, die der ÖFB nicht mehr fuehrt (gestrichen oder andere Mannschaft gewaehlt)
  const present = new Set(all.map((g) => g.uid));
  linked.forEach((r, uid) => {
    if (r.date < today || present.has(uid)) return;
    statements.push(["DELETE FROM matches WHERE id = ?", [r.id]]);
    result.removed++;
    result.details.push({ kind: "removed", opponent: r.opponent, from: [r.date, r.time] });
  });

  if (statements.length) await db.batch(statements);
  return Object.assign(result, { team: teamName });
}

// Holt den Kalender und gleicht ab. auto = true: nur wenn verbunden und der letzte Versuch lang genug her ist.
async function sync({ url, auto = false } = {}) {
  const state = await readState();
  const feed = url === undefined ? state.url : cleanFeedUrl(url);
  if (!feed) return null;
  if (auto && state.lastTry && Date.now() - new Date(state.lastTry).getTime() < SYNC_EVERY_MS) return null;
  const now = new Date().toISOString();
  if (auto) await writeState({ lastTry: now }); // sofort merken: zwei gleichzeitige Aufrufe holen nicht doppelt
  try {
    // Beim ersten Verbinden wird der Link erst gespeichert, wenn er wirklich einen Spielplan liefert
    const result = await applyCalendar(await fetchCalendar(feed));
    await writeState({ url: feed, team: result.team, lastTry: now, lastOk: now, error: "" });
    return result;
  } catch (e) {
    if (state.url && feed === state.url) await writeState({ lastTry: now, error: e instanceof UserError ? e.message : "Unbekannter Fehler beim Abgleich." });
    throw e;
  }
}

module.exports = { UserError, parseCalendar, cleanFeedUrl, applyCalendar, sync, readState, writeState, publicState, ignoreGame, norm };
