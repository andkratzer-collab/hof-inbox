# Hof-Inbox

Unterwegs sprechen, tippen oder einen Zettel fotografieren: Die App schickt es an
Claude, und daraus wird ein Termin im Google Kalender, eine Aufgabe in Google Tasks,
eine Notiz im Drive-Ordner "Hof-Inbox" oder eine E-Mail. Jede Aktion lässt sich rückgängig
machen, außer einer schon gesendeten Mail an dich selbst.

App: https://andkratzer-collab.github.io/hof-inbox/

Aufbau: Handy-App (diese Seite, GitHub Pages) -> Google Apps Script (`apps-script/Code.gs`)
-> Claude erkennt, was gemeint ist -> das Script trägt ein. Kein eigener Server, kein Abo.

## Einrichtung (einmalig, ca. 15 Minuten)

**Der API-Schlüssel kommt nur in die Script Properties: nie in den Chat, ins Repo oder in die App.**

1. **API-Schlüssel:** console.anthropic.com -> API Keys -> neuen Schlüssel "hof-inbox" anlegen.
   Unter Limits ein Monatslimit setzen (z. B. 5 EUR).
2. **Apps-Script-Projekt:** script.google.com -> Neues Projekt -> Namen "Hof-Inbox" geben.
   Den Inhalt von `apps-script/Code.gs` komplett in die Datei `Code.gs` einfügen (vorhandenen Text ersetzen), speichern.
3. **Tasks und Gmail einschalten:** Links bei "Dienste" auf das Plus -> "Google Tasks API" -> Hinzufügen.
   Dasselbe noch einmal mit "Gmail API" (dafür landet jede Notiz zusätzlich als Mail mit Label "Hof-Inbox" im Posteingang).
4. **Einrichten ausführen:** Oben in der Funktionsauswahl `einrichten` wählen -> Ausführen.
   Google fragt nach Berechtigungen (Kalender, Tasks, Drive, Tabellen, Gmail, externe Verbindung): bestätigen.
   Das legt den Ordner "Hof-Inbox", die Tabelle "Hof-Inbox Log" und das App-Token an.
   Im Ausführungsprotokoll unten steht das Token.
5. **API-Schlüssel eintragen:** Zahnrad links (Projekteinstellungen) -> ganz unten "Script-Properties"
   -> Property hinzufügen: Name `ANTHROPIC_API_KEY`, Wert = der Schlüssel. Speichern.
6. **Bereitstellen:** Oben rechts "Bereitstellen" -> "Neue Bereitstellung" -> Typ "Web-App".
   Ausführen als: **Ich**. Zugriff: **Jeder**. Bereitstellen -> die Web-App-URL (endet auf `/exec`) kopieren.
7. **Handy:** Die App-Adresse oben öffnen. Android/Chrome: Menü -> "Zum Startbildschirm hinzufügen".
   iPhone/Safari: Teilen -> "Zum Home-Bildschirm".
8. **App verbinden:** Zahnrad in der App -> Web-App-URL und Token eintragen -> "Verbindung testen" -> Speichern.

Am PC kann man URL und Token auch per Mail oder Notiz ans Handy schicken und dort hineinkopieren.

## Wichtig bei Änderungen

Nach jeder Änderung an `Code.gs`: Bereitstellen -> Bereitstellungen verwalten -> Stift -> Version "Neue Version"
-> Bereitstellen. Sonst läuft weiter der alte Code. Die URL bleibt dabei gleich.

Kommen neue Google-Dienste dazu (z. B. Gmail für die E-Mail-Funktion): vorher einmal `einrichten`
im Editor ausführen und die neuen Berechtigungen bestätigen.

## Einstellungen (Script Properties)

| Name | Bedeutung |
|---|---|
| `ANTHROPIC_API_KEY` | Schlüssel von console.anthropic.com |
| `APP_TOKEN` | Geheimnis, das auch in der App steht (legt `einrichten` an) |
| `MODEL` | Standard `claude-haiku-5-5`; genauer, aber teurer: `claude-sonnet-5-5` |
| `DRIVE_FOLDER_ID` | Ordner für Notizen (legt `einrichten` an) |
| `LOG_SHEET_ID` | Log-Tabelle (legt `einrichten` an) |
| `CALENDAR_ID` | optional, sonst Standardkalender |
| `EIGENE_ADRESSEN` | eigene Mailadressen, durch Komma getrennt. Nur an diese geht eine Mail sofort raus (legt `einrichten` mit dem eigenen Konto an, weitere von Hand ergänzen) |

## Prüfen

- Im Editor `testEmpfaenger` ausführen: zeigt, welche Adresse zu einem Namen gefunden würde
  und ob sofort gesendet würde. Sendet nichts.
- Im Editor `testFaelle` ausführen: zeigt, wie Claude sieben Beispielsätze mit festem Datum
  (Do 10.12.2026) einordnet. Legt nichts an.
- Jede Anfrage steht als Zeile in "Hof-Inbox Log" (ohne Schlüssel, Token und Bilder).

## Gut zu wissen

- Ohne Netz wartet die Nachricht in der App und geht beim nächsten Öffnen mit Netz raus.
  "Morgen" bezieht sich dann auf den Zeitpunkt, an dem du es gesagt hast.
- Rückgängig geht nur für Einträge, die die Hof-Inbox selbst angelegt hat.
- Sprechen: Knopf "Halten und sprechen" gedrückt halten, solange du sprichst. Nutzt die Spracherkennung des Browsers (Chrome auf Android). Geht sie nicht,
  das Mikrofon der Handy-Tastatur verwenden.
- **E-Mails:** "Schreib dem Ziegenaus eine Mail, dass ..." legt einen Entwurf in Gmail an
  (Entwürfe-Ordner), den du prüfst und selbst abschickst. Die Adresse sucht das Script in
  deinen bisherigen Mails; ist sie nicht eindeutig, bleibt das Empfängerfeld leer.
  "Mail an mich: ..." geht sofort raus. Ob gesendet wird, entscheidet das Script: nur wenn der
  einzige Empfänger genau auf `EIGENE_ADRESSEN` steht. Gesendete Mails lassen sich nicht zurückholen.
- Notizen landen als Markdown-Dateien im Drive-Ordner "Hof-Inbox"; das Abend-Review kann sie später in den Vault holen.
