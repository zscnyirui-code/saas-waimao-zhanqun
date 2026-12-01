
/* ===== 以下全部基于开源库：daisyUI 组件类名、Motion 动画、Embla 轮播、CountUp 数字、PhotoSwipe 看图、Lucide 图标 ===== */
const EASE=[.2,0,0,1],EIN=[0,0,0,1];
const icons=()=>window.lucide&&lucide.createIcons();
const ic=(n,c='size-4')=>`<i data-lucide="${n}" class="${c}"></i>`;

/* 提示条：daisyUI toast + alert；进出动画用 Motion */
function toast(msg,type='info',undo){const box=$('#toasts');const t=document.createElement('div');t.className=`alert alert-${type} shadow-lg text-sm max-w-[min(380px,90vw)]`;t.setAttribute('role','status');t.innerHTML=`${ic(type==='success'?'circle-check':type==='error'?'circle-alert':'info')}<span>${msg}</span>`;
 if(undo){const b=document.createElement('button');b.className='btn btn-sm btn-ghost';b.textContent='Undo';b.onclick=()=>{undo();bye()};t.append(b)}box.append(t);icons();
 if(!RM)Motion.animate(t,{opacity:[0,1],y:[-16,0]},{duration:.32,ease:EIN});
 let gone=false;const bye=()=>{if(gone)return;gone=true;RM?t.remove():Motion.animate(t,{opacity:0,x:24},{duration:.2,ease:[.3,0,1,1]}).then(()=>t.remove())};setTimeout(bye,undo?5000:3200)}

/* 滚动渐显与交错：Motion inView + stagger */
function reveal(root){if(RM){document.documentElement.classList.add('no-motion');return}
 $$('[data-rv]',root).forEach(el=>Motion.inView(el,()=>{const kids=el.hasAttribute('data-stagger')?[...el.children]:[el];el.style.opacity=1;Motion.animate(kids,{opacity:[0,1],y:[16,0]},{duration:.48,ease:EIN,delay:Motion.stagger(.06)})},{amount:.15}))}
function enter(root){if(RM)return;const els=$$('[data-enter]>*',root);if(els.length)Motion.animate(els,{opacity:[0,1],y:[16,0]},{duration:.48,ease:EIN,delay:Motion.stagger(.08)})}

/* 数字滚动：CountUp.js（自带滚动到视口才开始） */
function counters(root){$$('[data-n]',root).forEach(el=>{const c=new countUp.CountUp(el,+el.dataset.n,{decimalPlaces:+(el.dataset.d||0),suffix:el.dataset.s||'',prefix:el.dataset.p||'',duration:RM?0:1.2,enableScrollSpy:true,scrollSpyOnce:true});if(RM)c.start()})}

/* 轮播：Embla + Autoplay 插件 */
function embla(vp,dots,{auto=true,loop=true}={}){const plugins=auto&&!RM?[EmblaCarouselAutoplay({delay:3500,stopOnMouseEnter:true,stopOnInteraction:false})]:[];const e=EmblaCarousel(vp,{loop,align:'start'},plugins);
 const draw=()=>{if(!dots)return;dots.innerHTML=e.scrollSnapList().map((_,j)=>`<button aria-label="Slide ${j+1}" data-d="${j}"></button>`).join('');sel()};const sel=()=>dots&&$$('button',dots).forEach((b,j)=>b.classList.toggle('on',j===e.selectedScrollSnap()));
 e.on('select',sel).on('reInit',draw);draw();dots?.addEventListener('click',ev=>{const b=ev.target.closest('[data-d]');if(b)e.scrollTo(+b.dataset.d)});
 vp.tabIndex=0;vp.addEventListener('keydown',ev=>{if(ev.key==='ArrowRight')e.scrollNext();if(ev.key==='ArrowLeft')e.scrollPrev()});return e}

/* 看大图：PhotoSwipe（ESM，按需加载） */
async function lightbox(items,index=0){const {default:PhotoSwipe}=await import('https://cdn.jsdelivr.net/npm/photoswipe@5.4.4/dist/photoswipe.esm.min.js');new PhotoSwipe({dataSource:items.map(h=>({html:`<div class="pswp-html"><div>${h}</div></div>`})),index,showHideAnimationType:RM?'none':'fade'}).init()}

/* 倒计时：daisyUI countdown（--value 驱动的数字翻动） */
function countdown(el,target){const parts=$$('[data-cd] > span',el).length?$$('[data-cd] > span',el):$$('.countdown > span',el);const tick=()=>{if(!el.isConnected)return clearInterval(t);let s=Math.max(0,Math.floor((target-Date.now())/1000));const v=[Math.min(99,Math.floor(s/86400)),Math.floor(s%86400/3600),Math.floor(s%3600/60),s%60];parts.forEach((p,i)=>{p.style.setProperty('--value',v[i]);p.textContent=v[i];p.setAttribute('aria-label',v[i])})};const t=setInterval(tick,1000);tick()}
const cdBlock=()=>`<div class="grid grid-flow-col gap-3 text-center auto-cols-max">${['days','hours','min','sec'].map(l=>`<div class="flex flex-col p-2 bg-neutral rounded-box text-neutral-content"><span class="countdown font-mono text-4xl"><span style="--value:0">0</span></span>${l}</div>`).join('')}</div>`;

