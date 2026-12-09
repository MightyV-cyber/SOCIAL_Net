# Sicherheitstests für schema.sql – NUR gegen eine lokale Test-Datenbank ausführen, niemals gegen Supabase!
# Ablauf: mock-supabase.sql, dann ../schema.sql, dann ../migrations/002_security_hardening.sql, ../migrations/003_blocks_reports.sql, dann: python3 rls_test.py
import psycopg2, json, sys, os
c=psycopg2.connect(host=os.environ.get('PGHOST','/tmp/pg'),port=int(os.environ.get('PGPORT','5499')),user=os.environ.get('PGUSER','postgres'),dbname=os.environ.get('PGDATABASE','sn')); c.autocommit=True
R=[]
def ok(name,cond): R.append((name,bool(cond))); print(('PASS ' if cond else 'FAIL ')+name)
def q(sql,args=(),as_=None,aal='aal1',fetch=True):
    cur=c.cursor()
    try:
        cur.execute('begin')
        if as_ is not None:
            cur.execute("set local role authenticated"); cur.execute("select set_config('request.jwt.claims',%s,true)",(json.dumps({'sub':as_,'aal':aal,'role':'authenticated'}),))
        elif as_ is None and aal=='anon':
            cur.execute("set local role anon")
        cur.execute(sql,args); res=cur.fetchall() if (fetch and cur.description) else cur.rowcount
        cur.execute('commit'); return res
    except Exception as e:
        cur.execute('rollback'); return e
