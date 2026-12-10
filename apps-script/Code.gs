/**
 * Hof-Inbox – Backend (Google Apps Script)
 *
 * Nimmt Text/Foto von der Handy-App entgegen, lässt Claude erkennen, was
 * gemeint ist (Termin, Aufgabe, Notiz oder Rückfrage) und führt es aus.
 *
 * Einstellungen stehen in den Script Properties (Projekteinstellungen),
 * nie im Code:
 *   ANTHROPIC_API_KEY  – trägt Andreas selbst ein
 *   APP_TOKEN          – Geheimnis, das auch in der App eingetragen wird
 *   MODEL              – Standard claude-haiku-5-5
 *   DRIVE_FOLDER_ID    – Ordner "Hof-Inbox" für Notizen
 *   LOG_SHEET_ID       – Tabelle "Hof-Inbox Log"
 *   CALENDAR_ID        – optional, sonst Standardkalender
 *
 * Erstmalig: Funktion einrichten() einmal ausführen. Sie legt Ordner,
 * Log-Tabelle und Token an und trägt sie in die Properties ein.
 */

var ZONE = 'Europe/Berlin';
var STANDARD_MODELL = 'claude-haiku-5-5';
var MAX_TEXT = 4000;
var KATEGORIEN = ['eier', 'pferde', 'wald', 'oekopunkte', 'hofladen', 'sak-agrar', 'kirche', 'privat', 'sonstiges'];
var WOCHENTAGE = ['', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
var WOCHENTAGE_LANG = ['', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag'];

// ---------------------------------------------------------------------------
// Einstieg
// ---------------------------------------------------------------------------

function doGet() {
  return antwort({ ok: true, text: 'Hof-Inbox läuft.' });
}

function doPost(e) {
  var body;
  try {
    body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    return antwort({ ok: false, fehler: 'Anfrage nicht lesbar.' });
  }

  var props = PropertiesService.getScriptProperties();
  var token = props.getProperty('APP_TOKEN');
  if (!token || body.token !== token) {
    return antwort({ ok: false, fehler: 'Zugang verweigert: Token falsch. Bitte in den Einstellungen der App prüfen.', code: 403 });
  }

  try {
    if (body.action === 'create') return antwort(erstellen(body));
    if (body.action === 'undo') return antwort(rueckgaengig(body));
    if (body.action === 'ping') return antwort({ ok: true, text: 'Verbindung steht.' });
    return antwort({ ok: false, fehler: 'Unbekannte Aktion.' });
  } catch (err) {
    console.error(err && err.stack ? err.stack : err);
    return antwort({ ok: false, fehler: lesbarerFehler(err) });
  }
}

function antwort(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function lesbarerFehler(err) {
  var msg = String((err && err.message) || err || '');
  if (msg.indexOf('HOFINBOX:') === 0) return msg.substring(9);
  return 'Da ist etwas schiefgegangen. Die Nachricht wurde nicht abgelegt. Bitte nochmal senden.';
}

function fehler(text) {
  return new Error('HOFINBOX:' + text);
}

// ---------------------------------------------------------------------------
// Anlegen
// ---------------------------------------------------------------------------

function erstellen(body) {
  var text = String(body.text || '').trim().substring(0, MAX_TEXT);
  var bild = gueltigesBild(body.image);
  if (!text && !bild) throw fehler('Leere Nachricht.');

  var jetzt = bezugszeit(body.erfasst);
  var kontext = body.context && body.context.frage ? body.context : null;
  var modell = PropertiesService.getScriptProperties().getProperty('MODEL') || STANDARD_MODELL;

  var akt = interpretieren(text, bild, kontext, jetzt, modell);
  var eingabe = kontext ? (kontext.ursprung + ' | ' + kontext.frage + ' -> ' + text) : text;

  if (akt.typ === 'rueckfrage') {
    loggen([eingabe, !!bild, 'rueckfrage', akt.titel || '', '', '', 'rückfrage', modell]);
    return { ok: true, typ: 'rueckfrage', frage: akt.frage || 'Kannst du das genauer sagen?' };
  }

  var ergebnis;
  if (akt.typ === 'termin') ergebnis = terminAnlegen(akt, eingabe);
  else if (akt.typ === 'aufgabe') ergebnis = aufgabeAnlegen(akt, eingabe);
  else ergebnis = notizAnlegen(akt, eingabe, bild, jetzt);

  loggen([eingabe, !!bild, akt.typ, akt.titel, ergebnis.wann || '', ergebnis.id, 'ok', modell]);
  return { ok: true, typ: akt.typ, text: ergebnis.text, undo: { typ: akt.typ, id: ergebnis.id } };
}

function gueltigesBild(img) {
  if (!img || !img.data) return null;
  var typ = img.media_type || 'image/jpeg';
  if (['image/jpeg', 'image/png', 'image/webp', 'image/gif'].indexOf(typ) < 0) throw fehler('Bildformat wird nicht unterstützt.');
  return { data: String(img.data), media_type: typ };
}

/** Zeitpunkt, auf den sich "morgen" usw. beziehen: Erfassungszeit am Handy (Warteschlange), sonst jetzt. */
function bezugszeit(erfasst) {
  var jetzt = new Date();
  if (!erfasst) return jetzt;
  var t = new Date(erfasst);
  if (isNaN(t.getTime())) return jetzt;
  var alter = jetzt.getTime() - t.getTime();
  if (alter < 0 || alter > 14 * 24 * 3600 * 1000) return jetzt;
  return t;
}

// ---------------------------------------------------------------------------
// Claude
// ---------------------------------------------------------------------------

var AKTION_SCHEMA = {
  type: 'object',
  properties: {
    typ: { type: 'string', enum: ['termin', 'aufgabe', 'notiz', 'rueckfrage'] },
    titel: { type: 'string', description: 'Kurzer Titel, z. B. "Zahnarzt" oder "Ziegenaus anrufen"' },
    start: { type: 'string', description: 'Nur bei termin. Ortszeit Europe/Berlin: YYYY-MM-DDTHH:MM, bei ganztags YYYY-MM-DD' },
    ende: { type: 'string', description: 'Nur bei termin. Ortszeit Europe/Berlin: YYYY-MM-DDTHH:MM, bei ganztags YYYY-MM-DD (letzter Tag)' },
    ganztags: { type: 'boolean' },
    faellig: { type: 'string', description: 'YYYY-MM-DD, optional bei aufgabe' },
    ort: { type: 'string' },
    beschreibung: { type: 'string', description: 'Zusätzliche Einzelheiten, z. B. vom Foto gelesen' },
    kategorie: { type: 'string', enum: KATEGORIEN },
    frage: { type: 'string', description: 'Nur bei rueckfrage: eine kurze, konkrete Frage' }
  },
  required: ['typ', 'titel']
};

function systemprompt(jetzt) {
  var heute = Utilities.formatDate(jetzt, ZONE, 'yyyy-MM-dd');
  var uhr = Utilities.formatDate(jetzt, ZONE, 'HH:mm');
  var wtNr = Number(Utilities.formatDate(jetzt, ZONE, 'u')); // 1 = Montag ... 7 = Sonntag
  var wt = WOCHENTAGE_LANG[wtNr];

  // Von heute 12:00 UTC aus rechnen: liegt sicher mitten im Berliner Tag,
  // so verschiebt die Zeitumstellung kein Datum.
  var mittag = new Date(heute + 'T12:00:00Z');
  function datumIn(n) {
    return Utilities.formatDate(new Date(mittag.getTime() + n * 24 * 3600 * 1000), ZONE, 'yyyy-MM-dd');
  }

  // Kalender der nächsten 14 Tage.
  var tage = [];
  for (var i = 0; i < 15; i++) {
    var zusatz = i === 0 ? ' (heute)' : i === 1 ? ' (morgen)' : i === 2 ? ' (übermorgen)' : '';
    tage.push(WOCHENTAGE_LANG[(wtNr - 1 + i) % 7 + 1] + ' ' + datumIn(i) + zusatz);
  }

  // Wochentage fertig ausgerechnet, damit Claude nicht selbst zählen muss
  // (das kleine Modell lag bei "nächsten Dienstag" eine Woche daneben).
  var wochentage = [];
  for (var w = 1; w <= 7; w++) {
    var abstand = ((w - wtNr + 7) % 7) || 7; // ist heute Dienstag: in 7 Tagen
    var name = WOCHENTAGE_LANG[w];
    wochentage.push('- "' + name + '", "am ' + name + '", "nächsten ' + name + '" = ' + datumIn(abstand) +
      '; "übernächsten ' + name + '" = ' + datumIn(abstand + 7));
  }
  var montagNaechsteWoche = 8 - wtNr;
  var naechsteWoche = [];
  for (var k = 0; k < 7; k++) {
    naechsteWoche.push(WOCHENTAGE[k + 1] + ' ' + datumIn(montagNaechsteWoche + k));
  }

  return [
    'Du sortierst kurze Nachrichten von Andreas Kratzer in seinen Kalender, seine Aufgaben oder seine Notizen.',
    'Andreas ist Landwirt in Gablingen bei Augsburg: Hühnerhof und Eier, Hofladen, Pferdepension, Wald und Brennholz, Ökopunkte (Ökokonto), Beratung als SAK Agrar, Ehrenamt in der Kirche St. Martin. Er schreibt oder spricht knapp, oft umgangssprachlich oder in Dialekt; Spracherkennung kann Wörter verfälschen.',
    '',
    'Jetzt ist ' + wt + ', ' + heute + ', ' + uhr + ' Uhr (Europe/Berlin).',
    'Die nächsten Tage:',
    tage.join('\n'),
    '',
    'Wochentage, fertig ausgerechnet (immer genau diese Daten verwenden, nie selbst zählen):',
    wochentage.join('\n'),
    '- "<Wochentag> nächste Woche" = dieser Tag in der nächsten Kalenderwoche: ' + naechsteWoche.join(', '),
    '',
    'Regeln:',
    '- Antworte immer über das Werkzeug "aktion".',
    '- termin: nur wenn ein bestimmter Tag erkennbar ist. Fehlt die Uhrzeit, stelle eine rueckfrage, außer der Termin ist klar ganztägig (Geburtstag, Urlaub, Messe, Markttag). Ist nur eine Woche oder ein Monat genannt ("nächste Woche"), frage nach Tag und Uhrzeit.',
    '- Standarddauer 60 Minuten, wenn kein Ende genannt ist.',
    '- Wochentage ("nächsten Dienstag", "am Freitag", "übernächsten Montag", "Mittwoch nächste Woche"): das Datum aus der Wochentags-Liste oben übernehmen.',
    '- Zeiten immer als Ortszeit ohne Zeitzonenangabe: YYYY-MM-DDTHH:MM.',
    '- aufgabe: etwas, das Andreas erledigen muss (anrufen, bestellen, reparieren, besorgen), ohne festen Termin. Nenne faellig nur, wenn ein Tag genannt ist.',
    '- notiz: alles andere (Ideen, Beobachtungen, Infos, Zahlen).',
    '- rueckfrage: nur wenn wirklich nicht klar ist, was gemeint ist oder wann. Eine kurze, konkrete Frage.',
    '- Bei Fotos von Terminzetteln: Datum, Uhrzeit, Praxis/Ort auslesen und als termin anlegen. Bei anderen Fotos: in beschreibung festhalten, was darauf steht.',
    '- Titel kurz und so, wie Andreas ihn selbst schreiben würde. Keine Emojis.',
    '- kategorie: eier (Hühner, Eier, Futter, Bennomühle/Ziegenaus, Packstelle), pferde (Pferdepension, Einsteller, Heu, Hufschmied, Tierarzt für Pferde), wald (Holz, Brennholz, Forst), oekopunkte, hofladen (Laden, Verkauf, Automat, Onlineshop), sak-agrar (Beratung, Kunden wie Bentenrieder Hof), kirche (St. Martin, Pfarrei, Kaffeeausschank), privat (Arzt, Familie, Persönliches), sonst sonstiges.'
  ].join('\n');
}

function interpretieren(text, bild, kontext, jetzt, modell) {
  var key = PropertiesService.getScriptProperties().getProperty('ANTHROPIC_API_KEY');
  if (!key) throw fehler('API-Schlüssel fehlt in den Script Properties (ANTHROPIC_API_KEY).');

  var inhalt = [];
  if (bild) inhalt.push({ type: 'image', source: { type: 'base64', media_type: bild.media_type, data: bild.data } });
  var nachricht;
  if (kontext) {
    nachricht = 'Ursprüngliche Nachricht: ' + (kontext.ursprung || '(nur Foto)') +
      '\nDeine Rückfrage: ' + kontext.frage +
      '\nAndreas antwortet: ' + text;
  } else {
    nachricht = text || 'Bitte das Foto auswerten.';
  }
  inhalt.push({ type: 'text', text: nachricht });

  var payload = {
    model: modell,
    max_tokens: 1024,
    system: systemprompt(jetzt),
    tools: [{ name: 'aktion', description: 'Legt fest, was mit der Nachricht passiert.', input_schema: AKTION_SCHEMA }],
    tool_choice: { type: 'tool', name: 'aktion' },
    messages: [{ role: 'user', content: inhalt }]
  };

  var res = UrlFetchApp.fetch('https://api.anthropic.com/v1/messages', {
    method: 'post',
    contentType: 'application/json',
    headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
    payload: JSON.stringify(payload),
    muteHttpExceptions: true
  });

  var code = res.getResponseCode();
  if (code !== 200) {
    console.error('Claude-Fehler ' + code + ': ' + res.getContentText().substring(0, 500));
    if (code === 401) throw fehler('Claude lehnt den API-Schlüssel ab. Bitte ANTHROPIC_API_KEY prüfen.');
    if (code === 429) throw fehler('Claude ist gerade überlastet oder das Ausgabenlimit ist erreicht. Bitte später nochmal senden.');
    if (code >= 500) throw fehler('Claude ist gerade nicht erreichbar (Fehler ' + code + '). Bitte gleich nochmal senden.');
    throw fehler('Claude hat die Anfrage abgelehnt (Fehler ' + code + ').');
  }

  var daten = JSON.parse(res.getContentText());
  var block = (daten.content || []).filter(function (b) { return b.type === 'tool_use' && b.name === 'aktion'; })[0];
  if (!block) throw fehler('Claude hat keine verwertbare Antwort gegeben. Bitte nochmal senden.');

  var akt = block.input || {};
  if (['termin', 'aufgabe', 'notiz', 'rueckfrage'].indexOf(akt.typ) < 0) akt.typ = 'notiz';
  akt.titel = String(akt.titel || 'Ohne Titel').substring(0, 200);
  if (KATEGORIEN.indexOf(akt.kategorie) < 0) akt.kategorie = 'sonstiges';
  return akt;
}

// ---------------------------------------------------------------------------
// Ausführen
// ---------------------------------------------------------------------------

function kalender() {
  var id = PropertiesService.getScriptProperties().getProperty('CALENDAR_ID');
  var cal = id ? CalendarApp.getCalendarById(id) : CalendarApp.getDefaultCalendar();
  if (!cal) throw fehler('Kalender nicht gefunden (CALENDAR_ID prüfen).');
  return cal;
}

/** "2026-12-11T09:00" (Ortszeit Berlin) oder ISO mit Offset -> Date */
function zeitLesen(s) {
  s = String(s || '').trim();
  if (!s) return null;
  if (/[zZ]$|[+-]\d\d:?\d\d$/.test(s)) {
    var d = new Date(s);
    return isNaN(d.getTime()) ? null : d;
  }
  var m = s.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{1,2}):(\d{2})/);
  if (m) return Utilities.parseDate(m[1] + ' ' + ('0' + m[2]).slice(-2) + ':' + m[3], ZONE, 'yyyy-MM-dd HH:mm');
  return null;
}

/** "2026-12-11" -> Date (Mitternacht Berlin) */
function tagLesen(s) {
  var m = String(s || '').match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? Utilities.parseDate(m[1], ZONE, 'yyyy-MM-dd') : null;
}

function tagText(d) {
  return WOCHENTAGE[Number(Utilities.formatDate(d, ZONE, 'u'))] + ' ' + Utilities.formatDate(d, ZONE, 'dd.MM.');
}

function beschreibungText(akt, eingabe) {
  var teile = [];
  if (akt.beschreibung) teile.push(akt.beschreibung);
  teile.push('Originaltext: ' + (eingabe || '(Foto)'));
  teile.push('Erfasst mit der Hof-Inbox.');
  return teile.join('\n\n');
}

function terminAnlegen(akt, eingabe) {
  var cal = kalender();
  var opt = { description: beschreibungText(akt, eingabe) };
  if (akt.ort) opt.location = akt.ort;

  if (akt.ganztags) {
    var tag = tagLesen(akt.start);
    if (!tag) throw fehler('Ich konnte das Datum nicht lesen. Bitte nochmal mit Datum senden.');
    var letzter = tagLesen(akt.ende);
    var ev;
    if (letzter && letzter.getTime() > tag.getTime()) {
      var bis = new Date(letzter.getTime() + 36 * 3600 * 1000); // Ende ist exklusiv: Folgetag
      bis = Utilities.parseDate(Utilities.formatDate(bis, ZONE, 'yyyy-MM-dd'), ZONE, 'yyyy-MM-dd');
      ev = cal.createAllDayEvent(akt.titel, tag, bis, opt);
      return { id: ev.getId(), wann: Utilities.formatDate(tag, ZONE, 'yyyy-MM-dd'), text: 'Eingetragen: ' + akt.titel + ', ' + tagText(tag) + ' bis ' + tagText(letzter) + ', ganztags' };
    }
    ev = cal.createAllDayEvent(akt.titel, tag, opt);
    return { id: ev.getId(), wann: Utilities.formatDate(tag, ZONE, 'yyyy-MM-dd'), text: 'Eingetragen: ' + akt.titel + ', ' + tagText(tag) + ', ganztags' };
  }

  var start = zeitLesen(akt.start);
  if (!start) throw fehler('Ich konnte die Uhrzeit nicht lesen. Bitte nochmal mit Tag und Uhrzeit senden.');
  var ende = zeitLesen(akt.ende);
  if (!ende || ende.getTime() <= start.getTime()) ende = new Date(start.getTime() + 60 * 60 * 1000);

  var e = cal.createEvent(akt.titel, start, ende, opt);
  return {
    id: e.getId(),
    wann: Utilities.formatDate(start, ZONE, 'yyyy-MM-dd HH:mm'),
    text: 'Eingetragen: ' + akt.titel + ', ' + tagText(start) + ', ' +
      Utilities.formatDate(start, ZONE, 'H:mm') + '-' + Utilities.formatDate(ende, ZONE, 'H:mm')
  };
}

function aufgabeAnlegen(akt, eingabe) {
  var task = { title: akt.titel, notes: beschreibungText(akt, eingabe) };
  var faellig = tagLesen(akt.faellig);
  if (faellig) task.due = Utilities.formatDate(faellig, ZONE, 'yyyy-MM-dd') + 'T00:00:00.000Z';
  var t = Tasks.Tasks.insert(task, '@default');
  return {
    id: t.id,
    wann: faellig ? Utilities.formatDate(faellig, ZONE, 'yyyy-MM-dd') : '',
    text: 'Aufgabe: ' + akt.titel + (faellig ? ' (fällig ' + tagText(faellig) + ')' : '')
  };
}

function dateiname(s) {
  return String(s).replace(/[\\\/:*?"<>|#\[\]^]/g, '').replace(/\s+/g, ' ').trim().substring(0, 80) || 'Notiz';
}

function notizAnlegen(akt, eingabe, bild, jetzt) {
  var ordnerId = PropertiesService.getScriptProperties().getProperty('DRIVE_FOLDER_ID');
  if (!ordnerId) throw fehler('Notiz-Ordner fehlt (DRIVE_FOLDER_ID). Bitte einrichten() ausführen.');
  var ordner = DriveApp.getFolderById(ordnerId);
  var basis = Utilities.formatDate(jetzt, ZONE, 'yyyy-MM-dd HHmm') + ' ' + dateiname(akt.titel);

  var ids = [];
  var fotoLink = '';
  if (bild) {
    var endung = bild.media_type === 'image/png' ? 'png' : bild.media_type === 'image/webp' ? 'webp' : bild.media_type === 'image/gif' ? 'gif' : 'jpg';
    var blob = Utilities.newBlob(Utilities.base64Decode(bild.data), bild.media_type, basis + '.' + endung);
    var foto = ordner.createFile(blob);
    ids.push(foto.getId());
    fotoLink = '\n![[' + basis + '.' + endung + ']]\n';
  }

  var md = [
    '---',
    'erstellt: ' + Utilities.formatDate(jetzt, ZONE, "yyyy-MM-dd'T'HH:mm"),
    'kategorie: ' + akt.kategorie,
    'quelle: hof-inbox',
    'tags: [hof-inbox, ' + akt.kategorie + ']',
    '---',
    '',
    '# ' + akt.titel,
    ''
  ];
  if (akt.beschreibung) md.push(akt.beschreibung, '');
  md.push('## Originaltext', '', eingabe || '(nur Foto)', fotoLink);

  var datei = ordner.createFile(basis + '.md', md.join('\n'), 'text/markdown');
  ids.unshift(datei.getId());
  return { id: ids.join(','), wann: '', text: 'Notiz abgelegt: ' + akt.titel + (bild ? ' (mit Foto)' : '') };
}

// ---------------------------------------------------------------------------
// Rückgängig
// ---------------------------------------------------------------------------

function rueckgaengig(body) {
  var typ = body.typ, id = String(body.id || '');
  if (!id || ['termin', 'aufgabe', 'notiz'].indexOf(typ) < 0) throw fehler('Rückgängig nicht möglich: Angaben fehlen.');

  // Nur rückgängig machen, was die Hof-Inbox selbst angelegt hat (steht im Log).
  var zeile = logZeileFinden(typ, id);
  if (!zeile) throw fehler('Rückgängig nicht möglich: Eintrag nicht gefunden oder schon rückgängig gemacht.');

  if (typ === 'termin') {
    var ev = kalender().getEventById(id);
    if (ev) ev.deleteEvent();
  } else if (typ === 'aufgabe') {
    try { Tasks.Tasks.remove('@default', id); } catch (err) { /* schon gelöscht */ }
  } else {
    var ordnerId = PropertiesService.getScriptProperties().getProperty('DRIVE_FOLDER_ID');
    id.split(',').forEach(function (fid) {
      try {
        var f = DriveApp.getFileById(fid);
        var imOrdner = false;
        var eltern = f.getParents();
        while (eltern.hasNext()) if (eltern.next().getId() === ordnerId) imOrdner = true;
        if (imOrdner) f.setTrashed(true);
      } catch (err) { /* schon weg */ }
    });
  }

  zeile.setValue('rückgängig');
  return { ok: true, text: 'Rückgängig gemacht.' };
}

// ---------------------------------------------------------------------------
// Log-Tabelle
// Spalten: Zeitstempel | Eingabetext | Bild | Typ | Titel | Start/Fällig | Ergebnis-ID | Status | Modell
// ---------------------------------------------------------------------------

var LOG_KOPF = ['Zeitstempel', 'Eingabetext', 'Bild', 'Typ', 'Titel', 'Start/Fällig', 'Ergebnis-ID', 'Status', 'Modell'];

function logBlatt() {
  var id = PropertiesService.getScriptProperties().getProperty('LOG_SHEET_ID');
  if (!id) return null;
  var blatt = SpreadsheetApp.openById(id).getSheets()[0];
  if (blatt.getLastRow() === 0) blatt.appendRow(LOG_KOPF);
  return blatt;
}

function loggen(werte) {
  try {
    var blatt = logBlatt();
    if (!blatt) return;
    var zeile = [Utilities.formatDate(new Date(), ZONE, 'yyyy-MM-dd HH:mm:ss')].concat(werte);
    zeile[2] = zeile[2] ? 'ja' : 'nein';
    zeile[1] = String(zeile[1]).substring(0, 2000);
    blatt.appendRow(zeile);
  } catch (err) {
    console.error('Log fehlgeschlagen: ' + err);
  }
}

/** Liefert die Status-Zelle der passenden Zeile mit Status "ok" oder null. */
function logZeileFinden(typ, id) {
  var blatt = logBlatt();
  if (!blatt || blatt.getLastRow() < 2) return null;
  var n = blatt.getLastRow() - 1;
  var werte = blatt.getRange(2, 4, n, 5).getValues(); // Typ .. Status
  for (var i = n - 1; i >= 0; i--) {
    if (werte[i][0] === typ && String(werte[i][3]) === id && werte[i][4] === 'ok') {
      return blatt.getRange(i + 2, 8);
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Einrichtung und Tests (im Editor ausführen)
// ---------------------------------------------------------------------------

/** Einmal ausführen: legt Ordner, Log-Tabelle und Token an. Vorhandenes bleibt. */
function einrichten() {
  var props = PropertiesService.getScriptProperties();

  if (!props.getProperty('DRIVE_FOLDER_ID')) {
    var ordner = DriveApp.createFolder('Hof-Inbox');
    props.setProperty('DRIVE_FOLDER_ID', ordner.getId());
  }
  if (!props.getProperty('LOG_SHEET_ID')) {
    var ss = SpreadsheetApp.create('Hof-Inbox Log');
    ss.getSheets()[0].appendRow(LOG_KOPF);
    ss.getSheets()[0].setFrozenRows(1);
    props.setProperty('LOG_SHEET_ID', ss.getId());
  }
  if (!props.getProperty('APP_TOKEN')) {
    props.setProperty('APP_TOKEN', Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, ''));
  }
  if (!props.getProperty('MODEL')) props.setProperty('MODEL', STANDARD_MODELL);

  // Berechtigungen für Kalender und Aufgaben gleich mit abfragen lassen.
  CalendarApp.getDefaultCalendar().getName();
  Tasks.Tasklists.list({ maxResults: 1 });

  console.log('Fertig eingerichtet.');
  console.log('Notiz-Ordner: https://drive.google.com/drive/folders/' + props.getProperty('DRIVE_FOLDER_ID'));
  console.log('Log-Tabelle: https://docs.google.com/spreadsheets/d/' + props.getProperty('LOG_SHEET_ID'));
  console.log('App-Token (in der App unter Einstellungen eintragen): ' + props.getProperty('APP_TOKEN'));
  console.log(props.getProperty('ANTHROPIC_API_KEY') ? 'API-Schlüssel ist eingetragen.' : 'NOCH OFFEN: ANTHROPIC_API_KEY in den Script Properties eintragen.');
}

/** Testfälle mit festem "heute" (Do 10.12.2026, 8:00). Legt nichts an, zeigt nur Claudes Einordnung. */
function testFaelle() {
  var heute = new Date('2026-12-10T08:00:00+01:00');
  var modell = PropertiesService.getScriptProperties().getProperty('MODEL') || STANDARD_MODELL;
  [
    'Termin morgen um 9 Zahnarzt',
    'nächsten Dienstag 14 Uhr Tierarzt Pferde',
    'Zahnarzt nächste Woche',
    'Ziegenaus anrufen wegen Futter',
    'Idee: Hofarchitekten als Dienstleistung für SAK'
  ].forEach(function (t) {
    var akt = interpretieren(t, null, null, heute, modell);
    console.log(t + '\n  -> ' + JSON.stringify(akt));
  });
}
