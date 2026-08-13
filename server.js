require('dotenv').config();
const express = require('express');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const cookieParser = require('cookie-parser');
const multer = require('multer');
const csv = require('csv-parser');
const PDFParser = require('pdf2json');
const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');
const http = require('http');
const crypto = require('crypto');
const { makeWASocket, useMultiFileAuthState, DisconnectReason } = require('@whiskeysockets/baileys');
const pino = require('pino');
const qrcode = require('qrcode');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'crm-secret-2024';
const ADMIN_USER = process.env.ADMIN_USER || 'admin';
const ADMIN_PASS = process.env.ADMIN_PASS || 'admin123';

const PLANS = {
  basic: { name: 'Basic', price: 50000, duration: 30 },
  enterprise: { name: 'Enterprise', price: 500000, duration: 365 }
};

['uploads','backups','sessions','public','logs'].forEach(d => { const p=path.join(__dirname,d); if(!fs.existsSync(p)) fs.mkdirSync(p,{recursive:true}); });

const USERS_PATH=path.join(__dirname,'users.json');
const LOG_PATH=path.join(__dirname,'logs','server.log');

if(!fs.existsSync(USERS_PATH)){
  const u={id:1,username:ADMIN_USER,password:bcrypt.hashSync(ADMIN_PASS,10),role:'admin',plan:'enterprise',planActive:true,planExpiry:null,created_at:new Date().toISOString()};
  fs.writeFileSync(USERS_PATH,JSON.stringify([u],null,2),'utf8');
}

const activityLogs = [];

function log(msg){const line='['+new Date().toLocaleTimeString('id-ID')+'] '+msg;console.log(msg);try{fs.appendFileSync(LOG_PATH,line+'\n');}catch(e){}}
function addActivity(type,message){activityLogs.unshift({time:new Date().toLocaleTimeString('id-ID'),type,message});if(activityLogs.length>50)activityLogs.pop();broadcastAll({type:'log',log:{time:new Date().toLocaleTimeString('id-ID'),type,message}});}

function readUsers(){try{return JSON.parse(fs.readFileSync(USERS_PATH,'utf8'));}catch(e){return[];}}
function writeUsers(data){fs.writeFileSync(USERS_PATH,JSON.stringify(data,null,2),'utf8');}

function getDBPath(userId){return path.join(__dirname,'sessions','user_'+userId+'_data.json');}
function readDB(userId){try{return JSON.parse(fs.readFileSync(getDBPath(userId),'utf8'));}catch(e){return[];}}
function writeDB(userId,data){const tmp=getDBPath(userId)+'.tmp';fs.writeFileSync(tmp,JSON.stringify(data,null,2),'utf8');fs.renameSync(tmp,getDBPath(userId));}
function getAuthPath(userId){const p=path.join(__dirname,'sessions','auth_user_'+userId);if(!fs.existsSync(p))fs.mkdirSync(p,{recursive:true});return p;}

