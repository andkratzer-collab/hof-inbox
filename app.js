'use strict';

// ---------------------------------------------------------------------------
// Speicher (localStorage kann im privaten Modus fehlen)
// ---------------------------------------------------------------------------
const speicher = {
  get(k, d) {
    try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch (e) { return d; }
  },
  set(k, v) {
    try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; }
  }
};

const $ = (s) => document.querySelector(s);
const el = {
  eingabe: $('#eingabe'), senden: $('#btn-senden'), sprechen: $('#btn-sprechen'), foto: $('#btn-foto'),
  fotoInput: $('#foto-input'), fotoVorschau: $('#foto-vorschau'), fotoBild: $('#foto-bild'), fotoWeg: $('#btn-foto-weg'),
  ergebnis: $('#ergebnis'), ergebnisText: $('#ergebnis-text'), undo: $('#btn-undo'),
  rueckfrage: $('#rueckfrage'), rueckfrageText: $('#rueckfrage-text'), rueckfrageWeg: $('#btn-rueckfrage-weg'),
  meldung: $('#meldung'), warteschlange: $('#warteschlange'), verlauf: $('#verlauf'),
  dlg: $('#dlg-einstellungen'), cfgUrl: $('#cfg-url'), cfgToken: $('#cfg-token'), cfgMeldung: $('#cfg-meldung'),
  einstellungen: $('#btn-einstellungen'), testen: $('#btn-testen'), schliessen: $('#btn-schliessen'), form: $('#form-einstellungen')
};

const zustand = {
  bild: null,      // { data, media_type, vorschau }
  kontext: null,   // { ursprung, frage, bild }
  letzterUndo: null,
  beschaeftigt: false
};

// ---------------------------------------------------------------------------
// Anzeige
// ---------------------------------------------------------------------------
function meldung(text, art) {
  if (!text) { el.meldung.hidden = true; return; }
  el.meldung.textContent = text;
  el.meldung.className = 'hinweis' + (art ? ' ' + art : '');
  el.meldung.hidden = false;
}

function zeigeErgebnis(text, undo) {
  el.ergebnisText.textContent = text;
  zustand.letzterUndo = undo || null;
  el.undo.hidden = !undo;
  el.undo.disabled = false;
  el.ergebnis.hidden = false;
}

function zeigeRueckfrage() {
  if (!zustand.kontext) { el.rueckfrage.hidden = true; el.eingabe.placeholder = 'z. B. Termin morgen um 9 Zahnarzt'; return; }
  el.rueckfrageText.textContent = zustand.kontext.frage;
  el.rueckfrage.hidden = false;
  el.eingabe.placeholder = 'Antwort eingeben oder sprechen';
}

function setzeBeschaeftigt(b) {
  zustand.beschaeftigt = b;
  el.senden.disabled = b;
  el.senden.textContent = b ? 'Wird gesendet …' : 'Senden';
}

function zeit(iso) {
  const d = new Date(iso);
  const wt = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'][d.getDay()];
  return wt + ' ' + d.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' }) + ', ' +
    d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
}

// ---------------------------------------------------------------------------
// Verlauf (nur Anzeige, die letzten 10)
// ---------------------------------------------------------------------------
function verlaufHinzu(eintrag) {
  const v = speicher.get('verlauf', []);
  v.unshift(eintrag);
  speicher.set('verlauf', v.slice(0, 10));
  verlaufZeigen();
}

function verlaufAendern(undoId, status) {
  const v = speicher.get('verlauf', []);
  v.forEach((e) => { if (e.undo && e.undo.id === undoId) e.status = status; });
  speicher.set('verlauf', v);
  verlaufZeigen();
}

