# orguys. · Gemeinsam kochen

> Repo, Dienstkennung (`orgize-share`) und Umgebungsvariablen (`ORGIZE_SHARE_…`) behalten ihren alten Namen, damit bestehende Installationen und Links weiterlaufen.

„Gemeinsam kochen“ für [orguys](https://github.com/InfernisVox/orgize): orguys erzeugt einen Link zu einem Rezept, Freunde öffnen ihn im Browser, sehen Zutaten und Schritte und haken live mit. Keine App, kein Konto.

## Sicherheit

- **Ende-zu-Ende verschlüsselt** (AES-256-GCM). Der Schlüssel steht nur im Link hinter dem `#`. Browser schicken diesen Teil nie an den Server, also sehen Vercel und Upstash nur verschlüsselte Einträge.
- **6-stelliges Passwort** zusätzlich zum Link: Ohne es liefert der Server nichts aus, auch nichts Verschlüsseltes. Es gilt 30 Minuten zum Beitreten, nach 10 Fehlversuchen ist es gesperrt. Wer sich angemeldet hat, bleibt drin, bis die Sitzung endet: HttpOnly-Cookie, dazu eine Kopie des Zugangs im Browser, mit der sich die Seite ohne Passwort neu anmeldet, falls das Cookie verloren geht (Handy hat den Tab verworfen). Gespeichert wird nur ein mit `ORGIZE_SHARE_SECRET` verschlüsselter Hash.
- **Nur orguys** kann Sitzungen anlegen und beenden: Dafür braucht es `ORGIZE_SHARE_SECRET`. Freunde können nur Einträge an eine bestehende Sitzung anhängen.
- **Sitzungen verfallen nach 24 Stunden** oder sofort mit „Beenden“ in orguys. Höchstens 3000 Einträge je Sitzung, Größen sind begrenzt.
- **Leute entfernen:** In orguys neben dem Namen auf ✕. Der Zugang dieses Browsers gilt sofort nicht mehr (die Seite meldet sich mit dem Hash ihres Zugangs, verschlüsselt im „hello“), und ein noch gültiges Passwort wird ersetzt.
- **Timer** laufen für alle gemeinsam: Wer einen startet, beendet oder bestätigt, tut das auf jedem Gerät, auch in orguys. Es gibt sie bei Schritten, in deren Text eine Zeit steht („20 Minuten backen“), und über „+ Timer“ frei, bis zu 20 gleichzeitig. Verschickt wird einmal der Zeitpunkt, an dem der Timer endet, verschlüsselt wie alles andere. Sie überstehen ein Neuladen, halten den Bildschirm wach und klingeln. Bei gesperrtem Handy klingelt es erst, wenn die Seite wieder offen ist.
- **Mengen** in Schritten und Hinweisen („16 g, geschält“) ändern sich mit den Portionen, Zeiten und Größen nicht (`public/amounts.js`, gleiche Regeln wie `ServingText.swift` in orguys).
- **Abschnitte**: Hat ein Rezept mehrere Teile (Päckchen, Glasur, Salat), stehen Trenner zwischen den Schritten.
- **Nur orguys beendet Sitzungen.** Teilnehmer haben alle denselben Schlüssel; Nachrichten wie „beenden“ aus dem Verlauf werden deshalb ignoriert.
- **Schlüssel raus aus der Adresszeile:** Die Seite legt ihn nach dem Öffnen in den Speicher des Tabs und entfernt ihn aus der Adresse. Eine weitergeleitete Adresse ist damit nutzlos.
- **Sparsam:** Der Live-Kanal fragt den Speicher etwa einmal pro Sekunde ab und pausiert, solange der Tab im Hintergrund ist.
- **Strenge Header**: Content-Security-Policy ohne Fremdquellen, kein Referrer, `noindex`, kein Einbetten in fremde Seiten. Alle Texte werden als Text eingesetzt, nie als HTML.
- Keine Abhängigkeiten (kein `npm install`), Redis über die REST-API von Upstash.

## Einrichten (einmal)

1. In Vercel **Add New → Project** und dieses Repo importieren. Framework „Other“, keine Build-Einstellungen.
2. Im Projekt unter **Storage → Upstash for Redis** (Marketplace, Gratis-Tarif) eine Datenbank anlegen und mit dem Projekt verbinden. Vercel setzt `KV_REST_API_URL` und `KV_REST_API_TOKEN` selbst.
3. In orguys unter **Einstellungen → Gemeinsam kochen** den geheimen Schlüssel kopieren und in Vercel unter **Settings → Environment Variables** als `ORGIZE_SHARE_SECRET` speichern. Danach **Redeploy**.
4. Die Adresse des Projekts (z. B. `https://orgize-share.vercel.app`) in orguys eintragen und **Prüfen** klicken.

## Aufbau

| Pfad | Zweck |
|---|---|
| `public/k.html`, `k.js`, `k.css` | Seite für Freunde: `/k/<id>#<schlüssel>` |
| `public/e.html`, `e.js`, `e.css`, `list.js` | Geteilte Einkaufsliste: `/e/<id>#<schlüssel>` (Ablauf und Verschlüsselung wie beim Kochen) |
| `public/crypto.js` | Verschlüsselung und Sitzungszustand (auch in den Tests) |
| `api/session.js` | `GET` lesen, `POST` anhängen bzw. anlegen (nur orguys), `DELETE` beenden (nur orguys) |
| `api/join.js` | Passwort prüfen, Sitzungs-Cookie setzen |
| `api/stream.js` | Server-Sent Events mit neuen Einträgen, schließt nach ~25 s, der Browser verbindet neu |
| `lib/` | Speicher (Upstash REST) und Prüfungen |

## Lokal testen

```bash
npm test        # Server und Verschlüsselung
npm run dev     # http://127.0.0.1:8787 mit Speicher im Arbeitsspeicher
```

## Grenzen (bewusst)

- Alle Teilnehmer teilen einen Schlüssel: Wer mitkocht, könnte Haken unter fremdem Namen setzen.
- Wer Zugriff auf dein Vercel-Konto hat, könnte die Seite austauschen und so Schlüssel abgreifen. Schütze das Konto mit Zwei-Faktor-Anmeldung.
- Wer Link und Passwort hat, kann mit 10 falschen Versuchen das Passwort sperren; „Neues Passwort“ in orguys hebt das auf.
