(function (key, request) {
  'use strict';
  if (!Object.prototype.hasOwnProperty.call(document, key)) Object.defineProperty(document, key, {
    value: { nodes: new WeakMap(), next: 0, documentId: Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-') }
  });
  const registry = document[key];
  const compact = (value, limit = 240) => String(value || '').replace(/\s+/g, ' ').trim().slice(0, limit);
  const visible = el => !el.closest('[hidden],[inert],[aria-hidden="true"]') &&
    el.getClientRects().length > 0 && getComputedStyle(el).visibility === 'visible';
  const excluded = 'input,textarea,select,script,style,template,noscript,[contenteditable],nav,footer,[hidden],[inert],[aria-hidden="true"]';
  function textOf(root, limit) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let out = '', node;
    while (out.length < limit && (node = walker.nextNode())) {
      const el = node.parentElement;
      if (el && !el.closest(excluded) && visible(el)) out += ' ' + node.data.slice(0, limit - out.length);
    }
    return compact(out, limit);
  }
  const payment = /\b(pay|checkout|confirm payment|purchase|place order|bank transfer)\b|付款|支付|转账|轉帳|结账|結帳/i;
  const challenge = /captcha|turnstile|challenges.cloudflare.com|verify (?:that )?you(?: are|'re) (?:a )?human|not a robot|人机校验|人机验证|人機驗證|验证码|驗證碼/i;
  const login = /\blog\s*in\b|\bsign[ -]?in\b|登录|登入/i;
  function describe(el) {
    const kind = el.localName, type = String(el.type || '').toLowerCase();
    const secret = type === 'password' || /password|one-time-code/i.test(el.autocomplete || '');
    const submit = el.hasAttribute('onclick') || kind === 'button' || el.getAttribute('role') === 'button' || ['submit','image','button'].includes(type);
    const label = secret ? '' : compact(el.getAttribute('aria-label') ||
      (submit && kind === 'input' ? el.getAttribute('value') : '') ||
      (el.labels && el.labels.length ? textOf(el.labels[0], 160) : '') || textOf(el, 160) || el.name || el.title);
    let ref = registry.nodes.get(el);
    if (!ref) { ref = registry.documentId + '-' + (++registry.next); registry.nodes.set(el, ref); }
    const href = kind === 'a' ? el.href : null;
    const destination = el.form ? (el.hasAttribute('formaction') ? el.formAction : el.form.action) : null;
    return {ref, kind, type, label, name: el.name || '', value:'', isPassword:secret, submit,
      payment:payment.test([label, el.name, el.title, el.getAttribute('aria-label'), submit && destination, submit && el.form && textOf(el.form, 600)].join(' ')), href, destination};
  }
  if (!registry.guarded) {
    const guard = event => {
      const el = event.submitter || event.target.closest?.('a,button,input,[role="button"]');
      const form = event.type === 'submit' ? event.target : el?.form;
      const blocked = el && describe(el).payment || form && payment.test(form.action + ' ' + textOf(form, 600));
      if (blocked) { event.preventDefault(); event.stopImmediatePropagation(); }
    };
    window.addEventListener('click', guard, true);
    window.addEventListener('submit', guard, true);
    const protectFields = () => {
      if (!document.head) return;
      const css = document.createElement('style');
      css.textContent = 'input[autocomplete~="current-password" i], input[autocomplete~="new-password" i] {-webkit-text-security:disc !important}';
      document.head.appendChild(css);
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', protectFields, {once:true});
    else protectFields();
    registry.guarded = true;
  }
  if (request.op === 'guard') return {ok:true};
  const nodes = Array.from(document.querySelectorAll('a[href],button,input,select,textarea,[role="button"]')).filter(visible).slice(0,250);
  const controls = nodes.map(describe);
  const root = document.querySelector('main,article,[role="main"]') || document.body;
  if (!root) return {error:'BROWSER_PAGE_LOADING'};
  const text = textOf(root, 16000);
  const loginWall = login.test(document.title+' '+text) && (controls.some(c=>c.kind==='input') || login.test(document.title));
  const captcha = challenge.test(document.title+' '+text) || nodes.some(el => el.autocomplete === 'one-time-code') ||
    Array.from(document.querySelectorAll('iframe')).some(el => visible(el) && challenge.test(el.title+' '+el.src));
  if (request.op === 'page') {
    const tables = Array.from(root.querySelectorAll('table')).filter(visible).slice(0,12).map(table => {
      const rows = Array.from(table.rows).filter(visible).slice(0,80);
      const cells = row => Array.from(row.cells).slice(0,24).map(cell => textOf(cell, 200));
      const first = rows[0];
      const hasHeader = first && Array.from(first.cells).every(cell => cell.tagName==='TH');
      return {headers:hasHeader ? cells(first) : [], rows:(hasHeader ? rows.slice(1) : rows).map(cells)};
    });
    return {documentId:registry.documentId,url:location.href, title:compact(document.title), text, controls, tables, loginWall, captcha};
  }
  if (request.url !== location.href || request.documentId !== registry.documentId) return {error:'BROWSER_STALE_DOCUMENT'};
  if (loginWall || captcha) return {error:'BROWSER_HANDOFF_REQUIRED'};
  if (request.op==='scroll') { window.scrollBy(0,request.up ? -innerHeight : innerHeight); return {ok:true}; }
  const index = controls.findIndex(c=>c.ref===request.ref);
  const control = controls[index], el=nodes[index];
  if (!el || !el.isConnected || el.disabled || Object.keys(control).some(k=>control[k]!==request.identity[k])) return {error:'BROWSER_STALE_CONTROL'};
  if (control.payment) return {error:'PAYMENT_HARD_DENIED'};
  if (control.isPassword) return {error:'PASSWORD_FIELD_DENIED'};
  if (request.op==='click') {
    if (control.type==='file') return {error:'BROWSER_USE_WORKSPACE_UPLOAD'};
    el.click();
  } else if (request.op==='type') {
    if (el.readOnly || !(el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && ['text','email','url','tel','search','number'].includes(el.type)))) return {error:'BROWSER_FIELD_DENIED'};
    el.value=request.text;
    el.dispatchEvent(new Event('input',{bubbles:true}));
  } else if (request.op==='upload') {
    if (!(el instanceof HTMLInputElement) || el.type!=='file') return {error:'BROWSER_UPLOAD_CONTROL_DENIED'};
    const bytes = Uint8Array.from(atob(request.bytes), c=>c.charCodeAt(0));
    const transfer = new DataTransfer(); transfer.items.add(new File([bytes],request.filename,{type:request.mime}));
    el.files=transfer.files;
    if (el.files.length!==1 || el.files[0].size!==bytes.length) return {error:'BROWSER_FILE_SELECTION_FAILED'};
    el.dispatchEvent(new Event('input',{bubbles:true})); el.dispatchEvent(new Event('change',{bubbles:true}));
  } else return {error:'BROWSER_UNKNOWN_OPERATION'};
  return {ok:true};
})
