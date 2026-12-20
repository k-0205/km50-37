#!/usr/bin/env node
// Maison Noire Roulette shared Dragon Tiger dealer.
// Requires Node.js 22+ (built-in WebSocket). nos.lol is the only relay.
import { randomBytes, webcrypto } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const RELAY="wss://nos.lol", TAG="maison-noire-dt-global-v1", KIND=21001;
const PERIOD=12000, BET=7000, BACKFILL=100, DIR=dirname(fileURLToPath(import.meta.url));
const DATA=join(DIR,"data"), KEYFILE=join(DATA,"dealer-key.json"), STATEFILE=join(DATA,"dealer-state.json");
if(typeof WebSocket==="undefined")throw new Error("Node.js 22+ is required (global WebSocket missing).");
mkdirSync(DATA,{recursive:true,mode:0o700});
const crypto=webcrypto, FIELD=(1n<<256n)-(1n<<32n)-977n;
const ORDER=0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const G=[0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798n,0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8n];
const mod=(a,m)=>{const r=a%m;return r<0n?r+m:r};
function pow(a,n,m){let r=1n;a=mod(a,m);while(n){if(n&1n)r=mod(r*a,m);a=mod(a*a,m);n>>=1n}return r}
function add(a,b){if(!a)return b;if(!b)return a;let s;if(a[0]===b[0]){if(mod(a[1]+b[1],FIELD)===0n)return null;s=mod(3n*a[0]*a[0]*pow(2n*a[1],FIELD-2n,FIELD),FIELD)}else s=mod((b[1]-a[1])*pow(b[0]-a[0],FIELD-2n,FIELD),FIELD);const x=mod(s*s-a[0]-b[0],FIELD);return[x,mod(s*(a[0]-x)-a[1],FIELD)]}
function mul(n,p){let r=null;n=mod(n,ORDER);while(n){if(n&1n)r=add(r,p);p=add(p,p);n>>=1n}return r}
function b32(n){const a=new Uint8Array(32);for(let i=31;i>=0;i--){a[i]=Number(n&255n);n>>=8n}return a}
function bi(a){let n=0n;for(const x of a)n=n<<8n|BigInt(x);return n}
function cat(...a){const out=new Uint8Array(a.reduce((n,x)=>n+x.length,0));let p=0;for(const x of a){out.set(x,p);p+=x.length}return out}
const hex=a=>Buffer.from(a).toString("hex"), enc=s=>new TextEncoder().encode(s);
async function sha(a){return new Uint8Array(await crypto.subtle.digest("SHA-256",a))}
async function tagged(t,a){const h=await sha(enc(t));return sha(cat(h,h,a))}
function loadKey(){if(process.env.MN_DT_SECRET_KEY){const n=BigInt("0x"+process.env.MN_DT_SECRET_KEY.replace(/^0x/,"").trim());if(n<=0n||n>=ORDER)throw Error("MN_DT_SECRET_KEY out of range");return n}
if(existsSync(KEYFILE)){const n=BigInt("0x"+JSON.parse(readFileSync(KEYFILE,"utf8")).secretKey);if(n>0n&&n<ORDER)return n}
let n=0n;while(!n)n=bi(randomBytes(32))%ORDER;writeFileSync(KEYFILE,JSON.stringify({secretKey:hex(b32(n))},null,2),{mode:0o600});chmodSync(KEYFILE,0o600);console.log("[dealer] New private key saved locally:",KEYFILE);return n}
const secret=loadKey(),pubPoint=mul(secret,G),pubkey=hex(b32(pubPoint[0]));
let state={results:[]};try{state=JSON.parse(readFileSync(STATEFILE,"utf8"))||state}catch{}
const results=new Map((state.results||[]).filter(x=>Number.isSafeInteger(x.round)&&Array.isArray(x.cards)&&x.cards.length===2).map(x=>[x.round,x.cards]));
const publishing=new Set(),acks=new Map();let ws=null,sub="",ready=false,backfillRunning=false,retryTimer=null;
function persist(){const rows=Array.from(results.entries()).sort((a,b)=>a[0]-b[0]).slice(-1000).map(([round,cards])=>({round,cards}));writeFileSync(STATEFILE,JSON.stringify({results:rows},null,2),{mode:0o600})}
function drawCards(){const deck=[];for(let suit=0;suit<4;suit++)for(let rank=1;rank<=13;rank++)deck.push({rank,suit});for(let i=51;i>0;i--){const j=randomBytes(4).readUInt32BE(0)%(i+1);[deck[i],deck[j]]=[deck[j],deck[i]]}return[deck[0],deck[1]]}
async function sign(content,round){const at=Math.floor(Date.now()/1000),tags=[["t",TAG],["r",String(round)]],m=await sha(enc(JSON.stringify([0,pubkey,at,KIND,tags,content]))),Q=pubPoint,d=Q[1]&1n?ORDER-secret:secret,aux=randomBytes(32),t=b32(d),ah=await tagged("BIP0340/aux",aux);for(let i=0;i<32;i++)t[i]^=ah[i];const k0=bi(await tagged("BIP0340/nonce",cat(t,b32(Q[0]),m)))%ORDER;if(!k0)throw Error("BIP340 nonce zero");const R=mul(k0,G),k=R[1]&1n?ORDER-k0:k0,e=bi(await tagged("BIP0340/challenge",cat(b32(R[0]),b32(Q[0]),m)))%ORDER;return{id:hex(m),pubkey,created_at:at,kind:KIND,tags,content,sig:hex(cat(b32(R[0]),b32(mod(k+e*d,ORDER))))}}
function ack(id){return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{acks.delete(id);reject(Error("Nostr ACK timeout"))},8000);acks.set(id,{resolve,reject,timer})})}
async function publish(round,cards){if(!ready||results.has(round)||publishing.has(round))return;publishing.add(round);try{const content=JSON.stringify({app:"mn-dt-global",v:1,type:"result",round,cards,nonce:hex(randomBytes(16)),dealer:"mn-dt-v1"}),event=await sign(content,round),accepted=ack(event.id);ws.send(JSON.stringify(["EVENT",event]));await accepted;results.set(round,cards);persist();console.log("[dealer] Round",round,"published")}catch(e){console.error("[dealer] Round",round,"failed:",e.message)}finally{publishing.delete(round)}}
function onEvent(ev){if(!ev||ev.kind!==KIND||!ev.tags?.some(t=>t[0]==="t"&&t[1]===TAG))return;let d;try{d=JSON.parse(ev.content)}catch{return}if(d?.app==="mn-dt-global"&&d.v===1&&d.type==="result"&&Number.isSafeInteger(d.round)&&Array.isArray(d.cards)&&d.cards.length===2)results.set(d.round,d.cards)}
function message(raw){let m;try{m=JSON.parse(typeof raw==="string"?raw:raw.toString())}catch{return}if(!Array.isArray(m))return;
if(m[0]==="EVENT"&&m[1]===sub)onEvent(m[2]);
else if(m[0]==="EOSE"&&m[1]===sub){ready=true;console.log("[dealer] Synced with nos.lol. Public key:",pubkey);backfill();}
else if(m[0]==="OK"){const p=acks.get(m[1]);if(p){clearTimeout(p.timer);acks.delete(m[1]);m[2]?p.resolve(true):p.reject(Error(String(m[3]||"relay rejected")))}}
else if(m[0]==="NOTICE")console.warn("[dealer] Relay notice:",m[1])}
async function backfill(){if(backfillRunning)return;backfillRunning=true;const now=Date.now(),cur=Math.floor(now/PERIOD),start=Math.max(0,cur-BACKFILL);for(let r=start;r<cur;r++){if(!results.has(r))await publish(r,drawCards());await new Promise(ok=>setTimeout(ok,120))}if(now%PERIOD>=BET)await publish(cur,drawCards());backfillRunning=false}
async function tick(){if(!ready||!ws||ws.readyState!==WebSocket.OPEN)return;const now=Date.now(),r=Math.floor(now/PERIOD);if(now%PERIOD>=BET)await publish(r,drawCards())}
function reconnect(){if(retryTimer)return;retryTimer=setTimeout(()=>{retryTimer=null;connect()},3000)}
function connect(){if(ws&&(ws.readyState===WebSocket.OPEN||ws.readyState===WebSocket.CONNECTING))return;ready=false;try{ws=new WebSocket(RELAY)}catch(e){console.error("[dealer] Socket error:",e.message);reconnect();return}
ws.onopen=()=>{sub="mn-dt-dealer-"+hex(randomBytes(8));ws.send(JSON.stringify(["REQ",sub,{kinds:[KIND],"#t":[TAG],since:Math.floor(Date.now()/1000)-172800,limit:5000}]));console.log("[dealer] Connected:",RELAY)};
ws.onmessage=e=>message(e.data);ws.onerror=()=>console.error("[dealer] Relay socket error");
ws.onclose=()=>{ready=false;for(const [id,p] of acks){clearTimeout(p.timer);p.reject(Error("relay disconnected"));acks.delete(id)}console.warn("[dealer] Disconnected; reconnecting.");reconnect()}}
process.on("SIGINT",()=>{console.log("[dealer] stopping");try{ws?.close()}catch{}process.exit(0)});
process.on("SIGTERM",()=>{console.log("[dealer] stopping");try{ws?.close()}catch{}process.exit(0)});
console.log("[dealer] Always-on Dragon Tiger starting. Cycle 12s / betting 7s.");
connect();setInterval(tick,250);
