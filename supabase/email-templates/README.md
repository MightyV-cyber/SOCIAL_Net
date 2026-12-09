# E-Mail-Vorlagen (Deutsch)

Supabase → **Authentication → Email Templates**. Für jede Vorlage den **Betreff** eintragen und den **kompletten Inhalt** der HTML-Datei ins Feld *Message body* kopieren → **Save**.

| Supabase-Vorlage | Datei | Betreff |
|---|---|---|
| Confirm signup | `confirm-signup.html` | Bestätige deine E-Mail für SocialNet |
| Reset Password | `reset-password.html` | Dein SocialNet-Passwort zurücksetzen |
| Change Email Address | `change-email.html` | Neue E-Mail-Adresse für SocialNet bestätigen |
| Magic Link | `magic-link.html` | Dein Anmeldelink für SocialNet |
| Invite user | `invite.html` | Du wurdest zu SocialNet eingeladen |
| Reauthentication | `reauthentication.html` | Dein SocialNet-Bestätigungscode |

Die Platzhalter in `{{ ... }}` (z. B. `{{ .ConfirmationURL }}`) füllt Supabase automatisch aus – nicht ändern.
