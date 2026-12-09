/* SocialNet – App-Logik (Supabase)
   Alle Werte aus der Datenbank werden escaped, bevor sie ins HTML kommen. */
(() => {
'use strict';
const $ = s => document.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const COLORS = ['blue','teal','coral','purple','pink','amber'];
const MOODS = ['','😊 glücklich','😎 entspannt','💪 motiviert','🥊 im Training','😴 müde','🥳 feiernd','🤔 nachdenklich','😤 genervt','❤️ verliebt','🎮 am Zocken'];
const STORY_BG = ['s1','s2','s3','s4','s5'];
const DAY = 86400000;
const cfg = window.SOCIALNET_CONFIG || {};
const configured = /^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(cfg.SUPABASE_URL || '') && cfg.SUPABASE_ANON_KEY && !/DEIN/.test(cfg.SUPABASE_ANON_KEY);
const MEDIA = configured ? cfg.SUPABASE_URL + '/storage/v1/object/public/media/' : '';
const sb = configured ? window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } }) : null;
const SITE = location.origin + location.pathname;

/* ---------- Zustand ---------- */
let session = null, me = null, recovery = false, started = false;
let P = {}, POSTS = [], LIKES = [], CMTS = [], FOLLOWS = [], STORIES = [], MSGS = [], SAVED = {}, SETTINGS = { announce: '' }, BLOCKS = new Set(), REPORTS = [];
let D = { posts: [], byKey: {}, likes: {}, comments: {}, following: {}, followers: {}, shares: {} };
let view = 'home', viewUser = null, chatWith = null, tag = null, query = '', feedMode = 'all', peopleTab = 'all', pplUser = null, postKey = null, openMenu = null, feedLimit = 30;
let online = new Set(), loadedOnce = false;
const drafts = {}, openCmts = new Set();
let presenceCh = null, dbCh = null;