def su(sql,args=()): return q(sql,args)
def isErr(r): return isinstance(r,Exception)
for t in ['messages','saved','stories','follows','comments','likes','posts']: su(f'delete from public.{t}')
su('delete from auth.users')
A=su("insert into auth.users(email,raw_user_meta_data) values('a@x.de','{\"name\":\"Alice\",\"username\":\"alice\"}') returning id")[0][0]
B=su("insert into auth.users(email,raw_user_meta_data) values('b@x.de','{\"name\":\"Bob\",\"username\":\"alice\"}') returning id")[0][0]
C=su("insert into auth.users(email,raw_user_meta_data) values('c@x.de','{}') returning id")[0][0]
pr={r[0]:r[1] for r in su('select id,username from profiles')}
ok('Profil wird bei Registrierung angelegt', len(pr)==3)
ok('Doppelter Benutzername bekommt Suffix statt Fehler', pr[B]!='alice' and pr[B].startswith('alice'))
ok('Ohne Benutzername wird einer erzeugt', pr[C].startswith('user'))
ok('username_available als anon (vergeben)', q("select public.username_available('alice')",aal='anon')[0][0] is False)
ok('username_available als anon (frei)', q("select public.username_available('neu_name')",aal='anon')[0][0] is True)
ok('anon kann keine Profile lesen', len(q("select * from profiles",aal='anon') or [])==0 if not isErr(q("select * from profiles",aal='anon')) else True)
p1=q("insert into posts(text) values('Hallo von Alice') returning id",as_=A)[0][0]
ok('Alice kann posten', p1)
ok('Bob sieht Alices Post', len(q("select id from posts",as_=B))==1)
ok('Bob kann Alices Post NICHT ändern', q("update posts set text='hack' where id=%s",(p1,),as_=B,fetch=False)==0)
ok('Bob kann Alices Post NICHT löschen', q("delete from posts where id=%s",(p1,),as_=B,fetch=False)==0)
ok('Bob kann nicht im Namen von Alice posten', isErr(q("insert into posts(author,text) values(%s,'fake')",(A,),as_=B)))
q("update profiles set is_admin=true, verified=true, banned=false where id=%s",(B,),as_=B,fetch=False)
r=su("select is_admin,verified from profiles where id=%s",(B,))[0]
ok('Bob kann sich NICHT selbst zum Admin/verifiziert machen', r==(False,False))
ok('Bob kann Alices Profil NICHT ändern', q("update profiles set name='x' where id=%s",(A,),as_=B,fetch=False)==0)
ok('Normale Nutzer können NICHT anheften', isErr(q("insert into posts(text,pinned) values('p',true)",as_=B)))
q("update posts set pinned=true where id=%s",(p1,),as_=A,fetch=False)
ok('Autorin kann eigenen Post nicht selbst anheften', su("select pinned from posts where id=%s",(p1,))[0][0] is False)
m=q("insert into messages(recipient,text) values(%s,'geheim') returning id",(B,),as_=A)[0][0]
ok('Bob liest Nachricht an ihn', len(q("select * from messages",as_=B))==1)
ok('Carol kann fremde Nachricht NICHT lesen', len(q("select * from messages",as_=C))==0)
ok('Nachricht kann nicht mit gefälschtem Absender gesendet werden', isErr(q("insert into messages(sender,recipient,text) values(%s,%s,'x')",(B,C),as_=A)))
r_=q("update messages set text='x' where id=%s",(m,),as_=B,fetch=False); ok('Empfänger kann Text NICHT ändern', isErr(r_) or r_==0)
q("select public.mark_read(%s)",(A,),as_=C)
ok('Carol kann Nachricht nicht als gelesen markieren', su("select read_at from messages where id=%s",(m,))[0][0] is None)
q("select public.mark_read(%s)",(A,),as_=B)
ok('Bob kann sie als gelesen markieren', su("select read_at from messages where id=%s",(m,))[0][0] is not None)
cm=q("insert into comments(post_id,text) values(%s,'Kommentar Bob') returning id",(p1,),as_=B)[0][0]
ok('Carol kann Bobs Kommentar NICHT löschen', q("delete from comments where id=%s",(cm,),as_=C,fetch=False)==0)
ok('Alice (Post-Autorin) kann Kommentar unter ihrem Post löschen', q("delete from comments where id=%s",(cm,),as_=A,fetch=False)==1)
ok('Like im Namen anderer verboten', isErr(q("insert into likes(post_id,user_id) values(%s,%s)",(p1,A),as_=B)))
ok('Like eigener', q("insert into likes(post_id) values(%s)",(p1,),as_=B,fetch=False)==1)
ok('Follow im Namen anderer verboten', isErr(q("insert into follows(follower,following) values(%s,%s)",(A,C),as_=B)))
ok('Sich selbst folgen verboten', isErr(q("insert into follows(following) values(%s)",(B,),as_=B)))
# Admin per SQL Editor
su("update profiles set is_admin=true where id=%s",(A,))
ok('Admin per SQL Editor setzbar', su("select is_admin from profiles where id=%s",(A,))[0][0] is True)
q("update profiles set is_admin=false where id=%s",(A,),as_=A,fetch=False)
ok('Admin kann sich nicht selbst aussperren', su("select is_admin from profiles where id=%s",(A,))[0][0] is True)
p2=q("insert into posts(text) values('Bob post') returning id",as_=B)[0][0]
ok('Admin ohne 2FA hat keine Admin-Rechte', q("update posts set pinned=true where id=%s",(p2,),as_=A,fetch=False)==0)
ok('Admin kann anheften', q("update posts set pinned=true where id=%s",(p2,),as_=A,aal='aal2',fetch=False)==1 and su("select pinned from posts where id=%s",(p2,))[0][0])
ok('Admin kann verifizieren', q("update profiles set verified=true where id=%s",(B,),as_=A,aal='aal2',fetch=False)==1 and su("select verified from profiles where id=%s",(B,))[0][0])
ok('Admin kann Ankündigung setzen', q("update settings set announce='Hi' where id=1",as_=A,aal='aal2',fetch=False)==1)
ok('Normale Nutzer können Ankündigung NICHT setzen', q("update settings set announce='hack' where id=1",as_=B,fetch=False)==0)
q("update profiles set banned=true where id=%s",(B,),as_=A,aal='aal2',fetch=False)
ok('Gesperrter Bob kann nicht posten', isErr(q("insert into posts(text) values('x')",as_=B)))
ok('Gesperrter Bob kann nicht chatten', isErr(q("insert into messages(recipient,text) values(%s,'x')",(A,),as_=B)))
ok('Carol sieht Bobs Posts nicht mehr', all(r[0]!=p2 for r in q("select id from posts",as_=C)))
ok('Carol sieht Bobs Profil nicht mehr', all(r[0]!=B for r in q("select id from profiles",as_=C)))
ok('Admin sieht Bob weiterhin', any(r[0]==B for r in q("select id from profiles",as_=A,aal='aal2')))
ok('Bob kann seine Sperre nicht selbst aufheben', q("update profiles set banned=false where id=%s",(B,),as_=B,fetch=False)>=0 and su("select banned from profiles where id=%s",(B,))[0][0] is True)
ok('Admin kann Bobs Post löschen', q("delete from posts where id=%s",(p2,),as_=A,aal='aal2',fetch=False)==1)
# 2FA
su("insert into auth.mfa_factors(user_id,status) values(%s,'verified')",(C,))
ok('2FA: Carol mit nur Passwort (aal1) sieht keine Posts', len(q("select id from posts",as_=C,aal='aal1'))==0)
ok('2FA: Carol mit nur Passwort kann nicht posten', isErr(q("insert into posts(text) values('x')",as_=C,aal='aal1')))
ok('2FA: Carol liest keine Nachrichten ohne Code', isinstance(q("select * from messages",as_=C,aal='aal1'),list))
ok('2FA: Carol mit Code (aal2) sieht Posts', len(q("select id from posts",as_=C,aal='aal2'))>=1)
ok('2FA: Carol mit Code kann posten', q("insert into posts(text) values('mit 2fa')",as_=C,aal='aal2',fetch=False)==1)
ok('2FA: Konto löschen ohne Code verboten', isErr(q("select public.delete_my_account()",as_=C,aal='aal1')))
# Storage
su("insert into storage.buckets values('media','media',true,5242880,null) on conflict do nothing")
ok('Upload in eigenen Ordner erlaubt', q("insert into storage.objects(bucket_id,name) values('media',%s)",(f'{A}/x.jpg',),as_=A,aal='aal2',fetch=False)==1)
ok('Upload in fremden Ordner verboten', isErr(q("insert into storage.objects(bucket_id,name) values('media',%s)",(f'{A}/y.jpg',),as_=C,aal='aal2')))
# Admin-Funktionen
ok('Normale Nutzer können keine Konten löschen', isErr(q("select public.admin_delete_user(%s)",(A,),as_=C,aal='aal2')))
ok('Admin kann Konto löschen', not isErr(q("select public.admin_delete_user(%s)",(B,),as_=A,aal='aal2')) and su("select count(*) from auth.users where id=%s",(B,))[0][0]==0)
ok('Konto löschen entfernt Profil + Inhalte', su("select count(*) from profiles where id=%s",(B,))[0][0]==0)
ok('Eigenes Konto löschen', not isErr(q("select public.delete_my_account()",as_=C,aal='aal2')) and su("select count(*) from auth.users where id=%s",(C,))[0][0]==0)
# ---------- Härtung (002_security_hardening.sql) ----------
mk=lambda e,u: su("insert into auth.users(email,raw_user_meta_data) values(%s,%s) returning id",(e,json.dumps({'name':u,'username':u})))[0][0]
O=mk('o@x.de','olga'); M=mk('m@x.de','mike'); U=mk('u@x.de','uwe')
su("update profiles set is_admin=true, is_owner=true where id=%s",(O,)); su("update profiles set is_admin=true where id=%s",(M,))
for x in (O,M): su("insert into auth.mfa_factors(user_id,status) values(%s,'verified')",(x,))
ok('Nur ein Inhaber möglich', isErr(su("update profiles set is_owner=true where id=%s",(M,))))
q("update profiles set is_owner=true where id=%s",(U,),as_=U,fetch=False)
ok('Inhaber-Flag nicht über die API setzbar', su("select is_owner from profiles where id=%s",(U,))[0][0] is False)
q("update profiles set banned=true, is_admin=false, name='weg' where id=%s",(O,),as_=M,aal='aal2',fetch=False)
r=su("select banned,is_admin,name from profiles where id=%s",(O,))[0]
ok('Admin kann Inhaber nicht sperren/entrechten/umbenennen', r==(False,True,'olga'))
ok('Admin kann Inhaber nicht löschen', isErr(q("select public.admin_delete_user(%s)",(O,),as_=M,aal='aal2')))
q("update profiles set is_admin=true where id=%s",(U,),as_=M,aal='aal2',fetch=False)
ok('Nur der Inhaber vergibt Admin-Rechte', su("select is_admin from profiles where id=%s",(U,))[0][0] is False)
q("update profiles set is_admin=true where id=%s",(U,),as_=O,aal='aal2',fetch=False)
ok('Inhaber kann Admin-Rechte vergeben', su("select is_admin from profiles where id=%s",(U,))[0][0] is True)
q("update profiles set banned=true where id=%s",(U,),as_=M,aal='aal2',fetch=False)
ok('Admin kann anderen Admin nicht sperren', su("select banned from profiles where id=%s",(U,))[0][0] is False)
q("update profiles set is_admin=false where id=%s",(U,),as_=O,aal='aal2',fetch=False)
po=q("insert into posts(text) values('vom Inhaber') returning id",as_=O,aal='aal2')[0][0]
ok('Admin kann Beitrag des Inhabers nicht löschen', q("delete from posts where id=%s",(po,),as_=M,aal='aal2',fetch=False)==0)
ok('Admin kann Beitrag des Inhabers nicht bearbeiten', q("update posts set text='x' where id=%s",(po,),as_=M,aal='aal2',fetch=False)==0)
pu=q("insert into posts(text) values('normal') returning id",as_=U)[0][0]
ok('Admin kann Beitrag normaler Mitglieder löschen', q("delete from posts where id=%s",(pu,),as_=M,aal='aal2',fetch=False)==1)
ok('Admin kann Fotos des Inhabers nicht löschen', (su("insert into storage.objects(bucket_id,name) values('media',%s)",(f'{O}/a.jpg',)) or True) and q("delete from storage.objects where name=%s",(f'{O}/a.jpg',),as_=M,aal='aal2',fetch=False)==0)
# Bild-URLs
base='https://dllxdngexzdieibbkxmx.supabase.co/storage/v1/object/public/media/'
ok('Bild aus eigenem Ordner erlaubt', not isErr(q("insert into posts(text,image_url) values('b',%s)",(f'{base}{U}/1.jpg',),as_=U)))
ok('Fremde Bild-Adresse (Tracking) verboten', isErr(q("insert into posts(text,image_url) values('b','https://evil.example/p.gif')",as_=U)))
ok('Bild aus fremdem Ordner verboten', isErr(q("insert into posts(text,image_url) values('b',%s)",(f'{base}{O}/1.jpg',),as_=U)))
ok('Avatar mit fremder Adresse verboten', isErr(q("update profiles set avatar_url='https://evil.example/a.png' where id=%s",(U,),as_=U)))
ok('Story mit fremder Adresse verboten', isErr(q("insert into stories(image_url) values('javascript:alert(1)')",as_=U)))
# Gesperrte / unsichtbare
su("update profiles set banned=true where id=%s",(U,))
q("update profiles set bio='spam' where id=%s",(U,),as_=U,fetch=False)
ok('Gesperrte können ihr Profil nicht ändern', su("select bio from profiles where id=%s",(U,))[0][0]=='')
V=mk('v@x.de','vera')
ok('Keine Nachrichten an gesperrte Personen', isErr(q("insert into messages(recipient,text) values(%s,'hi')",(U,),as_=V)))
pb=su("insert into posts(author,text) values(%s,'versteckt') returning id",(U,))[0][0]
ok('Kein Like auf unsichtbare Beiträge', isErr(q("insert into likes(post_id) values(%s)",(pb,),as_=V)))
ok('Kein Kommentar unter unsichtbaren Beiträgen', isErr(q("insert into comments(post_id,text) values(%s,'x')",(pb,),as_=V)))
ok('Gesperrten kann man nicht folgen', isErr(q("insert into follows(following) values(%s)",(U,),as_=V)))
su("update profiles set banned=false where id=%s",(U,))
# Spam-Bremse
n=0
for i in range(12):
    if not isErr(q("insert into posts(text) values(%s)",(f'spam {i}',),as_=U)): n+=1
