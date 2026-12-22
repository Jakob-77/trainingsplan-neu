# Trainingsplaner (Vercel + Turso Version)

Web-App für den Verein: Trainingsanmeldung (Zusage / Vielleicht / Absage mit Pflicht-Begründung),
Übersicht pro Training und Teilnahme-Statistik. Als PWA installierbar (Icon am Handy-Startbildschirm).

## Neu in Version 3.0

- **Neues Aussehen** in den Farben des Vereinswappens, heller und dunkler Modus, Menü am unteren Bildschirmrand,
  eigene Schrift (liegt im Ordner `fonts/`, wird nicht von Google geladen).
- **Passwort vergessen:** Trainer vergeben unter Verwaltung → Spieler ein neues Passwort. Löschen ist dafür nicht mehr nötig,
  Rückmeldungen und Statistik bleiben erhalten. Spieler ändern ihr Passwort und ihren Namen selbst im Reiter *Profil*.
- **Training absagen** statt löschen: Es bleibt mit Grund als „Abgesagt“ sichtbar und zählt nicht in der Statistik.
- **Rückmeldungen eintragen** über eine Liste aller Spieler, auch zurück auf „Offen“.
- **Statistik** mit eigener Beteiligung, Rangliste, Tag-für-Tag-Ansicht und Export für Excel (Trainer).
- **Behobene Fehler:** Gelöschte Spieler konnten mit altem Login weiter mitlesen. Unerwartete Eingaben ließen Anfragen hängen.
  Importierte Spiele mit Uhrzeiten wie „9:00“ waren unsichtbar. Ohne `SESSION_SECRET` galt ein im Code sichtbarer
  Ersatzschlüssel. Ohne Internet erschien die Anmeldemaske. Der Login verlängerte sich nicht beim Benutzen. Doppelte
  Trainings/Spiele wurden kommentarlos verworfen. Countdown und Frist stimmten im Ausland nicht.
- **Schutz vor Passwort-Erraten:** nach 10 Fehlversuchen 15 Minuten Pause (pro Anschluss und E-Mail).

Die Datenbank wird beim ersten Aufruf automatisch ergänzt, es gehen keine Daten verloren.

**Was sich gegenüber der Render-Version geändert hat:**
- Läuft jetzt auf **Vercel** (kostenlos, kein Einschlafen, kein Kreditkarten-Risiko) statt Render.
- Die Datenbank läuft bei **Turso** (SQLite-kompatibel, aber übers Netz erreichbar — nötig, weil
  Vercel keinen dauerhaften Server-Prozess mit lokaler Festplatte kennt, sondern Code nur kurz bei
  Bedarf ausführt).
- Der Login läuft über ein signiertes Cookie statt einer Sitzungs-Datenbanktabelle — technisch
  einfacher und passt besser zu dieser Umgebung. Login hält weiterhin 180 Tage und verlängert sich
  bei jedem Besuch.
- **Balldienst wurde entfernt** — trägt die Info einfach ins "Hinweis"-Feld beim jeweiligen
  Training ein (z. B. "Balldienst: Max & Julia").
- **Gastspieler sind jetzt pro Training**, nicht mehr dauerhaft in der Spielerliste: Trainer tragen
  im Verwaltungsbereich bei jedem einzelnen Training direkt einen oder mehrere Gastspieler-Namen
  ein (reine Zusage, kein Login, kein Vielleicht/Absage nötig) und können sie dort auch wieder
  löschen.
- Die Verwaltung (Trainings anlegen/löschen, Gastspieler, Trainer ernennen) ist strikt auf Trainer
  beschränkt — sowohl im sichtbaren Menü als auch serverseitig bei jedem einzelnen Vorgang
  geprüft. Normale Spieler bekommen den Bereich gar nicht angezeigt und können die zugehörigen
  Aktionen auch nicht direkt aufrufen.

## Schritt 1: Turso-Datenbank anlegen