/* 弹窗：daisyUI modal（原生 dialog，自带 Esc 和点外面关闭） */
function openDlg(html){const d=$('#dlg');d.querySelector('.body').innerHTML=html;icons();d.showModal();return d}
const closeDlg=()=>$('#dlg').close();

/* 询盘清单 */
function syncList(){const n=S.list.size;$$('#badge,#qbar .indicator .badge').forEach(b=>b&&(b.textContent=n));const b=$('#badge');b.classList.toggle('hidden',!n);b.classList.remove('bump');void b.offsetWidth;b.classList.add('bump');
 $$('[data-add]').forEach(el=>{const on=S.list.has(+el.dataset.add);el.innerHTML=on?`${ic('check')} In inquiry list`:`${ic('plus')} Add to inquiry list`;el.classList.toggle('btn-active',on);el.closest('.pcard')?.classList.toggle('on',on)});
 $('#items').innerHTML=n?[...S.list].map(([i,q])=>`<li class="list-row items-center" data-i="${i}"><a href="#/product/${i}" data-close class="w-14 h-11 rounded-box overflow-hidden block">${art(P[i].k)}</a><div><div class="text-sm font-semibold">${P[i].n}</div><div class="text-xs opacity-60">${fmt(q)} pcs · ${P[i].c}</div></div><button class="btn btn-ghost btn-sm btn-square" data-rm="${i}" aria-label="Remove">${ic('trash-2')}</button></li>`).join(''):`<li class="py-10 text-center opacity-70">${emptyArt()}<div>Your inquiry list is empty.</div><a class="btn btn-outline btn-sm mt-3" href="#/products" data-close>Browse products</a></li>`;
 $('#sendAll').classList.toggle('btn-disabled',!n);$('#cmpCount').textContent=S.cmp.size;icons()}
/* 加入清单飞入角标：Motion 关键帧 */
function flyTo(from){const to=$('#openList');const a=from.getBoundingClientRect(),b=to.getBoundingClientRect();if(!a.width||RM)return;const f=document.createElement('div');f.className='fixed z-[80] size-12 rounded-box overflow-hidden pointer-events-none shadow-lg left-0 top-0';f.innerHTML=from.innerHTML;document.body.append(f);
 const x0=a.left+a.width/2-24,y0=a.top+a.height/2-24,x1=b.left+b.width/2-24,y1=b.top+b.height/2-24;
 Motion.animate(f,{x:[x0,(x0+x1)/2,x1],y:[y0,Math.min(y0,y1)-80,y1],scale:[1.4,.9,.2],opacity:[1,1,.3]},{duration:.48,ease:EASE}).then(()=>f.remove())}
function toggleList(i,src){if(S.list.has(i)){const q=S.list.get(i);S.list.delete(i);syncList();toast('Removed '+P[i].n,'info',()=>{S.list.set(i,q);syncList()});return}S.list.set(i,500);if(src)flyTo(src);setTimeout(syncList,RM?0:440);toast(`Added to inquiry list · ${S.list.size} products`,'success')}
const emptyArt=()=>`<svg class="mx-auto mb-3 opacity-50" width="96" height="72" viewBox="0 0 96 72" aria-hidden="true"><rect x="14" y="18" width="68" height="46" rx="8" fill="none" stroke="currentColor" stroke-width="3"/><path d="M28 18l6-10h28l6 10" fill="none" stroke="currentColor" stroke-width="3"/><circle cx="48" cy="40" r="8" fill="none" stroke="currentColor" stroke-width="3" class="animate-pulse"/></svg>`;

/* 表单：daisyUI validator（:user-invalid 自动变红），提交时补抖动并聚焦第一个错 */
const fld=(label,name,type='text',ph='',req=false,hint='')=>`<fieldset class="fieldset"><legend class="fieldset-legend">${label}${req?'':' <span class="opacity-50 font-normal">optional</span>'}</legend>${type==='textarea'?`<textarea class="textarea validator w-full" name="${name}" rows="4" placeholder="${ph}" ${req?'required':''}></textarea>`:`<input class="input validator w-full" name="${name}" type="${type}" placeholder="${ph}" ${req?'required':''} ${type==='email'?'pattern="[^@\\s]+@[^@\\s]+\\.[^@\\s]+"':''}>`}<p class="validator-hint">${type==='email'?'Enter a complete email, like name@company.com':'Please fill this in'}</p>${hint?`<p class="label">${hint}</p>`:''}</fieldset>`;
function validate(form){const xs=$$('input,textarea,select',form);xs.forEach(i=>i.setAttribute('aria-invalid',!i.checkValidity()));const bad=xs.filter(i=>!i.checkValidity());if(bad.length){const f=bad[0].closest('fieldset')||bad[0];bad[0].focus();f.classList.remove('shake');void f.offsetWidth;f.classList.add('shake');return false}return true}
document.addEventListener('input',e=>{if(e.target.getAttribute?.('aria-invalid')==='true'&&e.target.checkValidity())e.target.setAttribute('aria-invalid','false')});
function busy(b,txt,done,ms=1100){if(!b||b.dataset.busy)return;b.dataset.busy=1;const t=b.innerHTML,w=b.offsetWidth;b.style.minWidth=w+'px';b.innerHTML=`<span class="loading loading-spinner loading-sm"></span>${txt}`;setTimeout(()=>{b.classList.add('btn-success');b.innerHTML=`${ic('check')} Done`;icons();setTimeout(()=>{b.classList.remove('btn-success');b.innerHTML=t;delete b.dataset.busy;icons();done&&done()},700)},ms)}

