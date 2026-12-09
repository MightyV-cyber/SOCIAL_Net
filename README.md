# SocialNet

Ein eigenes soziales Netzwerk: Profile, Beiträge mit Fotos, Likes, Kommentare, Teilen, Folgen, Stories, private Nachrichten, Benachrichtigungen, Online-Status – mit echten Accounts per E-Mail, Passwort-Reset, Zwei-Faktor-Authentifizierung (2FA) und Admin-Panel.

- **Frontend:** statisches HTML/CSS/JS → läuft auf GitHub Pages
- **Backend:** [Supabase](https://supabase.com) (Datenbank, Login, Foto-Speicher, Live-Updates) – kostenloser Plan reicht

## Einrichtung (ca. 15 Minuten)

### 1. Supabase-Projekt anlegen
1. Auf [supabase.com](https://supabase.com) anmelden → **New project** (Region: Frankfurt / `eu-central-1`).
2. Ein starkes Datenbank-Passwort wählen und sicher speichern.

### 2. Datenbank einrichten
1. Im Projekt links **SQL Editor** → **New query**.
2. Den kompletten Inhalt von [`supabase/schema.sql`](supabase/schema.sql) einfügen → **Run**.
3. Danach genauso [`supabase/migrations/002_security_hardening.sql`](supabase/migrations/002_security_hardening.sql) ausführen (Inhaber-Schutz, Admin nur mit 2FA, Spam-Bremse, Bild-Prüfung). In `private.own_media` die eigene Projekt-URL eintragen, falls du ein anderes Supabase-Projekt nutzt.

### 3. Login-Einstellungen
Unter **Authentication**:
- **URL Configuration**
  - *Site URL:* `https://mightyv-cyber.github.io/SOCIAL_Net/`
  - *Redirect URLs:* dieselbe URL hinzufügen
- **Providers → Email:** *Confirm email* **an** lassen. Unter *Password* die Mindestlänge auf **10** setzen und *Leaked password protection* aktivieren (falls verfügbar).
- **Multi-Factor (MFA):** *TOTP (App Authenticator)* muss **enabled** sein (Standard).
- **Email Templates:** Fertige deutsche Vorlagen im SocialNet-Design liegen in [`supabase/email-templates/`](supabase/email-templates/) – Anleitung und Betreffzeilen stehen dort in der README.

> ⚠️ **Wichtig für echte Nutzer:** Der eingebaute Supabase-Mailversand schafft nur wenige Mails pro Stunde und ist nur zum Testen gedacht. Für echte Nutzer unter **Project Settings → Authentication → SMTP Settings** einen eigenen Mailanbieter eintragen, z. B. [Resend](https://resend.com) oder [Brevo](https://brevo.com) (beide haben kostenlose Pläne).

### 4. Schlüssel eintragen
Unter **Project Settings → API** die **Project URL** und den **anon public** Key (bzw. **publishable key**) kopieren und in [`config.js`](config.js) eintragen:

```js
window.SOCIALNET_CONFIG = {
  SUPABASE_URL: 'https://xxxxxxxx.supabase.co',
  SUPABASE_ANON_KEY: 'eyJ...'
};
```

Der anon-Key darf öffentlich im Repo stehen – die Daten sind durch Row Level Security geschützt. **Den `service_role`-Key niemals eintragen oder committen!**

### 5. GitHub Pages
Repo → **Settings → Pages** → *Deploy from a branch* → `main` / `/(root)` → **Save**. Nach 1–2 Minuten ist die Seite unter der Site URL erreichbar.

### 6. Dich selbst zum Admin machen
1. Auf der Seite registrieren und die E-Mail bestätigen.
2. Im Supabase **SQL Editor** ausführen (E-Mail anpassen):
   ```sql
   update public.profiles set is_admin = true, verified = true
   where id = (select id from auth.users where email = 'deine@mail.de');
   ```
3. Seite neu laden → links erscheint **Admin-Panel**.
4. Empfehlung: Unter **Einstellungen** sofort 2FA aktivieren.

## Sicherheit

| Bereich | Umsetzung |
|---|---|
| Passwörter | Von Supabase gehasht (bcrypt), nie im Klartext; Mindestanforderungen in App + Supabase |
| Login-Schutz | Rate-Limits von Supabase gegen Brute-Force |
| 2FA | TOTP per Authenticator-App; **serverseitig erzwungen** – wer 2FA aktiviert hat, kommt ohne Code nicht an Daten |
| Inhaber-Schutz | Das erste Admin-Konto ist **Inhaber**: Kein anderer Admin kann es sperren, entrechten, bearbeiten, löschen oder seine Inhalte entfernen. Nur der Inhaber vergibt Admin-Rechte. Inhaber wechseln geht nur im SQL Editor |
| Admins nur mit 2FA | Admin-Rechte wirken serverseitig nur, wenn die Sitzung mit 2FA-Code angemeldet ist – ein gestohlenes Passwort allein reicht nicht |
| Spam-Bremse | Max. 10 Beiträge / 10 Min., 30 Kommentare / 10 Min., 40 Nachrichten / 5 Min., 15 Stories / Std., 100 Follows / Std., 300 Likes / Std. |
| Bilder | Bild-Adressen müssen aus dem eigenen Ordner im eigenen Supabase-Speicher stammen – keine Tracking-Pixel oder fremden Server |
| Gesperrte | Können nichts posten, liken, folgen, schreiben oder ihr Profil ändern; man kann ihnen nicht folgen oder schreiben |
| Datenzugriff | Row Level Security auf allen Tabellen: Jeder darf nur eigene Inhalte ändern |
| Nachrichten | Nur Sender und Empfänger können sie lesen |
| Admin-Rechte | Nur in der Datenbank änderbar; Trigger verhindern, dass Nutzer sich selbst Admin/Verifiziert/Entsperrt setzen |
| Gesperrte Nutzer | Werden serverseitig ausgeblendet und können nichts mehr schreiben |
| XSS | Alle Nutzerinhalte werden escaped; Content-Security-Policy erlaubt nur eigene Skripte |
| Bilder | Nur JPG/PNG/GIF/WebP bis 5 MB, jeder nur in seinen eigenen Ordner |
| Bibliotheken | Supabase-JS fest auf Version 2.119.2 gepinnt, mit Subresource-Integrity-Hash (manipulierte Dateien werden blockiert) |

Die Sicherheitsregeln sind mit **52 automatischen Tests** gegen ein echtes PostgreSQL geprüft (`supabase/tests/`): fremde Inhalte ändern, sich selbst zum Admin machen, fremde Nachrichten lesen, Sperre umgehen, 2FA umgehen, in fremde Ordner hochladen – alles blockiert.

## Admin-Funktionen
Statistiken · Mitglieder verifizieren · zu Admins machen · sperren/entsperren · alle Inhalte einer Person löschen · Konten löschen · Ankündigung im Feed · Beiträge anheften · JSON-Backup

## Dateien
```
index.html          Seite
styles.css          Design
auth.css            Login- und Einstellungsseiten
app.js              App-Logik
config.js           Supabase-Verbindung (hier Schlüssel eintragen)
supabase/schema.sql Datenbank, Sicherheitsregeln, Funktionen
supabase/email-templates/  Deutsche Mail-Vorlagen
supabase/tests/     52 automatische Sicherheitstests (lokales Postgres)
```