function verlaufZeigen() {
  const v = speicher.get('verlauf', []);
  el.verlauf.replaceChildren();
  if (!v.length) {
    const li = document.createElement('li');
    li.className = 'klein';
    li.textContent = 'Noch nichts gesendet.';
    el.verlauf.append(li);
    return;
  }
  v.forEach((e) => {
    const li = document.createElement('li');
    li.className = e.status === 'rueckgaengig' ? 'rueckgaengig' : e.status === 'fehler' ? 'fehler' : '';
    const div = document.createElement('div');
    const z = document.createElement('span');
    z.className = 'zeit';
    z.textContent = zeit(e.zeit) + (e.status === 'rueckgaengig' ? ' – rückgängig gemacht' : '');
    const t = document.createElement('span');
    t.className = 'txt';
    t.textContent = e.text;
    div.append(z, t);
    li.append(div);
    if (e.undo && e.status === 'ok') {
      const b = document.createElement('button');
      b.className = 'zweit';
      b.textContent = 'Rückgängig';
      b.addEventListener('click', () => rueckgaengig(e.undo, b));
      li.append(b);
    }
    el.verlauf.append(li);
  });
}

// ---------------------------------------------------------------------------
// Warteschlange (offline)
// ---------------------------------------------------------------------------
function warteschlangeZeigen() {
  const q = speicher.get('warteschlange', []);
  if (!q.length) { el.warteschlange.hidden = true; return; }
  el.warteschlange.textContent = q.length === 1
    ? '1 Nachricht wartet auf Netz und wird automatisch gesendet.'
    : q.length + ' Nachrichten warten auf Netz und werden automatisch gesendet.';
  el.warteschlange.hidden = false;
}

function inWarteschlange(eintrag) {
  const q = speicher.get('warteschlange', []);
  q.push(eintrag);
  if (!speicher.set('warteschlange', q)) return false;
  warteschlangeZeigen();
  return true;
}

let leertGerade = false;
async function warteschlangeLeeren() {
  if (leertGerade || !navigator.onLine) return;
  const cfg = einstellungen();
  if (!cfg.url || !cfg.token) return;
  leertGerade = true;
  try {
    let q = speicher.get('warteschlange', []);
    while (q.length) {
      const eintrag = q[0];
      let antwort;
      try {
        antwort = await anfrage({ action: 'create', text: eintrag.text, image: eintrag.image, context: eintrag.context, erfasst: eintrag.erfasst });
      } catch (e) {
        break; // weiter kein Netz
      }
      q = speicher.get('warteschlange', []).slice(1);
      speicher.set('warteschlange', q);
      warteschlangeZeigen();
      if (!antwort.ok) {
        verlaufHinzu({ zeit: eintrag.erfasst, text: 'Fehler: ' + antwort.fehler + ' – Nachricht: ' + (eintrag.text || '(Foto)'), status: 'fehler' });
        continue;
      }
      if (antwort.typ === 'rueckfrage') {
        zustand.kontext = { ursprung: kontextUrsprung(eintrag), frage: antwort.frage, bild: eintrag.image };
        zeigeRueckfrage();
        meldung('Zu einer wartenden Nachricht gibt es eine Rückfrage.');
        break;
      }
      verlaufHinzu({ zeit: eintrag.erfasst, text: antwort.text, undo: antwort.undo, status: 'ok' });
      zeigeErgebnis(antwort.text, antwort.undo);
    }
  } finally {
    leertGerade = false;
  }
}

// ---------------------------------------------------------------------------
// Verbindung zum Apps Script
// ---------------------------------------------------------------------------
function einstellungen() {
  return speicher.get('einstellungen', { url: '', token: '' });
}

class KeineAntwort extends Error {}

/** Wirft TypeError bei fehlendem Netz, KeineAntwort bei Zeitüberschreitung. */
async function anfrage(daten, cfgUeberschreiben) {
  const cfg = cfgUeberschreiben || einstellungen();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 60000);
  let res;
  try {
    res = await fetch(cfg.url, {
      method: 'POST',
      // text/plain: Apps Script beantwortet keine CORS-Vorabanfragen
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(Object.assign({ token: cfg.token }, daten)),
      redirect: 'follow',
      signal: ctrl.signal
    });
  } catch (e) {
    if (e.name === 'AbortError') throw new KeineAntwort();
    throw e;
  } finally {
    clearTimeout(timer);
  }
  const roh = await res.text();
  try {
    return JSON.parse(roh);
  } catch (e) {
    return { ok: false, fehler: 'Die Web-App hat keine lesbare Antwort geschickt. Ist sie mit "Zugriff: Jeder" bereitgestellt und die Adresse richtig?' };
  }
}

