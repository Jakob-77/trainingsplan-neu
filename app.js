(function () {
  "use strict";

  // Uebersetzung: deutsche Texte sind die Schluessel (siehe i18n.js)
  const tx = (key, vars) => I18N.tx(key, vars);
  const uhr = (time) => tx("{time} Uhr", { time });

  // ============================================================
  // EINZIGE STELLE, DIE FÜR EINEN ANDEREN VEREIN/EINE ANDERE MANNSCHAFT
  // GEÄNDERT WERDEN MUSS: der Vereinsname. Wird überall in der App verwendet.
  // Das Vereinslogo wird über die Dateien in /icons/ ausgetauscht, die
  // Vereinsfarben stehen ganz oben in style.css (siehe README).
  // ============================================================
  const CLUB_NAME = "TSV Utzenaich";
  // Kalender-Abo der Kampfmannschaft von der ÖFB-Vereinsseite (Reiter "Termine", Kalender-Symbol neben der Mannschaft).
  // Nur ein Vorschlag fuer Verwaltung -> Spielplan, dort laesst er sich jederzeit aendern.
  const OEFB_PAGE = "https://vereine.oefb.at/TsvRaiffeisenUtzenaich/Termine/";
  const OEFB_CALENDAR = "https://www.fussballoesterreich.at/netzwerk/icalendar/670725461856634215_100092~1997803215349296333-T.ics";

  // Beispiel-Format fuer den Spielplan-Import - Platzhalter im Textfeld und "Format kopieren"-Knopf
  const BULK_MATCH_FORMAT_EXAMPLE = "[\n  {\n    \"opponent\": \"FC Musterheim\",\n    \"date\": \"2027-03-14\",\n    \"time\": \"16:00\",\n    \"isHome\": true,\n    \"round\": \"Runde 1\",\n    \"opponentLogoUrl\": \"\",\n    \"ort\": \"\",\n    \"referee\": \"\",\n    \"note\": \"\"\n  }\n]";

  // ---------- Zustand ----------

  const state = {
    booting: true, bootError: "",
    me: null, clubWordRequired: null, authMode: "login",
    view: "home", viewLoading: false, viewError: "",
    trainings: [], matches: [], players: [], stats: null, seasons: [], currentSeasonId: null,
    showMatchBanner: true, reasonsTrainerOnly: false, clubWord: "",
    weekStart: null,        // Montag der gerade angezeigten Woche
    openOverview: {},       // trainingId -> geladene Uebersicht (aufgeklappt)
    reasonOpen: {},         // trainingId -> "vielleicht" | "absage" | "note", waehrend ein Grund/eine Notiz eingegeben wird
    fixturesOpen: false,
    statsSeasonId: "current", statsMode: "rank", matrixAll: false,
    adminSection: "trainings",
    adminForm: null,        // "training" | "series" | "match" | "import" - welches Formular offen ist
    adminPanel: null,       // { id, kind: "rsvp"|"guests"|"edit"|"cancel" } - was bei einem Training aufgeklappt ist
    rsvpPlayer: null, rsvpFilter: "", rsvpPending: null,
    editingMatchId: null, showPastMatches: false, allMatches: false, oefb: null, oefbSetup: false,
    playerOpen: null, playersFilter: "",
    editingSeasonId: null, optOpen: {},
    notifEditing: null, notifCfg: null, notifDefaults: null, notifPlaceholders: null, notifStatus: null, notifAvailable: true,
    logEntries: null, logError: "", logFilter: "alle", logShown: 150, logRetentionDays: 7,
    push: { supported: false, standalone: false, isIOS: false, permission: "default", subscribed: false, available: false, publicKey: null, types: {}, prefs: { reminder: true, change: true, summary: true }, isAdmin: false, busy: false, error: "" },
    installPrompt: null,
  };

  // Kleine Merker nur fuer dieses Geraet (z. B. "Hinweis ausgeblendet")
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* privates Fenster */ } },
  };

  const $ = (id) => document.getElementById(id);

  function escapeHtml(v) {
    return v == null ? "" : String(v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }
  const esc = escapeHtml;

  const ICONS = {
    check: '<path d="M4.5 12.5l5 5L19.5 7"/>',
    question: '<path d="M8 8.5a4 4 0 1 1 5.6 3.7c-1.1.5-1.6 1.2-1.6 2.3v.5"/><path d="M12 19.2v.1"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    minus: '<path d="M7 12h10"/>',
    ball: '<circle cx="12" cy="12" r="9.5"/><path d="M12 7.6l4.2 3-1.6 5H9.4l-1.6-5z"/><path d="M12 7.6V2.7M16.2 10.6l4.8-1.4M14.6 15.6l2.8 4.2M9.4 15.6l-2.8 4.2M7.8 10.6L3 9.2"/>',
    chart: '<path d="M5 20v-7M12 20V4M19 20v-11"/>',
    clipboard: '<path d="M8 4.5H6a1.5 1.5 0 0 0-1.5 1.5v14A1.5 1.5 0 0 0 6 21.500h12a1.500 1.500 0 0 0 1.500-1.500V6A1.500 1.500 0 0 0 18 4.500h-2"/><rect x="8" y="2.500" width="8" height="4" rx="1"/><path d="M8.500 12h7M8.500 16.500h5"/>',
    user: '<circle cx="12" cy="8" r="4.500"/><path d="M3.500 21c1-4.500 4.500-6 8.500-6s7.500 1.500 8.500 6"/>',
    left: '<path d="M15 5l-7 7 7 7"/>',
    right: '<path d="M9 5l7 7-7 7"/>',
    down: '<path d="M5 9l7 7 7-7"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    edit: '<path d="M4 20l1-4.500L16 4.500l3.500 3.500L8.500 19z"/><path d="M13.500 7l3.500 3.500"/>',
    trash: '<path d="M4 7h16M9.500 7V4h5v3M6 7l1 13.500h10L18 7"/>',
    eye: '<path d="M2 12s3.500-6.500 10-6.500S22 12 22 12s-3.500 6.500-10 6.500S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  };
  const icon = (name) => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;
  const STATUS_ICON = { zusage: "check", vielleicht: "question", absage: "x" };
  const statusLabel = (s) => ({ zusage: tx("Zusage"), vielleicht: tx("Vielleicht"), absage: tx("Absage") }[s] || tx("Offen"));
  const statusChip = (s) => `<span class="chip ${s || "plain"}">${s ? icon(STATUS_ICON[s]) : ""}${statusLabel(s)}</span>`;
  const mark = (s) => { const l = s ? statusLabel(s) : tx("keine Antwort"); return `<span class="mark ${s || ""}" role="img" aria-label="${l}" title="${l}">${icon(s ? STATUS_ICON[s] : "minus")}</span>`; };
  const spinner = (text) => `<p class="soft"><span class="spinner"></span>${text}</p>`;

  // ---------- Datum/Zeit ----------
  // Alle Trainingszeiten sind Wiener Ortszeit - auch wenn das Handy gerade in einer anderen Zeitzone ist (Urlaub).

  const TZ = "Europe/Vienna";
  const dayKey = (d) => new Intl.DateTimeFormat("sv-SE", { timeZone: TZ }).format(d); // JJJJ-MM-TT
  const todayKey = () => dayKey(new Date());
  const offsetFmt = new Intl.DateTimeFormat("en-US", { timeZone: TZ, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" });
  function viennaTime(dateStr, timeStr) {
    const naive = new Date(`${dateStr}T${timeStr}:00Z`);
    if (Number.isNaN(naive.getTime())) return naive;
    const p = {};
    offsetFmt.formatToParts(naive).forEach((x) => { p[x.type] = Number(x.value); });
    const shown = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
    return new Date(2 * naive.getTime() - shown);
  }
  const startOf = (t) => viennaTime(t.date, t.time);
  const isVotingClosed = (t) => startOf(t).getTime() - Date.now() <= 60 * 60 * 1000; // 1 Stunde vorher gesperrt

  const localDay = (key) => new Date(`${key}T00:00:00`); // reiner Kalendertag, nur zum Rechnen/Formatieren
  const fmtDay = (key, opts) => { const d = localDay(key); return Number.isNaN(d.getTime()) ? key : d.toLocaleDateString(I18N.locale(), opts); };
  const fmtDate = (key) => fmtDay(key, { weekday: "short", day: "2-digit", month: "2-digit", year: "numeric" });
  const fmtLong = (key) => fmtDay(key, { weekday: "long", day: "numeric", month: "long" });

  function toISODate(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }
  function addDays(d, n) { const x = new Date(d); x.setDate(x.getDate() + n); return x; }
  function startOfWeek(d) {
    const x = new Date(d); x.setHours(0, 0, 0, 0);
    return addDays(x, (x.getDay() === 0 ? -6 : 1) - x.getDay());
  }
  const thisWeek = () => startOfWeek(localDay(todayKey()));

  function relDay(key) {
    const diff = Math.round((localDay(key) - localDay(todayKey())) / 864e5);
    if (diff === 0) return tx("Heute");
    if (diff === 1) return tx("Morgen");
    if (diff > 1 && diff < 7) return fmtDay(key, { weekday: "long" });
    return fmtDay(key, { day: "numeric", month: "numeric" });
  }

  function formatCountdown(target) {
    const diff = target.getTime() - Date.now();
    if (diff <= 0) return tx("hat begonnen");
    const totalMin = Math.floor(diff / 60000);
    const days = Math.floor(totalMin / 1440), hours = Math.floor((totalMin % 1440) / 60), mins = totalMin % 60;
    if (days > 1) return tx("in {days} Tagen", { days });
    if (days === 1) return tx("in 1 Tag {hours} Std.", { hours });
    if (hours > 0) return tx("in {hours} Std. {mins} Min.", { hours, mins });
    return tx("in {mins} Min.", { mins });
  }
  const countdown = (d) => `<span class="num" data-countdown="${d.toISOString()}">${formatCountdown(d)}</span>`;

  function weekLabel(ws) {
    const we = addDays(ws, 6), diff = Math.round((ws - thisWeek()) / (7 * 864e5));
    const rel = diff === 0 ? tx("Diese Woche") : diff === 1 ? tx("Nächste Woche") : diff === -1 ? tx("Letzte Woche") : "";
    const f = (d, o) => d.toLocaleDateString(I18N.locale(), o);
    const year = we.getFullYear() !== new Date().getFullYear() ? { year: "numeric" } : {};
    const range = `${f(ws, { day: "numeric", month: "long" })} – ${f(we, Object.assign({ day: "numeric", month: "long" }, year))}`;
    return rel ? `<b>${rel}</b><span class="soft small">${range}</span>` : `<b>${range}</b>`;
  }

  const byTime = (a, b) => (a.date + a.time).localeCompare(b.date + b.time);
  function getNextTraining() {
    return state.trainings.filter((t) => !t.cancelled && startOf(t).getTime() >= Date.now()).sort(byTime)[0] || null;
  }
  const matchOver = (m) => startOf(m).getTime() < Date.now(); // unlesbares Datum: gilt als bevorstehend, damit es sichtbar bleibt
  const upcomingMatches = () => state.matches.filter((m) => !matchOver(m)).sort(byTime);

  function ensureDefaultWeek() {
    if (state.weekStart) return;
    const next = getNextTraining();
    state.weekStart = next ? startOfWeek(localDay(next.date)) : thisWeek();
  }
  function trainingsInWeek() {
    const from = toISODate(state.weekStart), to = toISODate(addDays(state.weekStart, 6));
    return state.trainings.filter((t) => t.date >= from && t.date <= to).sort(byTime);
  }

  setInterval(() => {
    document.querySelectorAll("[data-countdown]").forEach((el) => { el.textContent = formatCountdown(new Date(el.dataset.countdown)); });
  }, 30000);

  // ---------- Verbindung zum Server ----------

  async function api(path, opts = {}) {
    let res;
    try {
      res = await fetch("/api" + path, {
        method: opts.method || "GET",
        headers: { "Content-Type": "application/json", "X-Lang": I18N.lang },
        body: opts.body ? JSON.stringify(opts.body) : undefined,
      });
    } catch (e) {
      throw Object.assign(new Error(tx("Keine Internetverbindung.")), { offline: true });
    }
    const data = await res.json().catch(() => ({}));
    if (res.status === 503 && data.error === "Offline") throw Object.assign(new Error(tx("Keine Internetverbindung.")), { offline: true });
    if (res.status === 401 && path !== "/login" && state.me) {
      // Anmeldung gilt nicht mehr (z. B. Passwort auf einem anderen Geraet geaendert)
      state.me = null;
      closeAllOverviews();
      await loadPublicInfo();
      render();
      throw new Error(tx("Bitte melde dich neu an."));
    }
    if (!res.ok) throw new Error(data.error || tx("Fehler bei der Anfrage."));
    return data;
  }
  const post = (path, body) => api(path, { method: "POST", body: body || {} });

  // ---------- Meldungen ----------

  let toastTimer = null;
  function toast(text, isError) {
    const el = $("toast");
    el.textContent = text;
    el.className = `toast show${isError ? " err" : ""}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.className = `toast${isError ? " err" : ""}`; }, isError ? 5000 : 2600);
  }

  // Eigener Bestaetigungsdialog; bodyHtml muss bereits sicher sein. Liefert true/false.
  function ask({ title, bodyHtml = "", yes, no = tx("Abbrechen"), danger = false }) {
    const d = $("ask");
    $("ask-title").textContent = title;
    $("ask-body").innerHTML = bodyHtml;
    $("ask-yes").textContent = yes;
    $("ask-yes").className = `btn${danger ? " danger" : ""}`;
    $("ask-no").textContent = no;
    $("ask-no").hidden = !no;
    return new Promise((resolve) => {
      let answer = false;
      $("ask-yes").onclick = () => { answer = true; d.close(); };
      $("ask-no").onclick = () => d.close();
      d.onclose = () => resolve(answer);
      d.showModal();
    });
  }

  // ---------- Automatisches Nachladen (Zusagen anderer sichtbar machen) ----------
  // Alle 45 Sekunden und beim Zurueckkehren in die App - aber nie, waehrend jemand tippt oder gerade abstimmt.

  function closeAllOverviews() { state.openOverview = {}; }

  let rsvpInFlight = 0, rsvpVersion = 0, refreshRunning = false, lastRefreshAt = 0;

  function userIsTyping() {
    const el = document.activeElement;
    return (!!el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) || Object.keys(state.reasonOpen).length > 0;
  }

  async function refreshTrainingsSilently(minGapMs) {
    const idle = () => state.me && !state.booting && state.view === "home" && rsvpInFlight === 0 && !userIsTyping();
    if (refreshRunning || !idle() || document.visibilityState === "hidden") return;
    if (minGapMs && Date.now() - lastRefreshAt < minGapMs) return;
    refreshRunning = true;
    const version = rsvpVersion;
    try {
      // Nur ab der angezeigten Woche bzw. ab heute nachladen - aeltere Trainings aendern sich nicht mehr
      const from = [todayKey(), toISODate(state.weekStart || thisWeek())].sort()[0];
      const data = await api(`/trainings?from=${from}`);
      const fresh = {};
      await Promise.all(Object.keys(state.openOverview).map(async (id) => {
        try { fresh[id] = await api(`/trainings/${id}/overview`); } catch (e) { /* alte Uebersicht behalten */ }
      }));
      if (version !== rsvpVersion || !idle()) return; // inzwischen hat sich etwas getan - naechster Durchlauf holt es nach
      lastRefreshAt = Date.now();
      const merged = state.trainings.filter((t) => t.date < from).concat(data.trainings);
      let changed = JSON.stringify(state.trainings) !== JSON.stringify(merged);
      state.trainings = merged;
      Object.keys(fresh).forEach((id) => {
        if (!state.openOverview[id]) return;
        if (JSON.stringify(state.openOverview[id]) !== JSON.stringify(fresh[id])) changed = true;
        state.openOverview[id] = fresh[id];
      });
      if (changed) render();
    } catch (e) {
      /* kurz offline - naechster Versuch folgt */
    } finally {
      refreshRunning = false;
    }
  }
  setInterval(() => refreshTrainingsSilently(), 45000);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") refreshTrainingsSilently(5000); });
  window.addEventListener("pageshow", () => refreshTrainingsSilently(5000));

  // ---------- Installieren als App ----------

  window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); state.installPrompt = e; render(); });
  window.addEventListener("appinstalled", () => { state.installPrompt = null; render(); });
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => { navigator.serviceWorker.register("/sw.js").catch(() => {}); });
  }

  // ---------- Laden ----------

  async function loadPublicInfo() {
    try { state.clubWordRequired = !!(await api("/public-info")).clubWordRequired; }
    catch (e) { state.clubWordRequired = null; } // unbekannt -> Feld anzeigen, der Server prueft ohnehin
  }

  // Hat dieses Geraet noch keine Sprachwahl gespeichert, gilt die Sprache des Kontos; sonst wird die Wahl am Server
  // gemerkt (damit Benachrichtigungen in der richtigen Sprache ankommen).
  function adoptOrSyncLang() {
    const serverLang = (state.me && state.me.lang) || "de";
    if (!state.me || serverLang === I18N.lang) return false;
    if (!I18N.hasStored()) { I18N.setLang(serverLang); location.reload(); return true; }
    post("/lang", { lang: I18N.lang }).catch(() => {});
    return false;
  }

  async function loadTrainings() { state.trainings = (await api("/trainings")).trainings; ensureDefaultWeek(); lastRefreshAt = Date.now(); }
  async function loadPlayers() { state.players = (await api("/players")).players; }
  async function loadSeasons() { const d = await api("/seasons"); state.seasons = d.seasons; state.currentSeasonId = d.currentSeasonId; }
  async function loadMatches() { state.matches = (await api("/matches")).matches; }
  async function loadOefb() { state.oefb = (await api("/oefb")).state; }
  // Beim Oeffnen der Verwaltung still mitaktualisieren, wenn der letzte Abgleich ueber 6 Stunden her ist
  async function syncOefbIfDue() {
    const o = state.oefb;
    if (!o || !o.url || (o.lastTry && Date.now() - new Date(o.lastTry).getTime() < 6 * 3600 * 1000)) return;
    try { state.oefb = (await post("/oefb/sync", { auto: true })).state; } catch (e) { await quietly(loadOefb()); }
    await quietly(loadMatches());
    if (state.me && state.view === "admin" && !state.viewLoading) render();
  }
  async function loadStats() {
    const q = state.statsSeasonId === "all" ? "?all=1" : state.statsSeasonId === "current" ? "" : `?seasonId=${state.statsSeasonId}`;
    state.stats = await api(`/stats${q}`);
  }
  async function loadSettings() {
    const d = await api("/settings");
    state.showMatchBanner = d.showMatchBanner; state.reasonsTrainerOnly = !!d.reasonsTrainerOnly; state.clubWord = d.clubWord || "";
  }
  async function loadLog() {
    try {
      const d = await api("/log");
      state.logEntries = d.entries; state.logRetentionDays = d.retentionDays; state.logError = "";
    } catch (e) { state.logError = e.message; }
  }
  const quietly = (p) => p.catch(() => {}); // Zusatzdaten: ein Fehler hier darf den Rest nie stoeren

  let bootRetry = null;
  async function boot() {
    const retry = !!state.bootError; // beim stillen Wiederholen die Meldung stehen lassen statt zu flackern
    state.booting = !retry;
    if (!retry) render();
    try {
      state.me = (await api("/me")).player;
      if (state.me) { if (adoptOrSyncLang()) return; await loadTrainings(); }
      else await loadPublicInfo();
      state.booting = false; state.bootError = "";
    } catch (e) {
      // Frueher erschien hier die Anmeldemaske, obwohl nur die Verbindung fehlte
      state.booting = false; state.bootError = e.message;
      clearTimeout(bootRetry);
      bootRetry = setTimeout(() => { if (state.bootError) boot(); }, 5000); // von selbst weiterversuchen
    }
    render();
    if (state.me && !state.bootError) loadExtras();
  }
  function loadExtras() {
    Promise.all([quietly(loadMatches()), quietly(loadSettings()), quietly(loadPushState())]).then(() => render());
  }
  window.addEventListener("online", () => { if (state.bootError) boot(); else refreshTrainingsSilently(); });

  async function afterLogin(player) {
    state.me = player;
    state.weekStart = null; state.view = "home"; state.stats = null;
    if (adoptOrSyncLang()) return;
    await loadTrainings();
    render();
    window.scrollTo(0, 0);
    loadExtras();
  }

  // ---------- Navigation ----------

  let navToken = 0;
  const LOADERS = {
    home: async () => {},
    stats: () => Promise.all([loadSeasons(), loadStats()]),
    admin: () => Promise.all([loadPlayers(), loadMatches(), loadSeasons(), loadNotifConfig(), loadOefb().then(() => { syncOefbIfDue(); }), state.adminSection === "protokoll" ? loadLog() : null]),
    profile: async () => {},
  };
  async function go(view, { push = true } = {}) {
    if (view === "admin" && !(state.me && state.me.isAdmin)) view = "home";
    closeAllOverviews();
    state.reasonOpen = {}; state.adminPanel = null; state.editingMatchId = null;
    state.view = view; state.viewError = ""; state.viewLoading = view === "stats" || view === "admin";
    if (push && (history.state || {}).view !== view) history.pushState({ view }, "");
    const token = ++navToken;
    render();
    window.scrollTo(0, 0);
    if (view === "home") refreshTrainingsSilently();
    try { await LOADERS[view](); } catch (e) { if (token === navToken) state.viewError = e.message; }
    if (token !== navToken) return; // inzwischen woanders hingetippt
    if (state.viewLoading) { state.viewLoading = false; render(); }
  }
  // Zurueck-Taste am Handy wechselt den Reiter, statt die App zu schliessen
  window.addEventListener("popstate", (e) => { if (state.me) go((e.state && e.state.view) || "home", { push: false }); });

  // ---------- Zeichnen ----------

  // Halb ausgefuellte Formulare, Cursor und Scroll-Position ueberleben jedes Neuzeichnen.
  // Nach erfolgreichem Speichern ruft das Formular reset() auf, dann ist es wieder leer.
  function snapshot(app) {
    const keep = [];
    app.querySelectorAll("form[data-keep] [id]").forEach((el) => {
      if (el.type === "checkbox") { if (el.checked !== el.defaultChecked) keep.push([el.id, "checked", el.checked]); }
      else if (el.tagName === "SELECT") { const def = [...el.options].findIndex((o) => o.defaultSelected); if (el.selectedIndex !== Math.max(def, 0)) keep.push([el.id, "value", el.value]); }
      else if ("defaultValue" in el && el.value !== el.defaultValue) keep.push([el.id, "value", el.value]);
    });
    const a = document.activeElement;
    let focus = null;
    if (a && a !== document.body && app.contains(a)) {
      focus = { sel: a.id ? `#${CSS.escape(a.id)}` : a.dataset.fk ? `[data-fk="${a.dataset.fk}"]` : null };
      try { focus.range = [a.selectionStart, a.selectionEnd]; } catch (e) { /* Feldtyp ohne Cursor */ }
    }
    const scroll = [...app.querySelectorAll("[data-scroll]")].map((el) => [el.dataset.scroll, el.scrollLeft, el.scrollTop]);
    return () => {
      keep.forEach(([id, prop, v]) => { const el = $(id); if (el) el[prop] = v; });
      scroll.forEach(([k, l, t]) => { const el = app.querySelector(`[data-scroll="${k}"]`); if (el) { el.scrollLeft = l; el.scrollTop = t; } });
      const el = focus && focus.sel && app.querySelector(focus.sel);
      if (el) {
        el.focus({ preventScroll: true });
        try { if (focus.range && focus.range[0] != null) el.setSelectionRange(focus.range[0], focus.range[1]); } catch (e) { /* egal */ }
      }
    };
  }

  function render() {
    const app = $("app");
    const restore = snapshot(app);
    renderNav();
    app.innerHTML = viewHtml();
    restore();
    if (state.me && state.view === "admin" && !state.viewLoading) bindNotifAdminCard();
  }

  function viewHtml() {
    if (state.booting) return `<section class="panel">${spinner(tx("Lade Daten …"))}</section>`;
    if (state.bootError) {
      return `<section class="panel stack"><h2>${esc(state.bootError)}</h2>
        <p class="soft">${tx("Sobald du wieder Empfang hast, lädt die App von selbst weiter.")}</p>
        <div><button class="btn" data-act="retry-boot">${tx("Erneut versuchen")}</button></div></section>`;
    }
    if (!state.me) return renderAuth();
    if (state.viewLoading) return `<section class="panel">${spinner(tx("Lade Daten …"))}</section>`;
    if (state.viewError) {
      return `<section class="panel stack"><h2>${esc(state.viewError)}</h2><div><button class="btn" data-act="go" data-view="${state.view}">${tx("Erneut versuchen")}</button></div></section>`;
    }
    return { home: renderHome, stats: renderStats, admin: renderAdmin, profile: renderProfile }[state.view]();
  }

  function renderNav() {
    const nav = $("nav");
    if (!state.me || state.booting || state.bootError) { nav.innerHTML = ""; return; }
    const next = getNextTraining();
    const todo = next && !next.myStatus && !isVotingClosed(next);
    const items = [["home", "ball", tx("Trainings"), todo], ["stats", "chart", tx("Statistik")]];
    if (state.me.isAdmin) items.push(["admin", "clipboard", tx("Verwaltung")]);
    items.push(["profile", "user", tx("Profil"), state.me.mustChangePassword]);
    nav.innerHTML = items.map(([v, ic, label, dot]) =>
      `<button type="button" id="nav-${v}" data-view="${v}" class="${dot ? "dot" : ""}" ${state.view === v ? 'aria-current="page"' : ""}>${icon(ic)}<span>${label}</span></button>`).join("");
  }

  // ---------- Bausteine fuer Formulare ----------

  function field(id, name, label, { type = "text", value = "", attrs = "" } = {}) {
    const input = `<input id="${id}" name="${name}" type="${type}" value="${esc(value)}" ${attrs}>`;
    return type === "password"
      ? `<label class="f" for="${id}"><span>${label}</span><span class="pw" style="margin:0">${input}<button type="button" data-act="toggle-pw" aria-label="${tx("Passwort anzeigen")}">${icon("eye")}</button></span></label>`
      : `<label class="f" for="${id}"><span>${label}</span>${input}</label>`;
  }
  const errBox = `<div class="error" data-err role="alert"></div>`;
  const val = (form, name) => (form.elements[name] ? String(form.elements[name].value).trim() : "");

  // ---------- Anmelden / Registrieren ----------

  function renderAuth() {
    const login = state.authMode === "login";
    return `
      <div class="auth">
        <div class="auth-lead">${tx("Kommst du ins Training?")}</div>
        <div class="seg" role="group">
          <button type="button" data-act="auth-mode" data-mode="login" aria-pressed="${login}">${tx("Anmelden")}</button>
          <button type="button" data-act="auth-mode" data-mode="register" aria-pressed="${!login}">${tx("Neu registrieren")}</button>
        </div>
        ${login ? `
        <form class="panel stack" data-form="login" data-keep novalidate>
          ${field("login-email", "email", tx("E-Mail"), { type: "email", attrs: 'autocomplete="username" autocapitalize="off" spellcheck="false"' })}
          ${field("login-password", "password", tx("Passwort"), { type: "password", attrs: 'autocomplete="current-password"' })}
          ${errBox}
          <button class="btn" id="btn-login">${tx("Anmelden")}</button>
          <p class="soft small">${tx("Passwort vergessen? Dein Trainer kann dir in der App ein neues geben.")}</p>
        </form>` : `
        <form class="panel stack" data-form="register" data-keep novalidate>
          ${field("reg-name", "name", tx("Vor- und Nachname"), { attrs: 'autocomplete="name" maxlength="60"' })}
          ${field("reg-email", "email", tx("E-Mail"), { type: "email", attrs: 'autocomplete="username" autocapitalize="off" spellcheck="false"' })}
          ${field("reg-password", "password", tx("Passwort (mind. 6 Zeichen)"), { type: "password", attrs: 'autocomplete="new-password"' })}
          ${state.clubWordRequired !== false ? field("reg-clubword", "clubWord", tx("Vereinswort"), { attrs: `autocomplete="off" autocapitalize="off" placeholder="${tx("Hast du vom Trainer bekommen")}"` }) : ""}
          ${errBox}
          <button class="btn" id="btn-register">${tx("Registrieren")}</button>
        </form>`}
      </div>`;
  }

  // Trainings und Spiele der gewaehlten Woche, nach Zeit gemischt
  function weekList(trainings, cardFn, matchActions = () => "") {
    const from = toISODate(state.weekStart), to = toISODate(addDays(state.weekStart, 6));
    return trainings.map((t) => ({ date: t.date, time: t.time, html: () => cardFn(t) }))
      .concat(state.matches.filter((m) => m.date >= from && m.date <= to).map((m) => ({ date: m.date, time: m.time, html: () => weekMatchCard(m, matchActions(m)) })))
      .sort(byTime).map((x) => x.html());
  }

  // ---------- Startseite: Trainings ----------

  function renderHome() {
    const next = getNextTraining();
    const inWeek = weekList(trainingsInWeek().filter((t) => !next || t.id !== next.id), renderTrainingCard);
    const isThisWeek = toISODate(state.weekStart) === toISODate(thisWeek());
    const nextInWeek = next && toISODate(startOfWeek(localDay(next.date))) === toISODate(state.weekStart);
    const emptyText = state.trainings.length === 0 && state.matches.length === 0
      ? (state.me.isAdmin ? tx("Noch keine Trainings eingetragen. Lege sie unter „Verwaltung“ an.") : tx("Noch keine Trainings eingetragen."))
      : nextInWeek ? tx("Sonst kein Training in dieser Woche.") : tx("Kein Training in dieser Woche.");
    return `
      ${renderNotices()}
      ${next ? renderHero(next) : ""}
      ${renderMatchCard()}
      ${renderWeekNav(isThisWeek)}
      ${inWeek.length ? inWeek.join("") : `<p class="empty">${emptyText}</p>`}`;
  }

  function renderNotices() {
    const p = state.push;
    if (state.me.mustChangePassword) {
      return `<div class="note-bar"><div>${tx("Du verwendest ein vorläufiges Passwort. Lege bitte ein eigenes fest.")}</div><div class="btns"><button class="btn sm" data-act="go" data-view="profile">${tx("Ändern")}</button></div></div>`;
    }
    if (state.installPrompt && store.get("hint-install") !== "0") {
      return `<div class="note-bar"><div>${tx("Lege die App auf deinen Startbildschirm, dann ist sie immer griffbereit.")}</div>
        <div class="btns"><button class="btn sm" data-act="install">${tx("Installieren")}</button><button class="btn sm ghost icon" data-act="hide-hint" data-hint="install" aria-label="${tx("Hinweis ausblenden")}">${icon("x")}</button></div></div>`;
    }
    const canPush = p.available && !p.subscribed && (p.supported ? p.permission === "default" : p.isIOS && !p.standalone);
    if (canPush && store.get("hint-push") !== "0") {
      return `<div class="note-bar"><div>${tx("Lass dich erinnern, wenn du noch nicht abgestimmt hast oder ein Training ausfällt.")}</div>
        <div class="btns"><button class="btn sm" data-act="${p.supported ? "push-enable" : "go"}" data-view="profile">${p.supported ? tx("Einschalten") : tx("So geht’s")}</button><button class="btn sm ghost icon" data-act="hide-hint" data-hint="push" aria-label="${tx("Hinweis ausblenden")}">${icon("x")}</button></div></div>`;
    }
    return "";
  }

  const guestText = (t) => t.guests.length ? `${t.guests.length === 1 ? tx("1 Gast") : tx("{n} Gäste", { n: t.guests.length })}: ${esc(t.guests.map((g) => g.name).join(", "))}` : "";

  function renderHero(t) {
    const closed = isVotingClosed(t);
    return `
      <section class="hero training" data-id="${t.id}">
        <div class="hero-kicker"><span>${tx("Nächstes Training")}</span>${countdown(startOf(t))}</div>
        <div class="hero-when">${esc(relDay(t.date))} <span>${esc(t.time)}</span></div>
        <div class="hero-place">${esc(fmtLong(t.date))}<br>${esc(t.ort)}</div>
        ${t.note ? `<div class="hero-note">${esc(t.note)}</div>` : ""}
        ${guestText(t) ? `<div class="hero-note">${guestText(t)}</div>` : ""}
        ${!closed && !t.myStatus && !state.reasonOpen[t.id] ? `<div class="hero-ask">${tx("Du hast noch nicht abgestimmt")}</div>` : ""}
        ${closed ? `<p class="hero-note" style="margin-top:14px">${tx("Abstimmung geschlossen.")} ${t.myStatus ? tx("Deine Antwort: {status}", { status: statusLabel(t.myStatus) }) : tx("Du hast nicht abgestimmt. Melde dich direkt beim Trainer.")}</p>` : renderVote(t)}
        ${renderTally(t)}
      </section>`;
  }

  function dayBlock(key) {
    return `<div class="day"><i>${esc(fmtDay(key, { weekday: "short" }).replace(".", ""))}</i><b>${esc(fmtDay(key, { day: "numeric" }).replace(".", ""))}</b></div>`;
  }

  function renderTrainingCard(t) {
    const past = startOf(t).getTime() < Date.now();
    const closed = isVotingClosed(t);
    const chip = t.cancelled ? `<span class="chip absage plain">${tx("Abgesagt")}</span>`
      : t.myStatus ? statusChip(t.myStatus)
      : closed ? `<span class="chip plain">${tx("Keine Antwort")}</span>` : `<span class="chip todo plain">${tx("Offen")}</span>`;
    return `
      <article class="tcard training ${past ? "past" : ""} ${t.cancelled ? "cancelled" : ""}" data-id="${t.id}">
        <div class="tline">
          ${dayBlock(t.date)}
          <div class="tinfo"><b>${uhr(t.time)}</b><div>${esc(t.ort)}</div>
            ${t.cancelled && t.cancelReason ? `<div>${tx("Grund:")} ${esc(t.cancelReason)}</div>` : ""}
            ${t.note ? `<div>${esc(t.note)}</div>` : ""}
            ${guestText(t) ? `<div>${guestText(t)}</div>` : ""}
          </div>
          ${chip}
        </div>
        ${closed || t.cancelled ? "" : renderVote(t)}
        ${t.cancelled ? "" : renderTally(t)}
      </article>`;
  }

  // Drei Antwort-Knoepfe. Waehrend ein Grund eingegeben wird, ist die neue Wahl schon hervorgehoben.
  function renderVote(t) {
    const open = state.reasonOpen[t.id];
    const shown = open === "vielleicht" || open === "absage" ? open : t.myStatus;
    return `
      <div class="vote" role="group" aria-label="${tx("Deine Antwort")}">
        ${["zusage", "vielleicht", "absage"].map((s) => `<button type="button" data-act="vote" data-status="${s}" data-fk="v${t.id}${s}" aria-pressed="${shown === s}">${icon(STATUS_ICON[s])}<span>${statusLabel(s)}</span></button>`).join("")}
      </div>
      ${open ? renderReasonForm(t, open) : t.myStatus ? `
      <button type="button" class="link small" data-act="note">${t.myReason ? `${t.myStatus === "zusage" ? tx("Notiz:") : tx("Grund:")} ${esc(t.myReason)}` : tx("Notiz hinzufügen")}</button>` : ""}`;
  }

  function renderReasonForm(t, open) {
    const isNote = open === "note" && t.myStatus === "zusage";
    const quick = isNote ? [tx("Komme 10 Minuten später"), tx("Muss früher weg")] : [tx("Arbeit"), tx("Krank"), tx("Verletzt"), tx("Urlaub")];
    return `
      <form class="reason" data-form="reason" data-keep novalidate>
        ${field(`reason-${t.id}-${isNote ? "n" : "g"}`, "reason", isNote ? tx("Notiz (optional)") : tx("Grund"), { value: open === "note" ? t.myReason || "" : "", attrs: 'maxlength="300" autocomplete="off"' })}
        <div class="quick">${quick.map((q) => `<button type="button" data-act="quick-reason">${q}</button>`).join("")}</div>
        <p class="soft small">${state.reasonsTrainerOnly && !isNote ? tx("Nur Trainer sehen deinen Grund.") : isNote ? tx("Alle im Team sehen deine Notiz.") : tx("Alle im Team sehen deinen Grund.")}</p>
        ${errBox}
        <div class="btns"><button class="btn sm">${tx("Speichern")}</button><button type="button" class="btn sm ghost" data-act="cancel-reason">${tx("Abbrechen")}</button></div>
      </form>`;
  }

  function tallyInner(t) {
    return `<b class="t-yes" title="${tx("Zusage")}">${icon("check")}${t.zusageCount}</b><b class="t-maybe" title="${tx("Vielleicht")}">${icon("question")}${t.vielleichtCount}</b><b class="t-no" title="${tx("Absage")}">${icon("x")}${t.absageCount}</b>`;
  }
  function renderTally(t) {
    const data = state.openOverview[t.id];
    return `
      <button type="button" class="tally" data-act="overview" data-fk="o${t.id}" aria-expanded="${!!data}">${tallyInner(t)}<span class="more">${startOf(t).getTime() < Date.now() ? tx("Wer war dabei?") : tx("Wer kommt?")}${icon("down")}</span></button>
      ${data ? renderOverview(data) : ""}`;
  }

  function renderOverview(data) {
    const group = (key, title, list) => list.length === 0 ? "" : `
      <div class="o-${key}"><h3>${STATUS_ICON[key] ? icon(STATUS_ICON[key]) : ""}${title} (${list.length})</h3>
        <ul>${list.map((p) => `<li class="${p.reason ? "wide" : ""}">${esc(p.name)}${p.reason ? `<span class="soft">: ${esc(p.reason)}</span>` : ""}</li>`).join("")}</ul></div>`;
    const g = data.groups;
    return `<div class="overview">
      ${group("zusage", tx("Zusage"), g.zusage)}
      ${group("gast", tx("Gäste"), data.guests || [])}
      ${group("vielleicht", tx("Vielleicht"), g.vielleicht)}
      ${group("absage", tx("Absage"), g.absage)}
      ${group("offen", tx("Noch keine Antwort"), g.offen)}
    </div>`;
  }

  function renderWeekNav(isThisWeek) {
    return `
      <div class="week">
        <div class="label">${weekLabel(state.weekStart)}</div>
        ${isThisWeek ? "" : `<button type="button" class="btn sm ghost" data-act="week" data-step="0">${tx("Heute")}</button>`}
        <button type="button" class="btn ghost icon" data-act="week" data-step="-1" data-fk="wprev" aria-label="${tx("Vorige Woche")}">${icon("left")}</button>
        <button type="button" class="btn ghost icon" data-act="week" data-step="1" data-fk="wnext" aria-label="${tx("Nächste Woche")}">${icon("right")}</button>
      </div>`;
  }

  // ---------- Spiele ----------

  const logoImg = (url) => url ? `<img src="${esc(url)}" alt="" loading="lazy">` : "";
  function fixtureSides(m) {
    const own = `${logoImg("/icons/club-logo.png")}<span>${esc(CLUB_NAME)}</span>`;
    const opp = `${logoImg(m.opponentLogoUrl)}<span>${esc(m.opponent)}</span>`;
    return m.isHome ? [own, opp] : [opp, own];
  }

  function renderMatchCard() {
    if (!state.showMatchBanner) return "";
    const [m, ...rest] = upcomingMatches();
    if (!m) return "";
    const [home, away] = fixtureSides(m);
    return `
      <section class="match">
        <div class="match-top"><span>${m.round ? esc(m.round) : tx("Nächstes Spiel")}, ${m.isHome ? tx("Heimspiel") : tx("Auswärtsspiel")}</span>${countdown(startOf(m))}</div>
        <div class="fixture"><div>${home}</div><time>${esc(m.time)}</time><div>${away}</div></div>
        <div class="soft small">${esc(fmtLong(m.date))}${m.ort ? `, ${esc(m.ort)}` : ""}${m.referee ? `<br>${tx("Schiedsrichter:")} ${esc(m.referee)}` : ""}${m.note ? `<br>${esc(m.note)}` : ""}</div>
        ${rest.length ? `<button type="button" class="link small" data-act="fixtures" aria-expanded="${state.fixturesOpen}">${state.fixturesOpen ? tx("Weitere Spiele ausblenden") : rest.length === 1 ? tx("1 weiteres Spiel anzeigen") : tx("{n} weitere Spiele anzeigen", { n: rest.length })}</button>
          ${state.fixturesOpen ? `<div>${rest.map((x) => matchRow(x)).join("")}</div>` : ""}` : ""}
      </section>`;
  }

  // Spiel in der Wochenansicht
  function weekMatchCard(m, actions) {
    return `
      <article class="tcard game ${matchOver(m) ? "past" : ""}" data-match="${m.id}">
        <div class="tline">${dayBlock(m.date)}
          <div class="tinfo"><b>${esc(m.opponent)}</b><div>${uhr(esc(m.time))}, ${m.isHome ? tx("Heimspiel") : tx("Auswärtsspiel")}${m.round ? `, ${esc(m.round)}` : ""}</div>${m.ort ? `<div>${esc(m.ort)}</div>` : ""}${m.note ? `<div>${esc(m.note)}</div>` : ""}</div>
          ${actions || (m.opponentLogoUrl ? `<img class="game-logo" src="${esc(m.opponentLogoUrl)}" alt="" loading="lazy">` : `<span class="badge">${tx("Spiel")}</span>`)}
        </div>
      </article>`;
  }

  function matchRow(m, actions = "") {
    return `<div class="mrow">${dayBlock(m.date)}
      <div class="tinfo"><b>${esc(m.opponent)}</b><div>${esc(fmtDay(m.date, { month: "long" }))}, ${uhr(esc(m.time))}, ${m.isHome ? tx("Heim") : tx("Auswärts")}${m.round ? `, ${esc(m.round)}` : ""}</div></div>${actions}</div>`;
  }

  // ---------- Abstimmen ----------

  const COUNT_KEY = { zusage: "zusageCount", vielleicht: "vielleichtCount", absage: "absageCount" };
  const trainingById = (id) => state.trainings.find((t) => String(t.id) === String(id));

  async function submitRsvp(id, status, reason) {
    const t = trainingById(id);
    if (!t) return;
    const previous = { myStatus: t.myStatus, myReason: t.myReason, zusageCount: t.zusageCount, vielleichtCount: t.vielleichtCount, absageCount: t.absageCount };
    // Sofort anzeigen, statt auf den Server zu warten: alten Status abziehen, neuen dazuzaehlen
    if (t.myStatus && t[COUNT_KEY[t.myStatus]] > 0) t[COUNT_KEY[t.myStatus]] -= 1;
    t[COUNT_KEY[status]] += 1;
    t.myStatus = status;
    t.myReason = reason || null;
    delete state.reasonOpen[id];
    closeAllOverviews(); // wuerde sonst den alten Stand zeigen
    render();
    rsvpInFlight++; rsvpVersion++;
    try {
      await post(`/trainings/${id}/rsvp`, { status, reason });
    } catch (e) {
      Object.assign(t, previous);
      render();
      toast(e.message, true);
    } finally {
      rsvpInFlight--; rsvpVersion++;
    }
  }

  // ---------- Statistik ----------

  const seasonLabel = () => state.statsSeasonId === "all" ? tx("Alle Saisonen") : state.stats && state.stats.seasonName ? state.stats.seasonName : tx("Alle Trainings");

  function renderStats() {
    const s = state.stats;
    const opt = (v, label) => `<option value="${v}" ${String(state.statsSeasonId) === String(v) ? "selected" : ""}>${esc(label)}</option>`;
    const current = state.seasons.find((x) => x.id === state.currentSeasonId);
    const picker = state.seasons.length === 0 ? "" : `
      <label class="f"><span>${tx("Saison")}</span><select id="stats-season">
        ${opt("current", current ? tx("{name} (läuft gerade)", { name: current.name }) : tx("Aktuelle Saison"))}
        ${state.seasons.filter((x) => x.id !== state.currentSeasonId).map((x) => opt(x.id, x.name)).join("")}
        ${opt("all", tx("Alle Saisonen (gesamt)"))}
      </select></label>`;
    if (!s) return `${picker}<section class="panel">${spinner(tx("Lade …"))}</section>`;
    if (s.pastTrainingCount === 0) return `${picker}<section class="panel stack"><h2>${esc(seasonLabel())}</h2><p class="soft">${tx("Noch hat kein Training stattgefunden. Nach dem ersten Training erscheint hier die Beteiligung.")}</p></section>`;

    const me = s.rows.find((r) => r.id === state.me.id);
    const last = (r, n) => s.pastTrainings.slice(0, n).map((t) => mark(r.byTraining[t.id])).reverse().join("");
    return `
      ${picker}
      ${me ? `<section class="panel stack">
        <h2>${tx("Deine Beteiligung")}</h2>
        <div class="mine"><div class="big num">${me.quote}%</div><div style="text-align:right"><b class="num">${tx("{a} von {b} Trainings", { a: me.zusagen, b: s.pastTrainingCount })}</b><br><span class="soft small">${esc(seasonLabel())}</span></div></div>
        <div class="bar"><i style="width:${me.quote}%"></i></div>
        <div><div class="soft small" style="margin-bottom:5px">${tx("Deine letzten Trainings, das neueste rechts")}</div><div class="form">${last(me, 10)}</div></div>
      </section>` : ""}
      <section class="panel stack">
        <div class="panel-head"><h2>${tx("Mannschaft")}</h2><span class="soft small num">${s.pastTrainingCount === 1 ? tx("1 Training bisher") : tx("{n} Trainings bisher", { n: s.pastTrainingCount })}</span></div>
        <div class="seg" role="group">
          <button type="button" data-act="stats-mode" data-mode="rank" aria-pressed="${state.statsMode === "rank"}">${tx("Rangliste")}</button>
          <button type="button" data-act="stats-mode" data-mode="days" aria-pressed="${state.statsMode === "days"}">${tx("Tag für Tag")}</button>
        </div>
        ${state.statsMode === "rank" ? `<ol class="rank">${s.rows.map((r) => `
          <li class="${r.id === state.me.id ? "me" : ""}">
            <span class="pos">${1 + s.rows.filter((x) => x.zusagen > r.zusagen).length}</span><span class="who">${esc(r.name)}</span><span class="val">${r.zusagen} <span>${r.quote}%</span></span>
            <div class="under"><div class="bar"><i style="width:${r.quote}%"></i></div><span class="form">${last(r, 5)}</span></div>
          </li>`).join("")}</ol>
          <p class="soft small">${tx("Gezählt werden Zusagen. Die fünf Kästchen zeigen die letzten Trainings, das neueste rechts.")}</p>` : renderMatrix(s)}
        ${state.me.isAdmin ? `<div><button type="button" class="btn sm ghost" data-act="export-csv">${tx("Als Tabelle für Excel speichern")}</button></div>` : ""}
      </section>`;
  }

  const MATRIX_LIMIT = 15;
  function renderMatrix(s) {
    const cols = state.matrixAll ? s.pastTrainings : s.pastTrainings.slice(0, MATRIX_LIMIT);
    return `
      <div class="scroll-x" data-scroll="matrix"><table class="matrix">
        <thead><tr><th scope="col">${tx("Spieler")}</th><th scope="col">${tx("Dabei")}</th>${cols.map((t) => `<th scope="col">${esc(fmtDay(t.date, { day: "2-digit", month: "2-digit" }))}</th>`).join("")}</tr></thead>
        <tbody>${s.rows.map((r) => `<tr><th scope="row">${esc(r.name)}</th><td class="num">${r.zusagen}</td>${cols.map((t) => `<td>${mark(r.byTraining[t.id])}</td>`).join("")}</tr>`).join("")}</tbody>
      </table></div>
      <div class="legend"><span>${mark("zusage")}${tx("Zusage")}</span><span>${mark("vielleicht")}${tx("Vielleicht")}</span><span>${mark("absage")}${tx("Absage")}</span><span>${mark("")}${tx("keine Antwort")}</span></div>
      ${s.pastTrainings.length > MATRIX_LIMIT ? `<button type="button" class="link small" data-act="matrix-all">${state.matrixAll ? tx("Nur die letzten {n} Trainings zeigen", { n: MATRIX_LIMIT }) : tx("Alle {n} Trainings anzeigen", { n: s.pastTrainings.length })}</button>` : ""}`;
  }

  function exportCsv() {
    const s = state.stats, days = [...s.pastTrainings].reverse();
    // Texte, die mit = + - @ beginnen, wuerde Excel als Formel ausfuehren
    const cell = (v) => { const t = String(v == null ? "" : v); return `"${(/^[=+\-@\t]/.test(t) ? "'" + t : t).replace(/"/g, '""')}"`; };
    const rows = [[tx("Spieler"), tx("Zusagen"), tx("Vielleicht"), tx("Absagen"), tx("Keine Antwort"), tx("Quote %"), ...days.map((t) => fmtDate(t.date))]]
      .concat(s.rows.map((r) => [r.name, r.zusagen, r.vielleicht, r.absagen, r.offen, r.quote, ...days.map((t) => (r.byTraining[t.id] ? statusLabel(r.byTraining[t.id]) : ""))]));
    const blob = new Blob(["\ufeff" + rows.map((r) => r.map(cell).join(";")).join("\r\n")], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${tx("Statistik")}-${seasonLabel().replace(/[^\p{L}\d]+/gu, "-")}.csv`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  }

  // ---------- Profil ----------

  function renderProfile() {
    const theme = store.get("theme") || "system";
    const tBtn = (v, label) => `<button type="button" data-act="theme" data-theme-value="${v}" aria-pressed="${theme === v}">${label}</button>`;
    return `
      <section class="panel stack">
        <div class="panel-head"><div style="min-width:0"><h2>${esc(state.me.name)} ${state.me.isAdmin ? `<span class="badge">${tx("Trainer")}</span>` : ""}</h2><p class="soft small" style="overflow-wrap:anywhere">${esc(state.me.email)}</p></div>
          <button type="button" class="btn sm ghost" id="btn-logout" data-act="logout">${tx("Abmelden")}</button></div>
        <form class="inline-form" data-form="my-name" data-keep novalidate>
          ${field("my-name", "name", tx("Dein Name in der App"), { value: state.me.name, attrs: 'maxlength="60" autocomplete="name"' })}
          <button class="btn ghost">${tx("Speichern")}</button>
        </form>
      </section>
      <section class="panel" id="push-panel"><h2>${tx("Benachrichtigungen")}</h2>${renderPushBody()}</section>
      <section class="panel stack">
        <h2>${tx("Passwort ändern")}</h2>
        ${state.me.mustChangePassword ? `<p>${tx("Du verwendest ein vorläufiges Passwort. Lege bitte ein eigenes fest.")}</p>` : ""}
        <form class="stack" data-form="my-password" data-keep novalidate>
          <input type="hidden" name="username" autocomplete="username" value="${esc(state.me.email)}">
          ${field("pw-current", "current", tx("Bisheriges Passwort"), { type: "password", attrs: 'autocomplete="current-password"' })}
          ${field("pw-next", "next", tx("Neues Passwort (mind. 6 Zeichen)"), { type: "password", attrs: 'autocomplete="new-password"' })}
          ${errBox}
          <div><button class="btn">${tx("Passwort ändern")}</button></div>
        </form>
      </section>
      <section class="panel"><h2>${tx("Darstellung")}</h2><div class="seg" role="group">${tBtn("system", tx("Wie das Handy"))}${tBtn("light", tx("Hell"))}${tBtn("dark", tx("Dunkel"))}</div></section>`;
  }

  function applyTheme() {
    const t = store.get("theme") || "system";
    document.documentElement.dataset.theme = t === "system" ? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light") : t;
  }
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", applyTheme);

  // ---------- Benachrichtigungen (Spieler-Seite) ----------

  function urlBase64ToUint8Array(base64String) {
    const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
    const raw = atob(base64);
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  }

  async function loadPushState() {
    const p = state.push;
    p.supported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
    p.standalone = (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches) || navigator.standalone === true;
    p.isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    p.permission = p.supported ? Notification.permission : "unsupported";
    p.subscribed = false;
    try {
      const cfg = await api("/push/config");
      p.available = !!cfg.available;
      p.publicKey = cfg.publicKey;
      p.types = cfg.types || {};
      p.prefs = cfg.prefs || p.prefs;
      p.isAdmin = !!cfg.isAdmin;
    } catch (e) {
      p.available = false;
    }
    if (p.supported && p.permission === "granted") {
      try {
        const reg = await navigator.serviceWorker.ready;
        const sub = await reg.pushManager.getSubscription();
        p.subscribed = !!sub;
        // Gerät beim aktuell angemeldeten Spieler (neu) eintragen - z. B. nach Konto-Wechsel am selben Handy
        if (sub) await post("/push/subscribe", { subscription: sub.toJSON() }).catch(() => {});
      } catch (e) {
        p.subscribed = false;
      }
    }
  }

  async function enablePush() {
    const p = state.push;
    p.busy = true; p.error = "";
    render();
    try {
      const perm = await Notification.requestPermission();
      p.permission = perm;
      if (perm !== "granted") {
        p.error = perm === "denied" ? "" : tx("Die Erlaubnis wurde nicht erteilt.");
        return;
      }
      const reg = await navigator.serviceWorker.ready;
      let sub = await reg.pushManager.getSubscription();
      if (!sub) {
        const options = { userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(p.publicKey) };
        try {
          sub = await reg.pushManager.subscribe(options);
        } catch (e) {
          if (e && e.name === "InvalidStateError") {
            const old = await reg.pushManager.getSubscription();
            if (old) await old.unsubscribe();
            sub = await reg.pushManager.subscribe(options);
          } else {
            throw e;
          }
        }
      }
      await post("/push/subscribe", { subscription: sub.toJSON() });
      p.subscribed = true;
    } catch (e) {
      p.error = tx("Das hat nicht geklappt: ") + (e && e.message ? e.message : tx("unbekannter Fehler"));
    } finally {
      p.busy = false;
      render();
    }
  }

  async function disablePush() {
    const p = state.push;
    p.busy = true; p.error = "";
    render();
    try {
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      if (sub) {
        const endpoint = sub.endpoint;
        await sub.unsubscribe();
        await post("/push/unsubscribe", { endpoint });
      }
      p.subscribed = false;
    } catch (e) {
      p.error = tx("Das hat nicht geklappt: ") + (e && e.message ? e.message : tx("unbekannter Fehler"));
    } finally {
      p.busy = false;
      render();
    }
  }

  // Beim Abmelden dieses Gerät beim bisherigen Konto austragen, damit es keine fremden Nachrichten mehr bekommt
  async function pushDetachOnLogout() {
    try {
      if (!state.push.supported || Notification.permission !== "granted") return;
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      if (sub) await post("/push/unsubscribe", { endpoint: sub.endpoint });
    } catch (e) { /* nicht wichtig */ }
  }
  // ---------- Benachrichtigungen (Trainer-Einstellungen) ----------

  async function loadNotifConfig() {
    try {
      const data = await api("/notifications/config");
      state.notifCfg = data.config;
      state.notifDefaults = data.defaults;
      state.notifPlaceholders = data.placeholders;
      state.notifStatus = data.status;
      state.notifAvailable = data.available !== false;
    } catch (e) {
      /* bleibt auf "Lade …" bzw. alter Stand */
    }
  }

  const NOTIF_SAMPLE = {
    tag: tx("morgen"), Tag: tx("Morgen"), datum: tx("Do. 08.10.2026"), zeit: "19:00", ort: tx("Sportplatz"),
    aenderung: tx("Neue Uhrzeit: 18:30 Uhr (vorher: 19:00 Uhr)"),
    zusagen: 11, vielleicht: 3, absagen: 2, offen: 6, gaeste: 1,
    zusagenText: tx("11 Zusagen"), vielleichtText: tx("3 Vielleicht"), absagenText: tx("2 Absagen"), offenText: tx("6 noch offen"), gaesteText: tx("1 Gast"),
  };
  const renderNotifTpl = (str, vars) =>
    String(str || "").replace(/\{(\w+)\}/g, (m, k) => (Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k]) : m));

  // Die drei Arten mit allem, was die Oberflaeche braucht. "bubbles" = die Texte, die man aendern kann.
  const NOTIF_KINDS = [
    { kind: "reminder", title: tx("Erinnerung"), desc: tx("Geht an Spieler, die noch nicht abgestimmt haben."), hours: true,
      bubbles: [{ key: "reminder", label: "", fields: ["title", "body"], ids: ["nc-reminder-title", "nc-reminder-body"] }] },
    { kind: "change", title: tx("Änderung oder Absage"), desc: tx("Geht sofort an alle, wenn du ein Training änderst oder löschst."), hours: false,
      bubbles: [
        { key: "change", label: tx("Bei Änderung"), fields: ["title", "body"], ids: ["nc-change-title", "nc-change-body"] },
        { key: "change-cancel", label: tx("Bei Absage"), fields: ["cancelTitle", "cancelBody"], ids: ["nc-change-ctitle", "nc-change-cbody"] },
      ] },
    { kind: "summary", title: tx("Zusagen-Übersicht"), desc: tx("Geht nur an Trainer: wie viele zugesagt haben."), hours: true,
      bubbles: [{ key: "summary", label: "", fields: ["title", "body"], ids: ["nc-summary-title", "nc-summary-body"] }] },
  ];
  // In der englischen Oberflaeche bearbeitet der Trainer die englischen Textvorlagen (Felder mit Endung "En")
  if (I18N.lang === "en") NOTIF_KINDS.forEach((k) => k.bubbles.forEach((b) => { b.fields = b.fields.map((f) => f + "En"); }));
  const NOTIF_CHIP_LABELS = {
    tag: tx("Tag (morgen)"), Tag: tx("Tag (Morgen)"), datum: tx("Datum"), zeit: tx("Uhrzeit"), ort: tx("Ort"), aenderung: tx("Was sich geändert hat"),
    zusagen: tx("Anzahl Zusagen"), vielleicht: tx("Anzahl Vielleicht"), absagen: tx("Anzahl Absagen"), offen: tx("Anzahl offen"), gaeste: tx("Anzahl Gäste"),
    zusagenText: tx("Zusagen"), vielleichtText: tx("Vielleicht"), absagenText: tx("Absagen"), offenText: tx("Noch offen"), gaesteText: tx("Gäste"),
  };

  function relTime(iso) {
    if (!iso) return null;
    const min = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
    if (min < 1) return tx("gerade eben");
    if (min < 60) return tx("vor {min} Min.", { min });
    if (min < 60 * 24) return tx("vor {hours} Std.", { hours: Math.round(min / 60) });
    const days = Math.round(min / 1440);
    return days === 1 ? tx("vor 1 Tag") : tx("vor {days} Tagen", { days });
  }

  function notifSummaryText() {
    const c = state.notifCfg;
    if (!c) return "";
    const on = ["reminder", "change", "summary"].filter((k) => c[k].enabled).length;
    return on === 0 ? tx("alle aus") : tx("{on} von 3 an", { on });
  }

  // Inhalt des aufklappbaren Bereichs "Benachrichtigungen"
  function renderNotifAdminCard() {
    const c = state.notifCfg;
    if (!c) return `${spinner(tx("Lade …"))}`;
    const st = state.notifStatus || { devices: 0, players: 0, lastTick: null };
    const tickUrl = `${location.origin}/api/cron/tick`;
    const ageMin = st.lastTick ? (Date.now() - new Date(st.lastTick).getTime()) / 60000 : null;
    const tickClass = ageMin === null ? "warn" : ageMin <= 30 ? "ok" : "warn";
    const tickText = ageMin === null ? tx("Automatische Prüfung: noch nie gelaufen") : ageMin <= 30 ? tx("Automatische Prüfung: aktiv ({when})", { when: relTime(st.lastTick) }) : tx("Automatische Prüfung: zuletzt {when}", { when: relTime(st.lastTick) });

    const itemHtml = (k) => {
      const cfg = c[k.kind];
      const bubblesHtml = k.bubbles.map((bub) => {
        const [fTitle, fBody] = bub.fields;
        const chips = (state.notifPlaceholders && state.notifPlaceholders[k.kind] || [])
          .filter((p) => !(bub.key === "change-cancel" && p === "aenderung"))
          .map((p) => `<button type="button" class="ins" data-insert="{${p}}">${escapeHtml(NOTIF_CHIP_LABELS[p] || p)}</button>`).join("");
        return `
          ${bub.label ? `<div class="bubble-label">${bub.label}</div>` : ""}
          <div class="notif-bubble" data-bubble="${bub.key}">
            <img class="bubble-icon" src="/icons/icon-192.png" alt="">
            <div style="min-width:0;">
              <div class="bubble-app">${tx("Trainingsplaner, jetzt")}</div>
              <div class="bubble-title"></div>
              <div class="bubble-body"></div>
            </div>
          </div>
          <div class="notif-actions"><button type="button" class="btn sm ghost" data-edit-text="${bub.key}">${tx("Text ändern")}</button></div>
          <div class="notif-editor" id="ed-${bub.key}" ${state.notifEditing === bub.key ? "" : "hidden"}>
            <label for="${bub.ids[0]}">${tx("Überschrift")}</label>
            <input type="text" id="${bub.ids[0]}" maxlength="80" value="${escapeHtml(cfg[fTitle])}" data-field-of="${bub.key}">
            <label for="${bub.ids[1]}">${tx("Nachricht")}</label>
            <textarea id="${bub.ids[1]}" rows="2" maxlength="200" data-field-of="${bub.key}">${escapeHtml(cfg[fBody])}</textarea>
            <div class="soft small" style="margin-top:10px;">${tx("Antippen fügt ein Stück ein, das beim Senden automatisch ersetzt wird:")}</div>
            <div class="chips">${chips}</div>
            <div class="notif-actions" style="margin-top:0;">
              <button type="button" class="btn sm" data-save-text="${bub.key}">${tx("Speichern")}</button>
              <button type="button" class="btn sm ghost" data-default-text="${bub.key}">${tx("Standardtext")}</button>
              <button type="button" class="btn sm ghost" data-cancel-text="${bub.key}">${tx("Abbrechen")}</button>
            </div>
            <div class="error" id="ed-${bub.key}-err"></div>
          </div>`;
      }).join("");
      return `
        <div class="notif-item ${cfg.enabled ? "" : "is-off"}" data-kind="${k.kind}">
          <div class="notif-head">
            <div><div class="notif-title">${k.title}</div><div class="setting-hint">${k.desc}</div></div>
            <input type="checkbox" class="toggle" id="nc-${k.kind}-enabled" aria-label="${tx("{title} ein- oder ausschalten", { title: k.title })}" ${cfg.enabled ? "checked" : ""}>
          </div>
          ${k.hours ? `<div class="notif-when">${tx("Senden")} <input type="number" id="nc-${k.kind}-hours" min="1" max="72" step="1" value="${cfg.hoursBefore}" aria-label="${tx("Stunden vor dem Training")}"> ${tx("Stunden vor dem Training")}</div>` : ""}
          ${bubblesHtml}
          <div class="notif-actions" style="margin-top:12px;"><button type="button" class="btn sm ghost btn-test-notif" data-kind="${k.kind}">${tx("Test an mich senden")}</button></div>
        </div>`;
    };

    return `
      <div id="notif-root">
        ${state.notifAvailable ? "" : `<div class="error">${tx("Benachrichtigungen sind auf dem Server nicht verfügbar (Paket „web-push“ fehlt).")}</div>`}
        <p class="soft">${tx("Spieler schalten Benachrichtigungen selbst auf ihrem Handy ein (Reiter „Profil“).")}</p>
        <p class="soft small" style="margin-top:6px;">${tx("Hier bearbeitest du die Texte für Spieler, die die App auf Deutsch nutzen. Die englischen Texte bearbeitest du, indem du oben (Weltsymbol) die Sprache auf English stellst.")}</p>
        <div class="status-chips">
          <span class="chip-info">${st.devices === 1 ? tx("1 Gerät") : tx("{n} Geräte", { n: st.devices })}, ${st.players === 1 ? tx("1 Spieler") : tx("{n} Spieler", { n: st.players })} ${tx("angemeldet")}</span>
          <span class="chip-info ${tickClass}">${tickText}</span>
        </div>
        <div class="save-flash" id="nc-flash" aria-live="polite"></div>
        ${NOTIF_KINDS.map(itemHtml).join("")}
        <details class="hint-box">
          <summary>${tx("Erinnerung und Übersicht pünktlich senden")}</summary>
          <p class="soft" style="margin:0 0 8px;">${tx("Diese beiden Nachrichten brauchen einen Wecker, der die App regelmäßig „nachschauen“ lässt. Das erledigt ein kostenloser Dienst:")}</p>
          <ol>
            <li>${tx("Auf")} <b>cron-job.org</b> ${tx("kostenlos registrieren.")}</li>
            <li>${tx("Einen neuen „Cronjob“ anlegen und diese Adresse eintragen:")}</li>
            <li>${tx("Ausführung auf „alle 10 Minuten“ stellen.")}</li>
          </ol>
          <code class="url-box" id="tick-url">${escapeHtml(tickUrl)}</code>
          <div style="margin:6px 0 12px;"><button type="button" class="btn sm ghost" id="btn-copy-tick-url">${tx("Adresse kopieren")}</button></div>
          <p class="soft small" style="margin:0 0 12px;">${tx("Ohne diesen Wecker schaut Vercel nur einmal am Tag nach, die Nachrichten kommen dann ungenau. Änderungen und Absagen werden immer sofort gesendet.")}</p>
        </details>
      </div>`;
  }

  function bindNotifAdminCard() {
    const root = document.getElementById("notif-root");
    if (!root) return;
    let flashTimer = null;
    const flash = (text, isError) => {
      const el = document.getElementById("nc-flash");
      if (!el) return;
      el.className = "save-flash" + (isError ? " err" : "");
      el.textContent = text;
      clearTimeout(flashTimer);
      if (!isError) flashTimer = setTimeout(() => { el.textContent = ""; }, 2500);
    };
    const savePatch = async (patch) => {
      const r = await post("/notifications/config", patch);
      state.notifCfg = r.config;
      const sum = document.querySelector('[data-opt="notif"] .opt-status');
      if (sum) sum.textContent = notifSummaryText();
    };
    const bubbleOf = (key) => NOTIF_KINDS.flatMap((k) => k.bubbles.map((b) => Object.assign({ kind: k.kind }, b))).find((b) => b.key === key);
    const paintBubble = (key, title, body) => {
      const el = root.querySelector(`[data-bubble="${key}"]`);
      if (!el) return;
      el.querySelector(".bubble-title").textContent = renderNotifTpl(title, NOTIF_SAMPLE);
      el.querySelector(".bubble-body").textContent = renderNotifTpl(body, NOTIF_SAMPLE);
    };
    const paintFromConfig = (key) => {
      const b = bubbleOf(key); const cfg = state.notifCfg[b.kind];
      paintBubble(key, cfg[b.fields[0]], cfg[b.fields[1]]);
    };
    const paintFromInputs = (key) => {
      const b = bubbleOf(key);
      paintBubble(key, document.getElementById(b.ids[0]).value, document.getElementById(b.ids[1]).value);
    };
    NOTIF_KINDS.forEach((k) => k.bubbles.forEach((b) => paintFromConfig(b.key)));

    // Ein/Aus und Stunden speichern sofort
    NOTIF_KINDS.forEach((k) => {
      const item = root.querySelector(`.notif-item[data-kind="${k.kind}"]`);
      const cb = document.getElementById(`nc-${k.kind}-enabled`);
      cb.onchange = async () => {
        const v = cb.checked;
        item.classList.toggle("is-off", !v);
        try { await savePatch({ [k.kind]: { enabled: v } }); flash(tx("Gespeichert ✓")); }
        catch (e) { cb.checked = !v; item.classList.toggle("is-off", v); flash(e.message, true); }
      };
      if (k.hours) {
        const h = document.getElementById(`nc-${k.kind}-hours`);
        h.onchange = async () => {
          const n = Number(h.value);
          if (!Number.isInteger(n) || n < 1 || n > 72) {
            h.value = state.notifCfg[k.kind].hoursBefore;
            flash(tx("Bitte eine ganze Zahl zwischen 1 und 72 eintragen."), true);
            return;
          }
          try { await savePatch({ [k.kind]: { hoursBefore: n } }); flash(tx("Gespeichert ✓")); }
          catch (e) { h.value = state.notifCfg[k.kind].hoursBefore; flash(e.message, true); }
        };
      }
    });

    // Texte: oeffnen / abbrechen / speichern / Standardtext / Bausteine einfuegen
    const openEditor = (key) => {
      state.notifEditing = key;
      root.querySelectorAll(".notif-editor").forEach((ed) => { ed.hidden = ed.id !== `ed-${key}`; });
    };
    const closeEditor = (key) => {
      const ed = document.getElementById(`ed-${key}`);
      if (ed) ed.hidden = true;
      if (state.notifEditing === key) state.notifEditing = null;
    };
    const resetInputs = (key) => {
      const b = bubbleOf(key); const cfg = state.notifCfg[b.kind];
      document.getElementById(b.ids[0]).value = cfg[b.fields[0]];
      document.getElementById(b.ids[1]).value = cfg[b.fields[1]];
      paintFromConfig(key);
    };
    const saveText = async (key) => {
      const b = bubbleOf(key);
      const err = document.getElementById(`ed-${key}-err`);
      err.textContent = "";
      try {
        await savePatch({ [b.kind]: { [b.fields[0]]: document.getElementById(b.ids[0]).value, [b.fields[1]]: document.getElementById(b.ids[1]).value } });
        resetInputs(key); // zeigt, was der Server wirklich gespeichert hat (leer = Standardtext)
        closeEditor(key);
        flash(tx("Text gespeichert ✓"));
        return true;
      } catch (e) {
        err.textContent = e.message;
        return false;
      }
    };
    root.querySelectorAll("[data-edit-text]").forEach((btn) => { btn.onclick = () => { const key = btn.getAttribute("data-edit-text"); if (state.notifEditing === key) { resetInputs(key); closeEditor(key); } else openEditor(key); }; });
    root.querySelectorAll("[data-cancel-text]").forEach((btn) => { btn.onclick = () => { const key = btn.getAttribute("data-cancel-text"); resetInputs(key); closeEditor(key); }; });
    root.querySelectorAll("[data-save-text]").forEach((btn) => { btn.onclick = () => saveText(btn.getAttribute("data-save-text")); });
    root.querySelectorAll("[data-default-text]").forEach((btn) => {
      btn.onclick = () => {
        const key = btn.getAttribute("data-default-text"); const b = bubbleOf(key); const d = state.notifDefaults[b.kind];
        document.getElementById(b.ids[0]).value = d[b.fields[0]];
        document.getElementById(b.ids[1]).value = d[b.fields[1]];
        paintFromInputs(key);
      };
    });
    const lastField = {};
    root.querySelectorAll("[data-field-of]").forEach((inp) => {
      const key = inp.getAttribute("data-field-of");
      inp.addEventListener("focus", () => { lastField[key] = inp; });
      inp.addEventListener("input", () => paintFromInputs(key));
    });
    root.querySelectorAll(".notif-editor").forEach((ed) => {
      const key = ed.id.replace("ed-", "");
      ed.querySelectorAll("[data-insert]").forEach((chip) => {
        // mousedown verhindert, dass das Textfeld beim Antippen den Fokus (und die Cursor-Position) verliert
        chip.addEventListener("mousedown", (e) => e.preventDefault());
        chip.onclick = () => {
          const b = bubbleOf(key);
          const field = lastField[key] || document.getElementById(b.ids[1]);
          const text = chip.getAttribute("data-insert");
          field.focus();
          const start = field.selectionStart == null ? field.value.length : field.selectionStart;
          const end = field.selectionEnd == null ? field.value.length : field.selectionEnd;
          field.setRangeText(text, start, end, "end");
          field.dispatchEvent(new Event("input", { bubbles: true }));
        };
      });
    });

    // Test-Nachricht (speichert einen gerade offenen Text vorher)
    root.querySelectorAll(".btn-test-notif").forEach((btn) => {
      btn.onclick = async () => {
        const kind = btn.getAttribute("data-kind");
        const k = NOTIF_KINDS.find((x) => x.kind === kind);
        for (const bub of k.bubbles) {
          if (state.notifEditing === bub.key && !(await saveText(bub.key))) return;
        }
        btn.disabled = true;
        try {
          const r = await post("/notifications/test", { kind });
          flash(tx("Test gesendet an {sent} von {devices} deiner Geräte.", { sent: r.sent, devices: r.devices }));
        } catch (e) {
          flash(e.message, true);
        }
        btn.disabled = false;
      };
    });

    const copy = document.getElementById("btn-copy-tick-url");
    if (copy) copy.onclick = async () => {
      const url = document.getElementById("tick-url").textContent;
      try { await navigator.clipboard.writeText(url); copy.textContent = tx("Kopiert ✓"); }
      catch (e) {
        const range = document.createRange(); range.selectNodeContents(document.getElementById("tick-url"));
        const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(range);
        copy.textContent = tx("Markiert – jetzt kopieren");
      }
      setTimeout(() => { copy.textContent = tx("Adresse kopieren"); }, 2500);
    };
  }

  function renderPushBody() {
    const p = state.push;
    const err = p.error ? `<div class="error">${esc(p.error)}</div>` : "";
    if (!p.available) return `<p class="soft">${tx("Der Trainer hat Benachrichtigungen gerade ausgeschaltet.")}</p>`;
    if (!p.supported) {
      return `<p>${p.isIOS && !p.standalone
        ? tx("Auf dem iPhone funktionieren Benachrichtigungen, wenn die App auf dem Home-Bildschirm liegt: In Safari auf „Teilen“ tippen, „Zum Home-Bildschirm“ wählen und die App von dort öffnen.")
        : tx("Dieses Gerät oder dieser Browser unterstützt keine Benachrichtigungen.")}</p>`;
    }
    if (p.permission === "denied") return `<p>${tx("Benachrichtigungen sind für diese App blockiert. Erlaube sie in den Einstellungen deines Handys oder Browsers und lade die Seite neu.")}</p>`;
    if (!p.subscribed) {
      const wants = [
        p.types.reminder && tx("eine Erinnerung, wenn du noch nicht abgestimmt hast"),
        p.types.change && tx("eine Nachricht, wenn ein Training geändert oder abgesagt wird"),
        p.types.summary && tx("die Übersicht der Zusagen (Trainer)"),
      ].filter(Boolean);
      return `<div class="stack"><p class="soft">${tx("Du bekommst {list}.", { list: wants.join(", ") })}</p>${err}
        <div><button type="button" class="btn" id="btn-push-enable" data-act="push-enable" ${p.busy ? "disabled" : ""}>${p.busy ? tx("Einen Moment …") : tx("Benachrichtigungen einschalten")}</button></div></div>`;
    }
    const row = (key, label) => p.types[key] ? `<label class="setting-row"><span class="setting-title">${label}</span><input type="checkbox" class="toggle" data-push-pref="${key}" ${p.prefs[key] ? "checked" : ""}></label>` : "";
    return `
      ${row("reminder", tx("Erinnerung, wenn ich noch nicht abgestimmt habe"))}
      ${row("change", tx("Änderungen und Absagen von Trainings"))}
      ${row("summary", tx("Übersicht der Zusagen (Trainer)"))}
      ${err}
      <button type="button" class="link small" id="btn-push-disable" data-act="push-disable" ${p.busy ? "disabled" : ""}>${tx("Auf diesem Gerät ausschalten")}</button>`;
  }

  // ---------- Verwaltung (nur fuer Trainer; der Server prueft jede Aktion zusaetzlich) ----------

  function renderAdmin() {
    const tabs = [["trainings", tx("Trainings")], ["spielplan", tx("Spielplan")], ["spieler", tx("Spieler")], ["optionen", tx("Optionen")], ["protokoll", tx("Protokoll")]];
    const body = { trainings: adminTrainings, spielplan: adminMatches, spieler: adminPlayers, optionen: adminOptions, protokoll: renderLogSection }[state.adminSection];
    return `
      <div class="subnav" data-scroll="subnav">${tabs.map(([k, l]) => `<button type="button" data-act="admin-section" data-section="${k}" data-fk="as-${k}" ${state.adminSection === k ? 'aria-current="page"' : ""}>${l}</button>`).join("")}</div>
      ${body()}`;
  }

  const formToggle = (kind, label, ic = "plus") => `<button type="button" class="btn ${state.adminForm === kind ? "ghost on" : "ghost"}" data-act="admin-form" data-form-kind="${kind}" data-fk="af-${kind}" aria-expanded="${state.adminForm === kind}">${ic ? icon(ic) : ""}${label}</button>`;

  // Vorschlag fuer den Ort: der zuletzt am haeufigsten verwendete
  function usualPlace() {
    const n = {};
    state.trainings.slice(-30).forEach((t) => { n[t.ort] = (n[t.ort] || 0) + 1; });
    return Object.keys(n).sort((a, b) => n[b] - n[a])[0] || "";
  }

  // --- Trainings ---

  function trainingFields(prefix, t) {
    return `
      <div class="grid2">${field(`${prefix}-date`, "date", tx("Datum"), { type: "date", value: t.date || "" })}${field(`${prefix}-time`, "time", tx("Uhrzeit"), { type: "time", value: t.time || "19:00" })}</div>
      ${field(`${prefix}-ort`, "ort", tx("Ort"), { value: t.ort || "", attrs: `maxlength="120" placeholder="${tx("z. B. Sportplatz Hauptplatz 1")}"` })}
      ${field(`${prefix}-note`, "note", tx("Hinweis (optional)"), { value: t.note || "", attrs: `maxlength="500" placeholder="${tx("z. B. Balldienst: Max und Julia")}"` })}`;
  }

  function adminTrainings() {
    const week = weekList(trainingsInWeek(), adminTrainingCard, (m) => `<button type="button" class="btn sm ghost" data-act="goto-match" aria-label="${tx("Spiel bearbeiten")}" title="${tx("Spiel bearbeiten")}">${icon("edit")}</button>`);
    const isThisWeek = toISODate(state.weekStart) === toISODate(thisWeek());
    const days = [["1", tx("Mo"), 1], ["2", tx("Di"), 1], ["3", tx("Mi")], ["4", tx("Do"), 1], ["5", tx("Fr")], ["6", tx("Sa")], ["0", tx("So")]];
    return `
      <div class="btns">${formToggle("training", tx("Neues Training"))}${formToggle("series", tx("Serientermine"))}</div>
      ${state.adminForm === "training" ? `
      <form class="panel stack" data-form="new-training" data-keep novalidate>
        <h2>${tx("Neues Training")}</h2>
        ${trainingFields("new", { ort: usualPlace() })}
        ${errBox}<div><button class="btn" id="btn-add-training">${tx("Training anlegen")}</button></div>
      </form>` : ""}
      ${state.adminForm === "series" ? `
      <form class="panel stack" data-form="series" data-keep novalidate>
        <h2>${tx("Serientermine")}</h2>
        <p class="soft">${tx("Legt im gewählten Zeitraum an jedem ausgewählten Wochentag ein Training an. Schon vorhandene Termine werden übersprungen.")}</p>
        <div><span class="f-label">${tx("Wochentage")}</span><div class="days">${days.map(([v, l, on]) => `<label><input type="checkbox" id="series-d${v}" name="day" value="${v}" ${on ? "checked" : ""}><span>${l}</span></label>`).join("")}</div></div>
        <div class="grid2">${field("series-start", "start", tx("Von"), { type: "date" })}${field("series-end", "end", tx("Bis"), { type: "date" })}</div>
        <div class="grid2">${field("series-time", "time", tx("Uhrzeit"), { type: "time", value: "19:00" })}${field("series-ort", "ort", tx("Ort"), { value: usualPlace(), attrs: 'maxlength="120"' })}</div>
        ${field("series-note", "note", tx("Hinweis (optional)"), { attrs: 'maxlength="500"' })}
        ${errBox}<div><button class="btn" id="btn-create-series">${tx("Serientermine anlegen")}</button></div>
      </form>` : ""}
      ${renderMatchCard()}
      ${renderWeekNav(isThisWeek)}
      ${week.length ? week.join("") : `<p class="empty">${tx("Kein Training in dieser Woche.")}</p>`}`;
  }

  function adminTrainingCard(t) {
    const panel = state.adminPanel && state.adminPanel.id === t.id ? state.adminPanel.kind : null;
    const btn = (kind, label) => `<button type="button" class="btn sm ghost ${panel === kind ? "on" : ""}" data-act="admin-panel" data-kind="${kind}" data-fk="ap${t.id}${kind}" aria-expanded="${panel === kind}">${label}</button>`;
    const drawer = !panel ? "" : `<div class="drawer">${{ rsvp: drawerRsvp, guests: drawerGuests, edit: drawerEdit, cancel: drawerCancel }[panel](t)}</div>`;
    return `
      <article class="tcard ${t.cancelled ? "cancelled" : ""}" data-admin-id="${t.id}">
        <div class="tline">${dayBlock(t.date)}
          <div class="tinfo"><b>${uhr(t.time)}</b><div>${esc(t.ort)}</div>${t.note ? `<div>${esc(t.note)}</div>` : ""}${t.cancelled && t.cancelReason ? `<div>${tx("Grund:")} ${esc(t.cancelReason)}</div>` : ""}</div>
          ${t.cancelled ? `<span class="chip absage plain">${tx("Abgesagt")}</span>` : ""}
        </div>
        ${t.cancelled ? "" : `<button type="button" class="tally" data-act="admin-panel" data-kind="rsvp" data-fk="ap${t.id}rsvp" aria-expanded="${panel === "rsvp"}">${tallyInner(t)}<span class="more">${tx("Antworten eintragen")}${icon("down")}</span></button>`}
        ${panel === "rsvp" ? drawer : ""}
        <div class="acts">
          ${t.cancelled ? `<button type="button" class="btn sm ghost" data-act="reinstate">${tx("Findet doch statt")}</button>` : btn("guests", t.guests.length ? tx("Gäste ({n})", { n: t.guests.length }) : tx("Gäste"))}
          ${btn("edit", tx("Bearbeiten"))}
          ${t.cancelled ? "" : btn("cancel", tx("Absagen …"))}
          <button type="button" class="btn sm ghost danger" data-act="delete-training" aria-label="${tx("Training löschen")}" title="${tx("Training löschen")}">${icon("trash")}</button>
        </div>
        ${panel === "rsvp" ? "" : drawer}
      </article>`;
  }

  // Alle Spieler mit ihrer Antwort; antippen zum Aendern (gilt auch nach der Abstimmfrist)
  function drawerRsvp(t) {
    const data = state.openOverview[t.id];
    if (!data) return spinner(tx("Lade …"));
    const all = ["offen", "zusage", "vielleicht", "absage"].flatMap((s) => data.groups[s].map((p) => Object.assign({ status: s === "offen" ? null : s }, p)))
      .sort((a, b) => a.name.localeCompare(b.name, "de"));
    const q = state.rsvpFilter.toLowerCase();
    const list = all.filter((p) => p.name.toLowerCase().includes(q));
    return `
      <p class="soft small" style="margin-bottom:10px">${tx("Tippe auf einen Spieler, um seine Antwort einzutragen. Das geht auch nach der Abstimmfrist.")}</p>
      ${all.length > 10 ? `<input type="search" id="rsvp-filter" data-filter="rsvpFilter" value="${esc(state.rsvpFilter)}" placeholder="${tx("Spieler suchen …")}" aria-label="${tx("Spieler suchen …")}" style="margin-bottom:6px">` : ""}
      <div class="plist" data-scroll="rsvp${t.id}">${list.map((p) => {
        const open = state.rsvpPlayer === p.id;
        const chosen = open && state.rsvpPending ? state.rsvpPending : p.status;
        return `<div class="prow" data-player="${p.id}">
          <button type="button" data-act="rsvp-player" data-fk="rp${p.id}" aria-expanded="${open}"><span>${esc(p.name)}${p.reason ? `<small>${esc(p.reason)}</small>` : ""}</span>${statusChip(p.status)}</button>
          ${open ? `<div class="open">
            <div class="vote four">${["zusage", "vielleicht", "absage"].map((s) => `<button type="button" data-act="rsvp-set" data-status="${s}" aria-pressed="${chosen === s}">${icon(STATUS_ICON[s])}<span>${statusLabel(s)}</span></button>`).join("")}<button type="button" data-act="rsvp-set" data-status="offen" aria-pressed="false">${icon("minus")}<span>${tx("Offen")}</span></button></div>
            ${state.rsvpPending ? `<form class="inline-form" data-form="rsvp-reason" data-keep novalidate>${field(`rsvp-reason-${p.id}`, "reason", tx("Grund"), { attrs: 'maxlength="300" autocomplete="off"' })}<button class="btn">${tx("Speichern")}</button></form><div class="error" id="rsvp-err" role="alert"></div>` : ""}
          </div>` : ""}</div>`;
      }).join("") || `<p class="empty">${tx("Niemand gefunden.")}</p>`}</div>`;
  }

  function drawerGuests(t) {
    return `<div class="stack">
      ${t.guests.length ? `<div class="guests">${t.guests.map((g) => `<span>${esc(g.name)}<button type="button" data-act="remove-guest" data-guest="${g.id}" aria-label="${tx("{name} entfernen", { name: esc(g.name) })}">${icon("x")}</button></span>`).join("")}</div>` : `<p class="soft">${tx("Noch keine Gastspieler für dieses Training.")}</p>`}
      <form class="inline-form" data-form="add-guest" data-keep novalidate>${field(`guest-${t.id}`, "name", tx("Name des Gastspielers"), { attrs: 'maxlength="60" autocomplete="off"' })}<button class="btn">${tx("Hinzufügen")}</button></form>
    </div>`;
  }

  function drawerEdit(t) {
    return `<form class="stack" data-form="edit-training" data-keep novalidate>${trainingFields(`et-${t.id}`, t)}${errBox}
      <div class="btns"><button class="btn sm">${tx("Speichern")}</button><button type="button" class="btn sm ghost" data-act="close-panel">${tx("Abbrechen")}</button></div></form>`;
  }

  function drawerCancel(t) {
    return `<form class="stack" data-form="cancel-training" data-keep novalidate>
      <p class="soft">${tx("Das Training bleibt als „Abgesagt“ sichtbar und zählt nicht in der Statistik. Wer Benachrichtigungen eingeschaltet hat, erfährt es sofort.")}</p>
      ${field(`cr-${t.id}`, "reason", tx("Grund (optional)"), { attrs: `maxlength="200" placeholder="${tx("z. B. Platz gesperrt")}"` })}${errBox}
      <div class="btns"><button class="btn sm danger">${tx("Training absagen")}</button><button type="button" class="btn sm ghost" data-act="close-panel">${tx("Abbrechen")}</button></div></form>`;
  }

  // --- Spielplan ---

  function matchFields(prefix, m) {
    return `
      ${field(`${prefix}-opponent`, "opponent", tx("Gegner"), { value: m.opponent || "", attrs: `maxlength="80" placeholder="${tx("z. B. FC Münzkirchen")}"` })}
      <div class="grid2">${field(`${prefix}-date`, "date", tx("Datum"), { type: "date", value: m.date || "" })}${field(`${prefix}-time`, "time", tx("Uhrzeit"), { type: "time", value: m.time || "" })}</div>
      <label class="f" for="${prefix}-home"><span>${tx("Heim oder auswärts")}</span><select id="${prefix}-home" name="isHome"><option value="1" ${m.isHome !== false ? "selected" : ""}>${tx("Heimspiel")}</option><option value="0" ${m.isHome === false ? "selected" : ""}>${tx("Auswärtsspiel")}</option></select></label>
      <div class="grid2">${field(`${prefix}-round`, "round", tx("Runde (optional)"), { value: m.round || "", attrs: `maxlength="60" placeholder="${tx("z. B. Runde 14")}"` })}${field(`${prefix}-ref`, "referee", tx("Schiedsrichter (optional)"), { value: m.referee || "", attrs: 'maxlength="80"' })}</div>
      ${field(`${prefix}-ort`, "ort", tx("Ort (optional)"), { value: m.ort || "", attrs: 'maxlength="120"' })}
      ${field(`${prefix}-note`, "note", tx("Hinweis (optional)"), { value: m.note || "", attrs: 'maxlength="300"' })}
      ${field(`${prefix}-logo`, "opponentLogoUrl", tx("Logo des Gegners (Bild-Adresse, optional)"), { value: m.opponentLogoUrl || "", attrs: 'placeholder="https://…" inputmode="url" autocapitalize="off"' })}`;
  }

  // Spielplan automatisch vom ÖFB (offizielles Kalender-Abo der Mannschaft)
  function renderOefbPanel() {
    const o = state.oefb || { url: "", team: "", lastOk: null, error: "" };
    const linkForm = (label) => `
      <form class="stack" data-form="oefb-connect" data-keep novalidate>
        ${field("oefb-url", "url", tx("Kalender-Link vom ÖFB"), { value: o.url || OEFB_CALENDAR, attrs: 'inputmode="url" autocapitalize="off" spellcheck="false"' })}
        ${errBox}<div class="btns"><button class="btn">${label}</button>${o.url ? `<button type="button" class="btn ghost" data-act="oefb-setup">${tx("Abbrechen")}</button>` : ""}</div>
      </form>`;
    const help = `
      <details class="hint-box" ${o.error ? "open" : ""}>
        <summary>${o.url ? tx("Abgleich klappt nicht?") : tx("Andere Mannschaft oder klappt nicht?")}</summary>
        <p class="small">${tx("Andere Mannschaft, zum Beispiel die Reserve: Auf der ÖFB-Vereinsseite unter „Termine“ das Kalender-Symbol neben der Mannschaft suchen, den Link kopieren und hier einfügen.")} <a href="${OEFB_PAGE}" target="_blank" rel="noopener">${tx("Vereinsseite öffnen")}</a></p>
        <p class="small" style="margin-top:8px">${tx("Antwortet der ÖFB nicht: Kalenderdatei am Computer herunterladen und hier auswählen.")} <a href="${esc(o.url || OEFB_CALENDAR)}" target="_blank" rel="noopener">${tx("Datei herunterladen")}</a></p>
        <label class="btn sm ghost" style="margin:10px 0 14px" for="oefb-file">${tx("Kalenderdatei auswählen")}<input type="file" id="oefb-file" accept=".ics,text/calendar" class="sr-file"></label>
      </details>`;
    if (!o.url) {
      return `<section class="panel stack"><h2>${tx("Spielplan automatisch vom ÖFB")}</h2>
        <p class="soft">${tx("Einmal verbinden, dann kommen alle Spiele der Kampfmannschaft mit Gegner, Uhrzeit, Runde, Sportplatz und Wappen von selbst. Verschiebungen auch. Schon eingetragene Spiele werden übernommen, nicht verdoppelt.")}</p>
        ${linkForm(tx("Mit dem ÖFB verbinden"))}${help}</section>`;
    }
    return `<section class="panel stack">
      <div class="panel-head"><div style="min-width:0"><h2>${tx("Spielplan automatisch vom ÖFB")}</h2><p class="soft small">${esc(o.team)}${o.lastOk ? `<br>${tx("Zuletzt abgeglichen: {when}", { when: relTime(o.lastOk) })}` : ""}</p></div>
        <button type="button" class="btn sm" id="btn-oefb-sync" data-act="oefb-sync">${tx("Abgleichen")}</button></div>
      ${o.error ? `<div class="error">${esc(o.error)}</div>` : ""}
      ${state.oefbSetup ? linkForm(tx("Link speichern")) : `<div class="btns"><button type="button" class="btn sm ghost" data-act="oefb-setup">${tx("Mannschaft wechseln")}</button><button type="button" class="btn sm ghost danger" data-act="oefb-disconnect">${tx("Trennen")}</button></div>`}
      ${help}</section>`;
  }

  function oefbResultText(r) {
    if (!r) return "";
    const parts = [r.added && tx("{n} neu", { n: r.added }), r.adopted && tx("{n} vorhandene übernommen", { n: r.adopted }), r.changed && tx("{n} geändert", { n: r.changed }), r.removed && tx("{n} entfernt", { n: r.removed })].filter(Boolean);
    return parts.length ? `${tx("Spielplan abgeglichen:")} ${parts.join(", ")}` : tx("Spielplan ist auf dem neuesten Stand");
  }
  async function afterOefb(r) { state.oefb = r.state; state.oefbSetup = false; await loadMatches(); render(); return oefbResultText(r.result); }

  function adminMatches() {
    const upcoming = upcomingMatches();
    const past = state.matches.filter(matchOver).sort(byTime).reverse();
    const LIMIT = 8;
    const shown = state.allMatches ? upcoming : upcoming.slice(0, LIMIT);
    const row = (m) => state.editingMatchId === m.id
      ? `<form class="stack drawer" data-form="edit-match" data-match="${m.id}" data-keep novalidate>${matchFields(`em-${m.id}`, m)}${errBox}<div class="btns"><button class="btn sm">${tx("Speichern")}</button><button type="button" class="btn sm ghost" data-act="cancel-edit-match">${tx("Abbrechen")}</button></div></form>`
      : `<div data-match="${m.id}">${matchRow(m, `<div class="btns" style="flex-wrap:nowrap"><button type="button" class="btn sm ghost" data-act="edit-match" aria-label="${tx("Bearbeiten")}" title="${tx("Bearbeiten")}">${icon("edit")}</button><button type="button" class="btn sm ghost danger" data-act="delete-match" aria-label="${tx("Spiel löschen")}" title="${tx("Spiel löschen")}">${icon("trash")}</button></div>`)}</div>`;
    return `
      ${renderOefbPanel()}
      <div class="btns">${formToggle("match", tx("Neues Spiel"))}${formToggle("import", tx("Liste importieren"))}</div>
      ${state.adminForm === "match" ? `<form class="panel stack" data-form="new-match" data-keep novalidate><h2>${tx("Neues Spiel")}</h2>${matchFields("nm", {})}${errBox}<div><button class="btn" id="btn-save-next-match">${tx("Spiel anlegen")}</button></div></form>` : ""}
      ${state.adminForm === "import" ? `
      <form class="panel stack" data-form="import-matches" data-keep novalidate>
        <h2>${tx("Spielplan importieren")}</h2>
        <p class="soft">${tx("So geht’s am schnellsten: Vorlage kopieren, einer KI wie Claude den Spielplan der neuen Saison geben und um genau dieses Format bitten. Die Antwort hier einfügen.")}</p>
        <div class="btns"><button type="button" class="btn sm ghost" id="btn-copy-format" data-act="copy-format">${tx("Vorlage kopieren")}</button></div>
        <label class="f" for="bulk-json"><span>${tx("Liste der Spiele")}</span><textarea class="code" id="bulk-json" name="json" spellcheck="false" placeholder="${esc(BULK_MATCH_FORMAT_EXAMPLE)}"></textarea></label>
        <p class="soft small">${tx("Nötig sind opponent, date, time und isHome. Möglich sind auch round, opponentLogoUrl, ort, referee und note.")}</p>
        ${errBox}<div><button class="btn" id="btn-bulk-import-matches">${tx("Spiele importieren")}</button></div>
      </form>` : ""}
      <section class="panel">
        <h2>${upcoming.length === 1 ? tx("1 Spiel steht bevor") : tx("{n} Spiele stehen bevor", { n: upcoming.length })}</h2>
        <div>${shown.map(row).join("") || `<p class="empty">${tx("Trage ein Spiel ein, dann erscheint es bei allen auf der Startseite.")}</p>`}</div>
        ${upcoming.length > LIMIT ? `<button type="button" class="link small" data-act="all-matches">${state.allMatches ? tx("Weniger anzeigen") : tx("Alle {n} Spiele anzeigen", { n: upcoming.length })}</button>` : ""}
      </section>
      ${past.length ? `<section class="panel"><button type="button" class="link" data-act="past-matches">${state.showPastMatches ? tx("Vergangene Spiele ausblenden") : past.length === 1 ? tx("1 vergangenes Spiel anzeigen") : tx("{n} vergangene Spiele anzeigen", { n: past.length })}</button>${state.showPastMatches ? `<div>${past.map(row).join("")}</div>` : ""}</section>` : ""}`;
  }

  // --- Spieler ---

  function adminPlayers() {
    const q = state.playersFilter.toLowerCase();
    const list = state.players.filter((p) => p.name.toLowerCase().includes(q) || p.email.toLowerCase().includes(q));
    return `
      <section class="panel">
        <h2>${state.players.length === 1 ? tx("1 Spieler") : tx("{n} Spieler", { n: state.players.length })}</h2>
        <input type="search" id="players-filter" data-filter="playersFilter" value="${esc(state.playersFilter)}" placeholder="${tx("Spieler suchen …")}" aria-label="${tx("Spieler suchen …")}" style="margin-bottom:6px">
        <div class="plist" style="max-height:none" data-scroll="players">${list.map((p) => {
          const open = state.playerOpen === p.id, self = p.id === state.me.id;
          return `<div class="prow" data-player="${p.id}">
            <button type="button" data-act="open-player" data-fk="pl${p.id}" aria-expanded="${open}"><span>${esc(p.name)}<small>${esc(p.email)}</small></span>${p.isAdmin ? `<span class="badge">${tx("Trainer")}</span>` : ""}${icon("down")}</button>
            ${open ? `<div class="open"><div class="btns">
              ${self ? "" : `<button type="button" class="btn sm ghost" data-act="reset-password">${tx("Neues Passwort vergeben")}</button>`}
              <button type="button" class="btn sm ghost" data-act="toggle-admin">${p.isAdmin ? tx("Trainer-Rechte entziehen") : tx("Zum Trainer machen")}</button>
              ${self ? "" : `<button type="button" class="btn sm ghost danger" data-act="delete-player">${tx("Spieler löschen")}</button>`}
            </div></div>` : ""}</div>`;
        }).join("") || `<p class="empty">${tx("Niemand gefunden.")}</p>`}</div>
      </section>`;
  }

  // --- Optionen ---

  // Aufklappbarer Bereich (zeigt zugeklappt nur Titel + Kurzstatus)
  function optSection(key, title, status, bodyHtml) {
    return `
      <details class="opt-section" data-opt="${key}" ${state.optOpen[key] ? "open" : ""}>
        <summary><span class="opt-title">${esc(title)}</span><span class="opt-status">${esc(status || "")}</span>${icon("down")}</summary>
        <div class="opt-body">${bodyHtml}</div>
      </details>`;
  }

  const switchRow = (id, title, hint, on) => `
    <label class="setting-row" for="${id}"><span><span class="setting-title">${title}</span><br><span class="setting-hint">${hint}</span></span><input type="checkbox" class="toggle" id="${id}" ${on ? "checked" : ""}></label>`;

  // Vorschlag fuer eine neue Saison: schliesst an die letzte an (Trainer kann alles anpassen)
  function suggestSeason() {
    const lastEnd = state.seasons.map((s) => s.endDate).sort().pop();
    const from = lastEnd && lastEnd >= todayKey() ? addDays(localDay(lastEnd), 1) : localDay(todayKey());
    const spring = from.getMonth() < 6;
    const year = from.getFullYear();
    return spring
      ? { name: tx("Frühjahrssaison {year}", { year }), start: toISODate(from), end: `${year}-06-30` }
      : { name: tx("Herbstsaison {year}", { year }), start: toISODate(from), end: `${year}-12-31` };
  }

  function seasonRow(s) {
    if (state.editingSeasonId === s.id) {
      return `<form class="stack drawer" data-form="edit-season" data-season="${s.id}" data-keep novalidate>
        ${field(`se-${s.id}-name`, "name", tx("Name"), { value: s.name, attrs: 'maxlength="80"' })}
        <div class="grid2">${field(`se-${s.id}-start`, "startDate", tx("Von"), { type: "date", value: s.startDate })}${field(`se-${s.id}-end`, "endDate", tx("Bis"), { type: "date", value: s.endDate })}</div>
        ${errBox}<div class="btns"><button class="btn sm">${tx("Speichern")}</button><button type="button" class="btn sm ghost" data-act="cancel-season">${tx("Abbrechen")}</button></div></form>`;
    }
    const current = s.id === state.currentSeasonId;
    return `<div class="list-item" data-season="${s.id}"><span><b>${esc(s.name)}</b> ${current ? `<span class="badge">${tx("läuft gerade")}</span>` : ""}<br><span class="soft small">${fmtDate(s.startDate)} – ${fmtDate(s.endDate)}</span></span>
      <span class="btns"><button type="button" class="btn sm ghost" data-act="edit-season">${tx("Bearbeiten")}</button>${current ? "" : `<button type="button" class="btn sm ghost danger" data-act="delete-season" aria-label="${tx("Saison löschen")}" title="${tx("Saison löschen")}">${icon("trash")}</button>`}</span></div>`;
  }

  function adminOptions() {
    const current = state.seasons.find((s) => s.id === state.currentSeasonId);
    const sug = suggestSeason();
    return `
      ${optSection("notif", tx("Benachrichtigungen"), notifSummaryText(), renderNotifAdminCard())}
      ${optSection("saison", tx("Saisonen"), current ? current.name : tx("keine läuft gerade"), `
        <p class="soft">${tx("Trainings gehören automatisch zu der Saison, in deren Zeitraum sie fallen. Mit jeder neuen Saison beginnt die Statistik wieder bei null.")}</p>
        <div style="margin-top:10px">${state.seasons.map(seasonRow).join("")}</div>
        <form class="stack drawer" data-form="new-season" data-keep novalidate>
          <h3>${tx("Neue Saison")}</h3>
          ${field("season-name", "name", tx("Name"), { value: sug.name, attrs: 'maxlength="80"' })}
          <div class="grid2">${field("season-start", "startDate", tx("Von"), { type: "date", value: sug.start })}${field("season-end", "endDate", tx("Bis"), { type: "date", value: sug.end })}</div>
          ${errBox}<div><button class="btn sm" id="btn-add-season">${tx("Saison anlegen")}</button></div>
        </form>`)}
      ${optSection("sicht", tx("Sichtbarkeit"), state.reasonsTrainerOnly ? tx("Gründe nur für Trainer") : tx("Gründe für alle"), `
        ${switchRow("toggle-reasons-trainer-only", tx("Gründe nur für Trainer sichtbar"), tx("Spieler sehen bei „Vielleicht“ und „Absage“ nur ihren eigenen Grund. Namen und Zähler bleiben für alle sichtbar."), state.reasonsTrainerOnly)}
        ${switchRow("toggle-match-banner", tx("Nächstes Spiel anzeigen"), tx("Zeigt das nächste Spiel auf der Startseite."), state.showMatchBanner)}`)}
      ${optSection("wort", tx("Vereinswort"), state.clubWord ? tx("festgelegt") : tx("nicht festgelegt"), `
        <p class="soft" style="margin-bottom:12px">${tx("Wer sich neu registriert, muss dieses Wort eingeben. So kommen keine Fremden herein, die nur den Link kennen. Leer lassen heißt: kein Wort nötig.")}</p>
        <form class="inline-form" data-form="club-word" data-keep novalidate>${field("club-word-input", "word", tx("Vereinswort"), { value: state.clubWord, attrs: `maxlength="40" autocomplete="off" autocapitalize="off" placeholder="${tx("z. B. Forelle")}"` })}<button class="btn">${tx("Speichern")}</button></form>`)}`;
  }

  // --- Protokoll ---

  function renderLogSection() {
    if (state.logError) return `<section class="panel stack"><h2>${tx("Protokoll")}</h2><div class="error">${esc(state.logError)}</div><div><button type="button" class="btn sm" data-act="log-refresh">${tx("Erneut versuchen")}</button></div></section>`;
    if (!state.logEntries) return `<section class="panel">${spinner(tx("Lade …"))}</section>`;
    const today = todayKey(), yesterday = toISODate(addDays(localDay(today), -1));
    const filters = [["alle", tx("Alle")], ["rsvp", tx("Rückmeldungen")], ["verwaltung", tx("Verwaltung")], ["konto", tx("Konten")]];
    const list = state.logEntries.filter((e) => state.logFilter === "alle" || e.category === state.logFilter);
    const shown = list.slice(0, state.logShown);
    let html = "", lastDay = "";
    shown.forEach((e) => {
      const d = new Date(e.createdAt), key = dayKey(d);
      if (key !== lastDay) { lastDay = key; html += `<h3 class="log-day">${key === today ? tx("Heute") : key === yesterday ? tx("Gestern") : esc(fmtLong(key))}</h3>`; }
      html += `<div class="log-item log-${esc(e.category)}${e.tag ? ` log-tag-${esc(e.tag)}` : ""}"><div class="log-time">${esc(d.toLocaleTimeString(I18N.locale(), { timeZone: TZ, hour: "2-digit", minute: "2-digit", hour12: false }))}</div><div class="log-body"><b>${esc(e.actor || tx("Nicht angemeldet"))}</b>: ${esc(e.text)}</div></div>`;
    });
    return `
      <section class="panel">
        <div class="panel-head"><h2>${tx("Protokoll")}</h2><button type="button" class="btn sm ghost" id="btn-log-refresh" data-act="log-refresh">${tx("Aktualisieren")}</button></div>
        <p class="soft small">${tx("Alles aus den letzten {days} Tagen. Ältere Einträge werden automatisch gelöscht.", { days: state.logRetentionDays })}</p>
        <div class="quick" style="margin-top:12px">${filters.map(([k, l]) => `<button type="button" data-act="log-filter" data-filter-key="${k}" data-fk="lf-${k}" aria-pressed="${state.logFilter === k}">${l}</button>`).join("")}</div>
        ${list.length === 0 ? `<p class="empty" style="margin-top:14px">${tx("Keine Einträge in diesem Zeitraum.")}</p>` : html}
        ${list.length > shown.length ? `<button type="button" class="link" data-act="log-more">${tx("Mehr anzeigen ({n} weitere)", { n: list.length - shown.length })}</button>` : ""}
      </section>`;
  }

  // ---------- Aktionen ----------
  // Jeder Knopf traegt data-act="name", jedes Formular data-form="name"; hier steht, was dann passiert.

  const cardId = (el) => { const c = el.closest("[data-id],[data-admin-id]"); return Number(c.dataset.id || c.dataset.adminId); };
  const pick = (el, key) => Number(el.closest(`[data-${key}]`).dataset[key]);
  const focusSoon = (id) => { const el = $(id); if (el) { el.focus({ preventScroll: true }); el.scrollIntoView({ block: "nearest" }); } };

  const ACTIONS = {
    go: (el) => go(el.dataset.view),
    "retry-boot": () => boot(),
    "auth-mode": (el) => { state.authMode = el.dataset.mode; render(); },
    "toggle-pw": (el) => { const i = el.parentElement.querySelector("input"); i.type = i.type === "password" ? "text" : "password"; el.setAttribute("aria-label", i.type === "password" ? tx("Passwort anzeigen") : tx("Passwort verbergen")); },
    install: async () => { const p = state.installPrompt; state.installPrompt = null; p.prompt(); await p.userChoice; render(); },
    "hide-hint": (el) => { store.set(`hint-${el.dataset.hint}`, "0"); render(); },
    theme: (el) => { store.set("theme", el.dataset.themeValue); applyTheme(); render(); },
    logout: async () => {
      await pushDetachOnLogout();
      await post("/logout");
      Object.assign(state, { me: null, notifCfg: null, players: [], logEntries: null, stats: null, trainings: [], authMode: "login" });
      state.push.subscribed = false;
      await loadPublicInfo();
      render();
      window.scrollTo(0, 0);
    },

    // Startseite
    week: (el) => {
      closeAllOverviews(); state.adminPanel = null; state.reasonOpen = {};
      const step = Number(el.dataset.step);
      state.weekStart = step ? addDays(state.weekStart, 7 * step) : thisWeek();
      render();
    },
    vote: async (el) => {
      const id = cardId(el), t = trainingById(id), status = el.dataset.status;
      if (status === "zusage") {
        if (t.myStatus === "zusage") { if (state.reasonOpen[id]) { delete state.reasonOpen[id]; render(); } return; } // angefangene Absage verwerfen
        await submitRsvp(id, "zusage", "");
        return;
      }
      if (state.reasonOpen[id] === status) return;
      state.reasonOpen[id] = status;
      render();
      focusSoon(`reason-${id}-g`);
    },
    note: (el) => {
      const id = cardId(el), t = trainingById(id);
      state.reasonOpen[id] = "note";
      render();
      focusSoon(`reason-${id}-${t.myStatus === "zusage" ? "n" : "g"}`);
    },
    "quick-reason": (el) => { const i = el.closest("form").elements.reason; i.value = el.textContent; i.focus(); },
    "cancel-reason": (el) => { delete state.reasonOpen[cardId(el)]; render(); },
    overview: async (el) => {
      const id = cardId(el);
      if (state.openOverview[id]) delete state.openOverview[id];
      else state.openOverview[id] = await api(`/trainings/${id}/overview`);
      render();
    },
    fixtures: () => { state.fixturesOpen = !state.fixturesOpen; render(); },

    // Statistik
    "stats-mode": (el) => { state.statsMode = el.dataset.mode; render(); },
    "matrix-all": () => { state.matrixAll = !state.matrixAll; render(); },
    "export-csv": exportCsv,

    // Benachrichtigungen auf diesem Geraet
    "push-enable": enablePush,
    "push-disable": disablePush,

    // Verwaltung
    "admin-section": async (el) => {
      state.adminSection = el.dataset.section;
      state.adminForm = null; state.adminPanel = null;
      render();
      window.scrollTo(0, 0);
      if (state.adminSection === "protokoll") { await loadLog(); if (state.view === "admin") render(); } // immer frisch
    },
    "admin-form": (el) => { const k = el.dataset.formKind; state.adminForm = state.adminForm === k ? null : k; render(); },
    "admin-panel": async (el) => {
      const id = cardId(el), kind = el.dataset.kind, p = state.adminPanel;
      state.rsvpPlayer = null; state.rsvpPending = null; state.rsvpFilter = "";
      if (p && p.id === id && p.kind === kind) { state.adminPanel = null; render(); return; }
      state.adminPanel = { id, kind };
      delete state.openOverview[id];
      render();
      if (kind === "rsvp") {
        try { state.openOverview[id] = await api(`/trainings/${id}/overview`); } catch (e) { state.adminPanel = null; render(); throw e; }
        render();
      }
    },
    "close-panel": () => { state.adminPanel = null; render(); },
    "rsvp-player": (el) => { const pid = pick(el, "player"); state.rsvpPlayer = state.rsvpPlayer === pid ? null : pid; state.rsvpPending = null; render(); },
    "rsvp-set": async (el) => {
      const id = cardId(el), pid = pick(el, "player"), status = el.dataset.status;
      if (status === "vielleicht" || status === "absage") { state.rsvpPending = status; render(); focusSoon(`rsvp-reason-${pid}`); return; }
      await setPlayerRsvp(id, pid, status, "");
    },
    "remove-guest": async (el) => { await api(`/trainings/${cardId(el)}/guests/${el.dataset.guest}`, { method: "DELETE" }); await loadTrainings(); render(); },
    reinstate: async (el) => { await post(`/trainings/${cardId(el)}/cancel`, { cancelled: false }); await loadTrainings(); state.stats = null; render(); toast(tx("Training findet wieder statt")); },
    "delete-training": async (el) => {
      const t = trainingById(cardId(el));
      const n = t.zusageCount + t.vielleichtCount + t.absageCount;
      const ok = await ask({
        title: tx("Training löschen?"), yes: tx("Training löschen"), danger: true,
        bodyHtml: `<p>${esc(fmtLong(t.date))}, ${uhr(esc(t.time))}</p><p class="soft" style="margin-top:8px">${n ? tx("{n} Rückmeldungen gehen dabei verloren.", { n }) + " " : ""}${t.cancelled ? "" : tx("Fällt das Training nur aus, nimm besser „Absagen“: dann sehen es alle.")}</p>`,
      });
      if (!ok) return;
      await api(`/trainings/${t.id}`, { method: "DELETE" });
      await loadTrainings(); render(); toast(tx("Training gelöscht"));
    },

    "edit-match": (el) => { state.editingMatchId = pick(el, "match"); render(); },
    "goto-match": (el) => {
      const id = pick(el, "match"), m = state.matches.find((x) => x.id === id);
      Object.assign(state, { adminSection: "spielplan", adminForm: null, adminPanel: null, editingMatchId: id, allMatches: true });
      if (matchOver(m)) state.showPastMatches = true;
      render();
      const f = document.querySelector(`form[data-match="${id}"]`);
      if (f) f.scrollIntoView({ block: "center" });
    },
    "cancel-edit-match": () => { state.editingMatchId = null; render(); },
    "all-matches": () => { state.allMatches = !state.allMatches; render(); },
    "past-matches": () => { state.showPastMatches = !state.showPastMatches; render(); },
    "delete-match": async (el) => {
      const m = state.matches.find((x) => x.id === pick(el, "match"));
      if (!(await ask({ title: tx("Spiel löschen?"), yes: tx("Spiel löschen"), danger: true, bodyHtml: `<p>${esc(m.opponent)}, ${esc(fmtLong(m.date))}</p>${m.fromOefb ? `<p class="soft" style="margin-top:8px">${tx("Das Spiel stammt vom ÖFB und kommt beim nächsten Abgleich nicht wieder.")}</p>` : ""}` }))) return;
      await api(`/matches/${m.id}`, { method: "DELETE" });
      await loadMatches(); render(); toast(tx("Spiel gelöscht"));
    },
    "oefb-sync": async () => { try { toast(await afterOefb(await post("/oefb/sync"))); } catch (e) { await quietly(loadOefb()); render(); if (!state.oefb.error) throw e; } }, // Fehler steht sonst schon im Kasten
    "oefb-setup": () => { state.oefbSetup = !state.oefbSetup; render(); },
    "oefb-disconnect": async () => {
      if (!(await ask({ title: tx("Verbindung zum ÖFB trennen?"), yes: tx("Verbindung trennen"), danger: true, bodyHtml: `<p>${tx("Alle Spiele bleiben stehen, werden aber nicht mehr automatisch aktualisiert.")}</p>` }))) return;
      state.oefb = (await api("/oefb", { method: "DELETE" })).state; state.oefbSetup = false; render();
    },
    "copy-format": async (el) => { await copyText(BULK_MATCH_FORMAT_EXAMPLE); el.textContent = tx("Kopiert ✓"); setTimeout(() => { el.textContent = tx("Vorlage kopieren"); }, 2500); },

    "open-player": (el) => { const id = pick(el, "player"); state.playerOpen = state.playerOpen === id ? null : id; render(); },
    "toggle-admin": async (el) => {
      const p = state.players.find((x) => x.id === pick(el, "player")), self = p.id === state.me.id;
      const ok = await ask(p.isAdmin
        ? { title: tx("Trainer-Rechte entziehen?"), yes: tx("Rechte entziehen"), danger: true, bodyHtml: `<p>${self ? tx("Du kannst danach nichts mehr verwalten.") : tx("{name} kann danach nichts mehr verwalten.", { name: esc(p.name) })}</p>` }
        : { title: tx("Zum Trainer machen?"), yes: tx("Zum Trainer machen"), bodyHtml: `<p>${tx("{name} kann dann Trainings und Spieler verwalten und alle Einstellungen ändern.", { name: esc(p.name) })}</p>` });
      if (!ok) return;
      const r = await post(`/players/${p.id}/admin`);
      if (self && !r.isAdmin) { state.me.isAdmin = false; go("home"); return; }
      await loadPlayers(); render();
    },
    "reset-password": async (el) => {
      const p = state.players.find((x) => x.id === pick(el, "player"));
      if (!(await ask({ title: tx("Neues Passwort für {name}?", { name: p.name }), yes: tx("Passwort erzeugen"), bodyHtml: `<p>${tx("Das bisherige Passwort gilt dann nicht mehr. Alle Rückmeldungen und die Statistik bleiben erhalten.")}</p>` }))) return;
      const r = await post(`/players/${p.id}/reset-password`);
      const copy = await ask({
        title: tx("Neues Passwort für {name}", { name: p.name }), yes: tx("Passwort kopieren"), no: tx("Schließen"),
        bodyHtml: `<p>${tx("Schick es {name} zum Anmelden. Es wird nur jetzt angezeigt.", { name: esc(p.name) })}</p><code class="secret">${esc(r.password)}</code><p class="soft small">${tx("Anmeldung mit {email}. Danach fordert die App auf, ein eigenes Passwort festzulegen.", { email: esc(r.email) })}</p>`,
      });
      if (copy) { await copyText(r.password); toast(tx("Passwort kopiert")); }
    },
    "delete-player": async (el) => {
      const p = state.players.find((x) => x.id === pick(el, "player"));
      const ok = await ask({ title: tx("{name} löschen?", { name: p.name }), yes: tx("Spieler löschen"), danger: true, bodyHtml: `<p>${tx("Konto und alle bisherigen Rückmeldungen gehen verloren. Bei einem vergessenen Passwort reicht „Neues Passwort vergeben“.")}</p>` });
      if (!ok) return;
      await api(`/players/${p.id}`, { method: "DELETE" });
      state.playerOpen = null;
      await Promise.all([loadPlayers(), loadTrainings()]); render(); toast(tx("Spieler gelöscht"));
    },

    "edit-season": (el) => { state.editingSeasonId = pick(el, "season"); render(); },
    "cancel-season": () => { state.editingSeasonId = null; render(); },
    "delete-season": async (el) => {
      const s = state.seasons.find((x) => x.id === pick(el, "season"));
      if (!(await ask({ title: tx("{name} löschen?", { name: s.name }), yes: tx("Saison löschen"), danger: true, bodyHtml: `<p>${tx("Trainings und Spiele bleiben erhalten, zählen danach aber zu keiner Saison mehr.")}</p>` }))) return;
      await api(`/seasons/${s.id}`, { method: "DELETE" });
      if (String(state.statsSeasonId) === String(s.id)) state.statsSeasonId = "current";
      await loadSeasons(); render(); toast(tx("Saison gelöscht"));
    },

    "log-refresh": async () => { await loadLog(); render(); },
    "log-filter": (el) => { state.logFilter = el.dataset.filterKey; state.logShown = 150; render(); },
    "log-more": () => { state.logShown += 150; render(); },
  };

  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); }
    catch (e) { throw new Error(tx("Kopieren nicht möglich. Bitte den Text von Hand markieren.")); }
  }

  async function setPlayerRsvp(id, playerId, status, reason) {
    const counts = status === "offen"
      ? await api(`/trainings/${id}/rsvp-for/${playerId}`, { method: "DELETE" })
      : await post(`/trainings/${id}/rsvp-for/${playerId}`, { status, reason });
    const t = trainingById(id);
    if (t) {
      t.zusageCount = counts.zusageCount; t.vielleichtCount = counts.vielleichtCount; t.absageCount = counts.absageCount;
      if (playerId === state.me.id) { t.myStatus = status === "offen" ? null : status; t.myReason = reason || null; } // eigene Anzeige mitziehen
    }
    state.rsvpPlayer = null; state.rsvpPending = null;
    state.openOverview[id] = await api(`/trainings/${id}/overview`);
    render();
  }

  const need = (ok, text) => { if (!ok) throw new Error(text); };

  // Rueckgabewert = Bestaetigungstext; Fehler erscheinen direkt im Formular
  const FORMS = {
    login: async (f) => { await afterLogin((await post("/login", { email: val(f, "email"), password: f.elements.password.value })).player); },
    register: async (f) => {
      await afterLogin((await post("/register", { name: val(f, "name"), email: val(f, "email"), password: f.elements.password.value, clubWord: val(f, "clubWord") })).player);
    },
    reason: async (f) => {
      const id = cardId(f), open = state.reasonOpen[id], t = trainingById(id);
      const status = open === "note" ? t.myStatus : open;
      const reason = val(f, "reason");
      need(status === "zusage" || reason, tx("Bitte einen Grund angeben."));
      await submitRsvp(id, status, reason);
    },
    "my-name": async (f) => { const r = await post("/me/name", { name: val(f, "name") }); state.me.name = r.name; f.reset(); render(); return tx("Name gespeichert"); },
    "my-password": async (f) => {
      await post("/me/password", { current: f.elements.current.value, next: f.elements.next.value });
      state.me.mustChangePassword = false; f.reset(); render();
      return tx("Passwort geändert");
    },

    "new-training": async (f) => {
      const r = await post("/trainings", trainingBody(f));
      need(r.inserted, tx("An diesem Tag gibt es um diese Uhrzeit schon ein Training."));
      state.weekStart = startOfWeek(localDay(val(f, "date")));
      f.reset(); state.adminForm = null;
      await loadTrainings(); render();
      return tx("Training angelegt");
    },
    series: async (f) => {
      const days = [...f.querySelectorAll("[name=day]:checked")].map((c) => Number(c.value));
      const start = val(f, "start"), end = val(f, "end"), time = val(f, "time"), ort = val(f, "ort");
      need(days.length, tx("Bitte mindestens einen Wochentag auswählen."));
      need(start && end && time && ort, tx("Bitte Uhrzeit, Ort sowie Start- und Enddatum angeben."));
      need(end >= start, tx("Das Enddatum darf nicht vor dem Startdatum liegen."));
      const dates = [];
      for (let d = localDay(start); toISODate(d) <= end && dates.length <= 400; d = addDays(d, 1)) if (days.includes(d.getDay())) dates.push(toISODate(d));
      need(dates.length, tx("Im gewählten Zeitraum liegt kein passender Wochentag."));
      need(dates.length <= 150, tx("Das sind zu viele Termine auf einmal (höchstens 150). Bitte den Zeitraum verkürzen."));
      const r = await post("/trainings/series", { dates, time, ort, note: val(f, "note") });
      f.reset(); state.adminForm = null;
      state.weekStart = startOfWeek(localDay(dates[0]));
      await loadTrainings(); render();
      return tx("{n} Trainings angelegt", { n: r.created }) + (r.skipped ? tx(", {n} gab es schon", { n: r.skipped }) : "");
    },
    "edit-training": async (f) => {
      const id = cardId(f), body = trainingBody(f);
      await api(`/trainings/${id}`, { method: "PUT", body });
      state.adminPanel = null; state.weekStart = startOfWeek(localDay(body.date));
      f.reset(); await loadTrainings(); render();
      return tx("Training gespeichert");
    },
    "cancel-training": async (f) => {
      await post(`/trainings/${cardId(f)}/cancel`, { cancelled: true, reason: val(f, "reason") });
      state.adminPanel = null; f.reset(); await loadTrainings(); render();
      return tx("Training abgesagt");
    },
    "add-guest": async (f) => {
      const id = cardId(f);
      await post(`/trainings/${id}/guests`, { name: val(f, "name") });
      f.reset(); await loadTrainings(); render(); focusSoon(`guest-${id}`);
    },
    "rsvp-reason": async (f) => {
      const reason = val(f, "reason");
      need(reason, tx("Bitte einen Grund angeben."));
      const status = state.rsvpPending, id = cardId(f), pid = pick(f, "player");
      f.reset(); await setPlayerRsvp(id, pid, status, reason);
    },

    "new-match": async (f) => {
      const r = await post("/matches", matchBody(f));
      need(r.inserted, tx("Dieses Spiel ist schon eingetragen."));
      f.reset(); state.adminForm = null; await loadMatches(); render();
      return tx("Spiel angelegt");
    },
    "edit-match": async (f) => {
      await api(`/matches/${f.dataset.match}`, { method: "PUT", body: matchBody(f) });
      f.reset(); state.editingMatchId = null; await loadMatches(); render();
      return tx("Spiel gespeichert");
    },
    "import-matches": async (f) => {
      let data;
      // KI-Antworten stehen oft in einem ```json-Block - den Rahmen ignorieren
      const raw = val(f, "json").replace(/^```\w*\s*|\s*```$/g, "");
      try { data = JSON.parse(raw); } catch (e) { throw new Error(tx("Das ist keine gültige Liste. Bitte die ganze Antwort von [ bis ] einfügen.")); }
      need(Array.isArray(data), tx("Es muss eine Liste in eckigen Klammern sein: [ … ]"));
      const r = await post("/matches/import", { matches: data });
      await loadMatches();
      const done = tx("{n} Spiele importiert", { n: r.created }) + (r.skipped ? tx(", {n} gab es schon", { n: r.skipped }) : "");
      if (r.invalid.length) {
        render();
        throw new Error(`${done}. ${tx("Nicht übernommen:")} ${r.invalid.map((x) => tx("Eintrag {nr} (prüfen: {fields})", { nr: x.nr, fields: x.fields.join(", ") })).join("; ")}`);
      }
      f.reset(); state.adminForm = null; render();
      return done;
    },

    "oefb-connect": async (f) => {
      const r = await post("/oefb/sync", { url: val(f, "url") });
      f.reset();
      return afterOefb(r);
    },
    "new-season": async (f) => { await post("/seasons", seasonBody(f)); f.reset(); await loadSeasons(); render(); return tx("Saison angelegt"); },
    "edit-season": async (f) => {
      await api(`/seasons/${f.dataset.season}`, { method: "PUT", body: seasonBody(f) });
      f.reset(); state.editingSeasonId = null; await loadSeasons(); render();
      return tx("Saison gespeichert");
    },
    "club-word": async (f) => {
      const word = val(f, "word");
      await post("/settings", { clubWord: word });
      state.clubWord = word; f.reset(); render();
      return word ? tx("Vereinswort gespeichert") : tx("Vereinswort entfernt");
    },
  };
  const trainingBody = (f) => ({ date: val(f, "date"), time: val(f, "time"), ort: val(f, "ort"), note: val(f, "note") });
  const seasonBody = (f) => ({ name: val(f, "name"), startDate: val(f, "startDate"), endDate: val(f, "endDate") });
  const matchBody = (f) => ({ opponent: val(f, "opponent"), date: val(f, "date"), time: val(f, "time"), isHome: val(f, "isHome") === "1", round: val(f, "round"), referee: val(f, "referee"), ort: val(f, "ort"), note: val(f, "note"), opponentLogoUrl: val(f, "opponentLogoUrl") });

  // Schalter mit sofortigem Speichern; bei einem Fehler springt der Schalter zurueck
  async function saveSwitch(cb, apply, send) {
    const on = cb.checked;
    apply(on);
    try { await send(on); } catch (e) { apply(!on); cb.checked = !on; toast(e.message, true); }
  }

  function bindApp() {
    const app = $("app");
    app.addEventListener("click", async (ev) => {
      const el = ev.target.closest("[data-act]");
      if (!el || el.disabled || !app.contains(el)) return;
      ev.preventDefault();
      el.disabled = true; // Doppeltippen loest nichts zweimal aus
      try { await ACTIONS[el.dataset.act](el); }
      catch (e) { toast(e.message, true); }
      finally { el.disabled = false; }
    });
    app.addEventListener("submit", async (ev) => {
      const f = ev.target.closest("form[data-form]");
      if (!f) return;
      ev.preventDefault();
      const btn = f.querySelector("button:not([type=button])"), err = f.querySelector("[data-err]");
      if (btn && btn.disabled) return;
      if (err) err.textContent = "";
      if (btn) btn.disabled = true;
      const name = f.dataset.form;
      try { const msg = await FORMS[name](f); if (msg) toast(msg); }
      catch (e) {
        const now = err && err.isConnected ? err : app.querySelector(`form[data-form="${name}"] [data-err]`);
        if (now) { now.textContent = e.message; now.scrollIntoView({ block: "nearest" }); } else toast(e.message, true);
      } finally { if (btn) btn.disabled = false; }
    });
    app.addEventListener("input", (ev) => {
      const key = ev.target.dataset.filter;
      if (key) { state[key] = ev.target.value; render(); }
    });
    app.addEventListener("change", async (ev) => {
      const el = ev.target;
      if (el.id === "stats-season") {
        state.statsSeasonId = el.value; state.stats = null; render();
        try { await loadStats(); } catch (e) { state.viewError = e.message; }
        if (state.view === "stats") { render(); state.viewError = ""; }
      } else if (el.id === "oefb-file" && el.files[0]) {
        try { toast(await afterOefb(await post("/oefb/file", { text: await el.files[0].text() }))); }
        catch (e) { toast(e.message, true); el.value = ""; }
      } else if (el.dataset.pushPref) {
        const key = el.dataset.pushPref;
        saveSwitch(el, (v) => { state.push.prefs[key] = v; }, (v) => post("/push/prefs", { [key]: v }));
      } else if (el.id === "toggle-reasons-trainer-only") {
        saveSwitch(el, (v) => { state.reasonsTrainerOnly = v; updateOptStatus("sicht", v ? tx("Gründe nur für Trainer") : tx("Gründe für alle")); }, (v) => post("/settings", { reasonsTrainerOnly: v }));
      } else if (el.id === "toggle-match-banner") {
        saveSwitch(el, (v) => { state.showMatchBanner = v; }, (v) => post("/settings", { showMatchBanner: v }));
      }
    });
    app.addEventListener("toggle", (ev) => { if (ev.target.dataset && ev.target.dataset.opt) state.optOpen[ev.target.dataset.opt] = ev.target.open; }, true);
    // Kaputte Logo-Adressen: Bild weglassen statt ein zerbrochenes Symbol zeigen
    app.addEventListener("error", (ev) => { if (ev.target.tagName === "IMG") ev.target.remove(); }, true);
    $("nav").addEventListener("click", (ev) => { const b = ev.target.closest("[data-view]"); if (b) go(b.dataset.view); });
  }
  function updateOptStatus(key, text) { const el = document.querySelector(`[data-opt="${key}"] .opt-status`); if (el) el.textContent = text; }

  // ---------- Kopfzeile: Info + Sprache ----------

  function bindHeader() {
    $("club-name").textContent = CLUB_NAME;
    $("info-club-description").textContent = tx("Trainingsanmeldung (Zusage/Vielleicht/Absage), Spielplan und Teilnahme-Statistik für den {club}.", { club: CLUB_NAME });
    const info = $("info");
    $("btn-info").onclick = () => info.showModal();
    $("btn-info-close").onclick = () => info.close();
    document.querySelectorAll("dialog").forEach((d) => d.addEventListener("click", (e) => { if (e.target === d) d.close(); })); // Tippen daneben schliesst

    const btn = $("btn-lang"), menu = $("lang-menu");
    const show = (on) => { menu.hidden = !on; btn.setAttribute("aria-expanded", String(on)); };
    menu.querySelectorAll("[data-lang]").forEach((b) => {
      b.classList.toggle("active", b.dataset.lang === I18N.lang);
      b.onclick = async () => {
        show(false);
        if (b.dataset.lang === I18N.lang) return;
        I18N.setLang(b.dataset.lang);
        if (state.me) await quietly(post("/lang", { lang: b.dataset.lang }));
        location.reload(); // alle Texte, Datumsformate und Vorschauen kommen dann in der neuen Sprache
      };
    });
    btn.onclick = (e) => { e.stopPropagation(); show(menu.hidden); };
    document.addEventListener("click", (e) => { if (!menu.contains(e.target)) show(false); });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape") show(false); });
  }

  // ---------- Start ----------

  bindApp();
  bindHeader();
  history.replaceState({ view: "home" }, "");
  boot();
})();