1. Auf https://turso.tech kostenlos registrieren (der Gratis-Tarif reicht für einen Verein locker aus).
2. Die Turso-Kommandozeile installieren (Anleitung auf der Turso-Webseite, je nach Betriebssystem
   unterschiedlich) und einloggen.
3. Neue Datenbank anlegen:
   ```
   turso db create trainingsplaner
   ```
4. Verbindungsdaten holen:
   ```
   turso db show trainingsplaner --url
   turso db tokens create trainingsplaner
   ```
   Beide Werte notieren — die braucht ihr gleich bei Vercel.

**Falls ihr schon Daten aus der alten Render-Version habt** und die behalten wollt: die Datei
`data.sqlite` von eurem Render-Dienst herunterladen, dann statt Schritt 3:
```
turso db create trainingsplaner --from-file data.sqlite
```
Das übernimmt Spieler, Trainings und Rückmeldungen 1:1. Alte, nicht mehr genutzte Spalten/Tabellen
(z. B. der frühere Balldienst) stören dabei nicht, sie werden einfach ignoriert.

## Schritt 2: Bei Vercel deployen

1. Projekt auf GitHub hochladen (wie beim letzten Mal: neues Repository anlegen, alle Dateien
   aus diesem Paket per Drag & Drop hochladen).
2. Auf https://vercel.com mit dem GitHub-Konto anmelden.
3. "Add New" → "Project" → euer Repository auswählen → "Import".
4. Bei "Environment Variables" drei Werte eintragen:
   - `TURSO_DATABASE_URL` → der Wert von `turso db show ... --url` (beginnt mit `libsql://`)
   - `TURSO_AUTH_TOKEN` → der Wert von `turso db tokens create ...`
   - `SESSION_SECRET` → ein beliebiger langer Zufallstext (z. B. 40 zufällige Zeichen eintippen)
5. Auf "Deploy" klicken. Nach ein bis zwei Minuten bekommt ihr eine Adresse wie
   `https://trainingsplaner.vercel.app` — das ist euer dauerhafter Link.
6. Am Handy öffnen und über das Browser-Menü "Zum Startbildschirm hinzufügen" bzw.
   "App installieren" auswählen.

Das war's — kein Einschlafen, keine Persistent Disk nötig, keine laufenden Kosten.

## Änderungen später vornehmen

Gleicher Ablauf wie gewohnt: Datei auf GitHub bearbeiten → "Commit changes" → Vercel deployt
automatisch neu (dauert meist unter einer Minute).

## Lokal testen (optional)

Voraussetzung: Node.js (Version 18+).

```
npm install
```

Eine Datei `.env` im Projektordner anlegen mit euren Turso-Zugangsdaten:
```
TURSO_DATABASE_URL=libsql://...
TURSO_AUTH_TOKEN=...
SESSION_SECRET=irgendein-langer-zufallstext
```

Dann:
```
npm start
```

Danach im Browser: http://localhost:3000

## Projektstruktur

```
index.html, style.css, app.js       Frontend (wird von Vercel automatisch als statische Dateien ausgeliefert)
manifest.json, sw.js                 PWA-Funktionalität (installierbar)
icons/                                App-Icons mit eurem Vereinswappen
fonts/                                Schriften (Sofia Sans, freie Lizenz)
api/index.js                          Die komplette Backend-Logik als eine Vercel-Funktion
db.js                                 Datenbankzugriff (Turso)
i18n.js, i18n-server.js                Übersetzung Deutsch/Englisch (Oberfläche bzw. Server-Meldungen und Protokoll)
push.js                               Benachrichtigungen (Web-Push): Einstellungen, Texte, Versand, zeitgesteuerte Prüfung
auth.js                               Login über signiertes Cookie
dev-server.js                         Nur für lokale Tests, auf Vercel nicht verwendet
vercel.json                           Leitet alle /api/... Aufrufe zur Funktion und enthält den täglichen Cron-Aufruf für Benachrichtigungen
```

## Für einen anderen Verein oder eine andere Mannschaft nutzen