function kontextUrsprung(eintrag) {
  if (!eintrag.context) return eintrag.text;
  return eintrag.context.ursprung + '\nRückfrage: ' + eintrag.context.frage + '\nAntwort: ' + eintrag.text;
}

// ---------------------------------------------------------------------------
// Senden
// ---------------------------------------------------------------------------
function eingabeLeeren() {
  el.eingabe.value = '';
  zustand.bild = null;
  el.fotoVorschau.hidden = true;
  el.fotoBild.removeAttribute('src');
}

async function senden() {
  if (zustand.beschaeftigt) return;
  if (erkennung) erkennung.stop();
  const text = el.eingabe.value.trim();
  const bild = zustand.bild ? { data: zustand.bild.data, media_type: zustand.bild.media_type }
    : (zustand.kontext && zustand.kontext.bild) || null;
  if (!text && !zustand.bild) { meldung('Bitte erst etwas sprechen, tippen oder ein Foto machen.', 'fehler'); return; }

  const cfg = einstellungen();
  if (!cfg.url || !cfg.token) {
    meldung('Bitte zuerst Adresse und Token in den Einstellungen eintragen.', 'fehler');
    einstellungenOeffnen();
    return;
  }

  const eintrag = {
    erfasst: new Date().toISOString(),
    text,
    image: bild,
    context: zustand.kontext ? { ursprung: zustand.kontext.ursprung, frage: zustand.kontext.frage } : null
  };

  el.ergebnis.hidden = true;
  meldung('');

  if (!navigator.onLine) { parken(eintrag); return; }

  setzeBeschaeftigt(true);
  let antwort;
  try {
    antwort = await anfrage({ action: 'create', text: eintrag.text, image: eintrag.image, context: eintrag.context, erfasst: eintrag.erfasst });
  } catch (e) {
    setzeBeschaeftigt(false);
    if (e instanceof KeineAntwort) {
      meldung('Keine Antwort nach einer Minute. Bitte im Kalender, in den Aufgaben bzw. in Gmail nachsehen, bevor du nochmal sendest.', 'fehler');
    } else {
      parken(eintrag);
    }
    return;
  }
  setzeBeschaeftigt(false);
  verarbeiten(eintrag, antwort);
}

function parken(eintrag) {
  if (inWarteschlange(eintrag)) {
    eingabeLeeren();
    zustand.kontext = null;
    zeigeRueckfrage();
    meldung('Kein Netz. Die Nachricht wartet und wird gesendet, sobald wieder Netz da ist.', 'warten');
  } else {
    meldung('Kein Netz, und die Nachricht ist zu groß zum Zwischenspeichern (Foto?). Bitte später nochmal senden.', 'fehler');
  }
}

function verarbeiten(eintrag, antwort) {
  if (!antwort.ok) {
    meldung(antwort.fehler || 'Unbekannter Fehler.', 'fehler'); // Eingabe bleibt stehen
    return;
  }
  if (antwort.typ === 'rueckfrage') {
    zustand.kontext = { ursprung: kontextUrsprung(eintrag), frage: antwort.frage, bild: eintrag.image };
    eingabeLeeren();
    zeigeRueckfrage();
    el.eingabe.focus();
    return;
  }
  eingabeLeeren();
  zustand.kontext = null;
  zeigeRueckfrage();
  zeigeErgebnis(antwort.text, antwort.undo);
  verlaufHinzu({ zeit: eintrag.erfasst, text: antwort.text, undo: antwort.undo, status: 'ok' });
}

async function rueckgaengig(undo, knopf) {
  if (!undo) return;
  if (knopf) knopf.disabled = true;
  try {
    const antwort = await anfrage({ action: 'undo', typ: undo.typ, id: undo.id });
    if (!antwort.ok) {
      meldung(antwort.fehler, 'fehler');
      if (knopf) knopf.disabled = false;
      return;
    }
    verlaufAendern(undo.id, 'rueckgaengig');
    if (zustand.letzterUndo && zustand.letzterUndo.id === undo.id) {
      el.ergebnisText.textContent = 'Rückgängig gemacht.';
      el.undo.hidden = true;
      zustand.letzterUndo = null;
    } else {
      meldung('Rückgängig gemacht.');
    }
  } catch (e) {
    meldung('Kein Netz. Rückgängig geht nur mit Verbindung.', 'fehler');
    if (knopf) knopf.disabled = false;
  }
}

