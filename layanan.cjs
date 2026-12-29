// Data WhatsApp disimpan terpisah dari inventaris.
const crypto=require('node:crypto')
const digest=s=>crypto.createHash('sha256').update(s).digest('hex')
const day=d=>new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Jakarta',day:'numeric',month:'numeric',year:'numeric'}).format(d).split('/').map(Number).join('/')
const parseDate=s=>String(s).match(/^(\d+)\/(\d+)\/(\d+)/)?.slice(1).map(Number).join('/')
const money=n=>'Rp'+Number(n).toLocaleString('id-ID')
const defaults={mode:"test",phones:[],enabled:true,public:false,alerts:false,greeting:'Halo, ada yang bisa kami bantu? 😊\nSelamat datang di *Jaya Sakti Abadi*.',joke:'Tanyakan ke Om Gemoy 😄',aliases:{}}
function setup({q,admin,owner,token,body,send,limited,waPhone,product}){
 let ready
 async function init(){
  if(!ready)ready=q('SELECT k FROM jsa_wa LIMIT 0').catch(e=>{if(e.code!=='ER_NO_SUCH_TABLE'&&!/no such table/.test(e.message))throw e; return q('CREATE TABLE IF NOT EXISTS jsa_wa (k VARCHAR(150) PRIMARY KEY, v MEDIUMTEXT NOT NULL, expiry BIGINT NOT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4')}).catch(e=>{ready=null;throw e})
  await ready
 }
 const get=async(k,f=null)=>{const [r]=await q('SELECT v FROM jsa_wa WHERE k=? AND expiry>?',[k,Date.now()]);return r?JSON.parse(r.v):f}
 const put=(k,v,ttl=3650*86400000)=>q('INSERT INTO jsa_wa (k,v,expiry) VALUES(?,?,?) ON DUPLICATE KEY UPDATE v=VALUES(v),expiry=VALUES(expiry)',[k,JSON.stringify(v),Date.now()+ttl])
 const remove=k=>q('DELETE FROM jsa_wa WHERE k=?',[k])
 const list=async prefix=>(await q('SELECT k,v FROM jsa_wa WHERE k LIKE ? AND expiry>? ORDER BY k DESC LIMIT 100',[prefix+':%',Date.now()])).map(r=>({key:r.k,...JSON.parse(r.v)}))
 const config=()=>get('config',defaults)
 const staff=()=>waPhone(process.env.JSA_ADMIN_PHONE)
 const boss=()=>waPhone(process.env.JSA_OWNER_PHONE)
 const allowed=(cfg,ph)=>ph&&(cfg.mode==='selected'?cfg.phones.includes(ph):cfg.public||ph===waPhone(process.env.JSA_TEST_PHONE))
 async function code(kind,phone,user=''){
  const value=crypto.randomBytes(8).toString('hex')
  await put('code:'+kind+':'+phone,{hash:digest(value),user},300000)
  return value
 }
 async function redeem(kind,ph,value){
  const k='code:'+kind+':'+ph, record=await get(k)
  if(!record||record.hash!==digest(String(value)))return null
  const result=await q('DELETE FROM jsa_wa WHERE k=? AND v=? AND expiry>?',[k,JSON.stringify(record),Date.now()])
  return result.affectedRows?record:null
 }
 async function member(ph){
  const user=await get('linked:'+ph)
  if(!user)return null
  const [row]=await q('SELECT username,phone FROM members WHERE active=1 AND username=?',[user])
  return row&&waPhone(row.phone)===ph?row.username:null
 }
 async function report(type){
  if(type==='stok')return low()
  const now=Date.now(),dates=new Set(Array.from({length:type==='laris'?7:1},(_,i)=>day(now-i*86400000)))
  const orders=(await q('SELECT id,date,total FROM orders')).filter(o=>dates.has(parseDate(o.date)))
  if(type==='omzet')return 'Omzet hari ini (WIB) '+money(orders.reduce((n,o)=>n+Number(o.total),0))+' • '+orders.length+' transaksi'
  if(!orders.length)return 'Belum ada penjualan dalam 7 hari.'
  const ids=new Set(orders.map(o=>String(o.id))),totals=new Map()
  for(const i of await q('SELECT order_id,name,qty_small,small_unit FROM order_items')){
   if(!ids.has(String(i.order_id)))continue
   const key=i.name+' ('+i.small_unit+')'; totals.set(key,(totals.get(key)||0)+Number(i.qty_small))
  }
  return 'Terlaris 7 hari • satuan kecil\n'+[...totals].sort((a,b)=>b[1]-a[1]).slice(0,8).map(([k,v])=>k+' • '+Number(v.toFixed(2))).join('\n')
 }
 async function low(){
  const rows=await q('SELECT name,stock_small,small_unit FROM products WHERE stock_small<=threshold_small ORDER BY stock_small,id LIMIT 10')
  return rows.length?'Stok menipis • maksimal 10 produk\n'+rows.map(r=>r.name+' • '+r.stock_small+' '+r.small_unit).join('\n'):'Tidak ada stok menipis.'
 }
 async function event(kind,id){
  if(!process.env.JSA_BOT_KEY)return
  await init()
  const cfg=await config()
  if(!cfg.enabled||!cfg.alerts)return
  const [o]=await q('SELECT id,account_username,member_phone FROM orders WHERE id=?',[id])
  if(!o)return
  const ph=kind==='new'?staff():waPhone(o.member_phone)
  if(!allowed(cfg,ph))return
  if(kind==='ready'&&(!(await get('opt:'+ph))||await member(ph)!==o.account_username))return
  await put('job:'+Date.now()+':'+kind+':'+id,{ph,id,kind},86400000)
 }
 async function poll(cfg){
  await q('DELETE FROM jsa_wa WHERE expiry<=?',[Date.now()])
  if(!cfg.enabled||!cfg.alerts)return []
  const jobs=[]
  for(const j of await list('job')){
   if(!allowed(cfg,j.ph))continue
   const [o]=await q('SELECT account_username,prepared FROM orders WHERE id=?',[j.id])
   if(!o){await remove(j.key);continue}
   if(j.kind==='ready'&&(!o.prepared||!await get('opt:'+j.ph)||await member(j.ph)!==o.account_username)){await remove(j.key);continue}
   if(j.kind==='new'&&j.ph!==staff())continue
   jobs.push({key:j.key,phone:j.ph,text:j.kind==='new'?'Pesanan baru #'+j.id+'. Buka dashboard JSA24.':'Pesanan #'+j.id+' sudah disiapkan. Terima kasih, Kak!'})
  }
  for(const w of await list('watch')){
   if(!allowed(cfg,w.ph))continue
   const [p]=await q('SELECT name,stock_small FROM products WHERE id=?',[w.id])
   if(p&&Number(p.stock_small)>=1)jobs.push({key:w.key,phone:w.ph,text:p.name+' tersedia kembali. Silakan cek stok terbaru di jsa1980.com.'})
  }
  const today=day(Date.now())
  if(allowed(cfg,boss())&&await get('lowday')!==today){
   const text=await low()
   if(text.startsWith('Stok'))jobs.push({key:'lowday',phone:boss(),text})
  }
  return jobs.slice(0,10)
 }
 async function route(req,res){
  const path=req.url.split('?')[0],ok=data=>send(res,200,{ok:true,...data}),fail=(error,status=400)=>send(res,status,{ok:false,error})
  if(req.method!=='POST')return fail('Gunakan POST.',405)
  if(path==='/api/wa/config'){
   if(!admin(req))return fail('Login admin diperlukan.',403)
   await init()
   const b=await body(req)
   if(b.clear===true)await q("DELETE FROM jsa_wa WHERE k LIKE 'miss:%'")
   if(b.save){
    const x=b.save,aliases=Object.create(null)
    if(typeof x.greeting!=='string'||!x.greeting.trim()||x.greeting.length>500||typeof x.joke!=='string'||x.joke.length>300)return fail('Periksa teks sapaan dan balasan.')
    for(const [alias,p] of Object.entries(x.aliases||{})){
     if(!/^[a-z0-9 ]{2,50}$/.test(alias)||!(+p.id>0))return fail('Istilah tidak valid.')
     const [row]=await q('SELECT name FROM products WHERE id=?',[p.id])
     if(!row)return fail('Produk tidak ditemukan untuk '+alias)
     aliases[alias]={name:row.name.trim(),id:Number(p.id)}
    }
    const mode=x.mode??(x.public?'public':'test')
    if(!['selected','test','public'].includes(mode))return fail('Mode tidak valid.')
    if(!Array.isArray(x.phones??[]))return fail('Daftar nomor tidak valid.')
    const phones=[...new Set((x.phones??[]).map(v=>typeof v==='string'&&/^(?:0|\+?62)8[0-9 ()-]+$/.test(v.trim())?waPhone(v):null))]
    if(phones.includes(null)||phones.length>100)return fail('Periksa nomor Indonesia. Maksimal 100 nomor.')
    if(mode==='selected'&&!phones.length)return fail('Tambahkan minimal satu nomor.')
    await put('config',{mode,phones,enabled:x.enabled===true,public:mode==='public',alerts:x.alerts===true,greeting:x.greeting.trim(),joke:x.joke.trim(),aliases})
   }
   return ok({config:await config(),misses:await list('miss'),last:await get('heartbeat'),configured:!!process.env.JSA_BOT_KEY})
  }
  if(path==='/api/wa/owner'){
   if(!owner(req))return fail('Login pemilik diperlukan.',403)
   if(!boss())return fail('JSA_OWNER_PHONE belum diatur.')
   await init();return ok({code:await code('owner',boss())})
  }
  if(path==='/api/wa/member'){
   if(!limited(req,'wa-link',8))return fail('Coba lagi nanti.',429)
   const b=await body(req)
   const [m]=await q('SELECT username,phone,password FROM members WHERE active=1 AND username=?',[String(b.username||'')])
   if(!m||!b.password||m.password!==b.password||!waPhone(m.phone))return fail('Periksa akun, kata sandi dan nomor terdaftar.',403)
   await init();return ok({code:await code('member',waPhone(m.phone),m.username)})
  }
  if(path!=='/api/wa/bot')return fail('Tidak tersedia.',404)
  const secret=process.env.JSA_BOT_KEY||'',candidate=Buffer.from(token(req))
  if(!/^[a-f0-9]{64}$/.test(secret)||candidate.length!==64||!crypto.timingSafeEqual(candidate,Buffer.from(secret)))return fail('Kunci tidak cocok.',403)
  await init()
  const b=await body(req),ph=waPhone(b.phone),cfg=await config()
  if(b.action==='config')return ok({config:cfg})
  if(b.action==='poll'){await put('heartbeat',Date.now(),86400000);const jobs=await poll(cfg);return ok({jobs:b.test?jobs.filter(j=>j.phone===waPhone(b.number)):jobs})}
  if(b.action==='ack'){
   if(b.key==='lowday')await put('lowday',day(Date.now()))
   else if(/^(job|watch):/.test(b.key))await remove(b.key)
   return ok({})
  }
  if(!ph)return fail('Nomor tidak valid.')
  if(b.action==='stop'){
   await remove('opt:'+ph);await remove('linked:'+ph)
   await q('DELETE FROM jsa_wa WHERE k LIKE ?',['watch:'+ph+':%'])
   return ok({text:'Notifikasi dihentikan dan tautan akun dilepas.'})
  }
  if(!cfg.enabled)return fail('Bot nonaktif.',403)
  if(b.action==='miss'){
   const text=String(b.text||'').replace(/\d{5,}/g,'…').slice(0,100)
   if(!/@|password|sandi|kode|token|alamat|https?:/i.test(text))await put('miss:'+digest(text),{text,time:Date.now()},7*86400000)
   return ok({})
  }
  if(b.action==='report'){
   if(ph!==boss()||!['stok','laris','omzet'].includes(b.type)||!await redeem('owner',ph,b.code))return fail('Nomor atau kode pemilik tidak sesuai.',403)
   return ok({text:await report(b.type)})
  }
  if(b.action==='link'){
   const proof=await redeem('member',ph,b.code)
   if(!proof)return fail('Kode tidak cocok atau kedaluwarsa.')
   await remove('opt:'+ph)
   await put('linked:'+ph,proof.user,30*86400000)
   return ok({text:'Akun terhubung 30 hari. Ketik ulangi pesanan, favorit, atau notifikasi siap.'})
  }
  if(b.action==='watch'){
   const [p]=await q('SELECT id,stock_small FROM products WHERE id=?',[b.id])
   if(!p||+p.stock_small>=1)return fail('Produk tersedia atau sudah berubah.')
   if(!cfg.alerts)return fail('Notifikasi belum diaktifkan toko.')
   await put('watch:'+ph+':'+p.id,{id:p.id,ph},30*86400000)
   return ok({text:'Saya kabari sekali jika tersedia dalam 30 hari. Ketik STOP untuk berhenti.'})
  }
  const user=await member(ph)
  if(!user)return fail('Buka jsa1980.com, login, lalu pilih Tautkan WhatsApp. Kirim kode sesuai petunjuk.')
  if(b.action==='opt'){
   if(!cfg.alerts)return fail('Notifikasi belum diaktifkan toko.')
   await put('opt:'+ph,true,30*86400000);return ok({text:'Notifikasi pesanan siap aktif. Ketik STOP untuk berhenti.'})
  }
  if(b.action==='repeat'){
   const [o]=await q('SELECT id FROM orders WHERE account_username=? ORDER BY id DESC LIMIT 1',[user])
   if(!o)return fail('Belum ada pesanan terdahulu.')
   const items=await q('SELECT product_id AS id,sale_type AS mode,display_qty AS qty,display_unit AS unit FROM order_items WHERE order_id=? ORDER BY id',[o.id])
   return ok({items})
  }
  if(b.action==='favorites'){
   const r=await q('SELECT i.name,COUNT(*) AS n FROM order_items i JOIN orders o ON o.id=i.order_id WHERE o.account_username=? GROUP BY i.name ORDER BY n DESC LIMIT 5',[user])
   return ok({text:r.length?'Sering dibeli\n'+r.map(i=>i.name).join('\n'):'Belum ada riwayat belanja.'})
  }
  return fail('Perintah belum tersedia.')
 }
 // Checkout hanya untuk sesi login web yang masih aktif.
 function sessionKey(req){
  const value=String(req.headers.cookie||'').match(/(?:^|; *)jsa_member_session=([a-f0-9]{64})(?:;|$)/)?.[1]
  return value?'session:'+digest(value):null
 }
 async function login(res,m){
  await init()
  const value=crypto.randomBytes(32).toString('hex')
  await put('session:'+digest(value),{username:m.username,phone:m.phone},30*86400000)
  res.setHeader('Set-Cookie','jsa_member_session='+value+'; Path=/api/; Max-Age=2592000; Secure; HttpOnly; SameSite=Strict')
 }
 async function current(req){
  const k=sessionKey(req)
  if(!k)return null
  await init()
  const data=await get(k)
  if(!data)return null
  const [m]=await q('SELECT * FROM members WHERE username=? AND active=1',[data.username])
  return m&&m.phone===data.phone?m:null
 }
 async function logout(req,res){
  const k=sessionKey(req)
  if(k){await init();await remove(k)}
  res.setHeader('Set-Cookie','jsa_member_session=; Path=/api/; Max-Age=0; Secure; HttpOnly; SameSite=Strict')
  return send(res,200,{ok:true})
 }
 return {event,route,login,current,logout}
}
module.exports={setup,day,parseDate}