Der Code ist bewusst so gebaut, dass er sich leicht für einen komplett anderen Verein oder eine
eigenständige Mannschaft (z. B. eine Jugendmannschaft mit eigenem Login, unabhängig von der
Kampfmannschaft) wiederverwenden lässt — als **eigene, unabhängige Installation** (eigenes
GitHub-Repository, eigenes Vercel-Projekt, eigene Turso-Datenbank; die Schritte dafür stehen
weiter oben). Kostenmäßig ändert das nichts, jede Installation läuft für sich im kostenlosen
Rahmen.

Nur drei Dinge müssen dafür angepasst werden:

1. **Vereinsname**: ganz oben in `app.js` steht `const CLUB_NAME = "TSV Utzenaich";` — das ist
   die einzige Stelle im gesamten Code, die den Vereinsnamen enthält (wird automatisch überall
   verwendet: Spiel-Banner, Verwaltung, Info-Popup). Einfach den Namen in dieser einen Zeile
   ändern, fertig.
2. **Vereinslogo**: die fünf Bild-Dateien im Ordner `icons/` durch das neue Logo ersetzen
   (gleicher Dateiname, gleiche Bildgröße beibehalten):

   | Datei | Größe | Wofür |
   |---|---|---|
   | `club-logo.png` | ca. 192×192 px (transparenter Hintergrund) | Logo oben im Header und in der Spielvorschau |
   | `icon-192.png` | 192×192 px | App-Icon (klein) |
   | `icon-512.png` | 512×512 px | App-Icon (groß) |
   | `icon-maskable-512.png` | 512×512 px | App-Icon Android (Motiv mittig, Rand kann abgeschnitten werden) |
   | `apple-touch-icon.png` | 180×180 px | App-Icon iPhone/iPad |

3. **Vereinsfarben**: ganz oben in `style.css` unter „Vereinsfarben“ (`--club`, `--club-deep`, `--signal`) sowie `--accent`.

Alles andere (Trainingsanmeldung, Spielplan, Statistik, Saisonen, Verwaltung) funktioniert
identisch, unabhängig vom Verein.

## Saisonen (Statistik-Reset & Übersichtlichkeit über Jahre hinweg)

Damit die App auch nach Jahren mit vielen Trainings/Spielen übersichtlich bleibt und die
Statistik nicht ewig weiterzählt, gibt es ein Saison-Konzept:

- Trainer legen in der Verwaltung Saisonen an (Name + Zeitraum, z. B. "Herbstsaison 2026",
  01.08.–15.12.2026). Beim Anlegen wird automatisch ein plausibler Name/Zeitraum vorgeschlagen
  (Jän–Jun → Frühjahrssaison, Jul–Dez → Herbstsaison), lässt sich aber frei anpassen.
- Trainings und Spiele werden **automatisch anhand ihres Datums** der passenden Saison
  zugerechnet — es gibt kein extra Feld dafür, das befüllt werden müsste, und es musste keine
  bestehende Datenbank migriert werden.
- Die **Statistik zeigt standardmäßig nur die aktuell laufende Saison** (per Dropdown auch
  gezielt eine andere Saison oder "alle Saisonen gesamt" wählbar). Mit jeder neuen Saison
  "startet" die Quote dadurch von selbst wieder bei null.
- Der **Spielplan in der Verwaltung zeigt standardmäßig nur bevorstehende Spiele** (vergangene
  lassen sich über einen Button bei Bedarf einblenden) — wächst dadurch nicht endlos.
- Die **Trainings-Verwaltung ist ohnehin schon wochenweise navigierbar** (siehe weiter oben) und
  springt bei jedem Öffnen automatisch zur Woche des nächsten Trainings — alte Wochen bleiben
  über "◀ Vorherige Woche" erreichbar, drängen sich aber nie in die Standardansicht.
- Eine Saison löschen entfernt nur die Saison-Definition selbst, keine Trainings/Spiele — die
  bleiben in der Datenbank erhalten, zählen danach nur zu keiner Saison mehr.

