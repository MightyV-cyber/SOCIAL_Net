# SocialNet

Ein eigenes soziales Netzwerk: Profile, Beiträge mit Fotos, Likes, Kommentare, Teilen, Folgen, Stories, private Nachrichten, Benachrichtigungen, Online-Status, Blockieren und Melden – mit echten Accounts per E-Mail, Passwort-Reset, Zwei-Faktor-Authentifizierung (2FA) und Admin-Panel.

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
4. Danach [`supabase/migrations/003_blocks_reports.sql`](supabase/migrations/003_blocks_reports.sql) ausführen (Blockieren & Melden).

### 3. Login-Einstellungen
Unter **Authentication**:
- **URL Configuration**
  - *Site URL:* `https://mightyv-cyber.github.io/SOCIAL_Net/`
  - *Redirect URLs:* dieselbe URL hinzufügen
- **Providers → Email:** *Confirm email* **an** lassen. Unter *Password* die Mindestlänge auf **10** setzen und *Leaked password protection* aktivieren (falls verfügbar).
- **Multi-Factor (MFA):** *TOTP (App Authenticator)* muss **enabled** sein (Standard).
- **Email Templates:** Fertige deutsche Vorlagen im SocialNet-Design liegen in [`supabase/email-templates/`](supabase/email-templates/) – Anleitung und Betreffzeilen stehen dort in der README.

