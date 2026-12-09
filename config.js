// SocialNet – Verbindung zu deinem Supabase-Projekt
// Supabase → Project Settings → API: "Project URL" und "anon public" Key hier eintragen.
// Der anon-Key darf öffentlich sein: Die Datenbank ist durch Row Level Security geschützt.
// NIEMALS den "service_role"-Key hier eintragen!
window.SOCIALNET_CONFIG = {
  SUPABASE_URL: 'https://DEIN-PROJEKT.supabase.co',
  SUPABASE_ANON_KEY: 'DEIN-ANON-KEY'
};
