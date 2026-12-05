(() => {
  const SUPABASE_URL = window.SUPABASE_URL;
  const SUPABASE_ANON_KEY = window.SUPABASE_ANON_KEY;
  const API = '/api/supabase/';
  const SESSION_KEY = 'efsi-auth-session';
  let session = readSession();
  let configured = false;
  let authEvent = null;
  let emailVerificationPending = false;
  let ordersRequest = 0;
  let showHiddenOrders = false;
  let showHiddenPrivateRequests = false;
  let ordersChannel = null;
  let filesChannel = null;
  let realtimeClient = null;
  let ordersSubscriptionPending = false;

  function readSession() {
    try {
      const stored = localStorage.getItem(SESSION_KEY);
      if (stored) return JSON.parse(stored);
      // Migrate sessions created by the older tab-only storage so existing
      // customers do not have to sign in again after this update.
      const legacy = sessionStorage.getItem(SESSION_KEY);
      if (!legacy) return null;
      const migrated = JSON.parse(legacy);
      if (migrated?.access_token && migrated?.refresh_token) localStorage.setItem(SESSION_KEY, legacy);
      sessionStorage.removeItem(SESSION_KEY);
      return migrated;
    } catch { return null; }
  }
  function withExpiry(value) {
    return { ...value, expires_at: value.expires_at || Math.floor(Date.now() / 1000) + Number(value.expires_in || 3600) };
  }
  async function accessToken() {
    if (!session?.access_token) return null;
    if (session.expires_at && session.expires_at < Math.floor(Date.now() / 1000) + 90 && session.refresh_token) {
      try {
        const response = await fetch(`${API}auth/v1/token?grant_type=refresh_token`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refresh_token: session.refresh_token })
        });
        if (!response.ok) {
          let failure = {};
          try { failure = await response.json(); } catch {}
          const code = String(failure.error || failure.code || '').toLowerCase();
          const detail = String(failure.error_description || failure.message || '').toLowerCase();
          const refreshTokenRejected = response.status === 401
            || (response.status === 400 && (
              code === 'invalid_grant'
              || code === 'refresh_token_not_found'
              || /invalid refresh token|refresh token (is )?(expired|invalid|not found)/i.test(detail)
            ));
          // Clear a session only when Supabase explicitly rejects the refresh
          // token. Rate limits, gateway errors and other temporary failures
          // must not turn an installed app into an unexpected sign-out.
          if (refreshTokenRejected) saveSession(null);
          return null;
        }
        saveSession(withExpiry(await response.json()));
      } catch { return null; } // Keep the stored refresh token on temporary network errors; retry on the next request.
    }
    return session?.access_token || null;
  }
  async function request(path, options = {}) {
    const token = await accessToken();
    const response = await fetch(`${API}${path}`, {
      method: options.method || 'GET',
      headers: { ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {})
    });
    const raw = await response.text();
    let result; try { result = raw ? JSON.parse(raw) : null; } catch { result = raw; }
    if (!response.ok) {
      const message = typeof result === 'object' && result ? (result.error || result.message || result.msg || result.error_description) : null;
      throw new Error(message || `Request failed (${response.status})`);
    }
    return result;
  }
  async function rest(tableQuery, { method = 'GET', body, prefer } = {}) {
    const token = await accessToken();
    const response = await fetch(`${API}rest/v1/${tableQuery}`, {
      method,
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(prefer ? { Prefer: prefer } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {})
    });
    const raw = await response.text();
    let result; try { result = raw ? JSON.parse(raw) : null; } catch { result = raw; }
    if (!response.ok) {
      const message = typeof result === 'object' && result ? (result.message || result.details || result.hint || result.error) : null;
      throw new Error(message || `Database request failed (${response.status})`);
    }
    return result;
  }
  async function upload(bucketPath, file, { allowExisting = false } = {}) {
    const token = await accessToken();
    if (!token) throw new Error('Sign in before uploading a private file.');
    const encoded = bucketPath.split('/').map(encodeURIComponent).join('/');
    const response = await fetch(`${SUPABASE_URL}/storage/v1/object/${encoded}`, {
      method: 'POST', headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${token}`, 'Content-Type': file.type || 'application/octet-stream', 'x-upsert': 'false' }, body: file
    });
    const raw = await response.text();
    let result; try { result = raw ? JSON.parse(raw) : null; } catch { result = raw; }
    // Storage may return HTTP 400 for its KeyAlreadyExists/ResourceAlreadyExists
    // conflict. Checkout callers may proceed only provisionally: the server's
    // staging endpoint re-downloads and verifies the exact size and SHA-256
    // (and validates both Airbag photo signatures) before payment can begin.
    const isExactExistingObjectConflict =
      result?.code === 'KeyAlreadyExists' &&
      result?.error === 'Duplicate' &&
      result?.message === 'The resource already exists' &&
      String(result?.statusCode) === '409';
    const verifiedLaterDuplicate = allowExisting &&
      (response.status === 400 || response.status === 409) &&
      isExactExistingObjectConflict;
    if (!response.ok && !verifiedLaterDuplicate) throw new Error(result?.message || result?.error || `File upload failed (${response.status})`);
    return result || { duplicate: verifiedLaterDuplicate };
  }
  async function download(bucketPath) {
    const token = await accessToken();
    const encoded = bucketPath.split('/').map(encodeURIComponent).join('/');
    const response = await fetch(`${SUPABASE_URL}/storage/v1/object/${encoded}`, { headers: { apikey: SUPABASE_ANON_KEY, ...(token ? { Authorization: `Bearer ${token}` } : {}) } });
    if (!response.ok) { let body = null; try { body = await response.json(); } catch {} throw new Error(body?.message || body?.error || `File download failed (${response.status})`); }
    return response.blob();
  }
  function formatINR(paise) { return new Intl.NumberFormat('en-IN', { style:'currency', currency:'INR', minimumFractionDigits:0, maximumFractionDigits:2 }).format(Number(paise || 0) / 100); }
  function escapeHtml(value) { return String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]); }

  function saveSession(next) {
    const previousUserId = session?.user?.id;
    session = next;
    if (next) {
      const serialized = JSON.stringify(next);
      try { localStorage.setItem(SESSION_KEY, serialized); } catch { /* Storage may be unavailable in restricted browser modes. */ }
      try { sessionStorage.removeItem(SESSION_KEY); } catch {}
    } else {
      try { localStorage.removeItem(SESSION_KEY); } catch {}
      try { sessionStorage.removeItem(SESSION_KEY); } catch {}
    }
    if (previousUserId && previousUserId !== next?.user?.id) unsubscribeRealtime();
    if (next?.access_token && realtimeClient) { try { realtimeClient.realtime.setAuth(next.access_token); } catch {} }
    renderAccountState();
  }

  function unsubscribeRealtime() {
    try { ordersChannel && realtimeClient?.removeChannel(ordersChannel); } catch {}
    try { filesChannel && realtimeClient?.removeChannel(filesChannel); } catch {}
    ordersChannel = null; filesChannel = null;
  }

  async function subscribeToOrders() {
    const customerId = session?.user?.id;
    if (!customerId || ordersChannel || ordersSubscriptionPending || !window.supabase?.createClient) return;
    ordersSubscriptionPending = true;
    try {
      const token = await accessToken();
      if (!token || session?.user?.id !== customerId) return;
      if (!realtimeClient) realtimeClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
      try { realtimeClient.realtime.setAuth(token); } catch {}
      ordersChannel = realtimeClient.channel(`customer-orders-${customerId}`)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'orders', filter: `customer_id=eq.${customerId}` }, () => { loadCustomerOrders(); loadCustomerNotifications(); })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'order_messages', filter: `customer_id=eq.${customerId}` }, () => { loadCustomerNotifications(); document.querySelectorAll('dialog').forEach(dialog => { if (dialog.querySelector('.customer-order-messages')) dialog.dispatchEvent(new Event('customer-messages-refresh')); }); })
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'notifications', filter: `customer_id=eq.${customerId}` }, () => loadCustomerNotifications())
        .subscribe((status, error) => {
          if (status === 'SUBSCRIBED') loadCustomerNotifications();
          else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') console.warn('Order realtime unavailable', error);
        });
      filesChannel = realtimeClient.channel(`customer-order-files-${customerId}`)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'order_files', filter: `owner_id=eq.${customerId}` }, () => { loadCustomerOrders(); loadCustomerNotifications(); })
        .subscribe((status, error) => { if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') console.warn('File realtime unavailable', error); });
    } catch (error) {
      console.warn('Customer realtime could not be started', error);
    } finally {
      ordersSubscriptionPending = false;
      if (session?.user?.id && session.user.id !== customerId && !ordersChannel) subscribeToOrders();
    }
  }

  function setupCustomerDashboard() {
    const intro = document.querySelector('.account-intro');
    if (!intro || document.querySelector('#customer-dashboard-nav')) return;
    const definitions = [
      { id: 'orders', label: 'My Orders', hint: 'File and software requests', selectors: ['#customer-orders'] },
      { id: 'messages', label: 'Messages', hint: 'Private replies from our team', selectors: ['#customer-private-requests'] },
      { id: 'payments', label: 'Payments', hint: 'Continue an unfinished checkout', selectors: ['#pending-checkouts'] },
      { id: 'updates', label: 'Updates', hint: 'Order status and notifications', selectors: ['#customer-notifications'] }
    ];
    const nav = document.createElement('nav');
    nav.id = 'customer-dashboard-nav';
    nav.className = 'customer-dashboard-nav';
    nav.setAttribute('aria-label', 'Your account sections');
    const panels = document.createElement('div');
    panels.id = 'customer-dashboard-panels';
    panels.className = 'customer-dashboard-panels';
    definitions.forEach((item, index) => {
      const panel = document.createElement('section');
      panel.className = 'customer-dashboard-panel';
      panel.dataset.dashboardPanel = item.id;
      panel.hidden = index !== 0;
      item.selectors.forEach(selector => {
        const existing = document.querySelector(selector);
        if (existing) panel.append(existing);
      });
      panels.append(panel);
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'customer-dashboard-tab';
      button.dataset.dashboardTab = item.id;
      button.setAttribute('aria-controls', 'customer-dashboard-panels');
      button.setAttribute('aria-selected', index === 0 ? 'true' : 'false');
      button.innerHTML = '<span class="customer-dashboard-tab-title"></span><small></small><span class="customer-dashboard-tab-arrow" aria-hidden="true">›</span>';
      button.querySelector('.customer-dashboard-tab-title').textContent = item.label;
      button.querySelector('small').textContent = item.hint;
      nav.append(button);
    });
    intro.after(nav, panels);
    nav.addEventListener('click', event => {
      const button = event.target.closest('[data-dashboard-tab]');
      if (!button) return;
      const active = button.dataset.dashboardTab;
      nav.querySelectorAll('[data-dashboard-tab]').forEach(tab => {
        const selected = tab === button;
        tab.setAttribute('aria-selected', selected ? 'true' : 'false');
      });
      panels.querySelectorAll('[data-dashboard-panel]').forEach(panel => {
        panel.hidden = panel.dataset.dashboardPanel !== active;
      });
    });
    const style = document.createElement('style');
    style.id = 'customer-dashboard-mobile-styles';
    style.textContent = `
      .customer-dashboard-nav{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:9px;margin:16px 0}
      .customer-dashboard-tab{position:relative;display:flex;flex-direction:column;align-items:flex-start;gap:5px;min-width:0;min-height:76px;padding:13px 34px 12px 13px;border:1px solid #e0e7dc;border-radius:9px;background:#fff;color:#17201e;text-align:left;cursor:pointer}
      .customer-dashboard-tab[aria-selected="true"]{border-color:#8da94b;background:#f2f6e9;box-shadow:inset 3px 0 #8da94b}
      .customer-dashboard-tab-title{font-size:13px;font-weight:750;line-height:1.25}
      .customer-dashboard-tab small{font-size:10px;line-height:1.35;color:#6d786f}
      .customer-dashboard-tab-arrow{position:absolute;right:13px;top:50%;transform:translateY(-50%);font-size:21px;color:#82934c}
      .customer-dashboard-panel{min-width:0}
      .customer-dashboard-panel[hidden],.customer-dashboard-nav[hidden],.customer-dashboard-panels[hidden]{display:none!important}
      .customer-dashboard-panel>section,.customer-dashboard-panel>#customer-notifications{margin-top:8px}
      .customer-dashboard-panel .customer-orders-head{gap:8px;flex-wrap:wrap}
      .customer-dashboard-panel .customer-order-list{min-width:0}
      @media(max-width:520px){.customer-dashboard-nav{gap:7px}.customer-dashboard-tab{min-height:72px;padding:11px 28px 10px 11px}.customer-dashboard-tab-title{font-size:12px}.customer-dashboard-tab small{font-size:9px}.customer-dashboard-tab-arrow{right:9px}}
    `;
    document.head.append(style);
  }

  function isAdminAccount() { return session?.user?.app_metadata?.role === 'admin'; }

  function renderAccountState() {
    // Resolve these elements inside the function so early auth callbacks cannot
    // access later top-level const declarations in the temporal dead zone.
    const authTabs = document.querySelector('.auth-tabs');
    const form = document.querySelector('#auth-form');
    const resetForm = document.querySelector('#auth-reset-form');
    const accountTitle = document.querySelector('#account-title');
    const accountIntro = document.querySelector('.account-intro');
    const trigger = document.querySelector('#account-trigger');
    const signout = document.querySelector('.account-signout');
    const email = session?.user?.email;
    const signedIn = Boolean(email);
    const showEmailVerification = !signedIn && emailVerificationPending;
    const isAdmin = isAdminAccount();
    const dashboardNav = document.querySelector('#customer-dashboard-nav');
    const dashboardPanels = document.querySelector('#customer-dashboard-panels');
    if (dashboardNav) dashboardNav.hidden = !signedIn;
    if (dashboardPanels) dashboardPanels.hidden = !signedIn;
    const adminShortcut = document.querySelector('.admin-shortcut');
    if (adminShortcut) adminShortcut.hidden = !isAdmin;
    const triggerLabel = trigger?.querySelector('#account-trigger-label');
    if (triggerLabel) triggerLabel.textContent = signedIn ? 'My account · Signed in' : 'My account';
    else if (trigger) trigger.textContent = signedIn ? 'My account · Signed in' : 'My account';
    if (signout) signout.hidden = !signedIn;
    if (authTabs) authTabs.hidden = signedIn || showEmailVerification;
    if (form) form.hidden = signedIn || showEmailVerification;
    if (resetForm && (signedIn || showEmailVerification)) resetForm.hidden = true;
    const resetLink = document.querySelector('.auth-reset');
    if (resetLink) resetLink.hidden = signedIn || showEmailVerification;
    if (accountTitle && signedIn) accountTitle.textContent = 'You’re signed in';
    if (accountIntro && signedIn) accountIntro.textContent = isAdmin ? 'Admin access is active. You can also use My Orders, Messages, Payments and Updates for this same account.' : 'Your account is active. Check your orders, payment status, saved checkouts and updates from our team below.';
    if (showEmailVerification && accountTitle) accountTitle.textContent = 'Confirm your email';
    if (showEmailVerification && accountIntro) accountIntro.textContent = 'Your account request has been received. One more step is required before you can sign in.';
    if (accountTitle && !signedIn && !showEmailVerification && !resetForm?.hidden && authEvent === 'PASSWORD_RECOVERY') accountTitle.textContent = 'Set a new password';
    if (!signedIn && accountTitle && !authEvent && !showEmailVerification) accountTitle.textContent = 'Sign in to your account';
    if (!signedIn && accountIntro && !authEvent && !showEmailVerification) accountIntro.textContent = 'Sign in to view your orders, payment status and messages. New here? Create an account.';
    const ordersPanel = document.querySelector('#customer-orders');
    const pendingPanel = document.querySelector('#pending-checkouts');
    const notificationPanel = document.querySelector('#customer-notifications');
    if (ordersPanel) ordersPanel.hidden = !signedIn;
    const privateRequestsPanel=document.querySelector('#customer-private-requests');if(privateRequestsPanel)privateRequestsPanel.hidden=!signedIn;
    if (pendingPanel) pendingPanel.hidden = !signedIn;
    if (notificationPanel) notificationPanel.hidden = !signedIn;
    if (signedIn) {
      loadCustomerNotifications();
      subscribeToOrders();
      if (dialog?.open) { loadCustomerOrders(); loadPendingCheckouts(); loadCustomerPrivateRequests(); }
      // Keep account notifications and realtime active while the customer browses the site.
    } else {
      const badge = document.querySelector('#account-notification-badge');
      if (badge) { badge.textContent = ''; badge.hidden = true; }
    }
  }


  async function loadCustomerPrivateRequests() {
    const panel=document.querySelector('#customer-private-requests');
    const list=document.querySelector('#customer-private-request-list');
    const customerId=session?.user?.id;
    if(!panel||!list||!customerId)return;
    let historyToggle=document.querySelector('#customer-private-request-history-toggle');
    if(!historyToggle){historyToggle=document.createElement('button');historyToggle.id='customer-private-request-history-toggle';historyToggle.type='button';historyToggle.className='button button-ghost';list.parentElement.insertBefore(historyToggle,list);historyToggle.addEventListener('click',function(){showHiddenPrivateRequests=!showHiddenPrivateRequests;loadCustomerPrivateRequests();});}
    historyToggle.textContent=showHiddenPrivateRequests?'Show active requests':'Show hidden requests';
    list.replaceChildren();
    const loading=document.createElement('p');loading.className='muted';loading.textContent='Loading your private requests…';list.append(loading);
    try{
      const rows=await rest(`forum_customer_requests?select=id,request_type,title,body,status,admin_reply,customer_auto_reply,software_product_id,software_status,software_payment_link,software_delivery_url,software_delivery_path,software_delivery_name,created_at,updated_at,customer_hidden_at&customer_hidden_at=${showHiddenPrivateRequests?'not.is.null':'is.null'}&status=neq.closed&order=created_at.desc&limit=50`);
      const visibleRows=Array.isArray(rows)?rows.filter(item=>item.request_type!=='software_requirement'):rows;
      const softwareReplyRows=Array.isArray(rows)?rows.filter(item=>item.request_type==='software_requirement'&&String(item.admin_reply||'').trim()):[];
      list.replaceChildren();
      if((!Array.isArray(visibleRows)||!visibleRows.length)&&!softwareReplyRows.length){const empty=document.createElement('p');empty.className='muted';empty.textContent=showHiddenPrivateRequests?'No hidden private requests.':'No private messages yet. Software requests appear under Your orders.';list.append(empty);return;}
      const labels={software_requirement:'Software / payment-link request',wiring_diagram:'Wiring request',suggestion:'Suggestion',service_requirement:'Service request',feature_request:'Website feature',issue:'Support request',other:'Other request'};
      visibleRows.forEach(item=>{
        const card=document.createElement('article');card.className='customer-private-request-card customer-order-card';
        const head=document.createElement('div');head.className='customer-orders-head';
        const tag=document.createElement('strong');tag.textContent=labels[item.request_type]||'Private request';
        const status=document.createElement('span');status.className='notification-count';status.textContent=String(item.status||'open').replace(/_/g,' ');
        head.append(tag,status);
        const title=document.createElement('h4');title.textContent=item.title||'Customer request';
        const body=document.createElement('p');body.textContent=item.body||'';
        const date=document.createElement('small');date.textContent='Submitted '+new Date(item.created_at).toLocaleString();
        card.append(head,title,body,date);
        if(item.customer_auto_reply){const reply=document.createElement('div');reply.className='customer-private-request-reply';const label=document.createElement('strong');label.textContent='AUTOMATIC CONFIRMATION';const text=document.createElement('p');text.textContent=item.customer_auto_reply;reply.append(label,text);card.append(reply);}if(item.admin_reply){const reply=document.createElement('div');reply.className='customer-private-request-reply';const label=document.createElement('strong');label.textContent='TEAM MESSAGE';const text=document.createElement('p');text.textContent=item.admin_reply;reply.append(label,text);card.append(reply);}if(item.software_product_id){const wf=document.createElement('div');wf.className='customer-private-request-reply';const workflowLabels={requested:'Request received',in_review:'Under review',quoted:'Price quote prepared',awaiting_payment:'Payment required',paid:'Payment verified',delivered:'Download available',cancelled:'Request cancelled'};const normalizedSoftwareStatus=String(item.software_status||'requested').toLowerCase();const st=document.createElement('strong');st.textContent='SOFTWARE ORDER · '+(workflowLabels[normalizedSoftwareStatus]||'Request received').toUpperCase();wf.append(st);const workflowMessages={requested:'Your request is saved. Our team must review it and set the price. No payment link is available yet.',in_review:'Our team is reviewing your software request. We will post the quote and next step here.',quoted:'Your price quote is ready. The payment link will appear here after the team issues it.',awaiting_payment:'Your price is confirmed. Use the secure Pay now link below to pay through Razorpay.',paid:'Payment has been verified. We will prepare the software and add the secure download here.',delivered:'Your software is ready. Use the secure download button below.',cancelled:'This software request has been cancelled.'};const softwareSteps=['Request','Quote','Payment','Preparing','Download'];const softwareStepByStatus={requested:0,in_review:1,quoted:1,awaiting_payment:2,paid:3,delivered:4,cancelled:-1};const currentSoftwareStep=softwareStepByStatus[normalizedSoftwareStatus]??0;const timeline=document.createElement('div');timeline.className='order-timeline software-order-timeline';softwareSteps.forEach((step,index)=>{const stepEl=document.createElement('span');stepEl.className=index<=currentSoftwareStep?'active':'';stepEl.textContent=step;timeline.append(stepEl);if(index<softwareSteps.length-1){const arrow=document.createTextNode(' → ');timeline.append(arrow);}});wf.append(timeline);const progress=document.createElement('p');progress.textContent=workflowMessages[normalizedSoftwareStatus]||workflowMessages.requested;wf.append(progress);if(item.updated_at){const updated=document.createElement('small');updated.textContent='Last updated '+new Date(item.updated_at).toLocaleString();wf.append(updated);}if(item.software_status==='awaiting_payment'&&item.software_payment_link){const pay=document.createElement('a');pay.href=item.software_payment_link;pay.target='_blank';pay.rel='noopener noreferrer';pay.className='button button-dark';pay.textContent='Pay now ↗';wf.append(pay);}else if(item.software_status==='awaiting_payment'){const note=document.createElement('p');note.textContent='Your price is being prepared. The secure payment link will appear here when it is ready.';wf.append(note);}if(item.software_status==='paid'){const note=document.createElement('p');note.textContent='Payment has been verified. Your secure download link will appear here when delivery is ready.';wf.append(note);}if(item.software_status==='delivered'&&item.software_delivery_path){const dl=document.createElement('button');dl.type='button';dl.className='button button-dark';dl.textContent='Download your file';dl.addEventListener('click',async function(){dl.disabled=true;try{if(item.software_delivery_path){const response=await fetch('/api/customer/software-download',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+await accessToken()},body:JSON.stringify({requestId:item.id})});const result=await response.json().catch(()=>({}));if(!response.ok||!result.downloadUrl)throw new Error(result.error||'Secure download could not be prepared.');const link=document.createElement('a');link.href=result.downloadUrl;link.download=result.fileName||'software-file.bin';link.rel='noopener noreferrer';document.body.append(link);link.click();link.remove();}else if(item.software_delivery_url){const link=document.createElement('a');link.href=item.software_delivery_url;link.target='_blank';link.rel='noopener noreferrer';link.click();}}catch(error){const note=document.createElement('p');note.textContent=error.message||'Download failed. Please retry.';note.className='admin-message admin-error';wf.append(note);}finally{dl.disabled=false;}});wf.append(dl);}card.append(wf);}
        const cancelRequest=document.createElement('button');cancelRequest.type='button';cancelRequest.className='customer-request-delete';cancelRequest.textContent='Cancel request';cancelRequest.setAttribute('aria-label','Cancel this request');cancelRequest.addEventListener('click',async function(){if(!window.confirm('Cancel this request? It will remain in your history marked Cancelled. Requests with an issued payment link or payment/delivery started need support review.'))return;cancelRequest.disabled=true;try{await rest('rpc/forum_cancel_own_customer_request',{method:'POST',body:{p_request_id:item.id}});await loadCustomerPrivateRequests();}catch(error){cancelRequest.disabled=false;const notice=document.createElement('p');notice.className='admin-message admin-error';notice.textContent=error.message||'Request could not be cancelled. Contact support if a payment link was already issued.';card.append(notice);}});card.append(cancelRequest);
        const hideRequest=document.createElement('button');hideRequest.type='button';hideRequest.className='button button-ghost';hideRequest.textContent=item.customer_hidden_at?'Restore to history':'Hide from history';hideRequest.addEventListener('click',async function(){hideRequest.disabled=true;try{await rest('rpc/forum_hide_customer_request',{method:'POST',body:{p_request_id:item.id,p_hidden:!item.customer_hidden_at}});await loadCustomerPrivateRequests();}catch(error){hideRequest.disabled=false;const notice=document.createElement('p');notice.className='admin-message admin-error';notice.textContent='History update failed: '+(error.message||'Please retry.');card.append(notice);}});card.append(hideRequest);
        list.append(card);
      });
      softwareReplyRows.forEach(item=>{
        const card=document.createElement('article');card.className='customer-private-request-card customer-order-card';
        const head=document.createElement('div');head.className='customer-orders-head';
        const tag=document.createElement('strong');tag.textContent='SOFTWARE REQUEST REPLY';
        const status=document.createElement('span');status.className='notification-count';status.textContent=String(item.software_status||'requested').replace(/_/g,' ');
        head.append(tag,status);
        const title=document.createElement('h4');title.textContent=item.title||'Software request';
        const reply=document.createElement('p');reply.textContent=item.admin_reply;
        const date=document.createElement('small');date.textContent='Team reply · '+new Date(item.updated_at||item.created_at).toLocaleString();
        const view=document.createElement('button');view.type='button';view.className='button button-ghost';view.textContent='View in My Orders';
        view.addEventListener('click',async()=>{document.querySelector('[data-dashboard-tab="orders"]')?.click();await loadCustomerOrders();const orderCard=document.querySelector('.customer-software-order-card[data-software-request-id="'+CSS.escape(item.id)+'"]');if(orderCard){orderCard.open=true;orderCard.scrollIntoView({behavior:'smooth',block:'center'});}});
        card.append(head,title,reply,date,view);list.append(card);
      });
    }catch(error){list.replaceChildren();const p=document.createElement('p');p.className='admin-message admin-error';p.textContent='Your private requests could not be loaded. '+(error.message||'Please retry.');list.append(p);}
  }

  async function loadCustomerOrders() {
    const panel = document.querySelector('#customer-orders');
    const list = panel?.querySelector('.customer-order-list');
    const customerId = session?.user?.id;
    if (!panel || !list || !customerId) return;
    let historyToggle=document.querySelector('#customer-order-history-toggle');
    if(!historyToggle){historyToggle=document.createElement('button');historyToggle.id='customer-order-history-toggle';historyToggle.type='button';historyToggle.className='button button-ghost';list.parentElement.insertBefore(historyToggle,list);historyToggle.addEventListener('click',function(){showHiddenOrders=!showHiddenOrders;loadCustomerOrders();});}
    historyToggle.textContent=showHiddenOrders?'Show active orders':'Show hidden orders';
    if(!panel.dataset.customerOrderArchiveBound){panel.dataset.customerOrderArchiveBound='true';panel.addEventListener('click',async function(event){
      const button=event.target.closest('.customer-order-hide');if(button){const orderId=button.getAttribute('data-order-id');if(!orderId||!session?.user?.id)return;const wasHidden=button.getAttribute('data-hidden')==='true';button.disabled=true;try{await rest('rpc/efsi_customer_hide_order',{method:'POST',body:{p_order_id:orderId,p_hidden:!wasHidden}});await loadCustomerOrders();}catch(error){button.disabled=false;const notice=document.createElement('p');notice.className='admin-message admin-error';notice.textContent='History update failed: '+(error.message||'Please retry.');list.prepend(notice);}return;}
      const softwareHide=event.target.closest('.customer-software-hide');if(softwareHide){const requestId=softwareHide.getAttribute('data-request-id');if(!requestId)return;const wasHidden=softwareHide.getAttribute('data-hidden')==='true';softwareHide.disabled=true;try{await rest('rpc/forum_hide_customer_request',{method:'POST',body:{p_request_id:requestId,p_hidden:!wasHidden}});await loadCustomerOrders();}catch(error){softwareHide.disabled=false;const notice=document.createElement('p');notice.className='admin-message admin-error';notice.textContent='History update failed: '+(error.message||'Please retry.');list.prepend(notice);}return;}
      const softwareCancel=event.target.closest('.customer-software-cancel');if(softwareCancel){const requestId=softwareCancel.getAttribute('data-request-id');if(!requestId)return;if(!window.confirm('Cancel this software request? Requests with a payment link or payment already started may require support review.'))return;softwareCancel.disabled=true;try{await rest('rpc/forum_cancel_own_customer_request',{method:'POST',body:{p_request_id:requestId}});await loadCustomerOrders();}catch(error){softwareCancel.disabled=false;const notice=document.createElement('p');notice.className='admin-message admin-error';notice.textContent='Request could not be cancelled: '+(error.message||'Please contact support.');list.prepend(notice);}return;}
      const softwareDownload=event.target.closest('.customer-software-download');if(softwareDownload){const requestId=softwareDownload.getAttribute('data-request-id');if(!requestId)return;softwareDownload.disabled=true;try{const response=await fetch('/api/customer/software-download',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+await accessToken()},body:JSON.stringify({requestId})});const result=await response.json().catch(()=>({}));if(!response.ok||!result.downloadUrl)throw new Error(result.error||'Secure download could not be prepared.');const link=document.createElement('a');link.href=result.downloadUrl;link.download=result.fileName||'software-file.bin';link.rel='noopener noreferrer';document.body.append(link);link.click();link.remove();}catch(error){const notice=document.createElement('p');notice.className='admin-message admin-error';notice.textContent=error.message||'Download failed. Please retry.';softwareDownload.closest('.customer-order-body')?.append(notice);}finally{softwareDownload.disabled=false;}}
    });}
    const requestId = ++ordersRequest;
    list.textContent = 'Loading your orders…';
    try {
      const [rows, softwareRows] = await Promise.all([
        rest(`orders?select=id,status,category,vehicle_brand,vehicle_type,vehicle_model,vehicle_year,ecu_manufacturer,ecu_model,reading_tool,selected_services,payment_status,payment_provider,provider_order_id,provider_payment_id,second_stage_amount,second_stage_status,second_stage_payment_link,created_at,updated_at,order_files!order_files_order_id_fkey(id,kind,original_name,object_path,created_at),customer_hidden_at&customer_id=eq.${encodeURIComponent(customerId)}&customer_hidden_at=${showHiddenOrders?'not.is.null':'is.null'}&order=created_at.desc&limit=50`),
        rest(`forum_customer_requests?select=id,request_type,title,body,status,admin_reply,customer_auto_reply,software_product_id,software_status,software_payment_link,software_delivery_path,software_delivery_name,created_at,updated_at,customer_hidden_at&request_type=eq.software_requirement&customer_hidden_at=${showHiddenOrders?'not.is.null':'is.null'}&status=neq.closed&order=created_at.desc&limit=50`).catch(()=>[])
      ]);
      if (requestId !== ordersRequest || session?.user?.id !== customerId) return;
      if ((!Array.isArray(rows)||!rows.length) && (!Array.isArray(softwareRows)||!softwareRows.length)) { list.textContent = showHiddenOrders?'No hidden orders.':'No orders yet. Your active and completed file and software requests will appear here.'; return; }
      const fileCards = (Array.isArray(rows)?rows:[]).map(order => {
        const files = Array.isArray(order.order_files) ? order.order_files : [];
        const originalFile = files.find(file => file.kind === 'original' && /^content\/[a-f0-9]{64}$/.test(String(file.object_path || '')));
        const processed = files.filter(file => file.kind === 'processed' && String(file.object_path || '').startsWith(`${customerId}/${order.id}/processed/`)).sort((a,b) => new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime());
        const latestResult = processed[0] || null;
        const vehicle = [order.vehicle_year, order.vehicle_brand, order.vehicle_model].filter(Boolean).join(' ');
        const status = String(order.status || 'New');
        const firstPaymentPaid = String(order.payment_status || '').toUpperCase() === 'PAID';
        const hasSecondStage = Number(order.second_stage_amount || 0) > 0 || status === 'Possible';
        const displayStatus = status === 'New' && firstPaymentPaid ? 'FILE REVIEW' : status === 'Possible' ? 'SECOND PAYMENT' : status.toUpperCase();
        const statusSteps = hasSecondStage ? ['PAID', 'FILE REVIEW', 'SECOND PAYMENT', 'PROCESSING', 'COMPLETED'] : ['PAID', 'FILE REVIEW', 'PROCESSING', 'COMPLETED'];
        const statusStepMap = hasSecondStage
          ? {'Payment Pending':-1,'New':1,'File Review':1,'Possible':2,'Not Possible':1,'Processing':3,'Revision Requested':3,'Revision In Progress':3,'Updated File Delivered':4,'Completed':4,'Cancelled':-1}
          : {'Payment Pending':-1,'New':1,'File Review':1,'Possible':1,'Not Possible':1,'Processing':2,'Revision Requested':2,'Revision In Progress':2,'Updated File Delivered':3,'Completed':3,'Cancelled':-1};
        const currentStepIndex = status === 'New' && !firstPaymentPaid ? -1 : (statusStepMap[status] ?? (firstPaymentPaid ? 1 : -1));
        const timeline = `<div class="order-timeline customer-order-timeline" aria-label="Order progress">${statusSteps.map((step, index) => `<span class="${index <= currentStepIndex ? 'active' : ''}">${step}</span>`).join(' <span aria-hidden="true">›</span> ')}</div>`;
        const statusMessages = {'Payment Pending':'Payment is waiting for confirmation.','New':'Your first payment is verified. Our team will review your file next.','File Review':'Our team is reviewing your file.','Processing':'Your file is being processed.','Possible':'Your file has passed the first review. Please complete the second payment below to continue.','Not Possible':'We cannot proceed with this service based on the file review. Please check Messages for details.','Revision Requested':'Your revision request has been received.','Revision In Progress':'Your revised file is being processed.','Updated File Delivered':'Your updated file is ready to download.','Completed':'Your completed file is ready to download.','Cancelled':'This order has been cancelled.'};
        const firstPayment = `<div class="customer-order-payment customer-first-payment"><p><strong>VERIFICATION CHARGE</strong>${firstPaymentPaid ? '<span class="paid">✓ PAID</span>' : '<span class="pending">PENDING</span>'}</p></div>`;
        const originalDownload = originalFile ? `<button type="button" class="customer-original-download" data-order-id="${escapeHtml(order.id)}" data-object-path="${escapeHtml(originalFile.object_path)}" data-file-name="${escapeHtml(originalFile.original_name)}">↓ Download Original File</button>` : '<small>Original file record is unavailable. Please contact our team.</small>';
        const completedDownload = latestResult ? `<button type="button" class="customer-file-download" data-order-id="${escapeHtml(order.id)}" data-object-path="${escapeHtml(latestResult.object_path)}" data-file-name="${escapeHtml(latestResult.original_name)}">↓ Download Completed File</button>` : '<small>Your completed file will appear here after processing.</small>';
        const fileSummary = `<div class="customer-order-files"><div class="customer-order-file-row"><span>1 · ORIGINAL FILE</span><b>${originalFile ? escapeHtml(originalFile.original_name) : 'Original file not available'}</b><small>Your uploaded file</small>${originalDownload}</div><div class="customer-order-file-row customer-order-result-row"><span>2 · COMPLETED FILE</span><b>${latestResult ? escapeHtml(latestResult.original_name) : 'Not ready yet'}</b><small>${latestResult ? 'Your processed file is ready' : 'Available here when the work is complete'}</small>${completedDownload}</div></div>`;
        const secondStage = hasSecondStage ? `<div class="customer-order-payment customer-second-payment"><p><strong>SECOND PAYMENT</strong>${order.second_stage_status === 'paid' ? '<span class="paid">✓ PAID</span>' : '<span class="pending">PAYMENT REQUIRED</span>'}</p>${(order.second_stage_status !== 'paid' && order.second_stage_payment_link) ? `<a href="${escapeHtml(order.second_stage_payment_link)}" target="_blank" rel="noopener noreferrer" class="button button-dark">PAY NOW</a>` : (order.second_stage_status !== 'paid' ? '<small>Your payment link will appear here when it is ready.</small>' : '')}</div>` : '';
        return `<details class="customer-order-card customer-order-collapsible" data-order-id="${escapeHtml(order.id)}"><summary class="customer-order-top"><b>File Order · ${escapeHtml(vehicle || order.category)}</b><span>${escapeHtml(displayStatus)} <span aria-hidden="true">＋</span></span></summary><div class="customer-order-body"><p><strong>Vehicle:</strong> ${escapeHtml(vehicle || order.category)}</p><p><strong>Service:</strong> ${escapeHtml((order.selected_services || []).join(', ') || order.category)}</p><p><strong>Date:</strong> ${new Date(order.created_at).toLocaleDateString()}</p><p class="customer-order-status-message">${escapeHtml(statusMessages[status] || 'Your order has been updated. See the progress and file details below.')}</p>${firstPayment}${timeline}${fileSummary}${secondStage}<small class="customer-order-updated">Last updated: ${new Date(order.updated_at || order.created_at).toLocaleString()}</small></div><div class="customer-order-actions"><button type="button" class="customer-messages-open" data-order-id="${escapeHtml(order.id)}">Message Our Team</button><button type="button" class="customer-order-hide" data-order-id="${escapeHtml(order.id)}" data-hidden="${order.customer_hidden_at ? 'true' : 'false'}">${order.customer_hidden_at ? 'Restore Order' : 'Hide Order'}</button></div></details>`;
      });
      const softwareCards = (Array.isArray(softwareRows)?softwareRows:[]).map(item=>{
        const rawStatus=String(item.software_status||'requested').toLowerCase();
        const labels={requested:'Request received',in_review:'Under review',quoted:'Price quote prepared',awaiting_payment:'Payment required',paid:'Payment verified',delivered:'Download available',cancelled:'Request cancelled'};
        const messages={requested:'Your software request has been received. Our team will review it and provide a price.',in_review:'Your request is under review. The team will update the quote and next step here.',quoted:'Your quote is ready. The secure payment link will appear here when issued.',awaiting_payment:'Your quote is confirmed. Pay securely using the Razorpay link below.',paid:'Payment verified. Your software is being prepared.',delivered:'Your software is ready for secure download.',cancelled:'This software request has been cancelled.'};
        const steps=['Request','Quote','Payment','Preparing','Download'];const stepMap={requested:0,in_review:1,quoted:1,awaiting_payment:2,paid:3,delivered:4,cancelled:-1};const current=stepMap[rawStatus]??0;
        const timeline=`<div class="order-timeline software-order-timeline">${steps.map((step,index)=>`<span class="${index<=current?'active':''}">${step}</span>`).join(' → ')}</div>`;
        const price=''; // The customer order view must not show a separate quote amount; Razorpay displays the admin-set payable amount.
        const payment=rawStatus==='awaiting_payment'&&item.software_payment_link?`<a class="button button-dark" href="${escapeHtml(item.software_payment_link)}" target="_blank" rel="noopener noreferrer">Pay Now ↗</a>`:'';
        const download=rawStatus==='delivered'&&item.software_delivery_path?`<button type="button" class="customer-software-download" data-request-id="${escapeHtml(item.id)}">Download software</button>`:'';
        const reply=item.admin_reply?`<div class="customer-private-request-reply"><strong>TEAM MESSAGE</strong><p>${escapeHtml(item.admin_reply)}</p></div>`:'';
        const canCancel=['requested','in_review','quoted'].includes(rawStatus)&&!item.software_payment_link;
        const cancelAction=canCancel?`<button type="button" class="customer-software-cancel" data-request-id="${escapeHtml(item.id)}">Cancel request</button>`:'';
        return `<details class="customer-order-card customer-order-collapsible customer-software-order-card" data-software-request-id="${escapeHtml(item.id)}"><summary class="customer-order-top"><b>Software Request: ${escapeHtml(item.title||'Software')}</b><span>${escapeHtml(labels[rawStatus]||'Request received')} <span aria-hidden="true">＋</span></span></summary><div class="customer-order-body"><p><strong>Request:</strong> ${escapeHtml(item.title||'Software request')}</p><p>${escapeHtml(item.body||'')}</p><p><strong>Submitted:</strong> ${new Date(item.created_at).toLocaleDateString()}</p>${timeline}<p>${escapeHtml(messages[rawStatus]||messages.requested)}</p>${price}${reply}${payment}${download}${item.updated_at?`<small>Last updated ${new Date(item.updated_at).toLocaleString()}</small>`:''}</div><div class="customer-order-actions">${cancelAction}<button type="button" class="customer-messages-open customer-software-messages-open" data-order-id="${escapeHtml(item.id)}" data-software-request="true">Messages</button><button type="button" class="customer-software-hide" data-request-id="${escapeHtml(item.id)}" data-hidden="${item.customer_hidden_at?'true':'false'}">${item.customer_hidden_at?'Restore to history':'Hide from history'}</button></div></details>`;
      });
      list.innerHTML = [...fileCards,...softwareCards].join('');
    } catch (error) { if (requestId === ordersRequest) list.textContent = `Your order history could not be loaded. ${error.message || 'Retry.'}`; }
  }

  async function loadCustomerNotifications() {
    const list = document.querySelector('#customer-notification-list');
    const customerId = session?.user?.id;
    if (!list || !customerId) return;
    list.textContent = 'Loading notifications…';
    try {
      const [rows, unreadMessages, softwareRows] = await Promise.all([
        rest(`notifications?select=id,order_id,message,is_read,created_at&customer_id=eq.${encodeURIComponent(customerId)}&order=created_at.desc&limit=20`),
        rest(`order_messages?select=id,order_id,message,created_at&customer_id=eq.${encodeURIComponent(customerId)}&sender_type=eq.admin&is_read=eq.false&order=created_at.desc&limit=20`),
        rest(`forum_customer_requests?select=id,title,software_status,updated_at,created_at&user_id=eq.${encodeURIComponent(customerId)}&request_type=eq.software_requirement&customer_hidden_at=is.null&status=neq.closed&order=updated_at.desc&limit=20`).catch(()=>[])
      ]);
      const unreadCount = rows.filter(n => !n.is_read).length + unreadMessages.length;
      const countEl = document.querySelector('#account-notification-badge');
      if (countEl) {
        countEl.textContent = unreadCount > 99 ? '99+' : (unreadCount > 0 ? String(unreadCount) : '');
        countEl.hidden = unreadCount === 0;
        countEl.setAttribute('aria-label', unreadCount+' unread notification'+(unreadCount===1?'':'s'));
      }
      const statusItems = rows.map(item => ({...item, kind:'status'}));
      const messageItems = unreadMessages.map(item => ({...item, kind:'message', message:'New reply from our team: '+item.message, is_read:false}));
      const softwareLabels={requested:'Request received',in_review:'Under review',quoted:'Price quote ready',awaiting_payment:'Payment required',paid:'Payment verified',delivered:'Download available',cancelled:'Request cancelled'};
      const softwareItems=(Array.isArray(softwareRows)?softwareRows:[]).map(item=>({...item,kind:'software',created_at:item.updated_at||item.created_at,message:'Software request update: '+(softwareLabels[String(item.software_status||'requested').toLowerCase()]||'Request updated')}));
      const combined = [...statusItems,...messageItems,...softwareItems].sort((a,b)=>new Date(b.created_at)-new Date(a.created_at)).slice(0,30);
      if (!combined.length) { list.innerHTML = '<small>No notifications yet.</small>'; return; }
      list.innerHTML = combined.map(item => item.kind==='message'
        ? `<button type="button" class="notification-item unread" data-message-order-id="${escapeHtml(item.order_id)}"><div><p>${escapeHtml(item.message)}</p><small>${new Date(item.created_at).toLocaleString()} · Open conversation</small></div><span class="unread-dot"></span></button>`
        : item.kind==='software'
          ? `<button type="button" class="notification-item software-update-item" data-software-request-id="${escapeHtml(item.id)}"><div><p>${escapeHtml(item.message)}</p><small>${escapeHtml(item.title||'Software request')} · ${new Date(item.created_at).toLocaleString()} · Open My Orders</small></div></button>`
          : `<article class="notification-item ${item.is_read ? '' : 'unread'}" data-notification-id="${escapeHtml(item.id)}" data-order-id="${escapeHtml(item.order_id)}"><div><p>${escapeHtml(item.message)}</p><small>${new Date(item.created_at).toLocaleString()}</small></div>${item.is_read ? '' : '<span class="unread-dot"></span>'}</article>`).join('');
    } catch (error) { list.innerHTML = `<small>Notifications could not be loaded: ${escapeHtml(error.message || 'Please retry.')}</small>`; }
  }

  async function openCustomerMessageNotification(orderId) {
    if (!orderId) return;
    if (!dialog.open) dialog.showModal();
    await loadCustomerOrders();
    let opener = document.querySelector('.customer-messages-open[data-order-id="'+CSS.escape(orderId)+'"]');
    if (!opener && !showHiddenOrders) {
      showHiddenOrders = true;
      await loadCustomerOrders();
      opener = document.querySelector('.customer-messages-open[data-order-id="'+CSS.escape(orderId)+'"]');
    }
    if (opener) opener.click();
    else message.textContent = 'The order linked to this message is not visible in your active or hidden order history.';
    await loadCustomerNotifications();
  }

  document.querySelector('#customer-notification-list')?.addEventListener('click',async function(event){
    const softwareButton=event.target.closest('[data-software-request-id]');
    if(softwareButton){
      if(!dialog.open)dialog.showModal();
      document.querySelector('[data-dashboard-tab="orders"]')?.click();
      await loadCustomerOrders();
      const orderCard=document.querySelector('.customer-software-order-card[data-software-request-id="'+CSS.escape(softwareButton.dataset.softwareRequestId)+'"]');
      if(orderCard){orderCard.open=true;orderCard.scrollIntoView({behavior:'smooth',block:'center'});}
      return;
    }
    const messageButton=event.target.closest('[data-message-order-id]');
    if(messageButton){await openCustomerMessageNotification(messageButton.dataset.messageOrderId);return;}
    const notification=event.target.closest('[data-notification-id]');
    if(notification?.dataset.notificationId)await markNotificationRead(notification.dataset.notificationId);
  });
  async function markNotificationRead(notificationId) {
    try {
      await rest(`notifications?id=eq.${encodeURIComponent(notificationId)}`, { method: 'PATCH', body: { is_read: true } });
      await loadCustomerNotifications();
    } catch {}
  }
  // Customer-private-request cards share the account's existing visual language.
  const privateRequestStyle=document.createElement('style');
  privateRequestStyle.textContent='.customer-private-request-card{padding:13px;margin:8px 0;border:1px solid #dfe6da;background:#fff;color:#17201e}.customer-private-request-card h4{font-size:14px;margin:8px 0 5px}.customer-private-request-card p{font-size:12px;line-height:1.55;white-space:pre-wrap;overflow-wrap:anywhere;margin:5px 0;color:#45524a}.customer-private-request-card small{font-size:10px;color:#667269}.customer-private-request-reply{margin-top:10px;padding:10px;background:#edf4dd;border-left:3px solid #8aa83b;color:#17201e}.customer-private-request-reply strong{font-size:10px;letter-spacing:.06em}.customer-private-request-reply p{color:#17201e}';
  document.head.appendChild(privateRequestStyle);

  function withStatusTimeout(promise, milliseconds, timeoutMessage) {
    let timer;
    return Promise.race([
      Promise.resolve(promise),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(timeoutMessage)), milliseconds); })
    ]).finally(() => clearTimeout(timer));
  }
  async function loadPendingCheckouts() {
    const customerId = session?.user?.id;
    const list = document.querySelector('#pending-checkout-list');
    if (!list || !customerId) return;
    try {
      const rows = await rest(`checkout_intents?select=id,status,request_json,original_name,original_size,amount_paise,currency,payment_provider,provider_order_id,expires_at,updated_at&customer_id=eq.${encodeURIComponent(customerId)}&status=in.(DRAFT,FILE_STAGED,PAYMENT_PENDING)&order=updated_at.desc&limit=10`);
      if (!rows?.length) { list.innerHTML = '<small>No incomplete checkouts.</small>'; return; }
      list.innerHTML = rows.map(item => {
        const req = item.request_json || {};
        const vehicle = [req.vehicleYear, req.vehicleBrand, req.vehicleModel].filter(Boolean).join(' ');
        return `<article class="pending-checkout-item"><div><b>${escapeHtml(vehicle || req.category || 'Saved request')}</b><small>${escapeHtml(req.category || '')} · ${escapeHtml(item.original_name || 'original file')}</small></div><button type="button" class="button button-dark resume-checkout" data-intent-id="${escapeHtml(item.id)}">Continue · ${escapeHtml(item.status)}</button></article>`;
      }).join('');
    } catch (error) { list.textContent = `Saved checkout could not be loaded. ${error.message || ''}`; }
  }

  const api = {
    supabaseUrl: SUPABASE_URL, supabaseAnonKey: SUPABASE_ANON_KEY, isConfigured: () => configured, getSession: () => session, getAuthEvent: () => authEvent, getAccessToken: accessToken, request, rest, upload, download,
    async signIn(email, password) { const result = await request('auth/v1/token?grant_type=password', { method: 'POST', body: { email, password } }); saveSession(withExpiry(result)); return result; },
    async signUp(email, password) { const result = await request('auth/v1/signup', { method: 'POST', body: { email, password } }); if (result.access_token) saveSession(withExpiry(result)); return result; },
    async signOut() { try { if (session?.access_token) await request('auth/v1/logout', { method: 'POST' }); } finally { unsubscribeRealtime(); saveSession(null); } },
    auth: {
      async updateUser(attributes) { return request('auth/v1/user', { method: 'PUT', body: attributes }); },
      async getUser() { return request('auth/v1/user'); },
      async verifyToken(tokenHash, type) { return request('auth/v1/verify', { method: 'POST', body: { type, token_hash: tokenHash } }); },
      async verifyRecoveryToken(tokenHash) { return api.auth.verifyToken(tokenHash, 'recovery'); },
      async resetPasswordForEmail(email, { redirectTo = window.location.origin } = {}) { const redirect = new URL(redirectTo, window.location.origin); if (redirect.origin !== window.location.origin) throw new Error('Password reset must return to this website.'); return request(`auth/v1/recover?redirect_to=${encodeURIComponent(redirect.toString())}`, { method: 'POST', body: { email } }); }
    }
  };
  window.EfsiSupabase = api;
  if (!document.querySelector('script[data-site-page-content]')) {
    const pageContentScript = document.createElement('script');
    pageContentScript.src = '/site-page-content.js';
    pageContentScript.defer = true;
    pageContentScript.dataset.sitePageContent = 'true';
    document.head.appendChild(pageContentScript);
  }

  const dialog = document.querySelector('#account-dialog');
  if (!dialog) return;
  setupCustomerDashboard();
  const form = document.querySelector('#auth-form');
  const resetForm = document.querySelector('#auth-reset-form');
  const message = document.querySelector('.account-message');
  const passwordInput = document.querySelector('#auth-password');
  const confirmSignupPassword = document.querySelector('#auth-confirm-signup-password');
  const submit = document.querySelector('.auth-submit');
  const resetSubmit = document.querySelector('#auth-reset-submit');
  const authTabs = document.querySelector('.auth-tabs');
  const accountTitle = document.querySelector('#account-title');
  const accountIntro = document.querySelector('.account-intro');
  let mode = 'signin';

  function setMode(nextMode, clearMessage = true) {
    mode = nextMode;
    document.querySelectorAll('.auth-tab').forEach(tab => tab.classList.toggle('active', tab.dataset.mode === mode));
    const signingUp = mode === 'signup';
    passwordInput.autocomplete = signingUp ? 'new-password' : 'current-password';
    confirmSignupPassword.hidden = !signingUp; confirmSignupPassword.disabled = !signingUp; confirmSignupPassword.required = signingUp; confirmSignupPassword.value = '';
    submit.innerHTML = signingUp ? 'Create account <span>→</span>' : 'Sign in <span>→</span>';
    if (clearMessage) { message.textContent = ''; message.classList.remove('account-message-warning'); }
  }
  function showSignIn(text = '') { emailVerificationPending = false; authTabs.hidden = false; form.hidden = false; resetForm.hidden = true; document.querySelector('.auth-reset').hidden = false; accountTitle.textContent = 'Sign in to your account'; accountIntro.textContent = 'Save requests and access your private file history.'; setMode('signin', false); message.textContent = text; message.classList.remove('account-message-warning'); message.setAttribute('role', 'status'); }
  function showEmailVerification(email) {
    emailVerificationPending = true;
    if (!dialog.open) dialog.showModal();
    authTabs.hidden = true; form.hidden = true; resetForm.hidden = true; document.querySelector('.auth-reset').hidden = true;
    accountTitle.textContent = 'Confirm your email';
    accountIntro.textContent = 'Your account request has been received. One more step is required before you can sign in.';
    message.classList.add('account-message-warning'); message.setAttribute('role', 'alert');
    message.innerHTML = '<div class="email-verification-alert"><span class="email-verification-icon" aria-hidden="true">!</span><div><strong class="email-verification-title">EMAIL VERIFICATION REQUIRED</strong><p class="email-verification-copy">We sent a confirmation link to <b>' + escapeHtml(email) + '</b>.</p><p class="email-verification-copy">Open your inbox and tap the verification link to activate your account. If you do not see the email, check your Spam or Junk folder.</p><p class="email-verification-next">After confirming your email, return here and sign in.</p></div></div><button type="button" class="email-verification-back">← Back to sign in</button>';
  }
  message.addEventListener('click', event => { if (event.target.closest('.email-verification-back')) showSignIn(''); });
  function showPasswordReset(text = '') { authTabs.hidden = true; form.hidden = true; resetForm.hidden = false; document.querySelector('.auth-reset').hidden = true; accountTitle.textContent = 'Set a new password'; accountIntro.textContent = 'Choose a new password for your customer account.'; message.textContent = text; if (!dialog.open) dialog.showModal(); document.querySelector('#auth-new-password').focus(); }

  document.querySelector('#account-trigger').addEventListener('click', () => { dialog.showModal(); if (session?.user?.id) { loadCustomerOrders(); loadPendingCheckouts(); loadCustomerPrivateRequests(); loadCustomerNotifications(); subscribeToOrders(); } });
  function openCustomerMessagesFromHash() {
    if (!['#account-messages','#check-your-messages'].includes(window.location.hash)) return;
    if (!dialog.open) dialog.showModal();
    if (session?.user?.id) {
      loadCustomerPrivateRequests();
      loadCustomerOrders();
      loadPendingCheckouts();
      loadCustomerNotifications();
      subscribeToOrders();
      const requests = document.querySelector('#customer-private-requests');
      if (requests) { requests.hidden = false; requests.scrollIntoView({block:'start',behavior:'smooth'}); }
    } else {
      const intro = document.querySelector('.account-intro');
      if (intro) intro.textContent = 'Sign in to view your software requests, payment links and private replies from the site team.';
    }
  }
  window.addEventListener('hashchange', openCustomerMessagesFromHash);
  if (['#account-messages','#check-your-messages'].includes(window.location.hash)) setTimeout(openCustomerMessagesFromHash, 0);
  document.querySelector('#refresh-private-requests')?.addEventListener('click',loadCustomerPrivateRequests);
  document.querySelector('#customer-notification-list')?.addEventListener('click', async event => {
    const item = event.target.closest('.notification-item');
    if (!item) return;
    const notificationId = item.dataset.notificationId;
    const orderId = item.dataset.orderId;
    if (notificationId) markNotificationRead(notificationId);
    if (orderId) { dialog.close(); }
  });
  document.querySelector('#pending-checkout-list')?.addEventListener('click', async event => {
    const button = event.target.closest('.resume-checkout');
    if (!button) return;
    const originalButtonText = button.textContent;
    button.disabled = true;
    button.textContent = 'Checking payment...';
    message.setAttribute('role', 'status');
    message.setAttribute('aria-live', 'polite');
    message.style.fontSize = '13px';
    message.style.fontWeight = '600';
    message.textContent = 'Checking saved checkout and payment status. Please wait; do not pay again during this check.';
    try {
      const rows = await withStatusTimeout(
        rest(`checkout_intents?select=id,status,request_json,original_name,original_mime,original_size,original_sha256,storage_path,amount_paise,currency,payment_provider,provider_order_id,provider_payment_id,expires_at,updated_at&status=in.(DRAFT,FILE_STAGED,PAYMENT_PENDING)&id=eq.${encodeURIComponent(button.dataset.intentId)}&customer_id=eq.${encodeURIComponent(session?.user?.id || '')}&limit=1`),
        20000,
        'Loading the saved checkout timed out. No new payment was started; retry the check.'
      );
      const intent = rows?.[0];
      if (!intent) throw new Error('Saved checkout was not found. It may have expired.');
      if (intent.payment_provider || intent.provider_order_id) {
        message.textContent = 'Checking the existing payment reference with the payment provider. Do not pay again while this check runs.';
        button.textContent = 'Verifying payment...';
        if (!intent.payment_provider || !intent.provider_order_id) {
          message.textContent = 'This saved checkout has an incomplete payment reference. It has not been reopened for payment to avoid a duplicate charge. Please retry recovery later or contact support.';
          return;
        }
        let response;
        let result;
        const recoveryController = new AbortController();
        const recoveryTimer = setTimeout(() => recoveryController.abort(), 45000);
        try {
          const access = await accessToken();
          response = await fetch('/api/payment/reconcile', { method:'POST', headers:{'Content-Type':'application/json', ...(access ? {Authorization:`Bearer ${access}`} : {})}, body:JSON.stringify({intentId:intent.id}), signal: recoveryController.signal });
          result = await response.json().catch(() => null);
        } catch (error) {
          message.textContent = error.name === 'AbortError'
            ? 'Payment status check timed out after 45 seconds. No new payment was started. If your bank/UPI shows a debit, do not pay again; retry recovery later.'
            : 'Payment status could not be checked. No new payment was started. Do not pay again if your bank/UPI shows a debit; retry recovery later.';
          return;
        } finally {
          clearTimeout(recoveryTimer);
        }
        if (response.ok && result?.status === 'PAID') {
          await loadCustomerOrders();
          await loadPendingCheckouts();
          message.textContent = `Payment recovered. Order ${result.orderId || ''} is now available in your account.`;
          dialog.close();
          return;
        }
        const reason = String(result?.error || `Payment recovery failed (HTTP ${response.status}).`);
        message.textContent = `${reason} The checkout was not reopened for another payment. If your bank/UPI shows a debit, do not pay again; retry recovery or contact support.`;
        return;
      }
      window.dispatchEvent(new CustomEvent('efsi:resume-checkout', { detail: intent }));
      dialog.close();
    } catch (error) {
      message.textContent = error.message || 'The saved checkout could not be resumed.';
    } finally {
      button.disabled = false;
      button.textContent = originalButtonText;
    }
  });
  document.querySelector('#customer-orders .customer-order-list')?.addEventListener('click', async event => {
    const button = event.target.closest('.customer-pay-now'); if (!button || button.disabled) return;
    const orderId = button.dataset.orderId;
    if (!orderId) return;
    button.disabled = true;
    const prevText = button.textContent;
    button.textContent = 'Processing…';
    try {
      if (typeof window.Razorpay !== 'function') {
        await new Promise((resolve, reject) => {
          const script = document.createElement('script');
          script.src = 'https://checkout.razorpay.com/v1/checkout.js';
          script.onload = resolve;
          script.onerror = () => reject(new Error('Razorpay Checkout SDK failed to load.'));
          document.head.appendChild(script);
        });
      }
      const token = await accessToken();
      const res = await fetch('/api/payment/second-stage/create-order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ orderId })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to initialize payment.');

      const rzp = new window.Razorpay({
        key: data.keyId,
        amount: data.amount,
        currency: data.currency,
        order_id: data.providerOrderId,
        name: data.businessName || 'ECU FILE SERVICE INDIA',
        description: 'Second-Stage Service Fee',
        handler: async function (response) {
          button.textContent = 'Verifying…';
          try {
            const verifyToken = await accessToken();
            const verifyRes = await fetch('/api/payment/second-stage/verify', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${verifyToken}` },
              body: JSON.stringify({
                orderId,
                razorpayOrderId: response.razorpay_order_id,
                razorpayPaymentId: response.razorpay_payment_id,
                razorpaySignature: response.razorpay_signature
              })
            });
            const verifyData = await verifyRes.json();
            if (!verifyRes.ok) throw new Error(verifyData.error || 'Payment verification failed.');
            await loadCustomerOrders();
          } catch (err) {
            alert(err.message || 'Verification error.');
            button.disabled = false;
            button.textContent = prevText;
          }
        },
        modal: {
          ondismiss: function () {
            button.disabled = false;
            button.textContent = prevText;
          }
        }
      });
      rzp.open();
    } catch (err) {
      alert(err.message || 'Payment failed to start.');
      button.disabled = false;
      button.textContent = prevText;
    }
  });

  document.querySelector('#customer-orders .customer-order-list')?.addEventListener('click', async event => {
    const button = event.target.closest('.customer-original-download'); if (!button || button.disabled) return;
    const orderId = button.dataset.orderId; const objectPath = button.dataset.objectPath || '';
    if (!/^[0-9a-f-]{36}$/i.test(orderId || '') || !/^content\/[a-f0-9]{64}$/.test(objectPath)) { message.textContent = 'This original-file link is not valid for your account.'; return; }
    button.disabled = true;
    try { const blob = await download(`private-ecu-files/${objectPath}`); const url = URL.createObjectURL(blob); const link = document.createElement('a'); link.href = url; link.download = button.dataset.fileName || 'original-file.bin'; link.click(); setTimeout(() => URL.revokeObjectURL(url), 30000); message.textContent = 'Your original file download has started.'; } catch (error) { message.textContent = error.message || 'The original file could not be downloaded.'; } finally { button.disabled = false; }
  });

  document.querySelector('#customer-orders .customer-order-list')?.addEventListener('click', async event => {
    const button = event.target.closest('.customer-file-download'); if (!button || button.disabled) return;
    const orderId = button.dataset.orderId; const objectPath = button.dataset.objectPath || '';
    if (!/^[0-9a-f-]{36}$/i.test(orderId || '') || !objectPath.startsWith(`${session?.user?.id}/${orderId}/processed/`)) { message.textContent = 'This file link is not valid for your account.'; return; }
    button.disabled = true;
    try { const blob = await download(`private-ecu-files/${objectPath}`); const url = URL.createObjectURL(blob); const link = document.createElement('a'); link.href = url; link.download = button.dataset.fileName || 'processed-file.bin'; link.click(); setTimeout(() => URL.revokeObjectURL(url), 30000); message.textContent = 'Your private file download has started.'; } catch (error) { message.textContent = error.message || 'The file could not be downloaded.'; } finally { button.disabled = false; }
  });

  document.querySelector('#customer-orders .customer-order-list')?.addEventListener('click', async event => {
    const button = event.target.closest('.customer-messages-open'); if (!button) return;
    const orderId = button.dataset.orderId;
    if (button.dataset.softwareRequest === 'true') {
      openSoftwareRequestMessagesDialog(orderId);
      return;
    }
    openMessagesDialog(orderId);
  });

  async function openSoftwareRequestMessagesDialog(requestId) {
    const card = document.querySelector(`[data-software-request-id="${CSS.escape(requestId)}"]`);
    if (!card) return;
    const dialog = document.createElement('dialog');
    dialog.className = 'account-dialog';
    dialog.innerHTML = `<div class="messages-dialog" style="padding:20px;max-width:500px">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:15px">
        <h3 style="margin:0;font-size:16px">Software Request Messages</h3>
        <button type="button" class="dialog-close-btn" style="padding:4px 8px">Close</button>
      </div>
      <div class="messages-list" style="max-height:300px;overflow-y:auto;border:1px solid var(--line);padding:10px;margin-bottom:15px;background:#fcfdfb;display:grid;gap:8px">Loading...</div>
      <form class="message-send-form" style="display:flex;gap:8px">
        <textarea name="message" required placeholder="Message the team about this software request..." maxlength="2000" style="flex:1;height:60px;padding:8px;resize:vertical"></textarea>
        <button type="submit" class="button" style="align-self:flex-end">Send</button>
      </form>
    </div>`;
    document.body.appendChild(dialog);
    dialog.showModal();
    dialog.querySelector('.dialog-close-btn').addEventListener('click', () => dialog.close());
    const list = dialog.querySelector('.messages-list');
    const form = dialog.querySelector('.message-send-form');
    async function loadMessages() {
      try {
        const response = await rest(`forum_customer_requests?id=eq.${encodeURIComponent(requestId)}&select=id,title,body,admin_reply,customer_auto_reply,created_at,updated_at&limit=1`);
        const item = Array.isArray(response) ? response[0] : null;
        if (!item) throw new Error('Software request not found.');
        const entries = [];
        if (item.customer_auto_reply) entries.push({who:'TEAM',message:item.customer_auto_reply,at:item.created_at});
        if (item.body) entries.push({who:'YOU',message:item.body,at:item.created_at});
        if (item.admin_reply) entries.push({who:'ADMIN SUPPORT',message:item.admin_reply,at:item.updated_at||item.created_at});
        list.innerHTML = entries.length ? entries.map(m => `<div style="padding:8px 12px;border-radius:6px;background:${m.who==='ADMIN SUPPORT'||m.who==='TEAM'?'#eef3ec':'#f1f5f9'};font-size:12px"><div style="display:flex;justify-content:space-between;margin-bottom:4px;font:750 10px var(--mono);color:#55605b"><span>${m.who}</span><span>${new Date(m.at).toLocaleString()}</span></div><div style="white-space:pre-wrap;word-break:break-word">${escapeHtml(m.message)}</div></div>`).join('') : '<p>No messages yet.</p>';
        list.scrollTop = list.scrollHeight;
      } catch (error) { list.textContent = error.message || 'Could not load request messages.'; }
    }
    await loadMessages();
    const textarea = form.querySelector('textarea');
    textarea.disabled = true;
    form.querySelector('button[type="submit"]').disabled = true;
    const note = document.createElement('small');
    note.textContent = 'You can view the request and team reply here. Sending new messages is not available for this request yet.';
    form.replaceWith(note);
    dialog.addEventListener('close', () => dialog.remove());
  }

  async function openMessagesDialog(orderId) {
    const dialog = document.createElement('dialog');
    dialog.className = 'account-dialog';
    dialog.innerHTML = `<div class="messages-dialog" style="padding:20px;max-width:500px">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:15px">
        <h3 style="margin:0;font-size:16px">Order Messages</h3>
        <button type="button" class="dialog-close-btn" style="padding:4px 8px">Close</button>
      </div>
      <div class="messages-list" style="max-height:300px;overflow-y:auto;border:1px solid var(--line);padding:10px;margin-bottom:15px;background:#fcfdfb;display:grid;gap:8px">Loading...</div>
      <form class="message-send-form" style="display:flex;gap:8px">
        <textarea name="message" required placeholder="Type a message related to this order..." maxlength="2000" style="flex:1;height:60px;padding:8px;resize:vertical"></textarea>
        <button type="submit" class="button" style="align-self:flex-end">Send</button>
      </form>
    </div>`;
    document.body.appendChild(dialog);
    dialog.showModal();

    dialog.querySelector('.dialog-close-btn').addEventListener('click', () => dialog.close());
    const list = dialog.querySelector('.messages-list');
    const form = dialog.querySelector('.message-send-form');

    async function loadMessages() {
      try {
        const res = await fetch(`/api/orders/messages?orderId=${encodeURIComponent(orderId)}`, { headers: { Authorization: `Bearer ${session.access_token}` } });
        const result = await res.json();
        if (!res.ok) throw new Error(result?.error || 'Failed to load messages.');
        list.innerHTML = result.messages.length ? result.messages.map(m => `
          <div style="padding:8px 12px;border-radius:6px;background:${m.sender_type==='admin'?'#eef3ec':'#f1f5f9'};font-size:12px">
            <div style="display:flex;justify-content:space-between;margin-bottom:4px;font:750 10px var(--mono);color:#55605b">
              <span>${m.sender_type==='admin'?'ADMIN SUPPORT':'YOU'}</span>
              <span>${new Date(m.created_at).toLocaleString()}</span>
            </div>
            <div style="white-space:pre-wrap;word-break:break-word">${escapeHtml(m.message)}</div>
          </div>
        `).join('') : '<p style="color:#78847f;font-size:12px;margin:0">No messages yet. Send a message to our support team regarding this order.</p>';
        list.scrollTop = list.scrollHeight;
        await loadCustomerNotifications();
      } catch (e) { list.innerHTML = `<p style="color:#b91c1c;font-size:12px">${escapeHtml(e.message)}</p>`; }
    }

    await loadMessages();

    form.addEventListener('submit', async e => {
      e.preventDefault();
      const textarea = form.querySelector('textarea');
      const msg = textarea.value.trim();
      if (!msg) return;
      try {
        const res = await fetch('/api/orders/messages', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` }, body: JSON.stringify({ orderId, message: msg }) });
        const result = await res.json();
        if (!res.ok) throw new Error(result?.error || 'Failed to send message.');
        textarea.value = '';
        loadMessages();
      } catch (e) { alert(e.message); }
    });

    dialog.addEventListener('close', () => dialog.remove());
  }
  document.querySelector('.dialog-close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });
  document.querySelectorAll('.auth-tab').forEach(tab => tab.addEventListener('click', () => setMode(tab.dataset.mode)));
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!configured) { message.textContent = 'Customer accounts are not connected yet.'; return; }
    const values = new FormData(form); const email = String(values.get('email') || '').trim();
    if (mode === 'signup' && values.get('password') !== values.get('confirmPassword')) { message.textContent = 'The passwords do not match.'; return; }
    submit.disabled = true; message.classList.remove('account-message-warning'); message.textContent = 'Connecting securely…';
    try { if (mode === 'signup') { const result = await api.signUp(email, values.get('password')); const confirmationPending = !result.access_token; if (confirmationPending) showEmailVerification(result.user?.email || email); else { message.textContent = 'Account created. You are signed in.'; message.classList.remove('account-message-warning'); } } else { await api.signIn(email, values.get('password')); message.textContent = `Signed in as ${session.user?.email || email}.`; } passwordInput.value = ''; confirmSignupPassword.value = ''; }
    catch (error) { message.textContent = error.message; } finally { submit.disabled = false; renderAccountState(); }
  });
  document.querySelector('.auth-reset').addEventListener('click', async () => {
    if (!configured) { message.textContent = 'Customer accounts are not connected yet.'; return; }
    const emailInput = document.querySelector('#auth-email'); const email = emailInput.value.trim();
    if (!email || !emailInput.checkValidity()) { message.textContent = 'Enter a valid email address first.'; emailInput.focus(); return; }
    message.textContent = 'Sending a password reset email…';
    try { await api.auth.resetPasswordForEmail(email, { redirectTo: window.location.origin }); message.textContent = 'If an account uses that email, a reset link will arrive shortly. Check your inbox and spam folder.'; } catch (error) { message.textContent = error.message || 'The reset request could not be sent.'; }
  });
  document.querySelector('.auth-reset-back').addEventListener('click', () => { authEvent = null; saveSession(null); showSignIn(); });
  resetForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (!configured || authEvent !== 'PASSWORD_RECOVERY' || !session?.access_token) { showSignIn('Open a valid password recovery link before setting a new password.'); return; }
    const newPassword = document.querySelector('#auth-new-password').value; const confirmPassword = document.querySelector('#auth-confirm-password').value;
    if (newPassword.length < 8) { message.textContent = 'Choose a password with at least 8 characters.'; return; }
    if (newPassword !== confirmPassword) { message.textContent = 'The passwords do not match.'; return; }
    resetSubmit.disabled = true; message.textContent = 'Updating your password…';
    try { await api.auth.updateUser({ password: newPassword }); authEvent = null; saveSession(null); showSignIn('Your password has been updated.'); } catch (error) { message.textContent = error.message || 'Your password could not be updated.'; } finally { resetSubmit.disabled = false; }
  });

  async function handleAuthCallback() {
    const query = new URLSearchParams(location.search); const fragment = new URLSearchParams(location.hash.replace(/^#/, ''));
    const getParam = name => fragment.get(name) || query.get(name); const type = String(getParam('type') || '').toLowerCase(); const recovery = type === 'recovery' || type === 'password_recovery' || type === 'signup';
    const authError = getParam('error_description') || getParam('error'); if (!recovery && !authError) return;
    history.replaceState(null, document.title, location.pathname);
    if (authError) { showSignIn(`This ${type === 'signup' ? 'signup confirmation' : 'password reset'} link could not be used: ${authError}.`); if (!dialog.open) dialog.showModal(); return; }
    try {
      const access = getParam('access_token'); const hash = getParam('token_hash');
      if (access) saveSession(withExpiry({ access_token: access, refresh_token: getParam('refresh_token'), token_type: getParam('token_type') || 'bearer', expires_in: Number(getParam('expires_in')) || 3600, expires_at: Number(getParam('expires_at')) || undefined }));
      else if (hash) { saveSession(null); saveSession(withExpiry(await api.auth.verifyToken(hash, type))); }
      else throw new Error('The link did not include a valid session.');
      const user = await api.auth.getUser(); if (!user?.id) throw new Error('The session is invalid or expired.');
      saveSession({ ...session, user });
      if (type === 'signup') { renderAccountState(); message.textContent = 'Account confirmed. You’re signed in and can view your orders below.'; }
      else { authEvent = 'PASSWORD_RECOVERY'; showPasswordReset('Enter and confirm your new password below.'); }
    } catch (error) { authEvent = null; saveSession(null); showSignIn(error.message || 'This link is invalid or expired.'); if (!dialog.open) dialog.showModal(); }
  }

  document.querySelector('.account-signout').addEventListener('click', async () => { try { await api.signOut(); message.textContent = 'You are signed out.'; } catch (error) { message.textContent = error.message; } });
  fetch('/api/health', { cache: 'no-store' }).then(r => r.ok ? r.json() : null).then(result => { configured = Boolean(result?.configured); if (!configured && !message.textContent) message.textContent = 'Customer accounts are not connected yet. Supabase server configuration is required.'; }).catch(() => { if (!message.textContent) message.textContent = 'Account service is unavailable. Please retry.'; });
  handleAuthCallback();
  renderAccountState();
})();