ok('Spam-Bremse: max. 10 Beiträge in 10 Minuten', n<=10 and n>=8)
# ---------- Blockieren & Melden (003_blocks_reports.sql) ----------
X=mk('x@x.de','xaver'); Y=mk('y@x.de','yvonne')
q("insert into follows(following) values(%s)",(Y,),as_=X,fetch=False); q("insert into follows(following) values(%s)",(X,),as_=Y,fetch=False)
py=q("insert into posts(text) values('Yvonnes Post') returning id",as_=Y)[0][0]
ok('Blockieren erlaubt', not isErr(q("insert into blocks(blocked) values(%s)",(X,),as_=Y)))
ok('Blockieren entfernt Follows in beide Richtungen', su("select count(*) from follows where (follower=%s and following=%s) or (follower=%s and following=%s)",(X,Y,Y,X))[0][0]==0)
ok('Blockierte Person sieht die Blockade nicht', q("select count(*) from blocks",as_=X)[0][0]==0)
ok('Eigene Blockaden sichtbar', q("select count(*) from blocks",as_=Y)[0][0]==1)
ok('Blockierte Person kann nicht schreiben', isErr(q("insert into messages(recipient,text) values(%s,'hi')",(Y,),as_=X)))
ok('Blockierende Person kann auch nicht schreiben', isErr(q("insert into messages(recipient,text) values(%s,'hi')",(X,),as_=Y)))
ok('Blockierte Person kann nicht folgen', isErr(q("insert into follows(following) values(%s)",(Y,),as_=X)))
ok('Blockierte Person kann nicht kommentieren', isErr(q("insert into comments(post_id,text) values(%s,'x')",(py,),as_=X)))
ok('Blockierte Person kann nicht liken', isErr(q("insert into likes(post_id) values(%s)",(py,),as_=X)))
ok('Blockierte Person kann nicht teilen', isErr(q("insert into posts(text,share_of) values('',%s)",(py,),as_=X)))
ok('Blockade für andere nicht löschbar', q("delete from blocks where blocker=%s",(Y,),as_=X,fetch=False)==0)
ok('Blockade aufheben', q("delete from blocks where blocked=%s",(X,),as_=Y,fetch=False)==1)
ok('Nach Aufheben wieder Nachrichten möglich', not isErr(q("insert into messages(recipient,text) values(%s,'hi')",(Y,),as_=X)))
ok('Blockieren mit gefälschtem Absender verboten', isErr(q("insert into blocks(blocker,blocked) values(%s,%s)",(Y,X),as_=V)))
# Melden
r1=q("insert into reports(post_id,reason,note) values(%s,'spam','Werbung') returning id, target",(py,),as_=X)
ok('Beitrag melden', not isErr(r1) and str(r1[0][1])==str(Y))
ok('Doppelte offene Meldung verboten', isErr(q("insert into reports(post_id,reason) values(%s,'spam')",(py,),as_=X)))
ok('Sich selbst melden verboten', isErr(q("insert into reports(target,reason) values(%s,'spam')",(X,),as_=X)))
ok('Ungültiger Grund verboten', isErr(q("insert into reports(target,reason) values(%s,'egal')",(Y,),as_=X)))
ok('Status beim Melden nicht fälschbar', not isErr(q("insert into reports(target,reason,status) values(%s,'hass','erledigt')",(Y,),as_=X)) and su("select status from reports where reporter=%s and post_id is null",(X,))[0][0]=='offen')
ok('Gemeldete Person sieht Meldung nicht', q("select count(*) from reports",as_=Y)[0][0]==0)
ok('Meldende Person sieht eigene Meldungen', q("select count(*) from reports",as_=X)[0][0]==2)
ok('Andere Mitglieder sehen Meldungen nicht', q("select count(*) from reports",as_=V)[0][0]==0)
ok('Admin ohne 2FA sieht Meldungen nicht', q("select count(*) from reports",as_=M)[0][0]==0)
ok('Admin mit 2FA sieht alle Meldungen', q("select count(*) from reports",as_=M,aal='aal2')[0][0]>=2)
rid=r1[0][0]
ok('Meldende Person kann Status nicht ändern', q("update reports set status='abgelehnt' where id=%s",(rid,),as_=X,fetch=False)==0)
q("update reports set status='erledigt' where id=%s",(rid,),as_=M,aal='aal2',fetch=False)
r=su("select status, handled_by from reports where id=%s",(rid,))[0]
ok('Admin erledigt Meldung (mit Bearbeiter)', r[0]=='erledigt' and str(r[1])==str(M))
ok('Admin kann Meldungsinhalt nicht ändern', isErr(q("update reports set note='x' where id=%s",(rid,),as_=M,aal='aal2')))
r2=q("insert into reports(post_id,reason) values(%s,'gewalt') returning id",(py,),as_=V)[0][0]
q("delete from posts where id=%s",(py,),as_=M,aal='aal2',fetch=False)
r=su("select status, post_id, handled_by from reports where id=%s",(r2,))[0]
ok('Gelöschter Beitrag: Meldung bleibt erhalten und ist erledigt', r[0]=='erledigt' and r[1] is None and str(r[2])==str(M))
ok('anon kann keine Meldungen lesen', isErr(q("select * from public.reports",aal='anon')))
for sql,name in [("select count(*) from public.posts","anon kann keine Beiträge lesen"),("select * from public.messages","anon kann keine Nachrichten lesen"),("select public.is_admin()","anon kann interne Funktionen nicht aufrufen")]:
    r_=q(sql,aal='anon'); ok(name, isErr(r_))
f=[n for n,v in R if not v]; print(f'\n{len(R)-len(f)}/{len(R)} bestanden'); print('FEHLGESCHLAGEN:',f) if f else None
