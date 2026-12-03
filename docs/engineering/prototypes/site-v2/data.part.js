const $=(s,r=document)=>r.querySelector(s),$$=(s,r=document)=>[...r.querySelectorAll(s)];
const RM=matchMedia('(prefers-reduced-motion: reduce)').matches;
const esc=s=>String(s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const fmt=n=>n.toLocaleString('en-US');

const LAMPS=[
 "<circle cx='120' cy='92' r='52' fill='#e8edf3' stroke='#b9c3cf' stroke-width='6'/><circle cx='120' cy='92' r='36' fill='#fffbe6'/>",
 "<rect x='52' y='52' width='136' height='84' rx='6' fill='#f4f7fb' stroke='#8d9aab' stroke-width='5' transform='skewX(-12)'/>",
 "<rect x='112' y='40' width='8' height='70' fill='#1f2a3a'/><path d='M96 52l52-22 10 22-52 18z' fill='#1f2a3a'/><rect x='86' y='112' width='60' height='10' rx='5' fill='#1f2a3a'/>",
 "<rect x='102' y='30' width='36' height='104' rx='8' fill='#1f2a3a'/><rect x='110' y='44' width='20' height='10' rx='3' fill='#ffd75a'/><rect x='110' y='112' width='20' height='10' rx='3' fill='#ffd75a'/>",
 "<path d='M120 36c-26 0-44 18-44 42 0 16 9 26 18 34 5 5 6 10 6 16h40c0-6 1-11 6-16 9-8 18-18 18-34 0-24-18-42-44-42z' fill='#fffbe6' stroke='#c9b46a' stroke-width='4'/><rect x='100' y='130' width='40' height='16' rx='3' fill='#8d9aab'/>",
 "<rect x='64' y='48' width='112' height='76' rx='8' fill='#334155'/><rect x='74' y='58' width='92' height='56' rx='4' fill='#fff6c9'/><rect x='114' y='124' width='12' height='24' fill='#334155'/>",
 "<path d='M40 120c30-40 60 20 90-20s60 10 70-10' fill='none' stroke='#1f2a3a' stroke-width='10' stroke-linecap='round'/><path d='M40 120c30-40 60 20 90-20s60 10 70-10' fill='none' stroke='#ffd75a' stroke-width='4' stroke-dasharray='2 8' stroke-linecap='round'/>",
 "<path d='M80 60h80l18 60H62z' fill='#475569'/><ellipse cx='120' cy='120' rx='58' ry='10' fill='#ffd75a'/><rect x='116' y='26' width='8' height='34' fill='#1f2a3a'/>"];
let artN=0;
const art=(k,alt='')=>{const id='g'+(artN++);return `<svg viewBox='0 0 240 180' role='img' aria-label='${esc(alt)}' preserveAspectRatio='xMidYMid slice'><defs><linearGradient id='${id}' x1='0' y1='0' x2='1' y2='1'><stop offset='0' stop-color='#fff8dc'/><stop offset='1' stop-color='#fde49b'/></linearGradient></defs><rect width='240' height='180' fill='url(#${id})'/><ellipse cx='120' cy='160' rx='70' ry='8' fill='#000' opacity='.08'/>${LAMPS[k%LAMPS.length]}</svg>`};
const photo=(a,b,label='')=>`<svg viewBox='0 0 320 200' preserveAspectRatio='xMidYMid slice' role='img' aria-label='${esc(label)}'><rect width='320' height='200' fill='${a}'/><path d='M0 150 80 90l60 40 70-60 110 80v50H0z' fill='${b}' opacity='.6'/><circle cx='250' cy='50' r='22' fill='#fff' opacity='.5'/></svg>`;

const CATS=['Downlights','Panel Lights','Track Lights','Wall Washers','Bulbs','Floodlights','LED Strips','High Bay'];
const P=[
 {n:'12W Anti-glare Downlight',c:'DL-12',cat:0,k:0,p:[3.2,2.8,2.5],w:12,cri:90,ip:'IP44',lead:25,stock:true,cert:['CE','RoHS','SAA']},
 {n:'Slim Panel Light 600×600',c:'PL-60',cat:1,k:1,p:[11.4,9.9,8.9],w:36,cri:80,ip:'IP20',lead:20,stock:true,cert:['CE','RoHS','UKCA']},
 {n:'Track Spot 20W',c:'TS-20',cat:2,k:2,p:[5.6,4.8,4.1],w:20,cri:95,ip:'IP20',lead:25,stock:true,cert:['CE','RoHS']},
 {n:'Linear Wall Washer 24W',c:'WW-24',cat:3,k:3,p:[14.8,13.2,12],w:24,cri:90,ip:'IP65',lead:30,stock:true,cert:['CE','RoHS','ETL']},
 {n:'Filament Bulb A60',c:'BL-60',cat:4,k:4,p:[0.95,0.82,0.74],w:7,cri:80,ip:'IP20',lead:15,stock:true,cert:['CE','ERP']},
 {n:'Floodlight 100W',c:'FL-100',cat:5,k:5,p:[18.5,16.2,14.9],w:100,cri:70,ip:'IP66',lead:25,stock:false,cert:['CE','RoHS','ENEC']},
 {n:'COB LED Strip 24V',c:'ST-24',cat:6,k:6,p:[2.9,2.4,2.1],w:10,cri:90,ip:'IP20',lead:12,stock:true,cert:['CE','UL']},
 {n:'UFO High Bay 150W',c:'HB-150',cat:7,k:7,p:[32,28.5,26],w:150,cri:80,ip:'IP65',lead:30,stock:true,cert:['CE','DLC','RoHS']}];
const TIERS=['500–999','1,000–4,999','≥ 5,000'];
const range=p=>`US$${p.p[2].toFixed(2)} – ${p.p[0].toFixed(2)}`;
const CASES=[['Harbor View Hotel, Dubai','Hotel','#0b4f8a','#5aa9ec',3200,'−42% energy'],['Nordic Office Park, Oslo','Office','#334155','#94a3b8',5400,'UGR<19 all floors'],['Brightco Retail, 60 stores','Retail','#9a3412','#f59e0b',18000,'Rolled out in 9 weeks'],['Port Logistics Hub, Rotterdam','Industrial','#14532d','#4ade80',860,'5-year warranty']];
const POSTS=[['How to read a LED datasheet before you order','Guides','6 min'],['UGR explained: anti-glare for offices','Guides','4 min'],['We will be at Light + Building 2026','News','2 min'],['CRI 90 vs CRI 95: is it worth it?','Guides','5 min'],['New 12,000 m² line now running','News','3 min'],['Packing for sea freight: what we changed','Factory','4 min']];
const NAV=[['Products','#/products'],['Solutions','#/cases'],['OEM','#/oem'],['Factory','#/about'],['Resources','#/blog'],['Contact','#/contact']];

/* state */
const S={list:new Map([[0,500],[1,1000]]),cmp:new Set([0,2]),lang:'English',cur:'USD',consent:null,stack:[]};
