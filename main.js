// ---------- Reveal on scroll ----------
var io = new IntersectionObserver(function(entries){
  entries.forEach(function(e){ if(e.isIntersecting){ e.target.classList.add('visible'); io.unobserve(e.target); } });
},{threshold:.1});
document.querySelectorAll('.reveal').forEach(function(el){ io.observe(el); });

var reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
var timers = [];
function later(fn, ms){ if(reduced){ fn(); } else { timers.push(setTimeout(fn, ms)); } }
function every(fn, ms){ if(reduced){ fn(); return null; } var id = setInterval(fn, ms); timers.push(id); return id; }


// ---------- Generic chat player ----------
function playChat(chatId, flowId, typingId, statusFn){
  var chat = document.getElementById(chatId); if(!chat) return;
  var msgs = chat.querySelectorAll('.msg');
  var flow = document.getElementById(flowId);
  var spans = flow ? flow.querySelectorAll('span') : [];
  var typing = typingId ? document.getElementById(typingId) : null;
  function run(){
    msgs.forEach(function(m){ m.classList.remove('show'); });
    spans.forEach(function(s){ s.classList.remove('active'); });
    if(statusFn) statusFn('start');
    if(reduced){
      msgs.forEach(function(m){ m.classList.add('show'); });
      spans.forEach(function(s){ s.classList.add('active'); });
      if(statusFn) statusFn('done');
      return;
    }
    msgs.forEach(function(m,i){
      setTimeout(function(){
        if(typing && i % 2 === 1){ typing.classList.add('on'); }
        setTimeout(function(){
          if(typing) typing.classList.remove('on');
          m.classList.add('show');
        }, typing && i % 2 === 1 ? 650 : 60);
      }, 400 + i*1250);
    });
    spans.forEach(function(s,i){ setTimeout(function(){ s.classList.add('active'); }, 350 + i*800); });
    setTimeout(function(){ if(statusFn) statusFn('done'); }, 400 + msgs.length*1250);
  }
  run();
  if(!reduced) setInterval(run, 400 + msgs.length*1250 + 4200);
}

// Hero demo with synced timer + status
var timerEl = document.getElementById('timerVal');
var statusEl = document.getElementById('demoStatus');
var heroInterval = null;
playChat('chat','flow','heroTyping', function(phase){
  if(phase === 'start'){
    if(timerEl) timerEl.textContent = '00:00';
    if(statusEl){ statusEl.textContent = 'REPLYING…'; statusEl.style.color = '#FACC15'; }
    if(reduced){ if(timerEl) timerEl.textContent = '00:38'; if(statusEl){ statusEl.textContent = 'BOOKED ✓'; statusEl.style.color = '#4ADE80'; } return; }
    var s = 0; clearInterval(heroInterval);
    heroInterval = setInterval(function(){ s++; if(timerEl) timerEl.textContent = '00:' + String(Math.min(s,38)).padStart(2,'0'); if(s>=38) clearInterval(heroInterval); }, 55);
  }
  if(phase === 'done'){
    if(timerEl) timerEl.textContent = '00:38';
    if(statusEl){ statusEl.textContent = 'BOOKED ✓'; statusEl.style.color = '#4ADE80'; }
  }
});

// Sage Leather WhatsApp demo
playChat('sageChat','sageFlow','sageTyping', null);

// ---------- Restaurant reservation steps ----------
(function(){
  var list = document.getElementById('restSteps'); if(!list) return;
  var items = list.querySelectorAll('li');
  var tEl = document.getElementById('restTimer');
  var sEl = document.getElementById('restStatus');
  function run(){
    items.forEach(function(li){ li.classList.remove('active','done'); });
    if(sEl){ sEl.textContent = 'PROCESSING…'; sEl.style.color = '#FACC15'; }
    if(tEl) tEl.textContent = '00:00';
    if(reduced){
      items.forEach(function(li){ li.classList.add('done'); });
      if(tEl) tEl.textContent = '00:12';
      if(sEl){ sEl.textContent = 'CONFIRMED ✓'; sEl.style.color = '#4ADE80'; }
      return;
    }
    var sec = 0;
    var iv = setInterval(function(){ sec++; if(tEl) tEl.textContent = '00:' + String(Math.min(sec,12)).padStart(2,'0'); if(sec>=12) clearInterval(iv); }, 220);
    items.forEach(function(li,i){
      setTimeout(function(){ li.classList.add('active'); }, 300 + i*950);
      setTimeout(function(){ li.classList.remove('active'); li.classList.add('done'); if(i === items.length-1 && sEl){ sEl.textContent = 'CONFIRMED ✓'; sEl.style.color = '#4ADE80'; } }, 300 + i*950 + 800);
    });
  }
  run();
  if(!reduced) setInterval(run, 7200);
})();

// ---------- Salary Agent payroll run ----------
(function(){
  var rowsWrap = document.getElementById('payRows'); if(!rowsWrap) return;
  var rows = rowsWrap.querySelectorAll('.prow');
  var bar = document.getElementById('payBar');
  var st = document.getElementById('payStatus');
  function setPill(row, text, cls){ var p = row.querySelector('.pill'); if(!p) return; p.textContent = text; p.className = 'pill' + (cls ? ' ' + cls : ''); }
  function run(){
    rows.forEach(function(r,i){ setPill(r, i === rows.length-1 ? 'Waiting' : 'Queued', ''); });
    if(bar) bar.style.width = '0%';
    if(st){ st.textContent = 'RUNNING…'; st.style.color = '#FACC15'; }
    if(reduced){
      rows.forEach(function(r,i){ setPill(r, i === rows.length-1 ? 'Emailed ✓' : 'Calculated ✓', 'done'); });
      if(bar) bar.style.width = '100%';
      if(st){ st.textContent = 'REPORT EMAILED ✓'; st.style.color = '#4ADE80'; }
      return;
    }
    rows.forEach(function(r,i){
      var isLast = i === rows.length-1;
      setTimeout(function(){ setPill(r, isLast ? 'Generating PDF…' : 'Calculating…', 'working'); if(bar) bar.style.width = Math.round(((i+0.5)/rows.length)*100) + '%'; }, 350 + i*1050);
      setTimeout(function(){ setPill(r, isLast ? 'Emailed ✓' : 'Calculated ✓', 'done'); if(bar) bar.style.width = Math.round(((i+1)/rows.length)*100) + '%'; if(isLast && st){ st.textContent = 'REPORT EMAILED ✓'; st.style.color = '#4ADE80'; } }, 350 + i*1050 + 800);
    });
  }
  run();
  if(!reduced) setInterval(run, 8200);
})();