/* 标签页：daisyUI tabs（tabs-box），切换内容用 Motion 淡入 */
function tabs(el,on){el.addEventListener('click',e=>{const b=e.target.closest('[role=tab]');if(!b)return;$$('[role=tab]',el).forEach(x=>{x.classList.toggle('tab-active',x===b);x.setAttribute('aria-selected',x===b)});on(+b.dataset.t)});
 el.addEventListener('keydown',e=>{const bs=$$('[role=tab]',el);const i=bs.findIndex(b=>b.classList.contains('tab-active'));if(e.key==='ArrowRight'||e.key==='ArrowLeft'){const b=bs[(i+(e.key==='ArrowRight'?1:-1)+bs.length)%bs.length];b.focus();b.click()}})}
const tabBar=(id,xs,cls='')=>`<div role="tablist" class="tabs tabs-box ${cls}" id="${id}">${xs.map((t,i)=>`<button role="tab" class="tab ${i?'':'tab-active'}" aria-selected="${!i}" data-t="${i}">${t}</button>`).join('')}</div>`;
const fadeIn=el=>{if(!RM)Motion.animate(el,{opacity:[0,1],y:[6,0]},{duration:.2,ease:EASE})};
const swapVT=fn=>document.startViewTransition&&!RM?document.startViewTransition(fn):fn();

/* 卡片与通用块（daisyUI card / breadcrumbs / hero） */
function pc(p,i){return `<article class="pcard card card-border bg-base-100" data-i="${i}"><figure class="relative aspect-4/3 m-3 mb-0 rounded-box bg-base-200"><a href="#/product/${i}" data-pimg="${i}" class="block size-full" aria-label="${esc(p.n)}">${art(p.k,p.n)}</a>${p.stock?'':'<span class="badge badge-neutral badge-sm absolute left-2 top-2">Made to order</span>'}${i===0?'<span class="badge badge-primary badge-sm absolute left-2 top-2">Best seller</span>':''}<button class="qv btn btn-sm rounded-full absolute left-1/2 bottom-3 shadow" data-qv="${i}" type="button">Quick view</button></figure><div class="card-body p-4 gap-1"><h3 class="card-title text-[15px] leading-snug"><a class="link link-hover" href="#/product/${i}" data-pimg="${i}">${p.n}</a></h3><div class="text-primary font-semibold text-sm">${range(p)}</div><div class="text-xs opacity-60">${p.c} · MOQ 500 pcs · ${p.lead} days</div><label class="label text-xs mt-1"><input type="checkbox" class="checkbox checkbox-xs" data-cmp="${i}" ${S.cmp.has(i)?'checked':''}>Compare</label><div class="card-actions mt-2"><button class="btn btn-outline btn-sm w-full" data-add="${i}" type="button"></button></div></div></article>`}
const crumbs=(...xs)=>`<div class="breadcrumbs text-sm opacity-70"><ul><li><a href="#/">Home</a></li>${xs.map(([t,h])=>`<li>${h?`<a href="${h}">${t}</a>`:`<span aria-current="page">${t}</span>`}</li>`).join('')}</ul></div>`;
const pagehd=(title,sub,cr)=>`<div class="bg-base-200 wrap py-10"><div class="in">${cr||''}<div data-enter><h1 class="text-3xl md:text-5xl font-bold tracking-tight mt-2">${title}</h1><p class="text-lg opacity-70 mt-3 max-w-2xl">${sub}</p></div></div></div>`;
const resIcon=(ok=true)=>ok?`<svg class="res mx-auto mb-4 text-success" width="88" height="88" viewBox="0 0 88 88" aria-hidden="true"><circle cx="44" cy="44" r="40" fill="none" stroke="currentColor" stroke-width="5"/><path d="M28 45l11 11 22-24" fill="none" stroke="currentColor" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/></svg>`:`<svg class="res shake mx-auto mb-4 text-error" width="88" height="88" viewBox="0 0 88 88" aria-hidden="true"><circle cx="44" cy="44" r="40" fill="none" stroke="currentColor" stroke-width="5"/><path d="M31 31l26 26M57 31 31 57" fill="none" stroke="currentColor" stroke-width="6" stroke-linecap="round"/></svg>`;
const sec=(inner,cls='')=>`<section class="wrap py-12 md:py-16 ${cls}"><div class="in">${inner}</div></section>`;