> ⚠️ **Wichtig für echte Nutzer:** Der eingebaute Supabase-Mailversand schafft nur wenige Mails pro Stunde und ist nur zum Testen gedacht. Richte einen eigenen Mailanbieter ein – Anleitung unten unter [E-Mail-Versand](#e-mail-versand-smtp).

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
| Blockieren | Blockierte Personen können dir nicht schreiben, nicht folgen, deine Beiträge nicht liken, kommentieren oder teilen – und umgekehrt. Bestehende Follows werden entfernt. Die Person erfährt nichts davon |
| Melden | Beiträge, Kommentare und Profile können gemeldet werden. Nur die meldende Person und Admins (mit 2FA) sehen Meldungen; die gemeldete Person erfährt nicht, wer gemeldet hat. Max. 20 Meldungen / Std. |
| Gesperrte | Können nichts posten, liken, folgen, schreiben oder ihr Profil ändern; man kann ihnen nicht folgen oder schreiben |
| Datenzugriff | Row Level Security auf allen Tabellen: Jeder darf nur eigene Inhalte ändern |
| Nachrichten | Nur Sender und Empfänger können sie lesen |
| Admin-Rechte | Nur in der Datenbank änderbar; Trigger verhindern, dass Nutzer sich selbst Admin/Verifiziert/Entsperrt setzen |
| Gesperrte Nutzer | Werden serverseitig ausgeblendet und können nichts mehr schreiben |
| XSS | Alle Nutzerinhalte werden escaped; Content-Security-Policy erlaubt nur eigene Skripte |
| Bilder | Nur JPG/PNG/GIF/WebP bis 5 MB, jeder nur in seinen eigenen Ordner |
| Bibliotheken | Supabase-JS fest auf Version 2.119.2 gepinnt, mit Subresource-Integrity-Hash (manipulierte Dateien werden blockiert) |

Die Sicherheitsregeln sind mit **107 automatischen Tests** gegen ein echtes PostgreSQL geprüft (`supabase/tests/`): fremde Inhalte ändern, sich selbst zum Admin machen, fremde Nachrichten lesen, Sperre umgehen, 2FA umgehen, in fremde Ordner hochladen, Inhaber entmachten, Blockaden umgehen, fremde Meldungen lesen – alles blockiert.

Tests ausführen: lokales PostgreSQL starten, dann `supabase/tests/mock-supabase.sql`, `supabase/schema.sql` und alle Dateien in `supabase/migrations/` (in Reihenfolge) einspielen und `python3 supabase/tests/rls_test.py` starten.

## Admin-Funktionen
**Meldungen bearbeiten** (ansehen, Inhalt löschen, sperren, erledigen/ablehnen) · Statistiken · Mitglieder verifizieren · zu Admins machen · sperren/entsperren · alle Inhalte einer Person löschen · Konten löschen · Ankündigung im Feed · Beiträge anheften · JSON-Backup

## Dateien
```
index.html          Seite
styles.css          Design
auth.css            Login- und Einstellungsseiten
app.js              App-Logik
config.js           Supabase-Verbindung (hier Schlüssel eintragen)
supabase/schema.sql Datenbank, Sicherheitsregeln, Funktionen
supabase/migrations/  Erweiterungen (nach schema.sql in Reihenfolge ausführen)
.github/workflows/db-backup.yml  Tägliches verschlüsseltes Datenbank-Backup
supabase/email-templates/  Deutsche Mail-Vorlagen
supabase/tests/     107 automatische Sicherheitstests (lokales Postgres)
```

## E-Mail-Versand (SMTP)

Der eingebaute Mailversand von Supabase ist nur zum Testen gedacht (sehr wenige Mails pro Stunde). Für echte Nutzer brauchst du einen eigenen Anbieter.

**Ohne eigene Domain → [Brevo](https://www.brevo.com)** (kostenlos, 300 Mails/Tag)
1. Bei Brevo registrieren.
2. **Senders, Domains & Dedicated IPs → Senders → Add a sender:** deine Absender-Adresse eintragen und per Link bestätigen.
3. **SMTP & API → SMTP:** *Generate a new SMTP key* → Schlüssel kopieren. Dort stehen auch *Login* und *Server*.
4. In Supabase: **Authentication → Emails → SMTP Settings → Enable custom SMTP**:
   - *Sender email:* deine bestätigte Adresse · *Sender name:* `SocialNet`
   - *Host:* `smtp-relay.brevo.com` · *Port:* `587`
   - *Username:* der SMTP-Login von Brevo (sieht aus wie `xxxx@smtp-brevo.com`) · *Password:* der SMTP-Schlüssel
5. **Save.**

**Mit eigener Domain → [Resend](https://resend.com)** (kostenlos, 3.000 Mails/Monat, beste Zustellung)
1. Bei Resend registrieren → **Domains → Add Domain** → die angezeigten DNS-Einträge (SPF, DKIM) bei deinem Domain-Anbieter eintragen und auf *Verified* warten.
2. **API Keys → Create API Key** (Berechtigung *Sending access*) → kopieren.
3. In Supabase unter **SMTP Settings**: *Host* `smtp.resend.com` · *Port* `465` · *Username* `resend` · *Password* der API-Key · *Sender email* z. B. `no-reply@deine-domain.de`.

Danach:
- **Authentication → Rate Limits:** *Rate limit for sending emails* z. B. auf `30` pro Stunde setzen (Standard nach eigenem SMTP).
- **Authentication → Emails → Templates:** die deutschen Vorlagen aus [`supabase/email-templates/`](supabase/email-templates/) einspielen (Betreffzeilen stehen dort in der README).
- Testen: Neu registrieren oder „Passwort vergessen“ ausprobieren und den Spam-Ordner prüfen.

> Den SMTP-Schlüssel nur in Supabase eintragen – niemals ins Repository oder in einen Chat.

## Backups

**Automatisch (empfohlen):** Der Workflow [`.github/workflows/db-backup.yml`](.github/workflows/db-backup.yml) sichert jede Nacht die komplette Datenbank (Struktur, Daten inkl. Konten, Rollen) – **verschlüsselt** mit AES-256. Er speichert das Backup 30 Tage lang als Artifact.

Einmalig einrichten:
1. In Supabase oben auf **Connect** → **Session pooler** → die URI kopieren (`postgresql://postgres.dllxdngexzdieibbkxmx:[YOUR-PASSWORD]@aws-…pooler.supabase.com:5432/postgres`) und `[YOUR-PASSWORD]` durch dein Datenbank-Passwort ersetzen. Passwort vergessen? **Project Settings → Database → Reset database password.**
2. Ein langes Verschlüsselungs-Passwort ausdenken (mind. 20 Zeichen, z. B. aus einem Passwort-Manager) und **sicher aufbewahren** – ohne es ist das Backup wertlos.
3. GitHub → Repo → **Settings → Secrets and variables → Actions → New repository secret**:
   - `SUPABASE_DB_URL` = die URI aus Schritt 1
   - `BACKUP_PASSPHRASE` = das Passwort aus Schritt 2
4. **Actions → Datenbank-Backup → Run workflow** einmal von Hand starten und prüfen, dass er grün wird.

Wiederherstellen (am eigenen Rechner):
```bash
gpg -d socialnet-backup-JJJJ-MM-TT.tar.gz.gpg | tar xzf -
psql "$SUPABASE_DB_URL" -f roles.sql -f schema.sql -c 'SET session_replication_role = replica' -f data.sql
```
Anleitung von Supabase: [Backup and restore using the CLI](https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore).

> **Nicht enthalten:** die hochgeladenen Fotos (Storage). Für sie ist der Supabase-Speicher selbst zuständig. Zusätzlich gibt es im Admin-Panel ein JSON-Backup der Inhalte zum Herunterladen.