// ---------------------------------------------------------------------------
// Sprechen (Web Speech API) – gedrückt halten zum Sprechen
// Solange der Knopf gehalten wird, läuft die Erkennung. Beendet der Browser
// sie von selbst (Sprechpause), wird sie sofort neu gestartet und der
// bisher erkannte Text bleibt stehen. Loslassen beendet die Aufnahme.
// ---------------------------------------------------------------------------
const Erkennung = window.SpeechRecognition || window.webkitSpeechRecognition;
let erkennung = null;
let gehalten = false;
let gedruecktSeit = 0;
let sprechBasis = '';   // Text vor und aus abgeschlossenen Abschnitten
let abschnitt = '';     // Text des laufenden Abschnitts

function sprechKnopf(aktiv) {
  el.sprechen.textContent = aktiv ? 'Spricht ... loslassen' : 'Halten und sprechen';
  el.sprechen.classList.toggle('aktiv', aktiv);
}

function abschnittUebernehmen() {
  if (abschnitt.trim()) sprechBasis = (sprechBasis + ' ' + abschnitt.trim()).trim();
  abschnitt = '';
}

function erkennungStarten() {
  erkennung = new Erkennung();
  erkennung.lang = 'de-DE';
  erkennung.interimResults = true;
  erkennung.continuous = false; // Android liefert bei continuous doppelte Ergebnisse
  erkennung.onresult = (ev) => {
    let t = '';
    for (let i = 0; i < ev.results.length; i++) t += ev.results[i][0].transcript;
    abschnitt = t;
    el.eingabe.value = (sprechBasis + ' ' + abschnitt).trim();
  };
  erkennung.onerror = (ev) => {
    if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') { gehalten = false; meldung('Das Mikrofon ist nicht erlaubt. Bitte in den Browser-Einstellungen freigeben.', 'fehler'); }
    else if (ev.error === 'network') { gehalten = false; meldung('Spracherkennung braucht Netz. Tipp ins Textfeld oder nutze das Mikrofon der Tastatur.', 'fehler'); }
    else if (ev.error !== 'no-speech' && ev.error !== 'aborted') meldung('Spracherkennung: ' + ev.error, 'fehler');
  };
  erkennung.onend = () => {
    abschnittUebernehmen();
    el.eingabe.value = sprechBasis;
    erkennung = null;
    if (gehalten) {
      try { erkennungStarten(); return; } catch (e) { gehalten = false; }
    }
    sprechKnopf(false);
  };
  erkennung.start();
}

function sprechenStart(ev) {
  if (ev) ev.preventDefault();
  if (gehalten) return;
  if (!Erkennung) {
    meldung('Spracherkennung geht in diesem Browser nicht. Tipp ins Textfeld und nutze das Mikrofon auf der Handy-Tastatur.');
    el.eingabe.focus();
    return;
  }
  if (ev && ev.pointerId !== undefined && el.sprechen.setPointerCapture) {
    try { el.sprechen.setPointerCapture(ev.pointerId); } catch (e) { /* egal */ }
  }
  gehalten = true;
  gedruecktSeit = Date.now();
  meldung('');
  sprechKnopf(true);
  if (!erkennung) {
    sprechBasis = el.eingabe.value.trim();
    abschnitt = '';
    try { erkennungStarten(); } catch (e) { gehalten = false; sprechKnopf(false); }
  }
}

function sprechenEnde(ev) {
  if (ev) ev.preventDefault();
  if (!gehalten) return;
  gehalten = false;
  if (Date.now() - gedruecktSeit < 400 && !abschnitt && !sprechBasis) {
    meldung('Knopf gedrückt halten, solange du sprichst.');
  }
  if (erkennung) erkennung.stop(); // liefert den letzten Text noch nach, dann onend
  else sprechKnopf(false);
}

// ---------------------------------------------------------------------------
// Foto (verkleinern auf 1568 px, JPEG)
// ---------------------------------------------------------------------------
function bildLaden(datei) {
  return new Promise((ok, fehl) => {
    const url = URL.createObjectURL(datei);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); ok(img); };
    img.onerror = () => { URL.revokeObjectURL(url); fehl(new Error('Bild nicht lesbar')); };
    img.src = url;
  });
}

