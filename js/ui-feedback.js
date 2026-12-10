/* BARQ ui-feedback — extracted from app.js (v81, stage 7 of the
   neutral-report fixes). Toast notifications, local error ring
   buffer, delegated data-act clicks. Loaded before app.js;
   exposes window.BARQ_UI = { toast, logError }. */
(function(){
  /* v75 (neutral audit): toast notifications replace blocking alert()
     for user feedback; logError keeps a small local ring buffer so
     silent failures leave a trace. */
  function logError(where, e){
    try {
      const buf = JSON.parse(localStorage.getItem('barq_errors') || '[]');
      buf.push({ at: new Date().toISOString(), where, msg: String(e && e.message || e) });
      localStorage.setItem('barq_errors', JSON.stringify(buf.slice(-30)));
    } catch(_){}
    if (typeof console !== 'undefined') console.warn('[barq]', where, e);
  }
  function toast(msg){
    if (typeof document === 'undefined' || !document.body) return;
    let box = document.getElementById('bq-toasts');
    if (!box){ box = document.createElement('div'); box.id = 'bq-toasts';
      box.setAttribute('aria-live', 'polite');
      box.style.cssText = 'position:fixed;inset-inline:16px;bottom:calc(84px + env(safe-area-inset-bottom));z-index:90;display:flex;flex-direction:column;gap:8px;pointer-events:none';
      document.body.appendChild(box); }
    const el = document.createElement('div');
    el.textContent = String(msg);
    el.style.cssText = 'background:#111111;color:#fff;border-inline-start:4px solid #F4C430;border-radius:12px;padding:12px 16px;font-size:14.5px;line-height:1.6;box-shadow:0 8px 24px rgba(0,0,0,.3)';
    box.appendChild(el);
    setTimeout(() => { el.remove(); }, 4200);
  }
  if (typeof window !== 'undefined') window.alert = toast;
  /* v78 (stage 3): delegated clicks for literal-arg actions — first
     step toward dropping unsafe-inline from CSP. */
  if (typeof document !== 'undefined' && document.addEventListener){
    document.addEventListener('click', (ev) => {
      const el = ev.target.closest && ev.target.closest('[data-act]');
      if (!el) return;
      const fn = window.A && window.A[el.dataset.act];
      if (typeof fn === 'function') fn(el.dataset.arg);
    });
  }
  if (typeof window !== 'undefined') window.BARQ_UI = { toast, logError };
})();