## Spielplan

Ein automatischer Abruf von der öffentlichen Spielplan-Seite fan.at wurde ausprobiert. Anders als
ofv.at und ligaportal.at (die automatisierte Zugriffe aktiv blockieren) lässt fan.at den Abruf
zwar zu, baut seine Inhalte aber erst per JavaScript im Browser zusammen — ein normaler
Server-Abruf (wie ihn diese App macht) bekommt deshalb nur eine leere Seiten-Hülle ohne die
eigentlichen Spieldaten zu sehen. Das ist keine Kleinigkeit, die sich mit einer Regel-Anpassung
beheben ließe, sondern eine grundsätzliche technische Grenze — eine echte Lösung bräuchte einen
"Browser im Hintergrund" (z. B. Puppeteer/Chromium), was für dieses Zusatz-Feature unverhältnismäßig
aufwendig und störanfällig wäre.

Deshalb bewusst einfach gehalten: **Trainer pflegen den Spielplan unter Verwaltung → "Spielplan"**
(Gegner, Heim/Auswärts, Datum, Uhrzeit, optional Gegner-Logo als Bild-URL, Runde, Schiedsrichter,
Ort, Hinweis). Das zeitlich nächste eingetragene Spiel erscheint automatisch oben im Trainingsplan
als Banner mit beiden Vereinslogos und Countdown.

**Neue Saison eintragen — Massen-Import per JSON:** Unter Verwaltung → Spielplan → "Liste
importieren" gibt es ein Textfeld für ein JSON-Format, mit dem sich ein ganzer Spielplan
auf einen Schlag einfügen lässt — unabhängig von der Saison, kein Code-Update nötig. Praktisch:
genau dieses Format kann eine KI (z. B. Claude) für euch erzeugen — einfach den neuen Spielplan
nennen (z. B. Link zu fan.at oder die Liste der Spiele) und um eine Ausgabe "in diesem exakten
JSON-Format" bitten:

```json
[
  {
    "opponent": "FC Musterheim",
    "date": "2027-03-14",
    "time": "16:00",
    "isHome": true,
    "round": "Runde 1",
    "opponentLogoUrl": "",
    "ort": "",
    "referee": "",
    "note": ""
  }
]
```

Pflichtfelder: `opponent`, `date` (JJJJ-MM-TT), `time` (SS:MM, 24h), `isHome` (`true` = Heimspiel
für TSV Utzenaich, `false` = Auswärtsspiel). Alle anderen Felder sind optional und können auch
ganz weggelassen werden. Mehrfaches Importieren derselben Liste erzeugt keine doppelten Einträge
(Duplikat-Schutz über Gegner+Datum+Uhrzeit). Schiedsrichter werden auf fan.at erst nach dem Spiel
im Nachhinein bekannt gegeben — das Feld bleibt bei zukünftigen Spielen deshalb meist leer.

Falls ihr das doch noch automatisieren wollt, wäre der zuverlässige Weg das offizielle
"Vereins-Widget" des Oberösterreichischen Fußballverbands (fussballoesterreich.at, Bereich
Verein → Vereins-Widgets → "Spielplan pro Mannschaft") — das ist speziell zum Einbetten gedacht
und dafür nicht durch Bot-Schutz blockiert.

## Funktionsübersicht

**Für alle**
- Registrierung mit Name, E-Mail und Passwort (auf Wunsch nur mit Vereinswort). Der erste Account wird automatisch Trainer.
  Der Login bleibt 180 Tage bestehen und verlängert sich bei jedem Besuch.
- Startseite: nächstes Training mit Countdown und Abstimmung, nächstes Spiel, darunter die übrigen Trainings der Woche.
- Zusage, Vielleicht oder Absage; bei Vielleicht/Absage ist ein Grund Pflicht, bei Zusage eine Notiz möglich.
  Die Abstimmung schließt 1 Stunde vor Trainingsbeginn (vom Server geprüft).