/* ---------- Helfer ---------- */
const safeUrl = u => typeof u === 'string' && MEDIA && u.startsWith(MEDIA) && !/["'<>\s()\\]/.test(u) ? u : '';
const ts = s => s ? Date.parse(s) || 0 : 0;
function ago(t){const s=(Date.now()-t)/1000;if(s<60)return'gerade eben';if(s<3600)return'vor '+Math.floor(s/60)+' Min.';if(s<86400)return'vor '+Math.floor(s/3600)+' Std.';if(s<604800)return'vor '+Math.floor(s/86400)+' T.';return new Date(t).toLocaleDateString('de-DE',{day:'numeric',month:'short',year:'numeric'});}
const nm = u => String(P[u]?.name || 'Mitglied').slice(0, 60);
const first = n => n.split(/\s+/)[0];
const initials = n => n.split(/\s+/).filter(Boolean).slice(0, 2).map(w => [...w][0]).join('').toUpperCase() || '?';
const col = u => COLORS.includes(P[u]?.color) ? P[u].color : 'blue';
const isAdmin = () => !!P[me]?.is_admin;
const isOwner = () => !!P[me]?.is_owner;
const canMod = u => isAdmin() && u !== me && (isOwner() || !(P[u]?.is_admin || P[u]?.is_owner));
const vb = u => P[u]?.verified ? ' <i class="ti ti-rosette-discount-check-filled vb" title="Verifiziert"></i>' : '';
function av(u, size){const img=safeUrl(P[u]?.avatar_url);const fs=Math.round(size*.38);
  if(img)return`<img class="avatar" data-act="profile" data-u="${esc(u)}" src="${esc(img)}" alt="${esc(nm(u))}" style="width:${size}px;height:${size}px">`;
  return`<div class="avatar av-${col(u)}" data-act="profile" data-u="${esc(u)}" style="width:${size}px;height:${size}px;font-size:${fs}px" title="${esc(nm(u))}">${esc(initials(nm(u)))}</div>`;}
function fmt(t){return String(t||'').split(/(#[\p{L}\p{N}_]+|@[a-z0-9_]{3,20}|https:\/\/[^\s<>"]+)/u).map((p,i)=>{if(i%2===0)return esc(p).replace(/\n/g,'<br>');
  if(p[0]==='#')return`<a class="tag" data-act="tag" data-tag="${esc(p.slice(1).toLowerCase())}">${esc(p)}</a>`;
  if(p[0]==='@'){const u=byUsername(p.slice(1));return u?`<a class="tag" data-act="profile" data-u="${esc(u)}">${esc(p)}</a>`:esc(p);}
  return`<a href="${esc(p)}" target="_blank" rel="noopener noreferrer nofollow">${esc(p)}</a>`;}).join('');}
const byUsername = n => Object.keys(P).find(u => P[u].username === n.toLowerCase());
const tagsOf = t => [...String(t||'').matchAll(/#([\p{L}\p{N}_]+)/gu)].map(m => m[1].toLowerCase());
let toastT; function toast(m){const t=$('#toast');t.textContent=m;t.classList.add('show');clearTimeout(toastT);toastT=setTimeout(()=>t.classList.remove('show'),3200);}
function banner(m){const b=$('#banner');if(m){b.textContent=m;b.hidden=false;}else b.hidden=true;}
const members = () => Object.keys(P).filter(u => !P[u].banned && !BLOCKS.has(u));
const openReports = () => REPORTS.filter(r => r.status === 'offen');
function dbErr(e){const m=String(e?.message||e||'');if(/row-level security|permission/i.test(m))return'Keine Berechtigung für diese Aktion.';if(/JWT|session/i.test(m))return'Sitzung abgelaufen – bitte neu anmelden.';if(/Zu viele Aktionen|Ungültige Bild-Adresse|Inhaber-Konto/.test(m))return m.slice(0,160);if(/check constraint/i.test(m))return'Eingabe ungültig (zu lang oder falsches Format).';return'Fehler: '+m.slice(0,140);}
async function run(promise, okMsg){const {error}=await promise;if(error){toast(dbErr(error));return false;}if(okMsg)toast(okMsg);reloadSoon();return true;}

/* ---------- Daten laden ---------- */
async function loadAll(){
  const q = await Promise.all([
    sb.from('profiles').select('*'),
    sb.from('posts').select('*').order('created_at',{ascending:false}).limit(500),
    sb.from('likes').select('post_id,user_id,created_at').limit(10000),
    sb.from('comments').select('*').order('created_at').limit(10000),
    sb.from('follows').select('*').limit(10000),
    sb.from('stories').select('*').order('created_at'),
    sb.from('messages').select('*').order('created_at').limit(5000),
    sb.from('saved').select('post_id,created_at'),
    sb.from('settings').select('*').eq('id',1).maybeSingle(),
    sb.from('blocks').select('blocked'),
    sb.from('reports').select('*').order('created_at',{ascending:false}).limit(500)
  ]);
  const err = q.find(r => r.error);
  if (err) { banner('Daten konnten nicht vollständig geladen werden: ' + dbErr(err.error)); }
  else banner('');
  P = {}; for (const p of q[0].data || []) P[p.id] = p;
  POSTS = q[1].data || []; LIKES = q[2].data || []; CMTS = q[3].data || []; FOLLOWS = q[4].data || [];
  STORIES = q[5].data || []; MSGS = q[6].data || []; SAVED = {}; for (const s of q[7].data || []) SAVED[s.post_id] = ts(s.created_at);
  SETTINGS = q[8].data || { announce: '' };
  BLOCKS = new Set((q[9].data || []).map(b => b.blocked)); REPORTS = q[10].data || [];
  derive(); loadedOnce = true; render();
}
let reloadT; function reloadSoon(){clearTimeout(reloadT);reloadT=setTimeout(()=>loadAll().catch(()=>{}),250);}
function derive(){
  const posts=POSTS.filter(p=>P[p.author]&&(view==='admin'||(!P[p.author].banned&&!BLOCKS.has(p.author)))).map(p=>({id:p.id,k:p.id,a:p.author,text:p.text,img:p.image_url,mood:p.mood,share:p.share_of,pinned:p.pinned,t:ts(p.created_at),edited:p.edited_at}));
  const byKey={};posts.forEach(p=>byKey[p.k]=p);
  const likes={};for(const l of LIKES)(likes[l.post_id]||=[]).push({u:l.user_id,t:ts(l.created_at)});
  const comments={};for(const c of CMTS)if(P[c.author]&&(view==='admin'||!BLOCKS.has(c.author)))(comments[c.post_id]||=[]).push({id:c.id,u:c.author,text:c.text,t:ts(c.created_at)});
  const following={},followers={};for(const f of FOLLOWS){(following[f.follower]||=[]).push(f.following);(followers[f.following]||=[]).push({u:f.follower,t:ts(f.created_at)});}
  const shares={};posts.forEach(p=>{if(p.share)(shares[p.share]||=[]).push(p);});
  D={posts,byKey,likes,comments,following,followers,shares};
}
const isFollowing = u => (D.following[me]||[]).includes(u);
const activeStories = u => STORIES.filter(s => s.author===u && ts(s.created_at) > Date.now()-DAY).map(s => ({...s,t:ts(s.created_at)}));
const thread = u => MSGS.filter(m => (m.sender===me&&m.recipient===u)||(m.sender===u&&m.recipient===me)).map(m => ({...m,t:ts(m.created_at),from:m.sender}));
const unreadFrom = u => MSGS.filter(m => m.sender===u && m.recipient===me && !m.read_at).length;
function msgUnread(){return new Set(MSGS.filter(m=>m.recipient===me&&!m.read_at).map(m=>m.sender)).size;}
function notifs(){
  if(!me)return[];const out=[];const mineP=new Set(D.posts.filter(p=>p.a===me).map(p=>p.k));
  for(const k of mineP){for(const l of D.likes[k]||[])if(l.u!==me)out.push({type:'like',by:l.u,t:l.t,k});for(const c of D.comments[k]||[])if(c.u!==me)out.push({type:'comment',by:c.u,t:c.t,k,text:c.text});for(const p of D.shares[k]||[])if(p.a!==me)out.push({type:'share',by:p.a,t:p.t,k:p.k});}
  for(const[k,arr]of Object.entries(D.comments)){if(mineP.has(k))continue;const mine=arr.filter(c=>c.u===me);if(!mine.length)continue;const mt=Math.max(...mine.map(c=>c.t));const post=D.byKey[k];for(const c of arr)if(c.u!==me&&c.t>mt&&c.u!==post?.a)out.push({type:'reply',by:c.u,t:c.t,k,text:c.text});}
  for(const f of D.followers[me]||[])out.push({type:'follow',by:f.u,t:f.t});
  const un=P[me]?.username;if(un){const re=new RegExp('(^|[^a-z0-9_])@'+un+'(?![a-z0-9_])','i');for(const p of D.posts)if(p.a!==me&&re.test(p.text||''))out.push({type:'mention',by:p.a,t:p.t,k:p.k});}
  return out.filter(n=>n.t).sort((a,b)=>b.t-a.t).slice(0,40);
}
function trends(){const cut=Date.now()-14*DAY,cnt={};for(const p of D.posts)if(p.t>cut)for(const t of new Set(tagsOf(p.text)))cnt[t]=(cnt[t]||0)+1;if(!Object.keys(cnt).length)return trendsAll().slice(0,8);return Object.entries(cnt).sort((a,b)=>b[1]-a[1]).slice(0,8);}
function trendsAll(){const cnt={};for(const p of D.posts)for(const t of new Set(tagsOf(p.text)))cnt[t]=(cnt[t]||0)+1;return Object.entries(cnt).sort((a,b)=>b[1]-a[1]);}

/* ---------- Auth-Bildschirme ---------- */
const hero = `<div class="auth-hero"><div class="logo-big">socialnet</div><p>Mit SocialNet bleibst du mit deinen Freunden in Verbindung – posten, liken, chatten.</p></div>`;
function authScreen(kind, msg){
  $('#app').hidden = true; $('#auth').hidden = false;
  const box = {
    setup:`<h2>Einrichtung fehlt</h2><p class="sub">Trag in <b>config.js</b> deine Supabase-URL und den anon-Key ein (siehe README).</p>`,
    login:`<h2>Anmelden</h2><div class="auth-err" id="aErr"></div><div class="auth-ok" id="aOk">${esc(msg||'')}</div>
      <form id="fLogin" class="set-sec" novalidate><input type="email" id="lEmail" placeholder="E-Mail-Adresse" autocomplete="email" required>
      <input type="password" id="lPw" placeholder="Passwort" autocomplete="current-password" required>
      <button class="primary" type="submit">Anmelden</button></form>
      <button class="auth-link" data-auth="forgot">Passwort vergessen?</button><div class="auth-sep"></div>
      <button class="primary green" data-auth="register">Neues Konto erstellen</button>`,
    register:`<h2>Registrieren</h2><p class="sub">Schnell und einfach.</p><div class="auth-err" id="aErr"></div>
      <form id="fReg" class="set-sec" novalidate><input type="text" id="rName" placeholder="Vor- und Nachname" maxlength="50" autocomplete="name" required>
      <input type="text" id="rUser" placeholder="Benutzername (a–z, 0–9, _)" maxlength="20" autocomplete="username" required>
      <input type="email" id="rEmail" placeholder="E-Mail-Adresse" autocomplete="email" required>
      <input type="password" id="rPw" placeholder="Neues Passwort" autocomplete="new-password" required>
      <div class="pw-meter"><i id="pwBar"></i></div><div class="pw-hint" id="pwHint">Mind. 10 Zeichen, mit Groß-/Kleinbuchstaben und Zahl.</div>
      <input type="password" id="rPw2" placeholder="Passwort wiederholen" autocomplete="new-password" required>
      <button class="primary green" type="submit">Registrieren</button></form>
      <button class="auth-link" data-auth="login">Du hast schon ein Konto? Anmelden</button>`,
    forgot:`<h2>Passwort zurücksetzen</h2><p class="sub">Wir schicken dir einen Link per E-Mail.</p><div class="auth-err" id="aErr"></div><div class="auth-ok" id="aOk"></div>
      <form id="fForgot" class="set-sec" novalidate><input type="email" id="fEmail" placeholder="E-Mail-Adresse" autocomplete="email" required><button class="primary" type="submit">Link senden</button></form>
      <button class="auth-link" data-auth="login">Zurück zur Anmeldung</button>`,
    newpass:`<h2>Neues Passwort festlegen</h2><div class="auth-err" id="aErr"></div>
      <form id="fNew" class="set-sec" novalidate><input type="password" id="rPw" placeholder="Neues Passwort" autocomplete="new-password" required>
      <div class="pw-meter"><i id="pwBar"></i></div><div class="pw-hint" id="pwHint">Mind. 10 Zeichen, mit Groß-/Kleinbuchstaben und Zahl.</div>
      <input type="password" id="rPw2" placeholder="Passwort wiederholen" autocomplete="new-password" required><button class="primary" type="submit">Passwort speichern</button></form>`,
    mfa:`<h2>Bestätigungscode</h2><p class="sub">Gib den 6-stelligen Code aus deiner Authenticator-App ein.</p><div class="auth-err" id="aErr"></div>
      <form id="fMfa" class="set-sec" novalidate><input class="otp" type="text" id="mCode" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]{6}" required><button class="primary" type="submit">Bestätigen</button></form>
      <button class="auth-link" data-auth="logout">Abmelden</button>`,
    banned:`<h2>Konto gesperrt</h2><p class="sub">Dein Konto wurde von einem Admin gesperrt.</p><button class="primary" data-auth="logout">Abmelden</button>`
  }[kind];
  $('#auth').innerHTML = hero + `<div class="auth-card">${box}</div>`;
  const f = $('#auth form'); if (f) setTimeout(() => f.querySelector('input')?.focus(), 30);
  const pw = $('#rPw'); if (pw) pw.addEventListener('input', () => meter(pw.value));
}
function pwScore(p){let s=0;if(p.length>=10)s++;if(p.length>=14)s++;if(/[a-z]/.test(p)&&/[A-Z]/.test(p))s++;if(/\d/.test(p))s++;if(/[^A-Za-z0-9]/.test(p))s++;return s;}
function pwOk(p){return p.length>=10&&/[a-z]/.test(p)&&/[A-Z]/.test(p)&&/\d/.test(p);}
function meter(p){const s=pwScore(p);const bar=$('#pwBar');if(!bar)return;bar.style.width=(s/5*100)+'%';bar.style.background=s<=2?'#E24B4A':s===3?'#E8A317':'#1D9E75';$('#pwHint').textContent=pwOk(p)?(s>=4?'Starkes Passwort.':'Okay – mit Sonderzeichen wird es stärker.'):'Mind. 10 Zeichen, mit Groß-/Kleinbuchstaben und Zahl.';}
const aErr = m => { const e=$('#aErr'); if(e) e.textContent=m; };
const aOk = m => { const e=$('#aOk'); if(e) e.textContent=m; };
function authMsg(e){const m=String(e?.message||'');if(/Invalid login/i.test(m))return'E-Mail oder Passwort ist falsch.';if(/Email not confirmed/i.test(m))return'Bitte bestätige zuerst deine E-Mail (Link im Postfach).';if(/already registered|already been registered/i.test(m))return'Diese E-Mail ist schon registriert.';if(/rate limit|too many/i.test(m))return'Zu viele Versuche – bitte warte ein paar Minuten.';if(/Password should|weak/i.test(m))return'Das Passwort ist zu schwach.';if(/Invalid TOTP|invalid.*code/i.test(m))return'Der Code ist falsch oder abgelaufen.';if(/same.*password|different from the old/i.test(m))return'Das neue Passwort muss sich vom alten unterscheiden.';return m||'Unbekannter Fehler.';}
async function busy(form, fn){const b=form.querySelector('button[type=submit]');b.disabled=true;try{await fn();}finally{b.disabled=false;}}

document.addEventListener('submit', async e => {
  const f = e.target; if (!f.closest('#auth')) return; e.preventDefault(); aErr('');
  if (f.id === 'fLogin') busy(f, async () => {
    const email=$('#lEmail').value.trim(), password=$('#lPw').value;
    if(!email||!password)return aErr('Bitte E-Mail und Passwort eingeben.');
    const {error}=await sb.auth.signInWithPassword({email,password});
    if(error){aErr(authMsg(error));if(/not confirmed/i.test(error.message)){const b=document.createElement('button');b.className='auth-link';b.textContent='Bestätigungsmail erneut senden';b.onclick=async()=>{const r=await sb.auth.resend({type:'signup',email,options:{emailRedirectTo:SITE}});r.error?aErr(authMsg(r.error)):aOk('Mail wurde erneut gesendet.');};$('#aErr').after(b);}}
  });
  if (f.id === 'fReg') busy(f, async () => {
    const name=$('#rName').value.trim(), username=$('#rUser').value.trim().toLowerCase(), email=$('#rEmail').value.trim(), password=$('#rPw').value;
    if(!name)return aErr('Bitte gib deinen Namen ein.');
    if(!/^[a-z0-9_]{3,20}$/.test(username))return aErr('Benutzername: 3–20 Zeichen, nur a–z, 0–9 und _.');
    if(!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))return aErr('Bitte eine gültige E-Mail-Adresse eingeben.');
    if(!pwOk(password))return aErr('Passwort: mind. 10 Zeichen, Groß- und Kleinbuchstaben und eine Zahl.');
    if(password!==$('#rPw2').value)return aErr('Die Passwörter stimmen nicht überein.');
    const av=await sb.rpc('username_available',{u:username});if(av.data===false)return aErr('Dieser Benutzername ist schon vergeben.');
    const {data,error}=await sb.auth.signUp({email,password,options:{data:{name,username},emailRedirectTo:SITE}});
    if(error)return aErr(authMsg(error));
    if(!data.session)authScreen('login','Fast geschafft! Wir haben dir eine Mail an '+email+' geschickt. Klick auf den Link, um dein Konto zu bestätigen.');
  });
  if (f.id === 'fForgot') busy(f, async () => {
    const email=$('#fEmail').value.trim();if(!email)return aErr('Bitte E-Mail eingeben.');
    const {error}=await sb.auth.resetPasswordForEmail(email,{redirectTo:SITE});
    if(error&&/rate limit/i.test(error.message))return aErr(authMsg(error));
    aOk('Falls ein Konto mit dieser E-Mail existiert, ist ein Link unterwegs. Schau auch im Spam-Ordner nach.');
  });
  if (f.id === 'fNew') busy(f, async () => {
    const password=$('#rPw').value;if(!pwOk(password))return aErr('Passwort: mind. 10 Zeichen, Groß- und Kleinbuchstaben und eine Zahl.');if(password!==$('#rPw2').value)return aErr('Die Passwörter stimmen nicht überein.');
    const {error}=await sb.auth.updateUser({password});if(error)return aErr(authMsg(error));
    recovery=false;history.replaceState(null,'',SITE);toast('Passwort geändert.');afterAuth();
  });
  if (f.id === 'fMfa') busy(f, async () => {
    const code=$('#mCode').value.trim();if(!/^\d{6}$/.test(code))return aErr('Bitte den 6-stelligen Code eingeben.');
    const {data:fs}=await sb.auth.mfa.listFactors();const factor=fs?.totp?.[0];if(!factor)return aErr('Kein 2FA-Gerät gefunden.');
    const {error}=await sb.auth.mfa.challengeAndVerify({factorId:factor.id,code});if(error)return aErr(authMsg(error));
    afterAuth();
  });
});
document.addEventListener('click', e => {
  const b = e.target.closest('[data-auth]'); if (!b) return;
  const k = b.dataset.auth; if (k === 'logout') return logout(); authScreen(k);
});
async function logout(scope){try{await sb.auth.signOut(scope?{scope}:undefined);}catch{}stopLive();me=null;started=false;authScreen('login');}

let authChain=Promise.resolve();
function afterAuth(){authChain=authChain.then(afterAuthInner).catch(e=>{console.error(e);toast('Anmeldung fehlgeschlagen – bitte neu laden.');});return authChain;}
async function afterAuthInner(){
  if (recovery) return authScreen('newpass');
  const {data:{session:s}} = await sb.auth.getSession(); session = s;
  if (!session) { stopLive(); started=false; me=null; return authScreen('login'); }
  const {data:aal} = await sb.auth.mfa.getAuthenticatorAssuranceLevel();
  if (aal && aal.nextLevel === 'aal2' && aal.currentLevel !== 'aal2') return authScreen('mfa');
  me = session.user.id;
  $('#auth').hidden = true; $('#app').hidden = false;
  if (!started) { started = true; render(); await loadAll(); if (P[me]?.banned) return authScreen('banned'); startLive(); }
  else if ($('#main').dataset.view !== 'settings') render();
}

/* ---------- Live-Updates & Online-Status ---------- */
function startLive(){
  stopLive();
  dbCh = sb.channel('db-changes').on('postgres_changes',{event:'*',schema:'public'},()=>reloadSoon()).subscribe();
  presenceCh = sb.channel('online',{config:{presence:{key:me}}});
  presenceCh.on('presence',{event:'sync'},()=>{online=new Set(Object.keys(presenceCh.presenceState()));schedule();})
    .subscribe(async st=>{if(st==='SUBSCRIBED')await presenceCh.track({at:Date.now()});});
}
function stopLive(){try{dbCh&&sb.removeChannel(dbCh);presenceCh&&sb.removeChannel(presenceCh);}catch{}dbCh=presenceCh=null;online=new Set();}

/* ---------- Rendern ---------- */
let raf=0; function schedule(){if(!raf)raf=requestAnimationFrame(()=>{raf=0;render();});}
function postHTML(p, embedded){
  if(!p)return`<div class="pad mut">Dieser Beitrag ist nicht mehr verfügbar.</div>`;
  const lk=D.likes[p.k]||[],cm=D.comments[p.k]||[],sh=D.shares[p.k]||[];const liked=lk.some(l=>l.u===me);const saved=!!SAVED[p.k];
  const img=safeUrl(p.img);const own=p.a===me;const big=!img&&!p.share&&String(p.text||'').length<90&&!embedded;
  const mood=p.mood&&MOODS.includes(p.mood)?` <span class="mood">fühlt sich ${esc(p.mood)}</span>`:'';
  const head=`<div class="post-header">${av(p.a,embedded?36:42)}<div class="post-meta"><div class="post-name"><span data-act="profile" data-u="${esc(p.a)}">${esc(nm(p.a))}</span>${vb(p.a)}${p.pinned&&!embedded?' <span class="mood"><i class="ti ti-pin-filled"></i> angeheftet</span>':''}${mood}${p.share&&!embedded?' <span class="mood">hat einen Beitrag geteilt</span>':''}</div><div class="post-time"><a data-act="post" data-k="${esc(p.k)}" style="color:inherit">${esc(ago(p.t))}</a>${p.edited?' · bearbeitet':''} · <i class="ti ti-world"></i></div></div>
  ${embedded?'':`<button class="post-more" data-act="menu" data-k="${esc(p.k)}" aria-label="Optionen"><i class="ti ti-dots"></i></button>`}
  ${openMenu===p.k&&!embedded?`<div class="menu">
    <button data-act="save" data-k="${esc(p.k)}"><i class="ti ti-bookmark"></i>${saved?'Nicht mehr speichern':'Beitrag speichern'}</button>
    <button data-act="copy" data-k="${esc(p.k)}"><i class="ti ti-copy"></i>Text kopieren</button>
    ${isAdmin()?`<button data-act="pin" data-k="${esc(p.k)}"><i class="ti ti-pin"></i>${p.pinned?'Nicht mehr anheften':'Oben anheften (Admin)'}</button>`:''}
    ${own?'':`<button data-act="report" data-k="${esc(p.k)}"><i class="ti ti-flag"></i>Beitrag melden</button>`}
    ${own?`<button data-act="edit" data-k="${esc(p.k)}"><i class="ti ti-pencil"></i>Bearbeiten</button>`:''}
    ${own||isAdmin()?`<button class="danger" data-act="del" data-k="${esc(p.k)}"><i class="ti ti-trash"></i>${own?'Löschen':'Als Admin entfernen'}</button>`:''}
  </div>`:''}</div>`;
  const body=`${p.text?`<div class="post-text${big?' big':''}">${fmt(p.text)}</div>`:''}${img?`<img class="post-img" src="${esc(img)}" alt="Foto von ${esc(nm(p.a))}" data-act="zoom" loading="lazy">`:''}`;
  if(embedded)return head+body;
  const orig=p.share?`<div class="embed">${postHTML(D.byKey[p.share],true)}</div>`:'';
  const names=lk.slice(0,3).map(l=>l.u===me?'Du':first(nm(l.u)));
  const likeTxt=lk.length?(names.join(', ')+(lk.length>3?` und ${lk.length-3} weitere`:'')):'';
  const showC=openCmts.has(p.k)||view==='post';
  return`<article class="card">${head}${body}${orig}
  ${lk.length||cm.length||sh.length?`<div class="post-stats"><div class="like-pile">${lk.length?`<span class="lk"><i class="ti ti-thumb-up-filled"></i></span><span>${esc(likeTxt)}</span>`:''}</div><div>${cm.length?`<button class="statbtn" data-act="cmts" data-k="${esc(p.k)}">${cm.length} Kommentar${cm.length>1?'e':''}</button>`:''}${cm.length&&sh.length?' · ':''}${sh.length?`${sh.length}× geteilt`:''}</div></div>`:''}
  <div class="post-actions">
    <button class="post-btn${liked?' liked':''}" data-act="like" data-k="${esc(p.k)}" aria-pressed="${liked}"><i class="ti ti-thumb-up${liked?'-filled':''}"></i><span>Gefällt mir</span></button>
    <button class="post-btn" data-act="cmts" data-k="${esc(p.k)}"><i class="ti ti-message-circle"></i><span>Kommentieren</span></button>
    <button class="post-btn" data-act="share" data-k="${esc(p.share||p.k)}"><i class="ti ti-share-3"></i><span>Teilen</span></button>
    <button class="post-btn${saved?' saved':''}" data-act="save" data-k="${esc(p.k)}" aria-label="Speichern"><i class="ti ti-bookmark${saved?'-filled':''}"></i></button>
  </div>
  ${showC?`<div class="comments">${cm.map(c=>`<div class="cmt">${av(c.u,32)}<div><div class="cmt-bubble"><b data-act="profile" data-u="${esc(c.u)}">${esc(nm(c.u))}</b>${vb(c.u)}<div>${fmt(c.text)}</div></div><div class="cmt-meta"><span>${esc(ago(c.t))}</span>${c.u===me||own||isAdmin()?`<button data-act="cdel" data-id="${esc(c.id)}">Löschen</button>`:''}${c.u!==me&&!String(c.id).startsWith('tmp')?`<button data-act="report-c" data-id="${esc(c.id)}">Melden</button>`:''}</div></div></div>`).join('')}
    <div class="cmt-form">${av(me,32)}<input data-fid="c:${esc(p.k)}" data-k="${esc(p.k)}" maxlength="1000" placeholder="Schreibe einen Kommentar …" value="${esc(drafts['c:'+p.k]||'')}" aria-label="Kommentar"><button data-act="csend" data-k="${esc(p.k)}" aria-label="Senden"><i class="ti ti-send"></i></button></div></div>`:''}
  </article>`;
}
function emptyBox(icon,title,text,btn){return`<div class="card empty"><i class="ti ti-${icon}"></i><b>${esc(title)}</b>${esc(text)}${btn?`<div style="margin-top:14px">${btn}</div>`:''}</div>`;}
function composer(){return`<div class="card"><div class="compose">${av(me,42)}<button class="compose-input" data-act="compose">Was denkst du gerade, ${esc(first(nm(me)))}?</button></div>
  <div class="compose-actions"><button class="compose-btn red" data-act="story-add"><i class="ti ti-circle-plus"></i> Story</button><button class="compose-btn green" data-act="compose" data-photo="1"><i class="ti ti-photo"></i> Foto</button><button class="compose-btn amber" data-act="compose" data-mood="1"><i class="ti ti-mood-smile"></i> Stimmung</button></div></div>`;}
function storiesRow(){
  const us=[...new Set(STORIES.map(s=>s.author))].filter(u=>P[u]&&activeStories(u).length).sort((a,b)=>(a===me?-1:b===me?1:0)||activeStories(b).at(-1).t-activeStories(a).at(-1).t);
  const add=`<div class="story-card" data-act="story-add" role="button" tabindex="0"><div class="add-story-top cv-${col(me)}" style="opacity:.85"></div><div class="add-story-inner"><i class="ti ti-plus"></i></div><div class="add-story-name">Story erstellen</div></div>`;
  return`<div class="stories-row">${add}${us.map(u=>{const s=activeStories(u).at(-1);const img=safeUrl(s.image_url);return`<div class="story-card" data-act="story-view" data-u="${esc(u)}" role="button" tabindex="0"><div class="story-bg ${STORY_BG.includes(s.bg)?s.bg:'s1'}" ${img?`style="background-image:url('${esc(img)}')"`:''}></div><div class="story-ring">${av(u,38)}</div><span class="story-name">${esc(u===me?'Deine Story':first(nm(u)))}</span></div>`;}).join('')}</div>`;
}
function vHome(){
  let posts=D.posts;if(feedMode==='following'){const f=new Set([...(D.following[me]||[]),me]);posts=posts.filter(p=>f.has(p.a));}
  const pins=posts.filter(p=>p.pinned);posts=posts.filter(p=>!p.pinned);
  return(SETTINGS.announce?`<div class="card pad announce"><i class="ti ti-speakerphone"></i><div><b>Ankündigung</b><div>${fmt(String(SETTINGS.announce).slice(0,500))}</div></div></div>`:'')+storiesRow()+composer()+pins.map(p=>postHTML(p)).join('')+
  `<div class="tabs"><button class="tab${feedMode==='all'?' on':''}" data-act="feed" data-m="all">Alle Beiträge</button><button class="tab${feedMode==='following'?' on':''}" data-act="feed" data-m="following">Leute, denen ich folge</button></div>`+
  (posts.length?posts.slice(0,feedLimit).map(p=>postHTML(p)).join('')+(posts.length>feedLimit?`<button class="ghost" data-act="more" style="justify-content:center">Mehr laden</button>`:''):
    emptyBox('news','Noch keine Beiträge',feedMode==='following'?'Folge Leuten, um ihre Beiträge hier zu sehen.':'Sei die erste Person, die hier etwas postet!','<button class="primary" data-act="compose">Beitrag schreiben</button>'));
}
function vProfile(u){
  const p=P[u];if(!p)return emptyBox('user','Profil nicht gefunden','');
  const own=u===me;const posts=D.posts.filter(x=>x.a===u);const fol=D.followers[u]||[],fing=D.following[u]||[];
  const joined=new Date(ts(p.created_at)).toLocaleDateString('de-DE',{month:'long',year:'numeric'});
  return`<div class="card prof"><div class="cover cv-${col(u)}"></div><div class="prof-row">${av(u,128)}<div class="prof-meta"><h1>${esc(nm(u))}${vb(u)}</h1>${p.is_owner?'<div class="adm-tag"><i class="ti ti-crown"></i> Inhaber</div>':p.is_admin?'<div class="adm-tag"><i class="ti ti-shield-check"></i> Admin</div>':''}
  <div class="mut">@${esc(p.username)}</div>
  <div class="stats"><span><b>${posts.length}</b> Beiträge</span><a data-act="ppl" data-u="${esc(u)}" data-t="followers" style="color:inherit"><b>${fol.length}</b> Follower</a><a data-act="ppl" data-u="${esc(u)}" data-t="following" style="color:inherit"><b>${fing.length}</b> folgt</a></div>
  ${p.bio?`<div class="prof-bio">${fmt(p.bio)}</div>`:''}
  <div class="prof-info">${p.city?`<span><i class="ti ti-map-pin"></i> ${esc(p.city)}</span>`:''}<span><i class="ti ti-calendar"></i> Dabei seit ${esc(joined)}</span>${online.has(u)?'<span style="color:var(--green)"><i class="ti ti-point-filled"></i> online</span>':''}${(D.following[u]||[]).includes(me)&&!own?'<span>folgt dir</span>':''}</div></div>
  <div class="prof-btns">${own?`<button class="ghost" data-act="edit-profile"><i class="ti ti-pencil"></i> Profil bearbeiten</button>`:BLOCKS.has(u)?`<button class="ghost" data-act="unblock" data-u="${esc(u)}"><i class="ti ti-ban"></i> Blockierung aufheben</button>`:`<button class="${isFollowing(u)?'ghost':'primary'}" data-act="follow" data-u="${esc(u)}">${isFollowing(u)?'<i class="ti ti-user-check"></i> Folge ich':'<i class="ti ti-user-plus"></i> Folgen'}</button><button class="ghost" data-act="dm" data-u="${esc(u)}"><i class="ti ti-message"></i> Nachricht</button><button class="ghost" data-act="report-u" data-u="${esc(u)}" aria-label="Profil melden" title="Profil melden"><i class="ti ti-flag"></i></button><button class="ghost" data-act="block" data-u="${esc(u)}"><i class="ti ti-ban"></i> Blockieren</button>`}</div></div></div>`+(BLOCKS.has(u)?`<div class="card pad mut"><i class="ti ti-ban"></i> Du hast ${esc(first(nm(u)))} blockiert. Ihr könnt euch keine Nachrichten schreiben, und du siehst die Beiträge dieser Person nicht.</div>`:'')+
  (own?composer():'')+(BLOCKS.has(u)?'':posts.length?posts.map(x=>postHTML(x)).join(''):emptyBox('notes','Noch keine Beiträge',own?'Teile etwas mit deinen Freunden.':first(nm(u))+' hat noch nichts gepostet.'));
}
function personCard(u){return`<div class="person"><div class="cover cv-${col(u)}"></div>${av(u,72)}<div class="person-body"><b data-act="profile" data-u="${esc(u)}">${esc(nm(u))}${vb(u)}</b><span class="mut" style="font-size:13px">@${esc(P[u]?.username||'')}${online.has(u)?' · <span style="color:var(--green)">online</span>':''}</span>
  ${u===me?'<span class="mut" style="font-size:13px">Das bist du</span>':`<button class="follow-btn${isFollowing(u)?' on':''}" data-act="follow" data-u="${esc(u)}">${isFollowing(u)?'Folge ich':'Folgen'}</button>`}</div></div>`;}
function vPeople(){
  const base=pplUser||me;let list=members();
  if(peopleTab==='following')list=D.following[base]||[];
  if(peopleTab==='followers')list=(D.followers[base]||[]).map(f=>f.u);
  list=list.filter(u=>P[u]&&!P[u].banned).sort((a,b)=>(online.has(b)-online.has(a))||nm(a).localeCompare(nm(b),'de'));
  const who=pplUser&&pplUser!==me?first(nm(pplUser)):null;
  return`<div class="card pad"><h2 style="font-size:22px;margin-bottom:10px">${who?esc(who)+' – Kontakte':'Freunde & Mitglieder'}</h2><div class="tabs">
  <button class="tab${peopleTab==='all'?' on':''}" data-act="ptab" data-t="all">Alle Mitglieder (${members().length})</button>
  <button class="tab${peopleTab==='following'?' on':''}" data-act="ptab" data-t="following">${who?esc(who)+' folgt':'Folge ich'} (${(D.following[base]||[]).length})</button>
  <button class="tab${peopleTab==='followers'?' on':''}" data-act="ptab" data-t="followers">Follower (${(D.followers[base]||[]).length})</button></div></div>`+
  (list.length?`<div class="people">${list.map(personCard).join('')}</div>`:emptyBox('users','Hier ist noch niemand','Lade Freunde ein, sich zu registrieren.'));
}
function vMessages(){
  const convs=members().filter(u=>u!==me).map(u=>({u,last:thread(u).at(-1)})).sort((a,b)=>(b.last?.t||0)-(a.last?.t||0)||nm(a.u).localeCompare(nm(b.u),'de'));
  const th=chatWith?thread(chatWith):[];let lastT=0;
  return`<div class="card chat${chatWith?' has-thread':''}"><div class="chat-list"><h2>Chats</h2>${convs.length?convs.map(c=>`<div class="conv${c.u===chatWith?' on':''}${unreadFrom(c.u)?' unread':''}" data-act="chat" data-u="${esc(c.u)}">${av(c.u,44)}<div class="conv-meta"><b>${esc(nm(c.u))}${online.has(c.u)?' <span style="color:var(--green)">●</span>':''}</b><span>${c.last?esc((c.last.from===me?'Du: ':'')+c.last.text):'Neue Unterhaltung starten'}</span></div></div>`).join(''):'<div class="empty-mini">Noch keine anderen Mitglieder.</div>'}</div>
  <div class="chat-main">${chatWith?`<div class="chat-head"><button class="post-more" data-act="chat" data-u="" aria-label="Zurück"><i class="ti ti-arrow-left"></i></button>${av(chatWith,40)}<b data-act="profile" data-u="${esc(chatWith)}" style="cursor:pointer">${esc(nm(chatWith))}</b></div>
    <div class="thread" id="thread">${th.length?th.map(m=>{const gap=m.t-lastT>15*60000;lastT=m.t;return(gap?`<div class="msg-time">${esc(new Date(m.t).toLocaleString('de-DE',{weekday:'short',hour:'2-digit',minute:'2-digit'}))}</div>`:'')+`<div class="msg${m.from===me?' me':''}">${fmt(m.text)}</div>`;}).join(''):`<div class="empty"><i class="ti ti-hand-finger"></i>Sag Hallo zu ${esc(first(nm(chatWith)))}!</div>`}</div>
    ${BLOCKS.has(chatWith)?`<div class="chat-form mut" style="justify-content:center"><i class="ti ti-ban"></i> Du hast diese Person blockiert. <button class="ghost" data-act="unblock" data-u="${esc(chatWith)}">Aufheben</button></div>`:''}<div class="chat-form"${BLOCKS.has(chatWith)?' hidden':''}><input data-fid="chat" maxlength="2000" placeholder="Nachricht schreiben …" value="${esc(drafts.chat||'')}" aria-label="Nachricht"><button class="primary" data-act="send" aria-label="Senden"><i class="ti ti-send"></i></button></div>
    <div class="chat-note"><i class="ti ti-lock"></i> Privat: Nur ihr beide könnt diese Nachrichten lesen.</div>`:`<div class="empty" style="margin:auto"><i class="ti ti-messages"></i><b>Deine Nachrichten</b>Wähle links eine Person aus.</div>`}</div></div>`;
}
function vSaved(){const ps=Object.entries(SAVED).sort((a,b)=>b[1]-a[1]).map(([k])=>D.byKey[k]).filter(Boolean);return`<div class="card pad"><h2 style="font-size:22px">Gespeichert</h2><div class="mut">Nur du siehst, was du gespeichert hast.</div></div>`+(ps.length?ps.map(p=>postHTML(p)).join(''):emptyBox('bookmark','Noch nichts gespeichert','Tippe bei einem Beitrag auf das Lesezeichen.'));}
function vTag(){const ps=D.posts.filter(p=>tagsOf(p.text).includes(tag));return`<div class="card pad"><h2 style="font-size:26px;color:var(--blue)">#${esc(tag)}</h2><div class="mut">${ps.length} Beitr${ps.length===1?'ag':'äge'}</div></div>`+(ps.length?ps.map(p=>postHTML(p)).join(''):emptyBox('hash','Noch keine Beiträge',''));}
function vSearch(){const q=query.toLowerCase();const ppl=members().filter(u=>(nm(u)+' '+P[u].username+' '+P[u].city+' '+P[u].bio).toLowerCase().includes(q));const ps=D.posts.filter(p=>String(p.text||'').toLowerCase().includes(q));const tg=trendsAll().filter(([t])=>t.includes(q.replace(/^#/,''))).slice(0,6);
  return`<div class="card pad"><h2 style="font-size:22px">Ergebnisse für „${esc(query)}“</h2></div>`+(ppl.length?`<div class="card pad"><div class="widget-title">Personen</div><div class="people">${ppl.slice(0,12).map(personCard).join('')}</div></div>`:'')+(tg.length?`<div class="card pad"><div class="widget-title">Hashtags</div>${tg.map(([t,n])=>`<div class="trend-item" data-act="tag" data-tag="${esc(t)}"><div class="trend-tag">#${esc(t)}</div><div class="trend-count">${n} Beiträge</div></div>`).join('')}</div>`:'')+ps.slice(0,30).map(p=>postHTML(p)).join('')+(!ppl.length&&!ps.length&&!tg.length?emptyBox('search','Nichts gefunden','Probier einen anderen Begriff.'):'');}
function vExplore(){const tr=trends();const sc=p=>(D.likes[p.k]||[]).length+(D.comments[p.k]||[]).length*2;const top=D.posts.filter(p=>p.t>Date.now()-30*DAY).sort((a,b)=>sc(b)-sc(a)).slice(0,15);
  return`<div class="card pad"><h2 style="font-size:22px;margin-bottom:8px">Erkunden</h2>${tr.length?`<div class="tabs">${tr.map(([t,n])=>`<button class="tab" data-act="tag" data-tag="${esc(t)}">#${esc(t)} · ${n}</button>`).join('')}</div>`:'<div class="mut">Noch keine Hashtags – schreib einen #Hashtag in deinen Beitrag.</div>'}</div><div class="section-label" style="padding-left:4px">Beliebt in den letzten 30 Tagen</div>`+(top.length?top.map(p=>postHTML(p)).join(''):emptyBox('flame','Noch nichts los',''));}
function vPost(){const p=D.byKey[postKey];return`<button class="ghost" data-act="nav" data-v="home" style="align-self:flex-start"><i class="ti ti-arrow-left"></i> Zum Feed</button>`+(p?postHTML(p):emptyBox('trash','Beitrag nicht gefunden','Er wurde vielleicht gelöscht.'));}
let mfaState=null;
function vSettings(){
  const u=session?.user;
  return`<div class="card pad"><h2 style="font-size:22px">Einstellungen & Sicherheit</h2><div class="mut">Angemeldet als ${esc(u?.email||'')}</div></div>
  <div class="card pad set-sec"><h3><i class="ti ti-shield-lock"></i> Zwei-Faktor-Authentifizierung (2FA)</h3><div id="mfaBox" class="set-sec"><div class="mut">Wird geladen …</div></div></div>
  <div class="card pad set-sec"><h3><i class="ti ti-key"></i> Passwort ändern</h3><form id="sPw" class="set-sec" novalidate>
    <input type="password" id="sOld" placeholder="Aktuelles Passwort" autocomplete="current-password"><input type="password" id="rPw" placeholder="Neues Passwort" autocomplete="new-password">
    <div class="pw-meter" style="max-width:420px"><i id="pwBar"></i></div><div class="pw-hint" id="pwHint">Mind. 10 Zeichen, mit Groß-/Kleinbuchstaben und Zahl.</div>
    <input type="password" id="rPw2" placeholder="Neues Passwort wiederholen" autocomplete="new-password"><div><button class="primary" type="submit">Passwort ändern</button></div></form></div>
  <div class="card pad set-sec"><h3><i class="ti ti-mail"></i> E-Mail-Adresse ändern</h3><form id="sMail" class="set-sec" novalidate><input type="email" id="sEmail" placeholder="Neue E-Mail-Adresse" autocomplete="email"><div><button class="ghost" type="submit">Bestätigungslink senden</button></div></form><div class="mut" style="font-size:13px">Du bekommst Bestätigungsmails an die alte und die neue Adresse.</div></div>
  <div class="card pad set-sec"><h3><i class="ti ti-ban"></i> Blockierte Personen</h3><div id="blockBox" class="set-sec"></div></div>
  <div class="card pad set-sec"><h3><i class="ti ti-devices"></i> Sitzungen</h3><div class="row" style="flex-wrap:wrap"><button class="ghost" data-act="logout">Abmelden</button><button class="ghost" data-act="logout-all">Auf allen Geräten abmelden</button></div></div>
  <div class="card pad set-sec"><h3 style="color:var(--red)"><i class="ti ti-alert-triangle"></i> Konto löschen</h3><div class="mut" style="font-size:14px">Löscht dein Konto, dein Profil und alle deine Beiträge, Kommentare und Nachrichten endgültig.</div><div><button class="danger-btn" data-act="delete-me">Konto endgültig löschen</button></div></div>`;
}
async function renderMfa(){
  const box=$('#mfaBox');if(!box)return;
  if(mfaState){box.innerHTML=`<div>1. Scanne den QR-Code mit einer Authenticator-App (z. B. Google Authenticator, Authy, Microsoft Authenticator).</div><img class="qr" src="${esc(mfaState.qr)}" alt="QR-Code für 2FA"><div class="secret">Oder Schlüssel manuell eingeben: ${esc(mfaState.secret)}</div><div>2. Gib den 6-stelligen Code aus der App ein:</div><form id="sMfa" class="set-sec" novalidate><input class="otp" id="sCode" inputmode="numeric" maxlength="6" autocomplete="one-time-code"><div class="row"><button class="primary" type="submit">2FA aktivieren</button><button class="ghost" type="button" data-act="mfa-cancel">Abbrechen</button></div></form>`;return;}
  const {data,error}=await sb.auth.mfa.listFactors();if(error){box.innerHTML=`<div class="auth-err">${esc(authMsg(error))}</div>`;return;}
  const on=data.totp?.length>0;
  box.innerHTML=on?`<div>Status: <span class="status-on"><i class="ti ti-circle-check-filled"></i> aktiv</span></div><div class="mut" style="font-size:14px">Bei jeder Anmeldung brauchst du zusätzlich einen Code aus deiner App.</div><div><button class="danger-btn" data-act="mfa-off" data-id="${esc(data.totp[0].id)}">2FA deaktivieren</button></div>`
    :`<div>Status: <span class="status-off">aus</span></div><div class="mut" style="font-size:14px">Schütze dein Konto mit einem zusätzlichen Code bei der Anmeldung.</div><div><button class="primary" data-act="mfa-on">2FA einrichten</button></div>`;
}
document.addEventListener('submit', async e => {
  const f=e.target;if(!f.closest('#main'))return;e.preventDefault();
  const btn=f.querySelector('button[type=submit]');btn.disabled=true;
  try{
    if(f.id==='sPw'){const old=$('#sOld').value,pw=$('#rPw').value;if(!old)return toast('Bitte aktuelles Passwort eingeben.');if(!pwOk(pw))return toast('Neues Passwort: mind. 10 Zeichen, Groß-/Kleinbuchstaben und Zahl.');if(pw!==$('#rPw2').value)return toast('Die Passwörter stimmen nicht überein.');
      const chk=await sb.auth.signInWithPassword({email:session.user.email,password:old});if(chk.error)return toast('Aktuelles Passwort ist falsch.');
      const aal=await sb.auth.mfa.getAuthenticatorAssuranceLevel();if(aal.data?.nextLevel==='aal2'&&aal.data.currentLevel!=='aal2'){toast('Bitte erneut mit 2FA-Code anmelden.');return authScreen('mfa');}
      const {error}=await sb.auth.updateUser({password:pw});if(error)return toast(authMsg(error));f.reset();meter('');toast('Passwort geändert.');}
    if(f.id==='sMail'){const email=$('#sEmail').value.trim();if(!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))return toast('Bitte gültige E-Mail eingeben.');const {error}=await sb.auth.updateUser({email},{emailRedirectTo:SITE});if(error)return toast(authMsg(error));f.reset();toast('Bestätigungslinks wurden gesendet.');}
    if(f.id==='sMfa'){const code=$('#sCode').value.trim();if(!/^\d{6}$/.test(code))return toast('Bitte 6-stelligen Code eingeben.');const {error}=await sb.auth.mfa.challengeAndVerify({factorId:mfaState.id,code});if(error)return toast(authMsg(error));mfaState=null;toast('2FA ist jetzt aktiv.');renderMfa();}
  }finally{btn.disabled=false;}
});

function leftNav(){const mu=msgUnread();const items=[['home','home','Startseite'],['profile','user','Mein Profil'],['people','users','Freunde'],['messages','message','Nachrichten',mu],['explore','compass','Erkunden'],['saved','bookmark','Gespeichert'],['settings','settings','Einstellungen'],...(isAdmin()?[['admin','shield-lock','Admin-Panel',openReports().length]]:[])];
  const on=[...online].filter(u=>u!==me&&P[u]);
  return items.map(([v,i,l,b])=>`<button class="nav-item${view===v&&(v!=='profile'||viewUser===me)?' active':''}" data-act="nav" data-v="${v}"><i class="ti ti-${i}"></i> ${l}${b?`<span class="nav-badge">${b}</span>`:''}</button>`).join('')+
  `<div class="divider"></div><div class="section-label">Gerade online</div>`+(on.length?on.map(u=>`<div class="friend-mini" data-act="chat-open" data-u="${esc(u)}">${av(u,36)}<span>${esc(nm(u))}</span><div class="online-dot"></div></div>`).join(''):'<div class="empty-mini">Gerade ist niemand außer dir online.</div>');}
function rightSide(){
  const mineF=new Set(D.following[me]||[]);
  const sug=members().filter(u=>u!==me&&!mineF.has(u)).map(u=>({u,m:(D.followers[u]||[]).filter(f=>mineF.has(f.u)).length})).sort((a,b)=>b.m-a.m||(D.followers[b.u]||[]).length-(D.followers[a.u]||[]).length).slice(0,5);
  const tr=trends();
  return`${sug.length?`<div class="widget-card"><div class="widget-title">Kontaktvorschläge</div>${sug.map(s=>`<div class="suggestion">${av(s.u,42)}<div class="sug-meta"><div class="sug-name" data-act="profile" data-u="${esc(s.u)}">${esc(nm(s.u))}</div><div class="sug-mutual">${s.m?s.m+' gemeinsame Kontakte':((D.followers[s.u]||[]).length+' Follower')}</div></div><button class="follow-btn" data-act="follow" data-u="${esc(s.u)}">Folgen</button></div>`).join('')}</div>`:''}
  <div class="widget-card"><div class="widget-title">Trends für dich</div>${tr.length?tr.slice(0,6).map(([t,n])=>`<div class="trend-item" data-act="tag" data-tag="${esc(t)}"><div class="trend-tag">#${esc(t)}</div><div class="trend-count">${n} Beitr${n===1?'ag':'äge'}</div></div>`).join(''):'<div class="mut" style="font-size:14px">Noch keine Trends. Nutze #Hashtags in Beiträgen!</div>'}</div>
  <div class="footer-links">SocialNet · ${members().length} Mitglieder · ${D.posts.length} Beiträge<br>© 2026 SocialNet</div>`;}
function bottomNav(){const mu=msgUnread();return[['home','home'],['people','users'],['messages','message',mu],['explore','compass'],['settings','settings'],['profile','user-circle']].map(([v,i,b])=>`<button class="${view===v?'active':''}" data-act="nav" data-v="${v}" aria-label="${v}"><i class="ti ti-${i}"></i>${b?`<span class="badge">${b}</span>`:''}</button>`).join('');}

const REASONS = {spam:'Spam / Werbung',beleidigung:'Beleidigung / Mobbing',hass:'Hassrede',gewalt:'Gewalt / Drohung',nacktheit:'Nacktheit / sexuelle Inhalte',falschinfo:'Falschinformation',sonstiges:'Sonstiges'};
function renderBlocks(){const box=$('#blockBox');if(!box)return;const list=[...BLOCKS].filter(u=>P[u]);
  box.innerHTML=list.length?list.map(u=>`<div class="row" style="justify-content:space-between">${av(u,36)}<b style="flex:1" data-act="profile" data-u="${esc(u)}">${esc(nm(u))}</b><button class="ghost" data-act="unblock" data-u="${esc(u)}">Aufheben</button></div>`).join(''):'<div class="mut" style="font-size:14px">Du hast niemanden blockiert. Blockierte Personen können dir nicht schreiben, nicht folgen und deine Beiträge nicht kommentieren oder liken – sie erfahren aber nicht, dass du sie blockiert hast.</div>';}
function reportsCard(){const open=openReports();const done=REPORTS.length-open.length;
  const item=r=>{const post=r.post_id?POSTS.find(x=>x.id===r.post_id):null;const cmt=r.comment_id?CMTS.find(x=>x.id===r.comment_id):null;const t=r.target;const can=canMod(t);
    const what=r.post_id?`Beitrag${post?`: „${esc(String(post.text||'(Foto)').slice(0,120))}“`:' (gelöscht)'}`:r.comment_id?`Kommentar${cmt?`: „${esc(String(cmt.text).slice(0,120))}“`:' (gelöscht)'}`:'Profil';
    return`<div class="report"><div class="row" style="flex-wrap:wrap;gap:6px">${av(t,32)}<b data-act="profile" data-u="${esc(t)}" style="cursor:pointer">${esc(nm(t))}</b><span class="pill red">${esc(REASONS[r.reason]||r.reason)}</span><span class="mut" style="font-size:12px">gemeldet von ${esc(nm(r.reporter))} · ${esc(ago(ts(r.created_at)))}</span></div>
    <div style="margin:6px 0">${what}</div>${r.note?`<div class="mut" style="font-size:14px;margin-bottom:6px">„${esc(r.note)}“</div>`:''}
    <div class="row" style="flex-wrap:wrap;gap:6px">${post?`<button class="follow-btn" data-act="post" data-k="${esc(post.id)}">Ansehen</button>`:''}${can&&post?`<button class="follow-btn" data-act="r-delpost" data-id="${esc(r.id)}" style="color:var(--red);background:#FDE8E8">Beitrag löschen</button>`:''}${can&&cmt?`<button class="follow-btn" data-act="r-delcmt" data-id="${esc(r.id)}" style="color:var(--red);background:#FDE8E8">Kommentar löschen</button>`:''}${can&&!P[t]?.banned?`<button class="follow-btn" data-act="a-ban" data-u="${esc(t)}" style="color:var(--red);background:#FDE8E8">Sperren</button>`:''}<button class="follow-btn on" data-act="r-done" data-id="${esc(r.id)}">Erledigt</button><button class="follow-btn" data-act="r-reject" data-id="${esc(r.id)}">Ablehnen</button></div></div>`;};
  return`<div class="card pad"><div class="widget-title">Meldungen ${open.length?`<span class="pill red">${open.length} offen</span>`:''}</div>${open.length?open.map(item).join(''):'<div class="mut" style="font-size:14px">Keine offenen Meldungen. 🎉</div>'}${done?`<div class="mut" style="font-size:13px;margin-top:8px">${done} bearbeitet</div>`:''}</div>`;}
function openReport(o){const target=o.u||(o.k?D.byKey[o.k]?.a:null)||(o.c?CMTS.find(x=>x.id===o.c)?.author:null);if(!target||target===me)return;
  const what=o.k?'diesen Beitrag':o.c?'diesen Kommentar':'das Profil von '+nm(target);
  modal(`<div class="m-head">Melden<button class="x" data-act="close" aria-label="Schließen">×</button></div><div class="m-body"><p>Warum meldest du ${esc(what)}? Die Admins schauen sich das an. Die gemeldete Person erfährt nicht, wer gemeldet hat.</p>
  <div class="set-sec">${Object.entries(REASONS).map(([k,l],i)=>`<label class="radio-row"><input type="radio" name="rReason" value="${k}"${i===0?' checked':''}> ${esc(l)}</label>`).join('')}</div>
  <label class="f">Details (optional)<textarea class="box" id="rNote" maxlength="500" placeholder="Was ist passiert?"></textarea></label>
  <div class="row" style="justify-content:flex-end"><button class="ghost" data-act="close">Abbrechen</button><button class="primary" data-act="report-send" data-k="${esc(o.k||'')}" data-c="${esc(o.c||'')}" data-u="${esc(o.u||'')}">Meldung senden</button></div>
  <div class="mut" style="font-size:13px">Tipp: Du kannst ${esc(first(nm(target)))} auch blockieren.</div></div>`);}
async function sendReport(d){const reason=document.querySelector('input[name="rReason"]:checked')?.value||'sonstiges';const note=($('#rNote')?.value||'').trim().slice(0,500);
  const row={reason,note};if(d.k)row.post_id=d.k;else if(d.c)row.comment_id=d.c;else row.target=d.u;
  const {error}=await sb.from('reports').insert(row);if(error){toast(/duplicate|unique/i.test(error.message)?'Du hast das schon gemeldet – die Admins kümmern sich darum.':dbErr(error));return;}
  closeModal();toast('Danke! Deine Meldung ist bei den Admins angekommen.');reloadSoon();}
function setBlock(u,on){if(!u||u===me)return;
  const doIt=async()=>{if(on){BLOCKS.add(u);FOLLOWS=FOLLOWS.filter(f=>!((f.follower===me&&f.following===u)||(f.follower===u&&f.following===me)));}else BLOCKS.delete(u);derive();render();renderBlocks();
    if(!await run(on?sb.from('blocks').insert({blocked:u}):sb.from('blocks').delete().match({blocker:me,blocked:u}),on?nm(u)+' ist blockiert.':'Blockierung aufgehoben.'))reloadSoon();};
  if(on)confirmBox(nm(u)+' blockieren?','Ihr könnt euch dann keine Nachrichten mehr schreiben, euch nicht folgen und nicht auf Beiträge des anderen reagieren. Du siehst die Beiträge dieser Person nicht mehr. Sie erfährt nicht, dass du sie blockiert hast.','Blockieren',doIt);else doIt();}
function vAdmin(){
  const all=Object.keys(P).sort((a,b)=>(P[a].banned-P[b].banned)||nm(a).localeCompare(nm(b),'de'));
  const nC=CMTS.length,nL=LIKES.length,wk=Date.now()-7*DAY,act=new Set(D.posts.filter(p=>p.t>wk).map(p=>p.a)).size;
  const stat=(n,l)=>`<div class="kpi"><b>${n}</b><span>${l}</span></div>`;
  return`<div class="card pad"><h2 style="font-size:24px"><i class="ti ti-shield-lock" style="color:var(--blue)"></i> Admin-Panel</h2><div class="mut">Nur Admins sehen diese Seite. Alle Aktionen werden von der Datenbank geprüft.</div>
  <div class="kpis">${stat(all.length,'Mitglieder')}${stat(online.size,'online')}${stat(POSTS.length,'Beiträge')}${stat(nC,'Kommentare')}${stat(nL,'Likes')}${stat(act,'aktiv (7 Tage)')}</div></div>
  ${reportsCard()}
  <div class="card pad"><div class="widget-title">Ankündigung oben im Feed</div><textarea id="aAnn" maxlength="500" style="width:100%;border:1px solid var(--line);border-radius:8px;padding:10px;min-height:70px;font-size:16px;background:var(--card)" placeholder="z. B. Willkommen bei SocialNet! Bitte respektvoll bleiben.">${esc(SETTINGS.announce||'')}</textarea>
  <div class="row" style="margin-top:8px"><button class="primary" data-act="a-ann">Speichern</button><span class="mut" style="font-size:13px">Leer speichern = entfernen</span></div></div>
  <div class="card pad"><div class="widget-title">Backup</div><p class="mut" style="font-size:14px;margin-bottom:8px">Lädt Profile, Beiträge, Kommentare, Likes, Follows und Stories als JSON herunter. Private Nachrichten anderer sind aus Datenschutzgründen nicht enthalten.</p><button class="ghost" data-act="a-backup"><i class="ti ti-download"></i> Backup herunterladen</button></div>
  <div class="card"><div class="widget-title pad" style="padding-bottom:0">Mitglieder verwalten</div><div class="scroll"><table class="adm stack"><thead><tr><th>Mitglied</th><th>Beiträge</th><th>Follower</th><th>Dabei seit</th><th>Aktionen</th></tr></thead><tbody>
  ${all.map(u=>{const p=P[u];return`<tr class="${p.banned?'banned':''}"><td><div class="row">${av(u,36)}<div><b data-act="profile" data-u="${esc(u)}" style="cursor:pointer">${esc(nm(u))}</b>${vb(u)}<div class="mut" style="font-size:12px">@${esc(p.username)}</div>${p.is_admin?' <span class="pill">Admin</span>':''}${p.banned?' <span class="pill red">gesperrt</span>':''}${u===me?' <span class="pill">du</span>':''}${online.has(u)?' <span style="color:var(--green)">●</span>':''}</div></div></td>
  <td class="num" data-l="Beiträge">${POSTS.filter(x=>x.author===u).length}</td><td class="num" data-l="Follower">${(D.followers[u]||[]).length}</td><td>${esc(new Date(ts(p.created_at)).toLocaleDateString('de-DE'))}</td>
  <td><div class="row" style="flex-wrap:wrap;gap:6px"><button class="follow-btn${p.verified?' on':''}" data-act="a-ver" data-u="${esc(u)}">${p.verified?'Häkchen weg':'Verifizieren'}</button>${!canMod(u)?'':`${isOwner()?`<button class="follow-btn${p.is_admin?' on':''}" data-act="a-adm" data-u="${esc(u)}">${p.is_admin?'Admin entziehen':'Zum Admin machen'}</button>`:''}<button class="follow-btn${p.banned?' on':''}" data-act="a-ban" data-u="${esc(u)}" style="${p.banned?'':'color:var(--red);background:#FDE8E8'}">${p.banned?'Entsperren':'Sperren'}</button><button class="follow-btn" data-act="a-wipe" data-u="${esc(u)}" style="color:var(--red);background:#FDE8E8">Inhalte löschen</button><button class="follow-btn" data-act="a-del" data-u="${esc(u)}" style="color:#fff;background:var(--red)">Konto löschen</button>`}</div></td></tr>`;}).join('')}
  </tbody></table></div></div>`;
}

function render(){
  if(!me)return;
  const a=document.activeElement;const fid=a?.dataset?.fid;let sel=null;if(fid)try{sel=[a.selectionStart,a.selectionEnd];}catch{}
  const thr=$('#thread');const atBottom=thr?thr.scrollHeight-thr.scrollTop-thr.clientHeight<60:true;
  if(view==='settings'&&$('#main').dataset.view==='settings'&&loadedOnce){updateChrome();return;}
  let html;
  if(!loadedOnce)html='<div class="card pad mut">SocialNet wird geladen …</div>';
  else if(!P[me])html=emptyBox('user-question','Profil wird angelegt …','Lade die Seite in ein paar Sekunden neu.');
  else html=view==='admin'&&isAdmin()?vAdmin():view==='settings'?vSettings():view==='profile'?vProfile(viewUser||me):view==='people'?vPeople():view==='messages'?vMessages():view==='saved'?vSaved():view==='tag'?vTag():view==='search'?vSearch():view==='explore'?vExplore():view==='post'?vPost():vHome();
  $('#main').innerHTML=html;$('#main').dataset.view=view;
  if(view==='settings'){renderMfa();renderBlocks();const pw=$('#rPw');if(pw)pw.addEventListener('input',()=>meter(pw.value));}
  updateChrome();
  if(fid){const el=document.querySelector(`[data-fid="${CSS.escape(fid)}"]`);if(el){el.focus();if(sel)try{el.setSelectionRange(sel[0],sel[1]);}catch{}}}
  const t2=$('#thread');if(t2&&atBottom)t2.scrollTop=t2.scrollHeight;
  if(view==='messages'&&chatWith&&unreadFrom(chatWith)){const u=chatWith;MSGS=MSGS.map(m=>m.sender===u&&m.recipient===me?{...m,read_at:new Date().toISOString()}:m);sb.rpc('mark_read',{other:u}).then(()=>{});schedule();}
}
function updateChrome(){
  $('#left').innerHTML=leftNav();$('#right').innerHTML=rightSide();$('#bottomNav').innerHTML=bottomNav();$('#meAv').innerHTML=av(me,40);
  const seen=ts(P[me]?.notif_seen_at);const nn=notifs().filter(n=>n.t>seen).length;$('#notifBadge').textContent=nn?String(Math.min(nn,99)):'';
  const mu=msgUnread();$('#msgBadge').textContent=mu?String(mu):'';
  if(!$('#notifPanel').hidden)renderNotif();
  if(view==='settings')renderBlocks();
}
let notifSnap=0;
function renderNotif(){const list=notifs();const L={like:['thumb-up-filled','#1877F2','hat deinen Beitrag geliked'],comment:['message-circle-filled','#1D9E75','hat deinen Beitrag kommentiert'],reply:['message-circle-filled','#1D9E75','hat ebenfalls kommentiert'],follow:['user-plus','#6B4FD8','folgt dir jetzt'],share:['share-3','#E8A317','hat deinen Beitrag geteilt'],mention:['at','#D4537E','hat dich erwähnt']};
  $('#notifPanel').innerHTML=`<div class="notif-header">Benachrichtigungen</div>`+(list.length?list.map(n=>{const[i,c,txt]=L[n.type];const isNew=n.t>notifSnap;return`<div class="notif-item${isNew?' new':''}" data-act="notif-go" data-k="${esc(n.k||'')}" data-u="${esc(n.by)}"><div class="n-ic">${av(n.by,48)}<i class="ti ti-${i}" style="background:${c}"></i></div><div style="flex:1"><div class="notif-text"><strong>${esc(nm(n.by))}</strong> ${txt}${n.text?': „'+esc(String(n.text).slice(0,80))+'“':''}</div><div class="notif-time">${esc(ago(n.t))}</div></div>${isNew?'<div class="notif-dot"></div>':''}</div>`;}).join(''):`<div class="empty"><i class="ti ti-bell"></i>Noch keine Benachrichtigungen.</div>`);}

/* ---------- Aktionen ---------- */
function go(v,opts={}){view=v;openMenu=null;if(v==='profile')viewUser=opts.u||me;if(v==='people'){pplUser=opts.u||null;peopleTab=opts.t||'all';}if(v==='messages'&&'u'in opts)chatWith=opts.u||null;if(v==='tag')tag=opts.tag;if(v==='post')postKey=opts.k;if(v==='admin')derive();
  $('#main').dataset.view='';const h=['home','people','messages','explore','saved','settings'].includes(v)?v:'';try{history.replaceState(null,'',SITE+(h?'#'+h:''));}catch{}
  render();window.scrollTo({top:0});}
function toggleLike(k){const liked=(D.likes[k]||[]).some(l=>l.u===me);
  if(liked){LIKES=LIKES.filter(l=>!(l.post_id===k&&l.user_id===me));derive();render();run(sb.from('likes').delete().match({post_id:k,user_id:me}));}
  else{LIKES=[...LIKES,{post_id:k,user_id:me,created_at:new Date().toISOString()}];derive();render();run(sb.from('likes').insert({post_id:k}));}}
async function addComment(k){const key='c:'+k;const text=(drafts[key]||'').trim();if(!text)return;drafts[key]='';CMTS=[...CMTS,{id:'tmp'+Date.now(),post_id:k,author:me,text,created_at:new Date().toISOString()}];derive();render();if(!await run(sb.from('comments').insert({post_id:k,text:text.slice(0,1000)}))){drafts[key]=text;reloadSoon();}}
function toggleFollow(u){if(u===me)return;const was=isFollowing(u);
  if(was){FOLLOWS=FOLLOWS.filter(f=>!(f.follower===me&&f.following===u));derive();render();run(sb.from('follows').delete().match({follower:me,following:u}),`Du folgst ${nm(u)} nicht mehr.`);}
  else{FOLLOWS=[...FOLLOWS,{follower:me,following:u,created_at:new Date().toISOString()}];derive();render();run(sb.from('follows').insert({following:u}),`Du folgst jetzt ${nm(u)}.`);}}
function toggleSave(k){openMenu=null;if(SAVED[k]){delete SAVED[k];render();run(sb.from('saved').delete().match({user_id:me,post_id:k}),'Aus Gespeichert entfernt.');}else{SAVED[k]=Date.now();render();run(sb.from('saved').insert({post_id:k}),'Gespeichert.');}}
function delPost(k){const p=D.byKey[k];if(!p||(p.a!==me&&!isAdmin()))return;confirmBox('Beitrag löschen?','Das kann nicht rückgängig gemacht werden.','Löschen',async()=>{if(await run(sb.from('posts').delete().eq('id',k),'Beitrag gelöscht.')){POSTS=POSTS.filter(x=>x.id!==k);derive();if(view==='post')go('home');else render();if(p.img)removeMedia(p.img);}});}
async function sendDm(){const text=(drafts.chat||'').trim();if(!text||!chatWith)return;drafts.chat='';MSGS=[...MSGS,{id:'tmp'+Date.now(),sender:me,recipient:chatWith,text,created_at:new Date().toISOString()}];render();if(!await run(sb.from('messages').insert({recipient:chatWith,text:text.slice(0,2000)}))){drafts.chat=text;reloadSoon();}}

/* ---------- Bilder ---------- */
async function shrink(file){if(/gif$/i.test(file.type))return file;try{const bmp=await createImageBitmap(file);const max=1600,sc=Math.min(1,max/Math.max(bmp.width,bmp.height));const c=document.createElement('canvas');c.width=Math.round(bmp.width*sc);c.height=Math.round(bmp.height*sc);c.getContext('2d').drawImage(bmp,0,0,c.width,c.height);return await new Promise(r=>c.toBlob(b=>r(b||file),'image/jpeg',.86));}catch{return file;}}
async function upload(file){if(!/^image\/(jpeg|png|gif|webp)$/.test(file.type))throw new Error('Bitte ein JPG-, PNG-, GIF- oder WebP-Bild wählen.');const blob=await shrink(file);if(blob.size>5*1024*1024)throw new Error('Bild ist zu groß (max. 5 MB).');
  const ext=blob.type==='image/gif'?'gif':blob.type==='image/png'?'png':blob.type==='image/webp'?'webp':'jpg';const path=`${me}/${Date.now()}-${Math.random().toString(36).slice(2,8)}.${ext}`;
  const {error}=await sb.storage.from('media').upload(path,blob,{contentType:blob.type||'image/jpeg',upsert:false});if(error)throw new Error('Upload fehlgeschlagen: '+error.message);
  return sb.storage.from('media').getPublicUrl(path).data.publicUrl;}
function removeMedia(url){if(!safeUrl(url))return;const path=url.slice(MEDIA.length);sb.storage.from('media').remove([path]).catch(()=>{});}

/* ---------- Dialoge ---------- */
function modal(html,cls='modal'){$('#modalBox').className=cls;$('#modalBox').innerHTML=html;$('#modalBg').hidden=false;}
function closeModal(){$('#modalBg').hidden=true;$('#modalBox').innerHTML='';clearTimeout(storyT);storyU=null;}
function confirmBox(title,text,btn,fn,typed){modal(`<div class="m-head">${esc(title)}<button class="x" data-act="close" aria-label="Schließen">×</button></div><div class="m-body"><p>${esc(text)}</p>${typed?`<label class="f">Tippe <b>${esc(typed)}</b> zur Bestätigung<input type="text" id="okType" autocomplete="off"></label>`:''}<div class="row" style="justify-content:flex-end"><button class="ghost" data-act="close">Abbrechen</button><button class="primary" id="okBtn" style="background:var(--red)">${esc(btn)}</button></div></div>`);
  $('#okBtn').onclick=()=>{if(typed&&$('#okType').value.trim()!==typed){toast('Bestätigung stimmt nicht.');return;}closeModal();fn();};}
function openComposer(o={}){
  const ed=o.edit?D.byKey[o.edit]:null;let img=ed?safeUrl(ed.img):'';let busyUp=false;const shared=o.share?D.byKey[o.share]:null;
  modal(`<div class="m-head">${ed?'Beitrag bearbeiten':shared?'Beitrag teilen':'Beitrag erstellen'}<button class="x" data-act="close" aria-label="Schließen">×</button></div>
  <div class="m-body"><div class="row">${av(me,42)}<div><b>${esc(nm(me))}</b><div class="mut" style="font-size:13px"><i class="ti ti-world"></i> Alle Mitglieder</div></div></div>
  <textarea id="cText" maxlength="3000" placeholder="Was denkst du gerade, ${esc(first(nm(me)))}?">${esc(ed?.text||'')}</textarea>
  ${shared?`<div class="embed" style="margin:0">${postHTML(shared,true)}</div>`:''}<div id="cPrev"></div>
  ${shared?'':`<div class="m-tools"><span class="lbl">Zum Beitrag hinzufügen</span><label class="tool"><input type="file" accept="image/jpeg,image/png,image/gif,image/webp" id="cFile" hidden><i class="ti ti-photo"></i> Foto</label>
  <select id="cMood" aria-label="Stimmung" style="border:1px solid var(--line);border-radius:8px;padding:8px;background:var(--card);min-height:40px">${MOODS.map(m=>`<option value="${esc(m)}"${ed?.mood===m?' selected':''}>${m?esc(m):'Stimmung …'}</option>`).join('')}</select></div>`}
  <div class="mut" style="font-size:13px">Tipp: Nutze #Hashtags und @benutzername.</div><button class="primary" id="cPost">${ed?'Speichern':shared?'Jetzt teilen':'Posten'}</button></div>`);
  const prev=()=>{$('#cPrev').innerHTML=img?`<div class="prev"><img src="${esc(img)}" alt="Vorschau"><button id="cRm" aria-label="Foto entfernen">×</button></div>`:'';const rm=$('#cRm');if(rm)rm.onclick=()=>{img='';prev();};};prev();
  const f=$('#cFile');if(f){f.onchange=async()=>{const file=f.files[0];if(!file)return;busyUp=true;$('#cPost').disabled=true;$('#cPrev').innerHTML='<div class="mut">Foto wird hochgeladen …</div>';try{img=await upload(file);}catch(e){toast(e.message);}busyUp=false;$('#cPost').disabled=false;prev();};if(o.photo)setTimeout(()=>f.click(),50);}
  setTimeout(()=>(o.mood?$('#cMood'):$('#cText'))?.focus(),50);
  $('#cPost').onclick=async()=>{if(busyUp)return;const text=$('#cText').value.trim();const mood=$('#cMood')?.value||'';if(!text&&!img&&!shared)return toast('Schreib etwas oder füge ein Foto hinzu.');
    $('#cPost').disabled=true;let ok;
    if(ed)ok=await run(sb.from('posts').update({text,image_url:img||null,mood,edited_at:new Date().toISOString()}).eq('id',ed.id),'Beitrag aktualisiert.');
    else ok=await run(sb.from('posts').insert({text,image_url:img||null,mood,share_of:shared?shared.id:null}),shared?'Beitrag geteilt.':'Beitrag veröffentlicht.');
    if(ok){closeModal();if(!ed&&view!=='profile')go('home');}else $('#cPost').disabled=false;};
}
function openProfileEdit(){
  const p={...P[me]};let avatar=safeUrl(p.avatar_url),c=col(me);
  modal(`<div class="m-head">Profil bearbeiten<button class="x" data-act="close" aria-label="Schließen">×</button></div><div class="m-body">
  <div class="row"><span id="pAv"></span><label class="ghost" style="cursor:pointer"><input type="file" accept="image/jpeg,image/png,image/gif,image/webp" id="pFile" hidden><i class="ti ti-camera"></i> Profilbild</label><button class="ghost" id="pAvRm">Entfernen</button></div>
  <label class="f">Name<input type="text" id="pName" maxlength="50" value="${esc(p.name)}"></label>
  <label class="f">Benutzername<input type="text" id="pUser" maxlength="20" value="${esc(p.username)}"></label>
  <label class="f">Über mich<textarea class="box" id="pBio" maxlength="300">${esc(p.bio||'')}</textarea></label>
  <label class="f">Wohnort<input type="text" id="pCity" maxlength="60" value="${esc(p.city||'')}" placeholder="z. B. Bonn"></label>
  <div class="f" style="font-size:13px;font-weight:600;color:var(--mut)">Farbe<div class="swatches" id="pSw" style="margin-top:6px">${COLORS.map(x=>`<button class="sw cv-${x}${x===c?' on':''}" data-c="${x}" aria-label="${x}"></button>`).join('')}</div></div>
  <button class="primary" id="pSave">Speichern</button></div>`);
  const drawAv=()=>{const keep=P[me];P[me]={...keep,avatar_url:avatar,color:c,name:$('#pName').value||keep.name};$('#pAv').innerHTML=av(me,72);P[me]=keep;$('#pAvRm').style.display=avatar?'':'none';};drawAv();
  $('#pName').oninput=drawAv;
  $('#pSw').onclick=e=>{const b=e.target.closest('[data-c]');if(!b)return;c=b.dataset.c;$('#pSw').querySelectorAll('.sw').forEach(s=>s.classList.toggle('on',s===b));drawAv();};
  $('#pAvRm').onclick=()=>{avatar='';drawAv();};
  $('#pFile').onchange=async()=>{const f=$('#pFile').files[0];if(!f)return;$('#pSave').disabled=true;try{avatar=await upload(f);}catch(e){toast(e.message);}$('#pSave').disabled=false;drawAv();};
  $('#pSave').onclick=async()=>{const name=$('#pName').value.trim(),username=$('#pUser').value.trim().toLowerCase();
    if(!name)return toast('Bitte gib einen Namen ein.');if(!/^[a-z0-9_]{3,20}$/.test(username))return toast('Benutzername: 3–20 Zeichen, nur a–z, 0–9 und _.');
    if(username!==p.username){const r=await sb.rpc('username_available',{u:username});if(r.data===false)return toast('Benutzername ist vergeben.');}
    $('#pSave').disabled=true;
    if(await run(sb.from('profiles').update({name,username,bio:$('#pBio').value.trim(),city:$('#pCity').value.trim(),color:c,avatar_url:avatar||null}).eq('id',me),'Profil gespeichert.')){if(p.avatar_url&&p.avatar_url!==avatar)removeMedia(p.avatar_url);closeModal();}else $('#pSave').disabled=false;};
}
function openStoryAdd(){
  let bg='s1',img='';
  modal(`<div class="m-head">Story erstellen<button class="x" data-act="close" aria-label="Schließen">×</button></div><div class="m-body">
  <div class="story-view" style="margin:0 auto;max-height:46vh;cursor:default"><div class="story-bg s1" id="sBg"></div><div class="st-text" id="sTxt">Dein Text</div></div>
  <textarea class="box" id="sText" maxlength="200" placeholder="Was gibt’s Neues?"></textarea>
  <div class="row" style="flex-wrap:wrap"><div class="swatches" id="sSw">${STORY_BG.map(b=>`<button class="sw ${b}${b===bg?' on':''}" data-b="${b}" aria-label="Hintergrund"></button>`).join('')}</div><label class="tool"><input type="file" accept="image/jpeg,image/png,image/gif,image/webp" id="sFile" hidden><i class="ti ti-photo"></i> Foto</label></div>
  <div class="mut" style="font-size:13px">Stories verschwinden nach 24 Stunden.</div><button class="primary" id="sPost">Story teilen</button></div>`);
  const upd=()=>{$('#sBg').className='story-bg '+bg;$('#sBg').style.backgroundImage=img?`url('${img}')`:'';$('#sTxt').textContent=$('#sText').value||(img?'':'Dein Text');};
  $('#sText').oninput=upd;$('#sSw').onclick=e=>{const b=e.target.closest('[data-b]');if(!b)return;bg=b.dataset.b;$('#sSw').querySelectorAll('.sw').forEach(s=>s.classList.toggle('on',s===b));upd();};
  $('#sFile').onchange=async()=>{const f=$('#sFile').files[0];if(!f)return;$('#sPost').disabled=true;try{img=safeUrl(await upload(f));}catch(e){toast(e.message);}$('#sPost').disabled=false;upd();};
  $('#sPost').onclick=async()=>{const text=$('#sText').value.trim();if(!text&&!img)return toast('Text oder Foto hinzufügen.');$('#sPost').disabled=true;if(await run(sb.from('stories').insert({text,bg,image_url:img||null}),'Story geteilt.'))closeModal();else $('#sPost').disabled=false;};
}
let storyT,storyU=null,storyI=0;
function openStory(u,i=0){const items=activeStories(u);if(!items.length)return closeModal();storyU=u;storyI=Math.max(0,Math.min(i,items.length-1));const s=items[storyI];const img=safeUrl(s.image_url);
  modal(`<div class="story-view" data-act="story-next"><div class="story-bg ${STORY_BG.includes(s.bg)?s.bg:'s1'}" ${img?`style="background-image:url('${esc(img)}');background-size:cover;background-position:center"`:''}></div>
  <div class="st-top"><div class="st-bars">${items.map((_,j)=>`<span class="${j<storyI?'done':j===storyI?'cur':''}"><i></i></span>`).join('')}</div><div class="st-who">${av(u,34)}<b>${esc(nm(u))}</b><span style="opacity:.8">${esc(ago(s.t))}</span>${u===me||isAdmin()?`<button data-act="story-del" data-id="${esc(s.id)}" aria-label="Story löschen"><i class="ti ti-trash"></i></button>`:''}<button data-act="close" aria-label="Schließen">×</button></div></div>
  ${s.text?`<div class="st-text">${esc(s.text)}</div>`:''}</div>`,'');
  clearTimeout(storyT);storyT=setTimeout(()=>storyNext(1),5000);}
function storyNext(d){if(!storyU)return;const items=activeStories(storyU);const n=storyI+d;if(n<0)return openStory(storyU,0);if(n>=items.length){const us=[...new Set(STORIES.map(s=>s.author))].filter(u=>activeStories(u).length);const idx=us.indexOf(storyU);if(d>0&&idx>=0&&idx<us.length-1)return openStory(us[idx+1],0);return closeModal();}openStory(storyU,n);}

/* ---------- Admin ---------- */
function adminUpd(u,patch,msg){return run(sb.from('profiles').update(patch).eq('id',u),msg);}
async function adminWipe(u){confirmBox('Alle Inhalte von '+nm(u)+' löschen?','Beiträge, Kommentare, Likes und Stories werden endgültig gelöscht. Das Konto bleibt bestehen.','Alles löschen',async()=>{
  const r=await Promise.all([sb.from('posts').delete().eq('author',u),sb.from('comments').delete().eq('author',u),sb.from('likes').delete().eq('user_id',u),sb.from('stories').delete().eq('author',u)]);
  const e=r.find(x=>x.error);toast(e?dbErr(e.error):'Inhalte gelöscht.');reloadSoon();});}
async function backup(){const out={exported:new Date().toISOString(),settings:SETTINGS,profiles:Object.values(P).map(({notif_seen_at,...p})=>p),posts:POSTS,comments:CMTS,likes:LIKES,follows:FOLLOWS,stories:STORIES};
  const blob=new Blob([JSON.stringify(out,null,2)],{type:'application/json'});const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='socialnet-backup-'+new Date().toLocaleDateString('sv-SE')+'.json';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),5000);toast('Backup wird heruntergeladen.');}

/* ---------- Events ---------- */
document.addEventListener('click', async e => {
  if (!me) return;
  const el=e.target.closest('[data-act]');
  if(!e.target.closest('#notifPanel')&&!e.target.closest('[data-act="notif"]'))$('#notifPanel').hidden=true;
  if(openMenu&&!e.target.closest('.menu')&&!(el&&el.dataset.act==='menu')){openMenu=null;schedule();}
  if(e.target===$('#modalBg')){closeModal();return;}
  if(!el)return;const d=el.dataset,act=d.act;
  if(act==='story-next'&&e.target.closest('button'))return;
  switch(act){
    case'nav':if(d.v==='profile')go('profile',{u:me});else if(d.v==='people')go('people',{});else go(d.v);break;
    case'profile':e.stopPropagation();if(d.u&&P[d.u])go('profile',{u:d.u});break;
    case'ppl':go('people',{u:d.u,t:d.t});break;
    case'ptab':peopleTab=d.t;render();break;
    case'feed':feedMode=d.m;feedLimit=30;render();break;
    case'more':feedLimit+=30;render();break;
    case'like':toggleLike(d.k);break;
    case'cmts':if(openCmts.has(d.k)&&view!=='post')openCmts.delete(d.k);else openCmts.add(d.k);render();setTimeout(()=>document.querySelector(`[data-fid="${CSS.escape('c:'+d.k)}"]`)?.focus(),0);break;
    case'csend':addComment(d.k);break;
    case'cdel':CMTS=CMTS.filter(c=>c.id!==d.id);derive();render();run(sb.from('comments').delete().eq('id',d.id),'Kommentar gelöscht.');break;
    case'share':openComposer({share:d.k});break;
    case'save':toggleSave(d.k);break;
    case'menu':openMenu=openMenu===d.k?null:d.k;render();break;
    case'copy':{const p=D.byKey[d.k];navigator.clipboard?.writeText(p?.text||'').then(()=>toast('Kopiert.'),()=>toast('Kopieren nicht möglich.'));openMenu=null;render();break;}
    case'edit':openMenu=null;openComposer({edit:d.k});break;
    case'del':openMenu=null;delPost(d.k);break;
    case'pin':{openMenu=null;const p=POSTS.find(x=>x.id===d.k);if(p)run(sb.from('posts').update({pinned:!p.pinned}).eq('id',d.k),p.pinned?'Beitrag gelöst.':'Beitrag angeheftet.');break;}
    case'post':go('post',{k:d.k});break;
    case'tag':go('tag',{tag:d.tag});break;
    case'follow':toggleFollow(d.u);break;
    case'dm':case'chat-open':go('messages',{u:d.u});break;
    case'chat':chatWith=d.u||null;render();if(chatWith)setTimeout(()=>document.querySelector('[data-fid="chat"]')?.focus(),0);break;
    case'send':sendDm();break;
    case'compose':openComposer({photo:!!d.photo,mood:!!d.mood});break;
    case'edit-profile':openProfileEdit();break;
    case'story-add':openStoryAdd();break;
    case'story-view':openStory(d.u,0);break;
    case'story-next':{const r=el.getBoundingClientRect();storyNext(e.clientX<r.left+r.width/3?-1:1);break;}
    case'story-del':closeModal();run(sb.from('stories').delete().eq('id',d.id),'Story gelöscht.');break;
    case'close':closeModal();break;
    case'zoom':modal(`<img src="${esc(el.getAttribute('src'))}" alt="Foto">`,'lightbox');break;
    case'notif':{const p=$('#notifPanel');if(p.hidden){notifSnap=ts(P[me]?.notif_seen_at);renderNotif();p.hidden=false;const list=notifs();if(list.length&&list[0].t>notifSnap){const now=new Date().toISOString();P[me]={...P[me],notif_seen_at:now};updateChrome();sb.from('profiles').update({notif_seen_at:now}).eq('id',me).then(()=>{});}}else p.hidden=true;break;}
    case'notif-go':$('#notifPanel').hidden=true;if(d.k){openCmts.add(d.k);go('post',{k:d.k});}else go('profile',{u:d.u});break;
    case'logout':logout();break;
    case'logout-all':confirmBox('Überall abmelden?','Du wirst auf allen Geräten abgemeldet.','Abmelden',()=>logout('global'));break;
    case'delete-me':confirmBox('Konto endgültig löschen?','Alle deine Daten werden unwiderruflich gelöscht.','Konto löschen',async()=>{const {error}=await sb.rpc('delete_my_account');if(error)return toast(dbErr(error));await logout();toast('Dein Konto wurde gelöscht.');},'LÖSCHEN');break;
    case'mfa-on':{const {data:fs}=await sb.auth.mfa.listFactors();for(const f of(fs?.all||[]).filter(f=>f.status==='unverified'))await sb.auth.mfa.unenroll({factorId:f.id});
      const {data,error}=await sb.auth.mfa.enroll({factorType:'totp',friendlyName:'SocialNet '+Date.now()});if(error)return toast(authMsg(error));mfaState={id:data.id,qr:data.totp.qr_code,secret:data.totp.secret};renderMfa();setTimeout(()=>$('#sCode')?.focus(),50);break;}
    case'mfa-cancel':if(mfaState)sb.auth.mfa.unenroll({factorId:mfaState.id}).catch(()=>{});mfaState=null;renderMfa();break;
    case'mfa-off':confirmBox('2FA deaktivieren?','Dein Konto ist dann nur noch mit dem Passwort geschützt.','Deaktivieren',async()=>{const {error}=await sb.auth.mfa.unenroll({factorId:d.id});if(error)return toast(authMsg(error));await sb.auth.refreshSession();toast('2FA deaktiviert.');renderMfa();});break;
    case'a-ver':adminUpd(d.u,{verified:!P[d.u].verified},P[d.u].verified?'Verifizierung entfernt.':'Verifiziert.');break;
    case'a-adm':confirmBox(P[d.u].is_admin?'Admin-Rechte entziehen?':nm(d.u)+' zum Admin machen?',P[d.u].is_admin?'':'Admins können Mitglieder sperren, Inhalte löschen und Konten entfernen.',P[d.u].is_admin?'Entziehen':'Zum Admin machen',()=>adminUpd(d.u,{is_admin:!P[d.u].is_admin},'Rechte geändert.'));break;
    case'a-ban':confirmBox(P[d.u].banned?'Sperre aufheben?':nm(d.u)+' sperren?',P[d.u].banned?'Die Person und ihre Inhalte werden wieder sichtbar.':'Profil und Inhalte werden für alle ausgeblendet, die Person kann nichts mehr posten.',P[d.u].banned?'Entsperren':'Sperren',()=>adminUpd(d.u,{banned:!P[d.u].banned},P[d.u].banned?'Sperre aufgehoben.':'Gesperrt.'));break;
    case'a-wipe':adminWipe(d.u);break;
    case'a-del':confirmBox(nm(d.u)+' endgültig löschen?','Das Konto und alle Daten der Person werden unwiderruflich gelöscht.','Konto löschen',()=>run(sb.rpc('admin_delete_user',{target:d.u}),'Konto gelöscht.'),'LÖSCHEN');break;
    case'a-ann':run(sb.from('settings').update({announce:($('#aAnn')?.value||'').trim().slice(0,500)}).eq('id',1),'Ankündigung gespeichert.');break;
    case'a-backup':backup();break;
    case'report':openMenu=null;render();openReport({k:d.k});break;
    case'report-c':openReport({c:d.id});break;
    case'report-u':openReport({u:d.u});break;
    case'report-send':sendReport(d);break;
    case'block':setBlock(d.u,true);break;
    case'unblock':setBlock(d.u,false);break;
    case'r-done':case'r-reject':run(sb.from('reports').update({status:act==='r-done'?'erledigt':'abgelehnt'}).eq('id',d.id),act==='r-done'?'Meldung erledigt.':'Meldung abgelehnt.');break;
    case'r-delpost':{const r=REPORTS.find(x=>x.id===d.id);if(!r?.post_id)break;confirmBox('Gemeldeten Beitrag löschen?','Der Beitrag wird endgültig gelöscht und die Meldung als erledigt markiert.','Löschen',async()=>{const p=POSTS.find(x=>x.id===r.post_id);if(await run(sb.from('posts').delete().eq('id',r.post_id),'Beitrag gelöscht, Meldung erledigt.')&&p?.image_url)removeMedia(p.image_url);});break;}
    case'r-delcmt':{const r=REPORTS.find(x=>x.id===d.id);if(!r?.comment_id)break;confirmBox('Gemeldeten Kommentar löschen?','Der Kommentar wird endgültig gelöscht und die Meldung als erledigt markiert.','Löschen',()=>run(sb.from('comments').delete().eq('id',r.comment_id),'Kommentar gelöscht, Meldung erledigt.'));break;}
  }
});
document.addEventListener('input',e=>{const f=e.target.dataset?.fid;if(f)drafts[f]=e.target.value;});
document.addEventListener('keydown',e=>{
  const f=e.target.dataset?.fid;
  if(e.key==='Enter'&&!e.shiftKey&&f){e.preventDefault();if(f==='chat')sendDm();else if(f.startsWith('c:'))addComment(e.target.dataset.k);}
  if(storyU&&!$('#modalBg').hidden){if(e.key==='ArrowRight')storyNext(1);if(e.key==='ArrowLeft')storyNext(-1);}
  if(e.key==='Escape'){closeModal();$('#notifPanel').hidden=true;}
  if(e.key==='Enter'&&e.target.matches('.story-card'))e.target.click();
});
let sT;$('#search').addEventListener('input',e=>{clearTimeout(sT);sT=setTimeout(()=>{query=e.target.value.trim();if(query)go('search');else if(view==='search')go('home');},250);});
setInterval(()=>{if(me&&!document.hidden&&!document.activeElement?.dataset?.fid&&view!=='settings')render();},60000);

/* ---------- Start ---------- */
(()=>{const h=location.hash.slice(1);if(['home','people','messages','explore','saved','settings'].includes(h))view=h;})();
if(!sb){authScreen('setup');return;}
if(/type=recovery/.test(location.hash))recovery=true;
sb.auth.onAuthStateChange((ev)=>{if(ev==='PASSWORD_RECOVERY')recovery=true;if(ev==='SIGNED_OUT'){me=null;started=false;stopLive();}if(ev==='TOKEN_REFRESHED')return;setTimeout(afterAuth,0);});
})();