async function fotoGewaehlt() {
  const datei = el.fotoInput.files && el.fotoInput.files[0];
  el.fotoInput.value = '';
  if (!datei) return;
  try {
    const img = await bildLaden(datei);
    const max = 1568;
    const f = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.round(img.naturalWidth * f), h = Math.round(img.naturalHeight * f);
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    c.getContext('2d').drawImage(img, 0, 0, w, h);
    const url = c.toDataURL('image/jpeg', 0.8);
    zustand.bild = { data: url.split(',')[1], media_type: 'image/jpeg' };
    el.fotoBild.src = url;
    el.fotoVorschau.hidden = false;
    meldung('');
  } catch (e) {
    meldung('Das Foto konnte nicht gelesen werden.', 'fehler');
  }
}

// ---------------------------------------------------------------------------
// Einstellungen
// ---------------------------------------------------------------------------
function einstellungenOeffnen() {
  const cfg = einstellungen();
  el.cfgUrl.value = cfg.url;
  el.cfgToken.value = cfg.token;
  el.cfgMeldung.textContent = '';
  if (typeof el.dlg.showModal === 'function') el.dlg.showModal(); else el.dlg.setAttribute('open', '');
}

function cfgAusFormular() {
  return { url: el.cfgUrl.value.trim(), token: el.cfgToken.value.trim() };
}

el.form.addEventListener('submit', (ev) => {
  const cfg = cfgAusFormular();
  if (!speicher.set('einstellungen', cfg)) {
    ev.preventDefault();
    el.cfgMeldung.textContent = 'Speichern nicht möglich (privater Modus?).';
    return;
  }
  meldung('Einstellungen gespeichert.');
  warteschlangeLeeren();
});

el.testen.addEventListener('click', async () => {
  const cfg = cfgAusFormular();
  if (!cfg.url || !cfg.token) { el.cfgMeldung.textContent = 'Bitte Adresse und Token eintragen.'; return; }
  el.cfgMeldung.textContent = 'Teste …';
  try {
    const a = await anfrage({ action: 'ping' }, cfg);
    el.cfgMeldung.textContent = a.ok ? 'Verbindung steht.' : a.fehler;
  } catch (e) {
    el.cfgMeldung.textContent = 'Keine Verbindung. Adresse prüfen und Netz prüfen.';
  }
});

el.schliessen.addEventListener('click', () => el.dlg.close());

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------
el.senden.addEventListener('click', senden);
el.sprechen.addEventListener('pointerdown', sprechenStart);
['pointerup', 'pointercancel', 'lostpointercapture'].forEach((t) => el.sprechen.addEventListener(t, sprechenEnde));
el.sprechen.addEventListener('contextmenu', (ev) => ev.preventDefault());
el.sprechen.addEventListener('keydown', (ev) => { if ((ev.key === ' ' || ev.key === 'Enter') && !ev.repeat) sprechenStart(ev); });
el.sprechen.addEventListener('keyup', (ev) => { if (ev.key === ' ' || ev.key === 'Enter') sprechenEnde(ev); });
window.addEventListener('blur', () => sprechenEnde());
sprechKnopf(false);
el.foto.addEventListener('click', () => el.fotoInput.click());
el.fotoInput.addEventListener('change', fotoGewaehlt);
el.fotoWeg.addEventListener('click', () => { zustand.bild = null; el.fotoVorschau.hidden = true; });
el.undo.addEventListener('click', () => rueckgaengig(zustand.letzterUndo, el.undo));
el.rueckfrageWeg.addEventListener('click', () => { zustand.kontext = null; zeigeRueckfrage(); });
el.einstellungen.addEventListener('click', einstellungenOeffnen);
window.addEventListener('online', warteschlangeLeeren);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') warteschlangeLeeren(); });

verlaufZeigen();
warteschlangeZeigen();
warteschlangeLeeren();
if (!einstellungen().url) meldung('Zum Start: Zahnrad oben rechts antippen und Adresse und Token eintragen.');

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