- „Wer kommt?“ zeigt Namen und Gründe. Andere Zusagen werden alle 45 Sekunden nachgeladen.
- Statistik: zählt nur bereits stattgefundene, nicht abgesagte Trainings der gewählten Saison.

**Für Trainer (Reiter Verwaltung)**
- Trainings: einzeln oder als Serie (höchstens 150 auf einmal), bearbeiten, absagen, löschen, Gäste, Antworten eintragen
  (auch nach der Abstimmfrist).
- Spielplan: einzeln oder als Liste. Spieler: neues Passwort, Trainer-Rechte, löschen.
- Optionen: Benachrichtigungen, Saisonen, Sichtbarkeit der Gründe, Vereinswort. Protokoll der letzten 7 Tage.
- Der letzte Trainer kann seine Rechte nicht abgeben, niemand kann sich selbst löschen.


## Benachrichtigungen

Drei Arten, alle in der Verwaltung unter **Optionen → Benachrichtigungen** ein-/ausschaltbar, mit eigener Vorlaufzeit und
eigenen Texten (Platzhalter wie `{tag}`, `{zeit}`, `{ort}`):

- **Erinnerung** an Spieler, die noch nicht abgestimmt haben (X Stunden vor Trainingsbeginn)
- **Änderung/Absage** eines Trainings an alle (sofort)
- **Zusagen-Übersicht** für Trainer (X Stunden vor Trainingsbeginn)

Jeder Spieler schaltet sie auf seinem Gerät selbst ein (Reiter *Profil*) und kann einzelne Arten abwählen.
Auf dem iPhone funktioniert das nur, wenn die App über „Zum Home-Bildschirm“ installiert ist.

**Zeitgesteuerte Benachrichtigungen:** Erinnerung und Zusagen-Übersicht werden vom Aufruf `/api/cron/tick` ausgelöst.
Vercel (Gratis-Tarif) ruft ihn nur einmal täglich auf (siehe `vercel.json`). Damit die Benachrichtigungen pünktlich kommen,
am besten zusätzlich einen kostenlosen Dienst wie cron-job.org einrichten, der `https://EURE-ADRESSE/api/cron/tick`
alle 10 bis 15 Minuten aufruft. Der Aufruf ist idempotent: jede Benachrichtigung wird pro Training nur einmal gesendet.

Die Absender-Schlüssel (VAPID) werden beim ersten Gebrauch automatisch erzeugt und in der Datenbank gespeichert.
Optional können sie als `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` (und `VAPID_SUBJECT`) in Vercel hinterlegt werden.


## Sprache (Deutsch / Englisch)

Oben im Kopf der App gibt es neben dem „i“ ein Weltsymbol: dort lässt sich zwischen **Deutsch** und **English** umschalten.
Die Wahl wird auf dem Gerät und im Konto gespeichert (auf einem neuen Gerät übernimmt die App nach dem Anmelden die Sprache des Kontos).

- **Oberfläche:** Die deutschen Texte im Code sind zugleich die Schlüssel, die englischen Fassungen stehen in `i18n.js` (Liste `EN`).
  Fehlt zu einem Text die englische Fassung, erscheint einfach der deutsche Text. Ein neuer Text im Code wird als `tx("Deutscher Text")`
  geschrieben (mit Platzhaltern: `tx("Hallo {name}", { name })`) und in `i18n.js` ergänzt.
- **Server-Meldungen und Protokoll:** Fehlermeldungen und Protokoll-Einträge werden für englische Nutzer in `i18n-server.js` übersetzt.
- **Benachrichtigungen:** Jede Sprache hat eigene Textvorlagen. Spieler bekommen sie in der Sprache ihres Kontos. In der deutschen Oberfläche
  bearbeitet der Trainer die deutschen Texte, in der englischen Oberfläche die englischen.
- **Nicht übersetzt** werden Eingaben von Nutzern (Namen, Orte, Notizen, Absage-Gründe, Saison- und Gegnernamen).