function sanitize(str,max=100){return String(str||'').replace(/[<>$`]/g,'').trim().substring(0,max);}
function normalizePhone(p){if(!p)return'';let c=p.toString().replace(/[^\d+]/g,'');if(c.startsWith('+'))c=c.substring(1);if(c.startsWith('0'))c='62'+c.substring(1);else if(c.startsWith('8'))c='62'+c;return c.substring(0,15);}
function normalizeDate(d){if(!d)return'';const m={jan:'01',feb:'02',mar:'03',apr:'04',mei:'05',jun:'06',jul:'07',agu:'08',sep:'09',okt:'10',nov:'11',des:'12'};let x=d.match(/(\d{1,2})[-\/]([A-Za-z]{3,})[-\/](\d{4})/i);if(x){const mo=m[x[2].toLowerCase()];if(mo)return x[3]+'-'+mo+'-'+x[1].padStart(2,'0');}x=d.match(/(\d{1,2})[-\/](\d{1,2})[-\/](\d{4})/);if(x)return x[3]+'-'+x[2].padStart(2,'0')+'-'+x[1].padStart(2,'0');return d;}
function generateToken(){const chars='ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';let v='';for(let i=0;i<16;i++)v+=chars.charAt(crypto.randomInt(chars.length));return v.match(/.{1,4}/g).join('-');}
function analyzeError(e){const msg=(e.message||'').toLowerCase();if(msg.includes('not-authorized'))return{type:'BLOCKED',message:'Diblokir'};if(msg.includes('not a valid'))return{type:'INVALID_NUMBER',message:'Nomor tidak terdaftar'};return{type:'UNKNOWN',message:e.message};}

function parsePDF(fp){return new Promise((resolve,reject)=>{const p=new PDFParser(null,1);p.on('pdfParser_dataError',()=>reject(new Error('PDF tidak dapat dibaca')));p.on('pdfParser_dataReady',(pdfData)=>{try{let text='';(pdfData?.Pages||[]).forEach(page=>{(page.Texts||[]).forEach(t=>{if(t.R?.[0]?.T)text+=decodeURIComponent(t.R[0].T)+' ';});});text=text.replace(/\s+/g,' ').trim();if(!text)return reject(new Error('Tidak ada text'));const results=[];const p1=/TGL\s*J\.?\s*TEMPO\s*:\s*(\d{1,2}[-\/][A-Za-z]{3}[-\/]\d{4})\s+([HS]\d{3,})\s+(.+?)\s+(08\d{8,11}|\+?62\d{8,11})/gi;let m;while((m=p1.exec(text))!==null)results.push({nama:m[3].trim(),no_hp:normalizePhone(m[4]),no_kontrak:m[2].trim().toUpperCase(),jatuh_tempo:normalizeDate(m[1]),lokasi:'',op:''});if(!results.length){const lines=text.split(/[\n\r]+/).filter(l=>l.trim());for(let i=0;i<lines.length;i++){if(/LOKASI|SPK|TGL/i.test(lines[i])){for(let j=i+1;j<lines.length;j++){const parts=lines[j].trim().split(/\s+/);if(parts.length<5)continue;let idx=0,lokasi='',spk='',dps=[],tel='';if(parts[idx]&&!/^\d/.test(parts[idx])&&!/^[HS]/i.test(parts[idx])){lokasi=parts[idx];idx++;}if(idx<parts.length&&/^[HS]\d+$/i.test(parts[idx])){spk=parts[idx].toUpperCase();idx++;}if(idx<parts.length&&/^\d{1,2}$/.test(parts[idx])){dps.push(parts[idx]);idx++;if(idx<parts.length&&/^[A-Za-z]{3}$/i.test(parts[idx])){dps.push(parts[idx]);idx++;if(idx<parts.length&&/^\d{4}$/.test(parts[idx]))dps.push(parts[idx]);idx++;}}while(idx<parts.length&&/[\d-]/.test(parts[idx])){tel+=parts[idx];idx++;}if(spk&&tel&&dps.length===3)results.push({nama:'',no_hp:normalizePhone(tel),no_kontrak:spk,jatuh_tempo:normalizeDate(dps.join('-')),lokasi,op:'--'});}break;}}}if(!results.length){const contracts=text.match(/[HS]\d{3,}/gi)||[];const phones=text.match(/0\d{9,12}|\+?62\d{9,12}/g)||[];const dates=text.match(/\d{1,2}[-\/][A-Za-z]{3}[-\/]\d{4}/g)||[];for(let i=0;i<Math.max(contracts.length,phones.length);i++){if(i<contracts.length&&i<phones.length){const ci=text.indexOf(contracts[i]),pi=text.indexOf(phones[i],ci);const nama=ci>=0&&pi>ci?text.substring(ci+contracts[i].length,pi).replace(/[^a-zA-Z\s.]/g,'').trim():'Nasabah '+(i+1);results.push({nama,no_hp:normalizePhone(phones[i]),no_kontrak:contracts[i].toUpperCase(),jatuh_tempo:normalizeDate(dates[i]||''),lokasi:'',op:''});}}}resolve(results);}catch(e){reject(e);}});p.loadPDF(fp);});}

const app=express();
const server=http.createServer(app);
const wss=new WebSocket.Server({server});

app.use(helmet({contentSecurityPolicy:{directives:{defaultSrc:["'self'"],scriptSrc:["'self'","'unsafe-inline'","'unsafe-eval'","cdn.tailwindcss.com","cdn.jsdelivr.net","cdnjs.cloudflare.com"],styleSrc:["'self'","'unsafe-inline'","cdnjs.cloudflare.com"],imgSrc:["'self'","data:","blob:"],connectSrc:["'self'","ws:","wss:"],fontSrc:["'self'","cdnjs.cloudflare.com"]}},crossOriginEmbedderPolicy:false}));
app.use(express.json({limit:'10mb'}));
app.use(express.urlencoded({extended:true,limit:'10mb'}));
app.use(cookieParser());
app.use(express.static('public'));

const storage=multer.diskStorage({destination:(req,file,cb)=>cb(null,'uploads/'),filename:(req,file,cb)=>cb(null,Date.now()+'-'+file.originalname.replace(/[^a-zA-Z0-9._-]/g,'_'))});
const upload=multer({storage,limits:{fileSize:10*1024*1024}});

// ============ MULTI-TENANT WA ============
const waSessions = {};
const wsClients = new Set();

wss.on('connection',(ws,req)=>{
  ws.userId = null;
  wsClients.add(ws);
  ws.on('close',()=>wsClients.delete(ws));
  ws.on('message',(data)=>{
    try{const msg=JSON.parse(data);if(msg.type==='register')ws.userId=msg.userId;}catch(e){}
  });
});

function broadcastAll(data){const msg=JSON.stringify(data);wsClients.forEach(c=>{try{if(c.readyState===WebSocket.OPEN)c.send(msg);}catch(e){wsClients.delete(c);}});}
function broadcastToUser(userId,data){const msg=JSON.stringify(data);wsClients.forEach(c=>{try{if(c.readyState===WebSocket.OPEN&&c.userId===String(userId))c.send(msg);}catch(e){wsClients.delete(c);}});}

async function connectWA(userId){
  const key=String(userId);
  if(waSessions[key]?.isReconnecting)return;
  if(!waSessions[key])waSessions[key]={sock:null,isConnected:false,qrCodeData:null,isReconnecting:false};
  const session=waSessions[key];
  session.isReconnecting=true;
  try{
    addActivity('info','🔄 User #'+userId+' connect WA...');
    broadcastToUser(userId,{type:'wa_status',status:'connecting'});
    const authFolder=getAuthPath(userId);
    const{state,saveCreds}=await useMultiFileAuthState(authFolder);
    session.sock=makeWASocket({auth:state,logger:pino({level:'silent'}),printQRInTerminal:false,browser:['CRM-U'+userId,'Chrome','2.0'],markOnlineOnConnect:false,syncFullHistory:false});
    session.sock.ev.on('connection.update',async(update)=>{
      const{connection,qr}=update;
      if(qr){try{session.qrCodeData=await qrcode.toDataURL(qr);broadcastToUser(userId,{type:'qr',qr:session.qrCodeData});broadcastToUser(userId,{type:'wa_status',status:'waiting_qr'});addActivity('info','📱 QR User #'+userId);}catch(e){}session.isConnected=false;}
      if(connection==='open'){session.isConnected=true;session.qrCodeData=null;session.isReconnecting=false;broadcastToUser(userId,{type:'wa_status',status:'connected'});broadcastToUser(userId,{type:'qr_clear'});addActivity('success','✅ User #'+userId+' Connected!');}
      if(connection==='close'){session.isConnected=false;session.isReconnecting=false;broadcastToUser(userId,{type:'wa_status',status:'disconnected'});setTimeout(()=>connectWA(userId),5000);}
    });
    session.sock.ev.on('creds.update',saveCreds);
  }catch(e){session.isReconnecting=false;setTimeout(()=>connectWA(userId),10000);}
}

// ============ AUTH ============
app.post('/api/auth/login',(req,res)=>{
  const{username,password}=req.body;
  const users=readUsers();
  const user=users.find(u=>u.username===username);
  if(!user||!bcrypt.compareSync(password,user.password))return res.status(401).json({success:false,message:'Username atau password salah'});
  const token=jwt.sign({id:user.id,username:user.username,role:user.role},JWT_SECRET,{expiresIn:'24h'});
  addActivity('success','🔐 Login: '+username);
  res.json({success:true,token,user:{id:user.id,username:user.username,role:user.role,plan:user.plan,planActive:user.planActive,planExpiry:user.planExpiry}});
});

function authMiddleware(req,res,next){
  if(req.path==='/api/auth/login')return next();
  const token=(req.headers.authorization||'').replace('Bearer ','');
  if(!token){if(req.path==='/'||req.path.endsWith('.html')||req.path.endsWith('.js')||req.path.endsWith('.css'))return next();return res.status(401).json({success:false,message:'Silakan login'});}
  try{const d=jwt.verify(token,JWT_SECRET);const users=readUsers();const user=users.find(u=>u.id===d.id);if(!user)return res.status(401).json({success:false});req.user=user;next();}catch(e){return res.status(401).json({success:false,message:'Sesi berakhir'});}
}

app.use('/api',authMiddleware);
app.get('/api/auth/me',(req,res)=>{res.json({success:true,user:{id:req.user.id,username:req.user.username,role:req.user.role,plan:req.user.plan,planActive:req.user.planActive,planExpiry:req.user.planExpiry}});});

// ============ USERS (ADMIN) ============
app.get('/api/users',(req,res)=>{if(req.user?.role!=='admin')return res.status(403).json({success:false});const users=readUsers().map(u=>({id:u.id,username:u.username,role:u.role,plan:u.plan,planActive:u.planActive,planExpiry:u.planExpiry}));res.json({success:true,data:users});});
app.post('/api/users',(req,res)=>{
  if(req.user?.role!=='admin')return res.status(403).json({success:false});
  const{username,password,plan,planActive}=req.body;
  if(!username||!password)return res.status(400).json({success:false,message:'Username dan password diperlukan'});
  const users=readUsers();
  if(users.find(u=>u.username===username))return res.status(400).json({success:false,message:'Username sudah dipakai'});
  const id=users.length>0?Math.max(...users.map(u=>u.id))+1:1;
  const newUser={id,username:sanitize(username,50),password:bcrypt.hashSync(password,10),role:'user',plan:plan||'basic',planActive:planActive||false,planExpiry:null,created_at:new Date().toISOString()};
  users.push(newUser);writeUsers(users);
  addActivity('success','👤 User baru: '+username);
  res.json({success:true,data:{id:newUser.id,username:newUser.username}});
});
app.put('/api/users/:id',(req,res)=>{
  if(req.user?.role!=='admin')return res.status(403).json({success:false});
  const users=readUsers();
  const idx=users.findIndex(u=>u.id===parseInt(req.params.id));
  if(idx===-1)return res.status(404).json({success:false});
  if(req.body.password)users[idx].password=bcrypt.hashSync(req.body.password,10);
  if(req.body.plan)users[idx].plan=req.body.plan;
  if(req.body.planActive!==undefined)users[idx].planActive=req.body.planActive;
  writeUsers(users);res.json({success:true});
});
app.delete('/api/users/:id',(req,res)=>{
  if(req.user?.role!=='admin')return res.status(403).json({success:false});
  if(parseInt(req.params.id)===1)return res.status(400).json({success:false,message:'Admin utama tidak bisa dihapus'});
  writeUsers(readUsers().filter(u=>u.id!==parseInt(req.params.id)));
  res.json({success:true});
});

// ============ NASABAH (PER USER) ============
app.get('/api/nasabah',(req,res)=>{res.json({success:true,data:readDB(req.user.id)});});
app.get('/api/nasabah/stats',(req,res)=>{const db=readDB(req.user.id);const t=new Date().toISOString().split('T')[0];res.json({success:true,data:{total:db.length,sudah:db.filter(n=>n.status==='Sudah').length,belum:db.filter(n=>n.status==='Belum').length,hariIni:db.filter(n=>n.jatuh_tempo===t).length,error:db.filter(n=>n.send_error).length}});});
app.post('/api/nasabah',(req,res)=>{
  const db=readDB(req.user.id);
  const id=db.length>0?Math.max(...db.map(n=>n.id))+1:1;
  const n={id,nama:sanitize(req.body.nama),no_hp:normalizePhone(req.body.no_hp),no_kontrak:sanitize(req.body.no_kontrak,50).toUpperCase(),jatuh_tempo:req.body.jatuh_tempo||'',status:'Belum',last_followup:null,riwayat:[],lokasi:sanitize(req.body.lokasi||''),no_hp_status:'unchecked',send_error:null,created_at:new Date().toISOString(),updated_at:new Date().toISOString()};
  db.push(n);writeDB(req.user.id,db);
  addActivity('success','➕ User #'+req.user.id+' tambah: '+n.nama);
  res.json({success:true,data:n});
});
app.put('/api/nasabah/:id',(req,res)=>{
  const db=readDB(req.user.id);
  const idx=db.findIndex(n=>n.id===parseInt(req.params.id));
  if(idx===-1)return res.status(404).json({success:false});
  db[idx]={...db[idx],nama:sanitize(req.body.nama||db[idx].nama),no_hp:normalizePhone(req.body.no_hp||db[idx].no_hp),no_kontrak:sanitize(req.body.no_kontrak||db[idx].no_kontrak,50).toUpperCase(),jatuh_tempo:req.body.jatuh_tempo||db[idx].jatuh_tempo,updated_at:new Date().toISOString()};
  writeDB(req.user.id,db);res.json({success:true});
});
app.delete('/api/nasabah/:id',(req,res)=>{
  writeDB(req.user.id,readDB(req.user.id).filter(n=>n.id!==parseInt(req.params.id)));
  res.json({success:true});
});
// HAPUS SEMUA NASABAH
app.delete('/api/nasabah',(req,res)=>{
  writeDB(req.user.id,[]);
  addActivity('error','🗑 User #'+req.user.id+' hapus SEMUA nasabah');
  res.json({success:true,message:'Semua nasabah dihapus!'});
});

// ============ IMPORT ============
app.post('/api/import/pdf',upload.single('file'),async(req,res)=>{
  try{
    if(!req.file)return res.status(400).json({success:false,message:'File tidak ada'});
    const results=await parsePDF(req.file.path);
    try{fs.unlinkSync(req.file.path);}catch(e){}
    const db=readDB(req.user.id);const dup=[],val=[];
    results.forEach(r=>{const exist=db.find(d=>(r.no_kontrak&&d.no_kontrak===r.no_kontrak)||(r.no_hp&&d.no_hp===r.no_hp));exist?dup.push({new:r}):val.push(r);});
    res.json({success:true,preview:{total:results.length,valid:val.length,invalid:0,duplicate:dup.length,data:[...val,...dup.map(d=>({...d.new,_duplicate:true}))]}});
  }catch(e){res.status(500).json({success:false,message:e.message});}
});
app.post('/api/import/csv',upload.single('file'),(req,res)=>{
  if(!req.file)return res.status(400).json({success:false});
  const results=[];
  fs.createReadStream(req.file.path).pipe(csv()).on('data',d=>{const nama=d.nama||d.Nama||'',hp=d.no_hp||d.Telepon||'',kontrak=d.no_kontrak||d.SPK||'',tgl=d.jatuh_tempo||d['TGL J.TEMPO']||'';if(nama||hp||kontrak)results.push({nama,no_hp:normalizePhone(hp),no_kontrak:kontrak,jatuh_tempo:normalizeDate(tgl)});}).on('end',()=>{
    try{fs.unlinkSync(req.file.path);}catch(e){}
    const db=readDB(req.user.id);const dup=[],val=[];
    results.forEach(r=>{const exist=db.find(d=>(r.no_kontrak&&d.no_kontrak===r.no_kontrak)||(r.no_hp&&d.no_hp===r.no_hp));exist?dup.push({new:r}):val.push(r);});
    res.json({success:true,preview:{total:results.length,valid:val.length,invalid:0,duplicate:dup.length,data:[...val,...dup.map(d=>({...d.new,_duplicate:true}))]}});
  });
});
app.post('/api/import/confirm',(req,res)=>{
  const data=(req.body.data||[]).filter(d=>d._checked!==false);
  if(!data.length)return res.json({success:false});
  const db=readDB(req.user.id);
  let id=db.length>0?Math.max(...db.map(n=>n.id)):0;
  data.forEach(d=>{id++;db.push({id,nama:d.nama||'',no_hp:d.no_hp||'',no_kontrak:d.no_kontrak||'',jatuh_tempo:d.jatuh_tempo||'',status:'Belum',last_followup:null,riwayat:[],lokasi:'',no_hp_status:'unchecked',send_error:null,created_at:new Date().toISOString(),updated_at:new Date().toISOString()});});
  writeDB(req.user.id,db);res.json({success:true,imported:data.length});
});

// ============ EXPORT ============
app.get('/api/export/csv',(req,res)=>{
  const db=readDB(req.user.id);
  let csv='\uFEFFid,nama,no_hp,no_kontrak,jatuh_tempo,status\n';
  db.forEach(n=>csv+='"'+[n.id,n.nama,n.no_hp,n.no_kontrak,n.jatuh_tempo,n.status].join('","')+'"\n');
  res.setHeader('Content-Type','text/csv;charset=utf-8');
  res.setHeader('Content-Disposition','attachment;filename=nasabah_user'+req.user.id+'.csv');
  res.send(csv);
});

// ============ WHATSAPP (PER USER) ============
app.get('/api/whatsapp/status',(req,res)=>{
  const session=waSessions[String(req.user.id)];
  res.json({success:true,connected:session?.isConnected||false,hasQR:!!session?.qrCodeData});
});
app.post('/api/whatsapp/connect',(req,res)=>{
  connectWA(req.user.id);
  res.json({success:true,message:'QR akan muncul di browser'});
});
app.post('/api/whatsapp/logout',async(req,res)=>{
  const session=waSessions[String(req.user.id)];
  if(session?.sock){try{await session.sock.logout();}catch(e){}session.sock=null;session.isConnected=false;session.qrCodeData=null;}
  broadcastToUser(req.user.id,{type:'wa_status',status:'logged_out'});
  broadcastToUser(req.user.id,{type:'qr_clear'});
  res.json({success:true});
});

// ============ SEND ============
app.post('/api/send',async(req,res)=>{
  try{
    const session=waSessions[String(req.user.id)];
    if(!session?.isConnected)return res.status(400).json({success:false,message:'WhatsApp Anda belum terhubung. Scan QR dulu.'});
    const db=readDB(req.user.id);
    const n=db.find(x=>x.id===parseInt(req.body.nasabahId));
    if(!n)return res.status(404).json({success:false});
    const msg=(req.body.template||'Halo {nama}, kontrak {no_kontrak} jatuh tempo {jatuh_tempo}.').replace(/\{(\w+)\}/g,(_,k)=>n[k]||'');
    try{
      await session.sock.sendMessage(n.no_hp+'@s.whatsapp.net',{text:msg});
      const idx=db.findIndex(x=>x.id===n.id);
      db[idx].status='Sudah';db[idx].last_followup=new Date().toISOString();db[idx].send_error=null;
      db[idx].riwayat.push({tanggal:new Date().toISOString(),status:'success'});
      writeDB(req.user.id,db);
      addActivity('success','📤 User #'+req.user.id+' kirim ke '+n.nama);
      res.json({success:true,message:'Terkirim ke '+n.nama});
    }catch(e){
      const err=analyzeError(e);
      const idx=db.findIndex(x=>x.id===n.id);
      db[idx].send_error=err.type;db[idx].error_message=err.message;
      writeDB(req.user.id,db);
      res.json({success:false,message:err.message});
    }
  }catch(e){res.status(500).json({success:false});}
});

app.get('/api/logs',(req,res)=>{res.json({success:true,data:activityLogs});});

app.get('/',(req,res)=>res.sendFile(path.join(__dirname,'public','index.html')));
app.use((req,res)=>{if(req.path.startsWith('/api/'))res.status(404).json({success:false});else res.sendFile(path.join(__dirname,'public','index.html'));});

server.listen(PORT,()=>{
  log('══════════════════════════════');
  log('  CRM v12 MULTI-TENANT');
  log('  http://localhost:'+PORT);
  log('  Setiap user punya WhatsApp sendiri');
  log('══════════════════════════════');
});
