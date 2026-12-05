(function init() {
  const backend = window.EfsiSupabase;
  if (!backend) {
    setTimeout(init, 100);
    return;
  }
  const loginPanel = document.querySelector('#admin-login');
  const deniedPanel = document.querySelector('#admin-denied');
  const dashboard = document.querySelector('#admin-dashboard');
  const message = document.querySelector('#admin-auth-message');
  const pricingForm = document.querySelector('#pricing-form');
  const pricingInput = document.querySelector('#file-verification-price');
  const pricingMessage = document.querySelector('#pricing-message');
  const searchInput = document.querySelector('#order-search');
  const statusFilter = document.querySelector('#order-status-filter');
  const resultFilter = document.querySelector('#order-result-filter');
  const sortSelect = document.querySelector('#order-sort-order');

  let orders = [];
  let adminOrderNotifications = [];
  let showArchivedOrders = false;
  let showArchivedCustomerRequests = false;
  let attachmentPreviewUrls = [];
  let photoPreviewObserver = null;
  let realtimeClient = null;
  let ordersChannel = null;
  let adminUnreadMessages = [];

  function escape(value) {
    return String(value ?? '').replace(/[&<>"']/g, function(c) {
      return ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[c];
    });
  }
  function formatINR(paise) { return new Intl.NumberFormat('en-IN',{style:'currency',currency:'INR',minimumFractionDigits:0,maximumFractionDigits:2}).format(Number(paise||0)/100); }
  async function parseJson(response){const text=await response.text();try{return text?JSON.parse(text):{};}catch{return {error:text||('Server error ('+response.status+')')};}}
  async function configured(){const response=await fetch('/api/health',{cache:'no-store'});const result=await parseJson(response);return response.ok&&Boolean(result.configured);}
  function setSignedOut(){loginPanel.hidden=false;deniedPanel.hidden=true;dashboard.hidden=true;document.querySelector('#admin-signout').hidden=true;message.textContent='';unsubscribeRealtime();}
  function showDenied(text){loginPanel.hidden=true;deniedPanel.hidden=false;dashboard.hidden=true;document.querySelector('#admin-signout').hidden=true;document.querySelector('#admin-denied-message').textContent=text;unsubscribeRealtime();}

  function subscribeRealtime(){
    if(!window.supabase?.createClient||!backend.getSession()?.user?.id)return;
    if(!realtimeClient)realtimeClient=window.supabase.createClient(backend.supabaseUrl,backend.supabaseAnonKey,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}});
    const token=backend.getSession()?.access_token;
    try{realtimeClient.realtime.setAuth(token);}catch{};
    unsubscribeRealtime();
    ordersChannel=realtimeClient.channel('admin-orders')
      .on('postgres_changes',{event:'*',schema:'public',table:'orders'},function(){loadOrders();})
      .on('postgres_changes',{event:'*',schema:'public',table:'order_files'},function(){loadOrders();})
      .on('postgres_changes',{event:'*',schema:'public',table:'order_attachments'},function(){loadOrders();})
      .on('postgres_changes',{event:'INSERT',schema:'public',table:'order_messages'},function(){refreshAdminMessageNotifications();})
      .subscribe();
  }
  function unsubscribeRealtime(){try{ordersChannel&&realtimeClient?.removeChannel(ordersChannel);}catch{}ordersChannel=null;}

  async function loadPricing(){
    try{
      const response=await fetch('/api/pricing',{cache:'no-store'});
      const pricing=await parseJson(response);
      if(!response.ok)throw new Error(pricing.error||'Pricing could not be loaded.');
      pricingInput.value=(Number(pricing.fileVerificationPricePaise)/100).toFixed(2);
      pricingInput.disabled=false;
      pricingForm.querySelector('button[type="submit"]').disabled=false;
      pricingMessage.textContent='Current fee: '+formatINR(pricing.fileVerificationPricePaise)+'.';
    }catch(error){
      pricingMessage.textContent=error.message;
      pricingMessage.classList.add('admin-error');
    }
  }

  pricingForm.addEventListener('submit',async function(event){
    event.preventDefault();
    const button=pricingForm.querySelector('button[type="submit"]');
    button.disabled=true;
    pricingMessage.classList.remove('admin-error');
    try{
      const price=Number(pricingInput.value);
      if(!Number.isFinite(price)||price<0||price>1000000)throw new Error('Enter a price from ₹0 to ₹1,000,000.');
      const token=await backend.getAccessToken();
      const response=await fetch('/api/pricing',{method:'PATCH',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify({fileVerificationPricePaise:Math.round(price*100)})});
      const result=await parseJson(response);
      if(!response.ok)throw new Error(result.error||('Price could not be saved ('+response.status+').'));
      pricingMessage.textContent='Saved fee: '+formatINR(result.fileVerificationPricePaise)+'.';
    }catch(error){
      pricingMessage.textContent=error.message;
      pricingMessage.classList.add('admin-error');
    }finally{
      button.disabled=false;
    }
  });

  async function loadOrders(){
    const statusMessage=document.querySelector('#orders-message');
    const orderList=document.querySelector('#order-list');
    let archiveToggle=document.querySelector('#admin-orders-archive-toggle');
    if(orderList&&!archiveToggle){archiveToggle=document.createElement('button');archiveToggle.id='admin-orders-archive-toggle';archiveToggle.type='button';archiveToggle.className='button button-ghost';orderList.parentElement.insertBefore(archiveToggle,orderList);archiveToggle.addEventListener('click',function(){showArchivedOrders=!showArchivedOrders;loadOrders();});}
    if(archiveToggle)archiveToggle.textContent=showArchivedOrders?'Show active orders':'Show archived orders';
    statusMessage.textContent='Loading orders…';
    statusMessage.classList.remove('admin-error');
    try{
      orders=await backend.rest(`orders?select=id,customer_id,status,admin_archived_at,category,vehicle_brand,vehicle_type,vehicle_model,vehicle_year,ecu_manufacturer,ecu_model,reading_tool,module_details,selected_services,notes,contact_name,contact_phone,contact_email,payment_status,payment_provider,provider_order_id,provider_payment_id,verification_amount_paise,second_stage_amount,second_stage_status,second_stage_paid_at,second_stage_payment_link,created_at,updated_at,order_files!order_files_order_id_fkey(id,kind,original_name,object_path,size_bytes,created_at),order_attachments!order_attachments_order_id_fkey(id,kind,original_name,object_path,mime_type,size_bytes,created_at)&admin_archived_at=${showArchivedOrders?'not.is.null':'is.null'}&order=created_at.desc&limit=500`);
      if(!Array.isArray(orders))throw new Error('The orders response was not a list.');
      try {
        const revisionResult = await adminApi('/api/admin/orders/revision-status');
        const revisionNotifications = revisionResult.notifications;
        adminOrderNotifications = Array.isArray(revisionNotifications) ? revisionNotifications : [];
      } catch (notificationLoadError) {
        adminOrderNotifications = [];
        console.warn('Revision status history could not be loaded:', notificationLoadError.message);
      }
      document.querySelector('#stat-total').textContent = orders.length;
      document.querySelector('#stat-payment-pending').textContent = orders.filter(function(o){return o.status==='Payment Pending'||o.payment_status==='PENDING';}).length;
      document.querySelector('#stat-processing').textContent = orders.filter(function(o){return ['File Review','Processing'].includes(o.status);}).length;
      document.querySelector('#stat-completed').textContent = orders.filter(function(o){return o.status==='Completed';}).length;

      const statAll = document.querySelector('#stat-all');
      if (statAll) statAll.textContent = orders.length;
      const statNew = document.querySelector('#stat-new');
      if (statNew) statNew.textContent = orders.filter(function(o){return o.status==='New';}).length;
      const statActive = document.querySelector('#stat-active');
      if (statActive) statActive.textContent = orders.filter(function(o){return ['File Review','Processing'].includes(o.status);}).length;
      renderOrders();
      statusMessage.textContent='';
      updateAdminFolderBadges();
    }catch(error){
      statusMessage.textContent=error.message;
      statusMessage.classList.add('admin-error');
      updateAdminFolderBadges();
    }
  }

  document.querySelectorAll('.admin-stat-card[data-status-filter]').forEach(function(card){
    card.addEventListener('click',function(){
      statusFilter.value=card.dataset.statusFilter||'all';
      if(searchInput)searchInput.value='';
      if(resultFilter)resultFilter.value='all';
      renderOrders();
      document.querySelector('#order-list')?.scrollIntoView({behavior:'smooth',block:'start'});
    });
  });

  function renderOrders(){
    const list=document.querySelector('#order-list');
    const query=(searchInput?.value||'').toLowerCase().trim();
    const statusVal=statusFilter?.value||'all';
    const resultVal=resultFilter?.value||'all';
    const sortVal=sortSelect?.value||'newest';

    let filtered=orders.filter(function(order){
      const files=order.order_files||[];
      const hasProcessed=files.some(function(f){return f.kind==='processed';});

      if(query){
        const text=[
          order.id,
          order.contact_name,
          order.contact_phone,
          order.contact_email,
          order.vehicle_brand,
          order.vehicle_model,
          order.vehicle_type,
          order.category,
          (order.selected_services||[]).join(' ')
        ].join(' ').toLowerCase();
        if(!text.includes(query))return false;
      }

      if(statusVal!=='all'){
        if(statusVal==='New'){
          if(order.status!=='New')return false;
        }else if(statusVal==='Payment Pending'){
          if(order.status!=='Payment Pending'&&order.payment_status!=='PENDING')return false;
        }else if(statusVal==='Processing'){
          if(!['File Review','Processing'].includes(order.status))return false;
        }else if(order.status!==statusVal){
          return false;
        }
      }

      if(resultVal==='ready'){
        if(!hasProcessed)return false;
      }else if(resultVal==='pending'){
        if(hasProcessed)return false;
      }

      return true;
    });

    filtered.sort(function(a,b){
      const tA=new Date(a.created_at).getTime();
      const tB=new Date(b.created_at).getTime();
      return sortVal==='oldest'?(tA-tB):(tB-tA);
    });

    if(!filtered.length){
      list.innerHTML='<div class="admin-empty">No orders match the search and filter criteria.</div>';
      return;
    }

    const statuses=['File Review','Processing','Possible','Not Possible','Completed','Cancelled','Payment Pending','Revision Requested','Revision In Progress','Updated File Delivered'];

    function renderOrderCard(order){
      const services=(order.selected_services||[]).join(', ');
      const files=order.order_files||[];
      const originalFile=files.find(function(f){return f.kind==='original';});
      const processedFile=files.filter(function(f){return f.kind==='processed';}).sort(function(a,b){return new Date(b.created_at||0)-new Date(a.created_at||0);})[0];
      const module=order.category==='ECU'?[order.ecu_manufacturer,order.ecu_model].filter(Boolean).join(' · ')||'Not specified':order.category==='AIRBAG'?(order.module_details||'Not specified'):'Historical dashboard order';
      const attachments=Array.isArray(order.order_attachments)?order.order_attachments:[];
      const photoRows=attachments.map(function(att){const label=att.kind==='module_photo'?'AIRBAG MODULE PHOTO':'PART-NUMBER PHOTO';return '<div class="admin-airbag-attachment"><div class="admin-file-info"><span>'+label+'</span><b>'+escape(att.original_name)+' ('+Math.max(1,Math.round((att.size_bytes||0)/1024))+' KB)</b></div><img class="admin-airbag-photo" data-photo-path="'+escape(att.object_path)+'" alt="'+escape(label)+'" loading="lazy"><div class="admin-file-actions"><button class="button button-ghost" type="button" data-admin-download="true" data-object-path="'+escape(att.object_path)+'" data-file-name="'+escape(att.original_name)+'">Download Photo</button></div></div>';}).join('');
      const payment=[order.payment_status||'PENDING',order.payment_provider||'—'].join(' · ');
      const paymentRef=order.provider_payment_id||order.razorpay_payment_id||'—';

      const compactTitle=[order.vehicle_year,order.vehicle_brand,order.vehicle_model].filter(Boolean).join(' ')||'Vehicle details unavailable';
      const shortId=String(order.id||'').slice(0,8).toUpperCase();
      const revisionNotice=(Array.isArray(adminOrderNotifications)?adminOrderNotifications:[]).filter(function(item){return item.order_id===order.id&&/^(Revision Requested|Revision In Progress|Updated File Delivered):/.test(String(item.message||''));}).sort(function(a,b){return new Date(b.created_at||0)-new Date(a.created_at||0);})[0];
      const displayStatus=revisionNotice?.message.match(/^(Revision Requested|Revision In Progress|Updated File Delivered):/)?.[1]||order.status;
      const originalLabel=originalFile?'Original file ready':'Original file missing';
      const resultLabel=processedFile?'Result ready':'Result pending';
      return '<details class="admin-order-detail">'+
        '<summary class="admin-order-summary">'+
          '<span class="admin-order-summary-main"><b>'+escape(compactTitle)+'</b><small>ORDER '+escape(shortId)+' · '+escape(new Date(order.created_at).toLocaleDateString('en-IN'))+'</small></span>'+
          '<span class="admin-order-summary-meta"><span class="admin-status-badge">'+escape(displayStatus)+'</span><small>'+escape(originalLabel)+' · '+escape(resultLabel)+'</small></span>'+
          '<span class="admin-order-summary-toggle" aria-hidden="true">Open</span>'+
        '</summary>'+
        '<article class="admin-order" data-order-id="'+escape(order.id)+'">'+
        '<div class="admin-order-head">'+
          '<div>'+
            '<span class="admin-order-id">ORDER '+escape(order.id)+'</span>'+
            '<h2>'+escape(order.vehicle_year?(order.vehicle_year+' '):'')+escape(order.vehicle_brand)+' '+escape(order.vehicle_model)+'</h2>'+
            '<time>'+escape(new Date(order.created_at).toLocaleString())+'</time>'+
          '</div>'+
          '<span class="admin-status-badge">'+escape(displayStatus)+'</span>'+
        '</div>'+
        '<div class="admin-order-grid">'+
          '<div><small>CUSTOMER</small><b>'+escape(order.contact_name)+' · '+escape(order.contact_phone)+'<br>'+escape(order.contact_email||'')+'</b></div>'+
          '<div><small>SYSTEM / VEHICLE TYPE</small><b>'+escape(order.category)+' · '+escape(order.vehicle_type)+'</b></div>'+
          '<div><small>ECU / MODULE</small><b>'+escape(order.category==='AIRBAG'?'Airbag SRS module':module)+'</b></div>'+
          (order.category==='AIRBAG'&&order.module_details?'<div style="grid-column:1/-1"><small>AIRBAG MODULE DETAILS</small><b>'+escape(order.module_details)+'</b></div>':'')+
          '<div><small>READING TOOL</small><b>'+escape(order.category==='ECU'?(order.reading_tool||'Not specified'):'Not applicable')+'</b></div>'+
          '<div><small>FILE SERVICES</small><b>'+escape(services)+'</b></div>'+
          '<div><small>FILE VERIFICATION FEE</small><b>'+(order.verification_amount_paise!=null?escape(formatINR(order.verification_amount_paise)):'—')+'</b></div>'+
          '<div><small>PAYMENT STATUS</small><b>'+escape(payment)+'<br><span style="font-family:var(--mono);font-size:9px;color:#7f8a84">Ref: '+escape(paymentRef)+'</span></b></div>'+
          '<div><small>RESULT AVAILABILITY</small><b>'+(processedFile?'<span style="color:#586b24">Processed Result Ready</span>':'<span style="color:#a87a2a">Result Pending</span>')+'</b></div>'+
          (order.status==='Possible' ? ('<div class="admin-second-stage-wrap" style="grid-column:1/-1;border-top:1px solid #e3e8df;margin-top:8px;padding-top:8px"><small style="display:block;font:800 8px var(--mono);color:#7d8983;letter-spacing:0.1em;margin-bottom:3px">SECOND-STAGE PAYMENT</small><div style="display:flex;gap:8px;align-items:center"><input type="number" id="stage-amount-'+escape(order.id)+'" value="'+(order.second_stage_amount?Math.round(order.second_stage_amount/100):'')+'" placeholder="Amount (₹ rupees)" style="padding:4px;width:120px;font-size:11px"><button class="button button-dark" type="button" onclick="window.handleAdminSetSecondStage(\''+escape(order.id)+'\')">Create Payment Link</button>'+(order.second_stage_status==='paid'?'<span style="color:#586b24;font-size:11px;margin-left:8px">✓ Payment verified by Razorpay</span>':(order.second_stage_payment_link_id?'<span style="color:#a87a2a;font-size:11px;margin-left:8px">Awaiting Razorpay confirmation</span>':(order.second_stage_payment_link?'<span style="color:#a87a2a;font-size:11px;margin-left:8px">Legacy payment link · awaiting verification</span>':'<span style="color:#7f8a84;font-size:11px;margin-left:8px">Payment link not created</span>')))+'</div></div>') : '')+
        '</div>'+
        (order.notes?('<div style="margin-bottom:14px;padding:10px 14px;background:#f9fbf7;border:1px solid #e8ede3;font-size:11px"><small style="display:block;font:800 8px var(--mono);color:#7d8983;letter-spacing:0.1em;margin-bottom:3px">CUSTOMER NOTES</small>'+escape(order.notes)+'</div>'):'')+
        '<div class="admin-files-box">'+
          (photoRows?'<div class="admin-airbag-photos"><small style="display:block;font:800 9px var(--mono);letter-spacing:.1em;color:#7f8a84;margin-bottom:10px">CUSTOMER AIRBAG PHOTOS</small>'+photoRows+'</div>':'')+
          (originalFile?('<div class="admin-file-row"><div class="admin-file-info"><span>ORIGINAL FILE</span><b>'+escape(originalFile.original_name)+' ('+Math.round((originalFile.size_bytes||0)/1024)+' KB)</b></div><div class="admin-file-actions"><button class="button button-ghost" type="button" data-admin-download="true" data-object-path="'+escape(originalFile.object_path)+'" data-file-name="'+escape(originalFile.original_name)+'">Download Original</button></div></div>'):'<div style="font-size:11px;color:#7f8a84">Original file record missing.</div>')+
          (processedFile?('<div class="admin-file-row" style="background:#f4f8ec"><div class="admin-file-info"><span>PROCESSED RESULT</span><b>'+escape(processedFile.original_name)+' ('+Math.round((processedFile.size_bytes||0)/1024)+' KB)</b></div><div class="admin-file-actions"><button class="button button-ghost" type="button" data-admin-download="true" data-object-path="'+escape(processedFile.object_path)+'" data-file-name="'+escape(processedFile.original_name)+'">Download Result</button><button class="button button-ghost" type="button" data-admin-delete-processed="true" data-order-id="'+escape(order.id)+'" data-file-id="'+escape(processedFile.id)+'">Delete Result</button></div></div>'):'<div style="font-size:11px;color:#a87a2a">Processed result not uploaded yet.</div>')+
          '<div class="admin-upload-wrap">'+
            '<input type="file" id="upload-input-'+escape(order.id)+'">'+
            '<button class="button button-dark" type="button" onclick="window.handleAdminUpload(\''+escape(order.id)+'\')">'+(files.some(function(f){return f.kind==='processed';})?'Upload Revised Result':'Upload Processed Result')+'</button>'+
          '</div>'+
        '</div>'+
        '<div class="admin-order-footer">'+
          '<div class="admin-status-row">'+
            '<label for="status-select-'+escape(order.id)+'" style="font:800 9px var(--mono);color:#7f8a84;letter-spacing:0.1em">UPDATE STATUS:</label>'+
            '<select id="status-select-'+escape(order.id)+'" class="order-status-select" onchange="window.handleAdminStatusUpdate(\''+escape(order.id)+'\', this.value)">'+
              (order.status==='New'?'<option value="New" selected disabled>New · initial status</option>':'')+statuses.map(function(st){return '<option value="'+st+'" '+(displayStatus===st?'selected':'')+'>'+st+'</option>';}).join('')+
            '</select>'+
            '<button class="button button-ghost" type="button" onclick="window.openAdminMessages(\''+escape(order.id)+'\')">Customer Support Messages</button>'+
            '<button class="button button-ghost admin-order-archive-action" type="button" data-order-id="'+escape(order.id)+'" data-archived="'+(order.admin_archived_at?'true':'false')+'">'+(order.admin_archived_at?'Restore order':'Archive order')+'</button>'+
          '</div>'+
          '<p class="admin-message" role="status"></p>'+
        '</div>'+
        '</article>'+
        '</details>';
    }

    const customerGroups=new Map();
    filtered.forEach(function(order){
      const key=String(order.customer_id||order.contact_email||order.contact_phone||order.id);
      if(!customerGroups.has(key))customerGroups.set(key,{key:key,orders:[]});
      customerGroups.get(key).orders.push(order);
    });
    list.innerHTML=Array.from(customerGroups.values()).map(function(group){
      const first=group.orders[0];
      const pending=group.orders.filter(function(order){return ['New','File Review','Processing','Payment Pending'].includes(order.status)||order.payment_status==='PENDING';}).length;
      const name=first.contact_name||'Customer';
      const contact=[first.contact_phone,first.contact_email].filter(Boolean).join(' · ');
      return '<details class="admin-customer-folder">'+
        '<summary><span class="admin-customer-folder-main"><b>'+escape(name)+'</b><small>'+escape(contact||'Contact details not available')+'</small></span>'+
        '<span class="admin-customer-folder-count">'+group.orders.length+' order'+(group.orders.length===1?'':'s')+(pending?' · '+pending+' pending':'')+'</span></summary>'+
        '<div class="admin-customer-orders">'+group.orders.map(renderOrderCard).join('')+'</div></details>';
    }).join('');
    loadAdminAirbagPhotoPreviews();
  }

  async function loadAdminAirbagPhotoPreviews(){
    if (photoPreviewObserver) photoPreviewObserver.disconnect();
    attachmentPreviewUrls.forEach(function(url){URL.revokeObjectURL(url);});
    attachmentPreviewUrls=[];
    const images=[...document.querySelectorAll('.admin-airbag-photo[data-photo-path]')];
    const loadOne=async function(img){
      if(img.dataset.previewLoaded)return;
      img.dataset.previewLoaded='true';
      try{const blob=await backend.download('private-ecu-files/'+img.dataset.photoPath);const url=URL.createObjectURL(blob);attachmentPreviewUrls.push(url);img.src=url;}
      catch{img.alt='Private photo preview unavailable; use Download Photo.';img.classList.add('photo-unavailable');}
    };
    if(typeof IntersectionObserver==='function'){
      photoPreviewObserver=new IntersectionObserver(function(entries,observer){entries.forEach(function(entry){if(entry.isIntersecting){observer.unobserve(entry.target);loadOne(entry.target);}});},{rootMargin:'180px'});
      images.forEach(function(img){photoPreviewObserver.observe(img);});
    }else{await Promise.all(images.map(loadOne));}
  }

  document.querySelector('#order-list')?.addEventListener('click',async function(event){
    const archiveButton=event.target.closest('.admin-order-archive-action');
    if(archiveButton){
      const orderId=archiveButton.getAttribute('data-order-id');
      const wasArchived=archiveButton.getAttribute('data-archived')==='true';
      if(!orderId)return;
      if(!wasArchived&&!window.confirm('Remove this order from the active admin list? Payment, customer, and private file records will be retained and the order can be restored.'))return;
      archiveButton.disabled=true;
      try{await backend.rest('rpc/efsi_admin_archive_order',{method:'POST',body:{p_order_id:orderId,p_archived:!wasArchived}});await loadOrders();document.querySelector('#orders-message').textContent=wasArchived?'Order restored to active list.':'Order removed from active list. Payment and file records are retained.';}
      catch(error){document.querySelector('#orders-message').textContent='Archive update failed: '+(error.message||'Please retry.');document.querySelector('#orders-message').classList.add('admin-error');archiveButton.disabled=false;}
      return;
    }
    const deleteFileButton=event.target.closest('button[data-admin-delete-processed]');
    if(deleteFileButton){
      const orderId=deleteFileButton.dataset.orderId;
      const fileId=deleteFileButton.dataset.fileId;
      if(!orderId||!fileId||!window.confirm('Permanently delete this processed result? Customers will no longer be able to download this version.'))return;
      deleteFileButton.disabled=true;
      try{await adminApi('/api/admin/orders/processed-file',{method:'DELETE',body:JSON.stringify({orderId,fileId})});await loadOrders();document.querySelector('#orders-message').textContent='Processed result deleted from private storage and order records.';}
      catch(error){document.querySelector('#orders-message').textContent='Delete failed: '+error.message;document.querySelector('#orders-message').classList.add('admin-error');deleteFileButton.disabled=false;}
      return;
    }
    const button=event.target.closest('button[data-admin-download]');
    if(!button)return;
    window.downloadAdminFile(button.dataset.objectPath,button.dataset.fileName);
  });

  window.downloadAdminFile = async function(objectPath, name) {
    try {
      const blob = await backend.download('private-ecu-files/'+objectPath);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = name || 'file.bin';
      a.click();
      setTimeout(function(){ URL.revokeObjectURL(url); }, 30000);
    } catch (error) {
      document.querySelector('#orders-message').textContent = error.message;
      document.querySelector('#orders-message').classList.add('admin-error');
    }
  };

  window.handleAdminUpload = async function(id) {
    const card = document.querySelector('[data-order-id="'+CSS.escape(id)+'"]');
    const fileInput = document.querySelector('#upload-input-'+CSS.escape(id));
    const local = card?.querySelector('.admin-message');
    const file = fileInput?.files?.[0];
    const order = orders.find(function(o){return o.id===id;});
    const hadProcessedFile = Array.isArray(order?.order_files) && order.order_files.some(function(item){return item.kind==='processed';});
    const userId = order?.customer_id;
    const session = backend.getSession();

    if (!file) {
      if (local) { local.textContent = 'Select a file to upload first.'; local.classList.add('admin-error'); }
      return;
    }
    if (!userId || !session?.user?.id || file.size > 50 * 1024 * 1024) {
      if (local) {
        local.textContent = !userId ? 'Order owner details are missing.' : file.size > 50 * 1024 * 1024 ? 'File exceeds the 50 MB limit.' : 'Admin session is missing.';
        local.classList.add('admin-error');
      }
      return;
    }

    if (local) { local.textContent = hadProcessedFile ? 'Uploading revised result to private storage…' : 'Uploading processed result to private storage…'; local.classList.remove('admin-error'); }
    let storageUploadComplete = false;
    try {
      const safeName = file.name.normalize('NFKD').replace(/[^\w.-]+/g, '_').slice(-180) || 'processed.bin';
      const objectPath = userId+'/'+id+'/processed/'+crypto.randomUUID()+'_'+safeName;
      await backend.upload('private-ecu-files/'+objectPath, file);
      storageUploadComplete = true;
      // PostgREST returns 201 with an empty body by default for INSERT.
      // backend.rest throws on non-2xx responses, so a null parsed body is still success.
      await backend.rest('order_files', {
        method: 'POST',
        body: {
          order_id: id,
          owner_id: userId,
          kind: 'processed',
          bucket_id: 'private-ecu-files',
          object_path: objectPath,
          original_name: file.name.slice(0, 255),
          mime_type: file.type || 'application/octet-stream',
          size_bytes: file.size,
          uploaded_by: session.user.id
        }
      });
      let completionStatusMessage = 'Processed file uploaded and linked successfully.';
      const secondStagePending = Number(order?.second_stage_amount || 0) > 0 &&
        String(order?.second_stage_status || 'pending').toLowerCase() !== 'paid';
      if (secondStagePending) {
        completionStatusMessage = 'Processed file uploaded. The second payment is still pending, so the order status was not changed.';
      } else {
        const nextStatus = hadProcessedFile ? 'Updated File Delivered' : 'Completed';
        try {
          await backend.rest('orders?id=eq.' + encodeURIComponent(id), {
            method: 'PATCH',
            body: { status: nextStatus }
          });
          completionStatusMessage = hadProcessedFile
            ? 'Revised file uploaded. Order status updated to Updated File Delivered.'
            : 'Processed file uploaded. Order status updated to Completed.';
        } catch (statusError) {
          completionStatusMessage = 'File uploaded, but the order status could not be updated automatically. Please update it manually: ' + statusError.message;
          console.warn('Processed file uploaded, but automatic order completion failed:', statusError.message);
        }
      }
      try {
        const notificationToken = await backend.getAccessToken();
        const notificationResponse = await fetch('/api/admin/orders/processed-file-notification', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer '+notificationToken },
          body: JSON.stringify({ orderId: id, isReplacement: hadProcessedFile })
        });
        if (!notificationResponse.ok) console.warn('Processed file was uploaded, but the member notification could not be saved.');
      } catch (notificationError) {
        console.warn('Processed file was uploaded, but its member notification request failed:', notificationError.message);
      }
      if (local) local.textContent = completionStatusMessage + ' Member notification sent when available.';
      await loadOrders();
    } catch (error) {
      if (local) {
        local.textContent = storageUploadComplete ? 'File uploaded to private storage, but the order record failed: '+error.message : error.message;
        local.classList.add('admin-error');
      }
    }
  };

  window.handleAdminSetSecondStage = async function(id) {
    const card = document.querySelector('[data-order-id="'+CSS.escape(id)+'"]');
    const inputAmount = document.querySelector('#stage-amount-'+CSS.escape(id));
    const local = card?.querySelector('.admin-message');
    const amountVal = Number(inputAmount?.value);
    if (!Number.isFinite(amountVal) || amountVal <= 0) {
      if (local) { local.textContent = 'Enter a valid positive amount in rupees.'; local.classList.add('admin-error'); }
      return;
    }
    if (local) { local.textContent = 'Creating Razorpay Payment Link…'; local.classList.remove('admin-error'); }
    try {
      const token = await backend.getAccessToken();
      const response = await fetch('/api/admin/orders/second-stage/create-payment-link', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer '+token },
        body: JSON.stringify({ orderId: id, amountRupees: amountVal })
      });
      const result = await parseJson(response);
      if (!response.ok) throw new Error(result.error || 'Second-stage payment link could not be created.');
      if (local) local.textContent = 'Second-stage payment link created successfully.';
      await loadOrders();
    } catch (error) {
      if (local) {
        local.textContent = error.message;
        local.classList.add('admin-error');
      }
    }
  };

  window.handleAdminMarkSecondStageUnpaid = async function(id) {
    if (!confirm('This will only mark the payment as UNPAID in the website records. It does NOT refund or reverse the actual Razorpay payment. Are you sure?')) return;
    const card = document.querySelector('[data-order-id="'+CSS.escape(id)+'"]');
    const local = card?.querySelector('.admin-message');
    if (local) { local.textContent = 'Marking unpaid…'; local.classList.remove('admin-error'); }
    try {
      const token = await backend.getAccessToken();
      const response = await fetch('/api/admin/orders/second-stage/mark-unpaid', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer '+token },
        body: JSON.stringify({ orderId: id })
      });
      const result = await parseJson(response);
      if (!response.ok) throw new Error(result.error || 'Second-stage payment could not be marked unpaid.');
      await loadOrders();
    } catch (error) {
      if (local) {
        local.textContent = error.message;
        local.classList.add('admin-error');
      }
    }
  };

  window.handleAdminMarkSecondStagePaid = async function(id) {
    const card = document.querySelector('[data-order-id="'+CSS.escape(id)+'"]');
    const local = card?.querySelector('.admin-message');
    if (local) { local.textContent = 'Marking paid…'; local.classList.remove('admin-error'); }
    try {
      const token = await backend.getAccessToken();
      const response = await fetch('/api/admin/orders/second-stage/mark-paid', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer '+token },
        body: JSON.stringify({ orderId: id })
      });
      const result = await parseJson(response);
      if (!response.ok) throw new Error(result.error || 'Second-stage payment could not be marked paid.');
      await loadOrders();
    } catch (error) {
      if (local) {
        local.textContent = error.message;
        local.classList.add('admin-error');
      }
    }
  };

  window.handleAdminStatusUpdate = async function(id, status) {
    const card = document.querySelector('[data-order-id="'+CSS.escape(id)+'"]');
    const local = card?.querySelector('.admin-message');
    if (local) { local.textContent = 'Saving status…'; local.classList.remove('admin-error'); }
    try {
      const token = await backend.getAccessToken();
      const response = await fetch('/api/admin/orders/status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer '+token },
        body: JSON.stringify({ orderId: id, status })
      });
      const result = await parseJson(response);
      if (!response.ok) throw new Error(result.error || 'The order status could not be saved.');
      await loadOrders();
    } catch (error) {
      if (local) {
        local.textContent = error.message;
        local.classList.add('admin-error');
      }
    }
  };


  const siteContentForm = document.querySelector('#site-content-form');
  const siteContentMessage = document.querySelector('#site-content-message');
  async function recordAdminAuditEvent(event, requestId) {
    try {
      await adminApi('/api/admin/audit-event', { method:'POST', body:JSON.stringify({event,requestId}) });
      return true;
    } catch (_) {
      return false;
    }
  }
  async function adminApi(path, options = {}) {
    const token = await backend.getAccessToken();
    const response = await fetch(path, { ...options, headers: { ...(options.body ? {'Content-Type':'application/json'} : {}), Authorization:'Bearer '+token, ...(options.headers||{}) } });
    const result = await parseJson(response);
    if (!response.ok) throw new Error(result.error || 'The request could not be completed.');
    return result;
  }
  function localDateTime(value) {
    if (!value) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    const local = new Date(date.getTime() - date.getTimezoneOffset()*60000);
    return local.toISOString().slice(0,16);
  }
  const publicContactForm=document.querySelector('#public-contact-form');
  const publicContactMessage=document.querySelector('#public-contact-message');
  async function loadPublicContactSettings(){
    if(!publicContactForm)return;
    try{const result=await adminApi('/api/admin/site-settings');const s=result.settings||{};
      publicContactForm.elements.namedItem('telegram_url').value=s.telegram_url||'';
      publicContactMessage.textContent='Current public contact details loaded.';
    }catch(error){publicContactMessage.textContent=error.message;publicContactMessage.classList.add('admin-error');}
  }
  publicContactForm?.addEventListener('submit',async event=>{
    event.preventDefault();const button=publicContactForm.querySelector('button[type="submit"]');button.disabled=true;publicContactMessage.classList.remove('admin-error');publicContactMessage.textContent='Saving…';
    try{const data=new FormData(publicContactForm);const result=await adminApi('/api/admin/site-settings',{method:'PATCH',body:JSON.stringify({telegram_url:String(data.get('telegram_url')||'').trim()})});publicContactForm.elements.namedItem('telegram_url').value=result.settings?.telegram_url||'';publicContactMessage.textContent='Saved successfully. Reload the homepage to verify the Telegram link.';}
    catch(error){publicContactMessage.textContent=error.message;publicContactMessage.classList.add('admin-error');}
    finally{button.disabled=false;}
  });


  const sitePageContentForm=document.querySelector('#site-page-content-form');
  const sitePageSelect=document.querySelector('#site-page-select');
  const sitePageContentMessage=document.querySelector('#site-page-content-message');
  const sitePageFields={
    meta_title:document.querySelector('#site-page-meta-title'),
    meta_description:document.querySelector('#site-page-meta-description'),
    hero_heading:document.querySelector('#site-page-hero-heading'),
    hero_highlight:document.querySelector('#site-page-hero-highlight'),
    hero_intro:document.querySelector('#site-page-hero-intro')
  };
  let sitePageContentCache={};
  function renderSitePageContent(){
    if(!sitePageSelect)return;
    const content=sitePageContentCache[sitePageSelect.value]||{};
    Object.entries(sitePageFields).forEach(([key,field])=>{if(field)field.value=content[key]||'';});
    if(sitePageContentMessage){sitePageContentMessage.classList.remove('admin-error');sitePageContentMessage.textContent='Editing '+sitePageSelect.options[sitePageSelect.selectedIndex].text+'. Blank fields keep the built-in page text.';}
  }
  async function loadSitePageContent(){
    if(!sitePageContentForm)return;
    try{
      const result=await adminApi('/api/admin/site-page-content');
      sitePageContentCache={};
      (Array.isArray(result.pages)?result.pages:[]).forEach(page=>{sitePageContentCache[page.page_slug]=page.content||{};});
      renderSitePageContent();
    }catch(error){
      if(sitePageContentMessage){sitePageContentMessage.textContent=error.message+' Apply the site page text migration before using this manager.';sitePageContentMessage.classList.add('admin-error');}
    }
  }
  sitePageSelect?.addEventListener('change',renderSitePageContent);
  sitePageContentForm?.addEventListener('submit',async event=>{
    event.preventDefault();
    const button=sitePageContentForm.querySelector('button[type="submit"]');
    const content={};
    Object.entries(sitePageFields).forEach(([key,field])=>{content[key]=field?field.value.trim():'';});
    button.disabled=true;
    sitePageContentMessage?.classList.remove('admin-error');
    try{
      const result=await adminApi('/api/admin/site-page-content',{method:'PATCH',body:JSON.stringify({page_slug:sitePageSelect.value,content})});
      sitePageContentCache[sitePageSelect.value]=result.page?.content||{};
      renderSitePageContent();
      if(sitePageContentMessage)sitePageContentMessage.textContent='Page text saved. Refresh the public page to see the changes.'+(result.auditLogged===false?' Activity log entry could not be recorded.':'');
    }catch(error){
      if(sitePageContentMessage){sitePageContentMessage.textContent=error.message;sitePageContentMessage.classList.add('admin-error');}
    }finally{button.disabled=false;}
  });
  async function loadSiteContent() {
    const list = document.querySelector('#site-content-list');
    try {
      const result = await adminApi('/api/admin/site-content');
      list.innerHTML = (result.items||[]).map(item => '<article class="admin-order-card" style="padding:14px;margin-bottom:10px"><div style="display:flex;gap:12px;justify-content:space-between;flex-wrap:wrap"><div><span class="form-kicker">'+escape(item.kind)+' · '+escape(item.placement)+'</span><h3>'+escape(item.title)+'</h3><p>'+escape(item.body||'')+'</p><small>'+escape(item.is_published?'Published':'Draft / hidden')+' · Starts '+escape(item.starts_at?new Date(item.starts_at).toLocaleString():'now')+(item.ends_at?' · Ends '+escape(new Date(item.ends_at).toLocaleString()):'')+'</small></div><div style="display:flex;gap:8px;align-items:flex-start"><button type="button" class="button button-ghost" data-edit-content-id="'+escape(item.id)+'">Edit</button><button type="button" class="button button-ghost" data-content-id="'+escape(item.id)+'" data-published="'+String(Boolean(item.is_published))+'">'+(item.is_published?'Hide':'Publish')+'</button><button type="button" class="button button-ghost" data-delete-content-id="'+escape(item.id)+'">Delete</button></div></div></article>').join('') || '<p>No announcements, offers or ads have been created.</p>';
      list.querySelectorAll('button[data-edit-content-id]').forEach(button => button.addEventListener('click', () => {
        const item=(result.items||[]).find(x=>x.id===button.dataset.editContentId); if(!item)return;
        const set=(name,value)=>{const field=siteContentForm.elements.namedItem(name);if(field)field.value=value??'';};
        set('id',item.id);set('kind',item.kind);set('placement',item.placement);set('advertising_quote_id',item.advertising_quote_id);set('title',item.title);set('body',item.body);set('image_url',item.image_url);set('cta_label',item.cta_label);set('cta_url',item.cta_url);set('starts_at',localDateTime(item.starts_at));set('ends_at',localDateTime(item.ends_at));
        siteContentForm.elements.namedItem('is_published').checked=Boolean(item.is_published);
        updateAdQuoteRequirement();
        siteContentForm.querySelector('button[type="submit"]').textContent='Update website content →';
        document.querySelector('#site-content-cancel-edit').hidden=false;
        siteContentMessage.textContent='Editing: '+item.title;
        siteContentForm.scrollIntoView({behavior:'smooth',block:'start'});
      }));
      list.querySelectorAll('button[data-delete-content-id]').forEach(button => button.addEventListener('click', async () => {
        const item=(result.items||[]).find(x=>x.id===button.dataset.deleteContentId);
        if(!item || !window.confirm('Permanently delete this content? This cannot be undone.')) return;
        button.disabled=true;
        try { await adminApi('/api/admin/site-content',{method:'DELETE',body:JSON.stringify({id:item.id})}); siteContentMessage.textContent='Content deleted.'; resetSiteContentForm(); await loadSiteContent(); }
        catch(error){siteContentMessage.textContent=error.message;siteContentMessage.classList.add('admin-error');button.disabled=false;}
      }));
      list.querySelectorAll('button[data-content-id]').forEach(button => button.addEventListener('click', async () => {
        button.disabled = true;
        try { await adminApi('/api/admin/site-content',{method:'PATCH',body:JSON.stringify({id:button.dataset.contentId,is_published:button.dataset.published!=='true'})}); await loadSiteContent(); }
        catch(error){siteContentMessage.textContent=error.message;siteContentMessage.classList.add('admin-error');}
        finally{button.disabled=false;}
      }));
    } catch(error) { list.textContent=error.message; }
  }
  function resetSiteContentForm() {
    siteContentForm.reset(); siteContentForm.elements.namedItem('id').value='';
    updateAdQuoteRequirement();
    siteContentForm.querySelector('button[type="submit"]').textContent='Save website content →';
    document.querySelector('#site-content-cancel-edit').hidden=true;
  }
  document.querySelector('#site-content-cancel-edit')?.addEventListener('click',resetSiteContentForm);
  const contentKindField=siteContentForm?.elements.namedItem('kind');
  const contentPublishedField=siteContentForm?.elements.namedItem('is_published');
  const contentQuoteField=siteContentForm?.elements.namedItem('advertising_quote_id');
  function updateAdQuoteRequirement(){
    if(!contentQuoteField)return;
    // Directly managed advertisements may be published after admin review without an online quote.
    // If a paid quote is linked, the database trigger still verifies payment and the schedule.
    contentQuoteField.required=false;
    contentQuoteField.setCustomValidity('');
  }
  contentKindField?.addEventListener('change',updateAdQuoteRequirement);
  contentPublishedField?.addEventListener('change',updateAdQuoteRequirement);
  contentQuoteField?.addEventListener('change',updateAdQuoteRequirement);

  async function loadAdvertisingInquiries() {
    const list = document.querySelector('#advertising-inquiry-list');
    try {
      const result = await adminApi('/api/admin/advertising/inquiries');
      const inquirySelect=document.querySelector('#advertising-quote-inquiry');
      if(inquirySelect){
        const previous=inquirySelect.value;
        inquirySelect.innerHTML='<option value="">Choose an enquiry…</option>'+(result.items||[]).filter(item=>!['declined','closed'].includes(item.status)).map(item=>'<option value="'+escape(item.id)+'">'+escape(item.business_name)+' — '+escape(item.email)+' ('+escape(item.status)+')</option>').join('');
        if(previous)inquirySelect.value=previous;
      }
      list.innerHTML = (result.items||[]).map(item => '<article class="admin-order-card" style="padding:14px;margin-bottom:10px"><span class="form-kicker">'+escape(item.ad_type)+' · '+escape(new Date(item.created_at).toLocaleString())+'</span><h3>'+escape(item.business_name)+'</h3><p>'+escape(item.contact_name)+' · '+escape(item.email)+' · '+escape(item.phone)+'</p>'+(item.website?'<p><a href="'+escape(item.website)+'" target="_blank" rel="noopener noreferrer">'+escape(item.website)+'</a></p>':'')+'<p>'+escape(item.message)+'</p><label>Status <select data-inquiry-id="'+escape(item.id)+'"><option value="new">New</option><option value="contacted">Contacted</option><option value="approved">Approved</option><option value="declined">Declined</option><option value="closed">Closed</option></select></label><button type="button" class="button button-ghost" data-delete-inquiry-id="'+escape(item.id)+'">Delete enquiry</button></article>').join('') || '<p>No advertiser enquiries received yet.</p>';
      list.querySelectorAll('button[data-delete-inquiry-id]').forEach(button=>button.addEventListener('click',async()=>{const item=(result.items||[]).find(x=>x.id===button.dataset.deleteInquiryId);if(!item||!window.confirm('Permanently delete this advertiser enquiry? This is allowed only when no quote/payment history exists.'))return;button.disabled=true;const message=document.querySelector('#advertising-inquiry-message');message.classList.remove('admin-error');message.textContent='Checking linked quote/payment history…';try{await adminApi('/api/admin/advertising/inquiries',{method:'DELETE',body:JSON.stringify({id:item.id})});message.textContent='Enquiry deleted.';await loadAdvertisingInquiries();await loadAdvertisingQuotes();}catch(error){message.textContent=error.message||'Enquiry could not be deleted. Enquiries with quote/payment history must be closed instead.';message.classList.add('admin-error');button.disabled=false;}}));
      list.querySelectorAll('select[data-inquiry-id]').forEach(select => {
        const item=(result.items||[]).find(x=>x.id===select.dataset.inquiryId); select.value=item?.status||'new';
        select.addEventListener('change',async()=>{select.disabled=true;try{await adminApi('/api/admin/advertising/inquiries',{method:'PATCH',body:JSON.stringify({id:select.dataset.inquiryId,status:select.value})});document.querySelector('#advertising-inquiry-message').textContent='Enquiry status updated.';}catch(error){document.querySelector('#advertising-inquiry-message').textContent=error.message;select.value=item?.status||'new';}finally{select.disabled=false;}});
      });
    } catch(error) { list.textContent=error.message; }
  }
  const advertisingQuoteForm=document.querySelector('#advertising-quote-form');
  const advertisingQuoteMessage=document.querySelector('#advertising-quote-message');
  async function loadAdvertisingQuotes(){
    const list=document.querySelector('#advertising-quote-list');if(!list)return;
    try{
      const result=await adminApi('/api/admin/advertising/quotes');
      const adQuoteSelect=document.querySelector('#site-content-advertising-quote');
      if(adQuoteSelect){
        const previous=adQuoteSelect.value;
        adQuoteSelect.innerHTML='<option value="">Not linked (announcements/offers only)</option>'+(result.items||[]).filter(item=>item.status==='paid').map(item=>'<option value="'+escape(item.id)+'">Paid quote v'+escape(item.quote_version)+' · '+escape((Number(item.amount_paise)/100).toLocaleString('en-IN',{style:'currency',currency:'INR'}))+' · '+escape(item.placement)+'</option>').join('');
        if(previous)adQuoteSelect.value=previous;
      }
      list.innerHTML=(result.items||[]).map(item=>{
        const inquiry=Array.isArray(item.advertising_inquiries)?item.advertising_inquiries[0]:item.advertising_inquiries;
        const amount=(Number(item.amount_paise)/100).toLocaleString('en-IN',{style:'currency',currency:'INR'});
        const payments=Array.isArray(item.advertising_payments)?item.advertising_payments:[];
        const paymentInfo=payments.slice(0,5).map(p=>'<p><b>Payment '+escape(p.status)+'</b> · '+escape((Number(p.amount_paise)/100).toLocaleString('en-IN',{style:'currency',currency:'INR'}))+(p.verified_at?' · Verified '+escape(new Date(p.verified_at).toLocaleString()):'')+'<br><small>Order: '+escape(p.provider_order_id||'pending')+' · Payment: '+escape(p.provider_payment_id||'—')+'</small></p>').join('')||'<p>Payment: not started</p>';
        return '<article class="admin-order-card" style="padding:14px;margin-bottom:10px"><span class="form-kicker">QUOTE V'+escape(item.quote_version)+' · '+escape(item.status)+'</span><h3>'+escape(inquiry?.business_name||'Advertiser enquiry')+' — '+escape(amount)+'</h3><p>'+escape(item.placement)+' · '+escape(new Date(item.starts_at).toLocaleString())+' to '+escape(new Date(item.ends_at).toLocaleString())+'</p><p>Expires '+escape(new Date(item.expires_at).toLocaleString())+'</p><p>'+escape(item.terms_snapshot)+'</p>'+paymentInfo+'<div style="display:flex;gap:8px;flex-wrap:wrap">'+(item.status==='draft'?'<button class="button button-dark" type="button" data-issue-quote="'+escape(item.id)+'">Issue & email quote</button>':'')+(['draft','issued'].includes(item.status)?'<button class="button button-ghost" type="button" data-decline-quote="'+escape(item.id)+'">Decline quote</button>':'')+'</div></article>';
      }).join('')||'<p>No advertising quotes created yet.</p>';
      list.querySelectorAll('[data-issue-quote]').forEach(button=>button.addEventListener('click',async()=>{
        button.disabled=true;advertisingQuoteMessage.textContent='Issuing quote and sending secure link…';advertisingQuoteMessage.classList.remove('admin-error');
        try{await adminApi('/api/admin/advertising/quotes',{method:'PATCH',body:JSON.stringify({id:button.dataset.issueQuote,action:'issue'})});advertisingQuoteMessage.textContent='Quote issued and email accepted by the delivery provider.';await loadAdvertisingQuotes();}
        catch(error){advertisingQuoteMessage.textContent=error.message;advertisingQuoteMessage.classList.add('admin-error');}
        finally{button.disabled=false;}
      }));
      list.querySelectorAll('[data-decline-quote]').forEach(button=>button.addEventListener('click',async()=>{
        if(!confirm('Decline this quote? A new quote version can be created later.'))return;
        button.disabled=true;
        try{await adminApi('/api/admin/advertising/quotes',{method:'PATCH',body:JSON.stringify({id:button.dataset.declineQuote,action:'decline'})});advertisingQuoteMessage.textContent='Quote declined.';await loadAdvertisingQuotes();}
        catch(error){advertisingQuoteMessage.textContent=error.message;advertisingQuoteMessage.classList.add('admin-error');}
        finally{button.disabled=false;}
      }));
    }catch(error){list.textContent=error.message;}
  }
  advertisingQuoteForm?.addEventListener('submit',async event=>{
    event.preventDefault();const button=advertisingQuoteForm.querySelector('button[type="submit"]');button.disabled=true;advertisingQuoteMessage.classList.remove('admin-error');advertisingQuoteMessage.textContent='Saving quote draft…';
    try{
      const data=new FormData(advertisingQuoteForm), amountText=String(data.get('amount')||'').trim();
      if(!/^\d+(?:\.\d{1,2})?$/.test(amountText))throw new Error('Enter a valid amount with up to two decimal places.');
      const parts=amountText.split('.'), amountPaise=Number(parts[0])*100+Number((parts[1]||'').padEnd(2,'0'));
      if(!Number.isSafeInteger(amountPaise)||amountPaise<1)throw new Error('Enter a valid positive amount.');
      const result=await adminApi('/api/admin/advertising/quotes',{method:'POST',body:JSON.stringify({inquiryId:data.get('inquiryId'),amountPaise,placement:data.get('placement'),startsAt:new Date(data.get('startsAt')).toISOString(),endsAt:new Date(data.get('endsAt')).toISOString(),expiresAt:new Date(data.get('expiresAt')).toISOString(),terms:data.get('terms'),creativeRequirements:data.get('creativeRequirements')})});
      advertisingQuoteForm.reset();advertisingQuoteMessage.textContent='Draft quote saved. Review it below, then issue it to email a private acceptance link.';await loadAdvertisingQuotes();
    }catch(error){advertisingQuoteMessage.textContent=error.message;advertisingQuoteMessage.classList.add('admin-error');}
    finally{button.disabled=false;}
  });

  siteContentForm?.addEventListener('submit', async event => {
    event.preventDefault(); const button=siteContentForm.querySelector('button[type="submit"]');button.disabled=true;siteContentMessage.classList.remove('admin-error');siteContentMessage.textContent='Saving…';
    try {
      const data=new FormData(siteContentForm), id=String(data.get('id')||'').trim();
      const value={kind:data.get('kind'),placement:data.get('placement'),advertising_quote_id:data.get('advertising_quote_id')||null,title:data.get('title'),body:data.get('body'),image_url:data.get('image_url'),cta_label:data.get('cta_label'),cta_url:data.get('cta_url'),starts_at:data.get('starts_at')?new Date(data.get('starts_at')).toISOString():null,ends_at:data.get('ends_at')?new Date(data.get('ends_at')).toISOString():null,is_published:data.get('is_published')==='on'};
      if(id)value.id=id;
      await adminApi('/api/admin/site-content',{method:id?'PATCH':'POST',body:JSON.stringify(value)});
      resetSiteContentForm();siteContentMessage.textContent='Saved. The public page will show it when published and within its date window.';await loadSiteContent();
    } catch(error) { siteContentMessage.textContent=error.message;siteContentMessage.classList.add('admin-error'); }
    finally { button.disabled=false; }
  });

  const softwareProductForm=document.querySelector('#software-product-form');
  const softwareProductList=document.querySelector('#software-product-list');
  const softwareProductMessage=document.querySelector('#software-product-message');
  const softwareImageFile=document.querySelector('#software-image-file');
  const softwareImagePreview=document.querySelector('#software-image-preview');
  function resetSoftwareProductForm(){if(!softwareProductForm)return;softwareProductForm.reset();softwareProductForm.elements.namedItem('id').value='';softwareProductForm.elements.namedItem('image_url').value='';softwareProductForm.elements.namedItem('sort_order').value='100';if(softwareImagePreview)softwareImagePreview.textContent='No image selected. Choose a genuine software image to upload.';softwareProductForm.querySelector('button[type="submit"]').textContent='Save software listing →';document.querySelector('#software-product-cancel').hidden=true;}
  softwareImageFile?.addEventListener('change',()=>{const file=softwareImageFile.files?.[0];if(!softwareImagePreview)return;if(!file){softwareImagePreview.textContent='No new image selected. The current image will be kept.';return;}if(!['image/jpeg','image/png','image/webp','image/avif'].includes(file.type)||file.size>5*1024*1024){softwareImagePreview.textContent='Choose a JPG, PNG, WEBP or AVIF image up to 5 MB.';softwareImageFile.value='';return;}const url=URL.createObjectURL(file);softwareImagePreview.replaceChildren();const img=document.createElement('img');img.src=url;img.alt='Selected software image preview';img.style.cssText='max-width:180px;max-height:120px;object-fit:contain;border-radius:8px';img.onload=()=>URL.revokeObjectURL(url);softwareImagePreview.append(img);});
  let softwareProductItems=[];
  let softwareProductPage=1;
  const softwareProductPageSize=12;
  const softwareProductSearch=document.querySelector('#software-product-search');
  const softwareProductCount=document.querySelector('#software-product-count');
  const softwareProductPagination=document.querySelector('#software-product-pagination');
  // Quote on request is the legacy equivalent of the compact “Request Price” label.
  function renderSoftwareProducts(){
    if(!softwareProductList)return;
    const query=String(softwareProductSearch?.value||'').trim().toLocaleLowerCase();
    const filtered=softwareProductItems.filter(item=>!query||[item.title,item.description,item.version].some(value=>String(value||'').toLocaleLowerCase().includes(query)));
    const pageCount=Math.max(1,Math.ceil(filtered.length/softwareProductPageSize));
    softwareProductPage=Math.min(softwareProductPage,pageCount);
    const start=(softwareProductPage-1)*softwareProductPageSize;
    const pageItems=filtered.slice(start,start+softwareProductPageSize);
    softwareProductList.innerHTML=pageItems.map(item=>'<article class="admin-order-card admin-software-item"><div class="admin-software-item-main">'+(item.image_url?'<img class="admin-software-thumb" src="'+escape(item.image_url)+'" alt="" loading="lazy">':'<span class="admin-software-thumb admin-software-thumb-empty">—</span>')+'<div class="admin-software-item-copy"><strong class="admin-software-item-title">'+escape(item.title)+'</strong><span class="admin-software-item-meta">'+escape(item.version||'')+' · '+(item.is_published?'Published':'Hidden')+'</span><strong class="admin-software-item-price">'+escape(item.price_visible&&item.price_paise!=null?new Intl.NumberFormat('en-IN',{style:'currency',currency:item.currency||'INR'}).format(Number(item.price_paise)/100):'Request Price')+'</strong></div></div><div class="admin-software-item-actions"><button type="button" class="button button-ghost" data-edit-software="'+escape(item.id)+'">Edit</button><button type="button" class="button button-ghost" data-publish-software="'+escape(item.id)+'" data-published="'+String(Boolean(item.is_published))+'">'+(item.is_published?'Hide':'Publish')+'</button><button type="button" class="button button-ghost" data-delete-software="'+escape(item.id)+'" data-software-title="'+escape(item.title)+'">Delete</button></div></article>').join('')||'<p>No matching software listings.</p>';
    if(softwareProductCount)softwareProductCount.textContent=filtered.length+' of '+softwareProductItems.length+' listings · Page '+softwareProductPage+' / '+pageCount;
    if(softwareProductPagination)softwareProductPagination.innerHTML=pageCount>1?'<button type="button" class="button button-ghost" id="software-page-prev" '+(softwareProductPage<=1?'disabled':'')+'>← Previous</button><span class="admin-message">Page '+softwareProductPage+' of '+pageCount+'</span><button type="button" class="button button-ghost" id="software-page-next" '+(softwareProductPage>=pageCount?'disabled':'')+'>Next →</button>':'';
    document.querySelector('#software-page-prev')?.addEventListener('click',()=>{softwareProductPage=Math.max(1,softwareProductPage-1);renderSoftwareProducts();});
    document.querySelector('#software-page-next')?.addEventListener('click',()=>{softwareProductPage=Math.min(pageCount,softwareProductPage+1);renderSoftwareProducts();});
    setFolderBadge('software',softwareProductItems.length);
    softwareProductList.querySelectorAll('[data-edit-software]').forEach(button=>button.addEventListener('click',()=>{const item=softwareProductItems.find(x=>x.id===button.dataset.editSoftware);if(!item)return;const set=(name,value)=>{const f=softwareProductForm.elements.namedItem(name);if(f)f.value=value??'';};set('id',item.id);set('title',item.title);set('version',item.version);set('price',(Number(item.price_paise||0)/100).toFixed(2));set('sort_order',item.sort_order);set('description',item.description);set('image_url',item.image_url);if(softwareImagePreview)softwareImagePreview.textContent=item.image_url?'Current image saved. Choose a new file only if you want to replace it.':'No image saved yet. Choose a genuine software image to upload.';softwareProductForm.elements.namedItem('is_published').checked=Boolean(item.is_published);softwareProductForm.elements.namedItem('price_visible').checked=Boolean(item.price_visible);softwareProductForm.querySelector('button[type="submit"]').textContent='Update software listing →';document.querySelector('#software-product-cancel').hidden=false;softwareProductMessage.textContent='Editing '+item.title;softwareProductForm.scrollIntoView({behavior:'smooth',block:'start'});}));
    softwareProductList.querySelectorAll('[data-publish-software]').forEach(button=>button.addEventListener('click',async()=>{button.disabled=true;try{await adminApi('/api/admin/software-products',{method:'PATCH',body:JSON.stringify({id:button.dataset.publishSoftware,is_published:button.dataset.published!=='true'})});await loadSoftwareProducts();softwareProductMessage.textContent='Software listing visibility updated.';}catch(error){softwareProductMessage.textContent=error.message;softwareProductMessage.classList.add('admin-error');}finally{button.disabled=false;}}));
    softwareProductList.querySelectorAll('[data-delete-software]').forEach(button=>button.addEventListener('click',async()=>{const title=button.dataset.softwareTitle||'this software listing';if(!window.confirm('Permanently delete "'+title+'" from the software catalogue? Listings with customer request history cannot be deleted; use Hide instead.'))return;button.disabled=true;softwareProductMessage.classList.remove('admin-error');softwareProductMessage.textContent='Deleting software listing…';try{await adminApi('/api/admin/software-products',{method:'DELETE',body:JSON.stringify({id:button.dataset.deleteSoftware})});softwareProductMessage.textContent='Software listing deleted.';await loadSoftwareProducts();}catch(error){softwareProductMessage.textContent=error.message||'Software listing could not be deleted.';softwareProductMessage.classList.add('admin-error');button.disabled=false;}}));
  }
  async function loadSoftwareProducts(){
    if(!softwareProductList)return;
    try{
      const result=await adminApi('/api/admin/software-products');
      softwareProductItems=Array.isArray(result.items)?result.items:[];
      softwareProductPage=1;
      renderSoftwareProducts();
    }catch(error){softwareProductList.textContent=error.message;}
  }
  softwareProductSearch?.addEventListener('input',()=>{softwareProductPage=1;renderSoftwareProducts();});
  document.querySelector('#software-product-cancel')?.addEventListener('click',resetSoftwareProductForm);
  softwareProductForm?.addEventListener('submit',async event=>{
    event.preventDefault();const button=softwareProductForm.querySelector('button[type="submit"]');button.disabled=true;softwareProductMessage.classList.remove('admin-error');softwareProductMessage.textContent='Saving software listing…';
    try{
      const data=new FormData(softwareProductForm),priceText=String(data.get('price')||'').trim(),priceVisible=data.get('price_visible')==='on';
      if(priceText&&!/^\d+(?:\.\d{1,2})?$/.test(priceText))throw new Error('Enter a valid price with up to two decimal places.');
      if(priceVisible&&!priceText)throw new Error('Enter a price before choosing to show it publicly.');
      const parts=priceText?priceText.split('.'):[],pricePaise=priceText?Number(parts[0])*100+Number((parts[1]||'').padEnd(2,'0')):0;
      if(!Number.isSafeInteger(pricePaise)||pricePaise<0)throw new Error('Enter a valid non-negative price.');
      const id=String(data.get('id')||'').trim(),imageFile=softwareImageFile?.files?.[0];let imageUrl=String(data.get('image_url')||'').trim();
      if(imageFile){if(!['image/jpeg','image/png','image/webp','image/avif'].includes(imageFile.type)||imageFile.size<1||imageFile.size>5*1024*1024)throw new Error('Choose a JPG, PNG, WEBP or AVIF image up to 5 MB.');softwareProductMessage.textContent='Uploading software image securely…';const ext=({ 'image/jpeg':'jpg','image/png':'png','image/webp':'webp','image/avif':'avif'})[imageFile.type];const objectPath='software/'+crypto.randomUUID()+'.'+ext;await backend.upload('software-images/'+objectPath,imageFile);imageUrl=backend.supabaseUrl+'/storage/v1/object/public/software-images/'+objectPath.split('/').map(encodeURIComponent).join('/');}
      const payload={title:data.get('title'),version:data.get('version'),description:data.get('description'),price_paise:pricePaise,price_visible:priceVisible,sort_order:Number(data.get('sort_order')||100),image_url:imageUrl,is_published:data.get('is_published')==='on'};
      if(id)payload.id=id;
      await adminApi('/api/admin/software-products',{method:id?'PATCH':'POST',body:JSON.stringify(payload)});
      resetSoftwareProductForm();softwareProductMessage.textContent='Software listing saved.';await loadSoftwareProducts();
    }catch(error){softwareProductMessage.textContent=error.message;softwareProductMessage.classList.add('admin-error');}
    finally{button.disabled=false;}
  });


  let adminRequestRows = [];
  function setFolderBadge(key, count) {
    const value=Math.max(0,Number(count)||0);
    document.querySelectorAll('[data-admin-folder-badge="'+key+'"]').forEach(function(b){b.textContent=value>99?'99+':String(value);b.hidden=value===0;});
  }
  function updateAdminFolderBadges() {
    const pendingOrders=orders.filter(function(o){return ['New','File Review','Processing','Payment Pending'].includes(o.status)||o.payment_status==='PENDING';}).length;
    const openRequests=adminRequestRows.filter(function(r){return r.request_type!=='software_requirement'&&!r.software_product_id&&r.software_status==null&&['open','in_review','waiting_for_customer'].includes(r.status||'open');}).length;
    const openSoftwareRequests=adminRequestRows.filter(function(r){return (r.request_type==='software_requirement'||Boolean(r.software_product_id)||r.software_status!=null)&&!['resolved','closed'].includes(String(r.status||'').toLowerCase())&&!['delivered','cancelled'].includes(String(r.software_status||'').toLowerCase());}).length;
    const adItems=document.querySelectorAll('#advertising-inquiry-list .admin-order-card').length;
    const softwareItems=typeof softwareProductItems!=='undefined'&&Array.isArray(softwareProductItems)?softwareProductItems.length:document.querySelectorAll('#software-product-list .admin-order-card').length;
    const unreadMessages=Array.isArray(adminUnreadMessages)?adminUnreadMessages:[];
    setFolderBadge('orders',pendingOrders);
    setFolderBadge('advertising',adItems);
    setFolderBadge('software',softwareItems);
    setFolderBadge('requirements',openRequests);
    setFolderBadge('softwareOrders',openSoftwareRequests);
    setFolderBadge('messages',unreadMessages.length);
    setFolderBadge('notifications',pendingOrders+adItems+openRequests+openSoftwareRequests);

    const list=document.querySelector('#admin-notifications-list');
    if(list){
      list.replaceChildren();
      [['orders','Customer file orders awaiting work',pendingOrders],['advertising','Advertising enquiries to review',adItems],['requirements','Customer requirements to review',openRequests],['softwareOrders','Software orders to review',openSoftwareRequests]].forEach(function(entry){
        const row=document.createElement('button');
        row.type='button';
        row.className='admin-notification-row';
        const label=document.createElement('span');
        label.textContent=entry[1];
        const count=document.createElement('strong');
        count.textContent=String(entry[2]);
        row.append(label,count);
        row.addEventListener('click',function(){
          const target=document.querySelector('[data-admin-folder="'+entry[0]+'"]');
          if(target){target.open=true;target.scrollIntoView({behavior:'smooth',block:'start'});}
        });
        list.append(row);
      });
      if(!pendingOrders&&!adItems&&!openRequests&&!openSoftwareRequests){
        const empty=document.createElement('p');
        empty.className='muted';
        empty.textContent='No pending work right now.';
        list.append(empty);
      }
    }

    const messageList=document.querySelector('#admin-customer-messages-list');
    if(!messageList)return;
    messageList.replaceChildren();
    if(!unreadMessages.length){
      const empty=document.createElement('p');
      empty.className='admin-empty';
      empty.textContent='No unread customer messages.';
      messageList.append(empty);
      return;
    }
    unreadMessages.forEach(function(item){
      const row=document.createElement('button');
      row.type='button';
      row.className='admin-notification-row admin-customer-message-row';
      row.setAttribute('aria-label','Open unread customer message for order '+String(item.order_id||'').slice(0,8));
      const copy=document.createElement('span');
      copy.className='admin-customer-message-copy';
      const title=document.createElement('strong');
      const relatedOrder=orders.find(function(order){return String(order.id)===String(item.order_id);});
      title.textContent='New customer message · '+(relatedOrder?.contact_name||'Customer')+' · Order '+String(item.order_id||'').slice(0,8).toUpperCase();
      const preview=document.createElement('span');
      preview.textContent=String(item.message||'Customer sent a message').slice(0,150);
      copy.append(title,preview);
      const time=document.createElement('small');
      time.textContent=item.created_at?new Date(item.created_at).toLocaleString('en-IN'):'Unread';
      row.append(copy,time);
      row.addEventListener('click',function(){window.openAdminMessages(item.order_id);});
      messageList.append(row);
    });
  }
  async function refreshAdminMessageNotifications(){
    try{
      const result=await adminApi('/api/admin/orders/messages/unread');
      adminUnreadMessages=Array.isArray(result.messages)?result.messages:[];
      updateAdminFolderBadges();
    }catch(error){
      console.warn('Admin message notifications unavailable:',error.message);
    }
  }
  function setupAdminFolders() {
    const dashboard=document.querySelector('#admin-dashboard');
    if(!dashboard||dashboard.dataset.folderized==='true')return;
    const title=dashboard.querySelector('.admin-title');
    if(!title)return;
    dashboard.dataset.folderized='true';
    const nav=document.createElement('nav');
    nav.className='admin-folder-nav';
    nav.setAttribute('aria-label','Admin workspace folders');
    const grid=document.createElement('div');
    grid.className='admin-folder-grid';
    const pickAll=function(selector){return Array.from(dashboard.querySelectorAll(selector));};
    const requests=document.createElement('section');
    requests.className='pricing-settings admin-customer-requests';
    requests.innerHTML='<div><span class="form-kicker">CUSTOMER INBOX</span><h2>Customer requirements</h2><p>Private requests from customers. Only authorized administrators can review and reply.</p></div><p id="admin-customer-requests-message" class="admin-message" role="status">Loading customer requirements…</p><div id="admin-customer-requests-list" class="admin-order-list"></div>';
    const softwareRequests=document.createElement('section');
    softwareRequests.className='pricing-settings admin-customer-requests';
    softwareRequests.innerHTML='<div><span class="form-kicker">SOFTWARE ORDERS</span><h2>Software orders</h2><p>Customer software requests, contact details, quotes, payment verification and delivery in one place.</p></div><div id="admin-software-orders-list" class="admin-order-list"></div>';
    const notifications=document.createElement('section');
    notifications.className='admin-notifications-panel';
    notifications.innerHTML='<span class="form-kicker">WORK QUEUE</span><h2>Pending Work Overview</h2><p>These counts show file orders, customer requirements, software orders and advertising enquiries that need attention. Customer messages have their own inbox.</p><div id="admin-notifications-list" class="admin-notifications-list"></div>';
    const messages=document.createElement('section');
    messages.className='admin-customer-messages-panel';
    messages.innerHTML='<span class="form-kicker">UNREAD CUSTOMER MESSAGES</span><h2>Customer Messages</h2><p>New messages from customers are listed here separately. Select a message to open its file-order conversation.</p><div id="admin-customer-messages-list" class="admin-customer-messages-list"></div>';
    const defs=[
      {key:'notifications',title:'Overview & Alerts',nodes:[notifications]},
      {key:'members',title:'Members & Access',nodes:[]},
      {key:'orders',title:'Orders',nodes:[]},
      {key:'requirements',title:'Customer Inbox',nodes:[requests]},
      {key:'softwareOrders',title:'Software Orders',nodes:[softwareRequests]},
      {key:'software',title:'Software Store',nodes:[]},
      {key:'advertising',title:'Announcements',nodes:[]},
      {key:'forum',title:'Forum & Moderation',nodes:[]},
      {key:'settings',title:'Website Settings & SEO',nodes:[]},
      {key:'messages',title:'Customer Messages',nodes:[messages]}
    ];
    const add=(key,nodes)=>{defs.find(x=>x.key===key).nodes.push(...nodes.filter(Boolean));};
    add('orders',[...pickAll('.admin-dashboard-controls'),...pickAll('.admin-analytics-section'),...pickAll('#orders-message'),...pickAll('#order-list')]);
    add('advertising',pickAll('[aria-labelledby="site-content-title"]'));
    add('software',pickAll('[aria-labelledby="software-products-title"]'));
    add('members',pickAll('[aria-labelledby="member-management-title"]'));
    add('forum',[...pickAll('#forum-post-manager-section'),...pickAll('[aria-labelledby="central-moderation-title"]')]);
    add('settings',[...pickAll('[aria-labelledby="pricing-settings-title"]'),...pickAll('[aria-labelledby="public-contact-title"]'),...pickAll('[aria-labelledby="site-page-content-title"]')]);
    defs.forEach(function(def){
      const details=document.createElement('details');
      details.className='admin-folder';
      details.dataset.adminFolder=def.key;
      details.open=def.key==='notifications';
      details.addEventListener('toggle',function(){
        if(!details.open)return;
        grid.querySelectorAll('.admin-folder[open]').forEach(function(other){if(other!==details)other.open=false;});
      });
      const summary=document.createElement('summary');
      const label=document.createElement('span');
      label.className='admin-folder-title';
      label.textContent=def.title;
      const badge=document.createElement('span');
      badge.className='admin-folder-badge';
      badge.dataset.adminFolderBadge=def.key;
      badge.hidden=true;
      badge.textContent='0';
      summary.append(label,badge);
      details.append(summary);
      const content=document.createElement('div');
      content.className='admin-folder-content';
      details.append(content);
      def.nodes.forEach(function(node){content.append(node);});
      grid.append(details);
      const shortcut=document.createElement('button');
      shortcut.type='button';
      shortcut.className='admin-folder-shortcut';
      shortcut.dataset.adminFolderOpen=def.key;
      const shortcutLabel=document.createElement('span');
      shortcutLabel.textContent=def.title;
      const shortcutBadge=document.createElement('span');
      shortcutBadge.className='admin-folder-badge';
      shortcutBadge.dataset.adminFolderBadge=def.key;
      shortcutBadge.hidden=true;
      shortcutBadge.textContent='0';
      shortcut.append(shortcutLabel,shortcutBadge);
      shortcut.addEventListener('click',function(){
        details.open=true;
        details.scrollIntoView({behavior:'smooth',block:'start'});
      });
      nav.append(shortcut);
    });
    title.after(nav,grid);
    updateAdminFolderBadges();
  }
  async function loadAdminCustomerRequests() {
    const list=document.querySelector('#admin-customer-requests-list'),softwareList=document.querySelector('#admin-software-orders-list'),status=document.querySelector('#admin-customer-requests-message');if(!list||!softwareList||!status)return;
    let archiveToggle=document.querySelector('#admin-customer-requests-archive-toggle');
    if(!archiveToggle){archiveToggle=document.createElement('button');archiveToggle.id='admin-customer-requests-archive-toggle';archiveToggle.type='button';archiveToggle.className='button button-ghost';list.parentElement.insertBefore(archiveToggle,list);archiveToggle.addEventListener('click',function(){showArchivedCustomerRequests=!showArchivedCustomerRequests;loadAdminCustomerRequests();});}
    archiveToggle.textContent=showArchivedCustomerRequests?'Show active requests':'Show archived requests';
    status.classList.remove('admin-error');status.textContent='Loading customer requirements…';
    try{
      const archiveFilter=showArchivedCustomerRequests?'not.is.null':'is.null';
      const rows=await backend.rest(`forum_customer_requests?select=id,user_id,request_type,title,body,status,admin_reply,software_product_id,software_payment_link_id,software_status,quoted_price_paise,software_payment_link,software_delivery_url,software_delivery_path,software_delivery_name,software_payment_verified_at,created_at,updated_at,admin_archived_at&admin_archived_at=${archiveFilter}&order=created_at.desc&limit=200`);
      adminRequestRows=Array.isArray(rows)?rows:[];list.replaceChildren();softwareList.replaceChildren();
      const generalRows=adminRequestRows.filter(row=>row.request_type!=='software_requirement'&&!row.software_product_id&&row.software_status==null);
      const softwareRows=adminRequestRows.filter(row=>!generalRows.includes(row));
      if(!generalRows.length){const empty=document.createElement('p');empty.className='muted';empty.textContent='No general customer requests.';list.append(empty);}
      if(!softwareRows.length){const empty=document.createElement('p');empty.className='muted';empty.textContent='No software orders have been submitted yet.';softwareList.append(empty);}
      const orderedRows=[...generalRows.sort((a,b)=>new Date(b.created_at||0)-new Date(a.created_at||0)),...softwareRows.sort((a,b)=>new Date(b.created_at||0)-new Date(a.created_at||0))];
      const softwareCustomerGroups=new Map();
      softwareRows.forEach(function(row){
        const key=String(row.user_id||'unlinked:'+row.id);
        if(!softwareCustomerGroups.has(key))softwareCustomerGroups.set(key,{key:key,userId:row.user_id||'',rows:[],content:null});
        softwareCustomerGroups.get(key).rows.push(row);
      });
      softwareCustomerGroups.forEach(function(group){
        const customerUser=Array.isArray(memberUsers)?memberUsers.find(user=>user.id===group.userId):null;
        const customerName=customerUser?.user_metadata?.full_name||customerUser?.user_metadata?.name||customerUser?.email||'Customer account';
        const pending=group.rows.filter(function(item){return !['resolved','closed'].includes(String(item.status||'').toLowerCase())&&!['delivered','cancelled'].includes(String(item.software_status||'').toLowerCase());}).length;
        const folder=document.createElement('details');folder.className='admin-customer-folder admin-software-customer-folder';
        const summary=document.createElement('summary');
        const main=document.createElement('span');main.className='admin-customer-folder-main';
        const name=document.createElement('b');name.textContent=customerName;
        const account=document.createElement('small');account.textContent=group.userId?'Member account · '+String(group.userId).slice(0,8):'Customer account ID unavailable';
        main.append(name,account);
        const count=document.createElement('span');count.className='admin-customer-folder-count';
        count.textContent=group.rows.length+' software request'+(group.rows.length===1?'':'s')+(pending?' · '+pending+' pending':'');
        summary.append(main,count);
        group.content=document.createElement('div');group.content.className='admin-customer-orders';
        folder.append(summary,group.content);softwareList.append(folder);
      });
      orderedRows.forEach(function(row){
        const isSoftware=row.request_type==='software_requirement'||Boolean(row.software_product_id)||row.software_status!=null;
        const softwareGroupKey=String(row.user_id||'unlinked:'+row.id);
        const targetList=isSoftware?(softwareCustomerGroups.get(softwareGroupKey)?.content||softwareList):list;
        const card=document.createElement('article');card.className='admin-order-card admin-request-card';
        const type=document.createElement('span');type.className='form-kicker';type.textContent=({suggestion:'SUGGESTION / GENERAL',service_requirement:'SERVICE REQUIREMENT',feature_request:'WEBSITE FEATURE',software_requirement:'SOFTWARE REQUIREMENT',wiring_diagram:'WIRING DIAGRAM',issue:'CUSTOMER ISSUE',other:'OTHER'})[row.request_type]||'CUSTOMER REQUEST';
        const heading=document.createElement('h3');heading.textContent=row.title||'Customer request';if(['open','in_review'].includes(String(row.status||'open'))){const badge=document.createElement('span');badge.className='admin-folder-badge';badge.textContent='ACTION REQUIRED';badge.setAttribute('aria-label','Request needs admin review');card.append(badge);}
        const meta=document.createElement('p');meta.textContent='Request '+String(row.id||'').slice(0,8)+' · '+new Date(row.created_at).toLocaleString('en-IN')+' · '+String(row.status||'open').replace(/_/g,' ');
        const customerUser=Array.isArray(memberUsers)?memberUsers.find(user=>user.id===row.user_id):null;
        const customer=document.createElement('p');customer.className='admin-request-customer';customer.style.cssText='margin:6px 0;padding:9px 11px;border:1px solid #dce4df;border-radius:8px;background:#f7faf7;font-size:13px;overflow-wrap:anywhere';
        customer.textContent='Customer: '+(customerUser?.email||'Member account details unavailable')+(row.user_id&&!customerUser?' · ID '+String(row.user_id).slice(0,8):'');
        const body=document.createElement('p');body.className='admin-request-body';body.textContent=row.body||'';
        const reply=document.createElement('textarea');reply.maxLength=4000;reply.rows=3;reply.className='admin-request-reply';reply.placeholder='Private reply — shown in the member account under Messages';reply.title='This reply appears in the member My Account → Messages section.';reply.setAttribute('aria-label','Private reply shown in the member Messages section');reply.value=row.admin_reply||'';
        const softwareFields=[];
        let softwareStatus, quotePrice, paymentLink, deliveryLink;
        if(isSoftware){
          const field=(label,type,value,placeholder)=>{const wrap=document.createElement('label');wrap.textContent=label;const input=document.createElement('input');input.type=type;input.value=value||'';input.placeholder=placeholder||'';wrap.append(input);softwareFields.push(wrap);return input;};
          softwareStatus=document.createElement('select');[['requested','Request received'],['in_review','Under review'],['quoted','Price quote ready'],['awaiting_payment','Payment required — send Pay now link'],['paid','Payment verified'],['delivered','Download available'],['cancelled','Cancelled']].forEach(([v,label])=>{const o=document.createElement('option');o.value=v;o.textContent=label;softwareStatus.append(o);});softwareStatus.value=row.software_status||'requested';
          quotePrice=field('Quoted price (INR)','number',row.quoted_price_paise==null?'':(Number(row.quoted_price_paise)/100).toFixed(2),'e.g. 11999.00');quotePrice.min='0';quotePrice.step='0.01';const createPayLink=document.createElement('button');createPayLink.type='button';createPayLink.className='button button-dark';createPayLink.textContent='Generate Razorpay payment link & send Pay now';createPayLink.addEventListener('click',async function(){const amount=String(quotePrice.value||'').trim();if(!amount||!/^\d+(?:\.\d{1,2})?$/.test(amount)||Number(amount)<=0){status.textContent='Enter the confirmed software price first.';status.classList.add('admin-error');quotePrice.focus();return;}if(!window.confirm('Create a Razorpay payment link for ₹'+Number(amount).toLocaleString('en-IN',{minimumFractionDigits:2,maximumFractionDigits:2})+' and show Pay now in the customer account?'))return;createPayLink.disabled=true;status.classList.remove('admin-error');status.textContent='Creating secure Razorpay payment link…';try{const result=await adminApi('/api/admin/software-requests/payment-link',{method:'POST',body:JSON.stringify({requestId:row.id,amountRupees:Number(amount)})});if(!result?.paymentLink)throw new Error('Payment link was not returned.');status.textContent='Payment link created and saved. Customer can use Pay now in My Account.';await loadAdminCustomerRequests();}catch(error){status.textContent=error.message||'Payment link could not be created.';status.classList.add('admin-error');}finally{createPayLink.disabled=false;}});softwareFields.push(createPayLink);

          const verifyPay=document.createElement('button');verifyPay.type='button';verifyPay.className='button button-ghost';verifyPay.textContent='Verify Razorpay payment';verifyPay.addEventListener('click',async function(){if(!window.confirm('Check the official Razorpay status and mark this request Paid only if the full quoted amount is confirmed?'))return;verifyPay.disabled=true;status.classList.remove('admin-error');status.textContent='Checking payment status directly with Razorpay…';try{const result=await adminApi('/api/admin/software-requests/verify-payment',{method:'POST',body:JSON.stringify({requestId:row.id})});if(!result?.verified)throw new Error('Razorpay payment was not verified.');status.textContent=result.alreadyVerified?'Payment was already verified.':'Razorpay confirms full payment. Request marked Paid.';await loadAdminCustomerRequests();}catch(error){status.textContent=error.message||'Payment verification failed.';status.classList.add('admin-error');}finally{verifyPay.disabled=false;}});softwareFields.push(verifyPay);
          paymentLink=field('Payment link (HTTPS)','url',row.software_payment_link,'https://…');
          deliveryLink=field('Legacy external delivery URL (optional)','url',row.software_delivery_url,'https://…');
          const softwareFileInput=document.createElement('input');softwareFileInput.type='file';softwareFileInput.accept='.bin,.hex,.zip,.rar,.pdf,.txt,.7z,.ori,.mod';softwareFileInput.setAttribute('aria-label','Private software delivery file');softwareFileInput.maxLength=1;
          const softwareFileLabel=document.createElement('label');softwareFileLabel.textContent='Upload private software file (max 50 MB)';softwareFileLabel.append(softwareFileInput);
          const uploadSoftware=document.createElement('button');uploadSoftware.type='button';uploadSoftware.className='button button-dark';uploadSoftware.textContent=row.software_delivery_path?'Replace private software file':'Upload private software file';
          uploadSoftware.addEventListener('click',async function(){const file=softwareFileInput.files&&softwareFileInput.files[0];if(!file){status.textContent='Choose the software file first.';status.classList.add('admin-error');return;}if(file.size<=0||file.size>50*1024*1024){status.textContent='Software file must be between 1 byte and 50 MB.';status.classList.add('admin-error');return;}if(!['paid','delivered'].includes(String(softwareStatus.value).toLowerCase())){status.textContent='Verify payment and set the software order status to Paid before uploading the deliverable.';status.classList.add('admin-error');return;}if(!window.confirm('Upload this file privately for this customer? It will be downloadable only after the request is marked Delivered.'))return;uploadSoftware.disabled=true;status.classList.remove('admin-error');status.textContent='Uploading private software file…';try{const safeName=file.name.normalize('NFKD').replace(/[^\\w.-]+/g,'_').slice(-180)||'software.bin';const objectPath='software-deliveries/'+row.id+'/'+crypto.randomUUID()+'_'+safeName;await backend.upload('private-ecu-files/'+objectPath,file);await backend.rest('forum_customer_requests?id=eq.'+encodeURIComponent(row.id),{method:'PATCH',body:{software_delivery_path:objectPath,software_delivery_name:file.name.slice(0,255),software_delivery_url:null,updated_at:new Date().toISOString()},prefer:'return=minimal'});status.textContent='Private software file uploaded. Set status to Delivered and save to enable customer download.';await loadAdminCustomerRequests();}catch(error){status.textContent=error.message||'Private software upload failed.';status.classList.add('admin-error');}finally{uploadSoftware.disabled=false;}});
          softwareFields.push(softwareFileLabel,uploadSoftware);
        }
        const statusSelect=document.createElement('select');statusSelect.className='admin-request-status';['open','in_review','waiting_for_customer','resolved','closed'].forEach(function(value){const option=document.createElement('option');option.value=value;option.textContent=value.replace(/_/g,' ');statusSelect.append(option);});statusSelect.value=row.status||'open';
        if(isSoftware){statusSelect.setAttribute('aria-label','Request status (synced from software order status)');statusSelect.disabled=true;statusSelect.title='Automatically follows the software order workflow below.';}
        const save=document.createElement('button');save.type='button';save.className='button button-dark';save.textContent='Save reply & status';
        const archive=document.createElement('button');archive.type='button';archive.className='button button-ghost';archive.textContent=row.admin_archived_at?'Restore request':'Archive request';archive.addEventListener('click',async function(){archive.disabled=true;const wasArchived=Boolean(row.admin_archived_at);try{await backend.rest('rpc/efsi_admin_archive_customer_request',{method:'POST',body:{p_request_id:row.id,p_archived:!wasArchived}});const auditOk=await recordAdminAuditEvent(wasArchived?'customer_request_restored':'customer_request_archived',row.id);await loadAdminCustomerRequests();status.textContent=wasArchived?'Request restored to active list.':'Request archived. Customer replies and audit history are retained.';if(!auditOk){status.textContent+=' Activity log entry could not be recorded.';status.classList.add('admin-error');}}catch(error){status.textContent='Archive update failed: '+(error.message||'Please retry.');status.classList.add('admin-error');archive.disabled=false;}});
        const hasPaymentOrDeliveryHistory=['paid','delivered'].includes(String(row.software_status||'').toLowerCase())||Boolean(row.software_payment_verified_at)||Boolean(row.software_delivery_path||row.software_delivery_url||row.software_delivery_name);
        const hasUnsettledPaymentLink=String(row.software_status||'').toLowerCase()==='awaiting_payment'&&Boolean(row.software_payment_link_id||row.software_payment_link)&&!hasPaymentOrDeliveryHistory;
        const removeRequest=document.createElement('button');removeRequest.type='button';removeRequest.className='button button-ghost';removeRequest.textContent='Delete permanently';removeRequest.style.cssText='border-color:#d8a6a0;color:#8f2b20';
        removeRequest.title=hasUnsettledPaymentLink?'Cancel or let the active Razorpay payment link expire before deleting this request.':'Permanently delete this request and its associated private messages.';
        const deleteRestriction=document.createElement('p');
        deleteRestriction.className='admin-message';
        deleteRestriction.style.cssText='font-size:12px;margin:4px 0;color:#68756f';
        deleteRestriction.textContent=hasPaymentOrDeliveryHistory?'Paid or delivered request: an extra confirmation is required. Deletion also removes its request and message history.':hasUnsettledPaymentLink?'This request has an active Razorpay payment link. Cancel or let the link expire before deleting the request.':'Permanently deletes this request and its associated private messages.';
        removeRequest.addEventListener('click',async function(){
          if(hasUnsettledPaymentLink){alert('This request still has an active Razorpay payment link. Cancel the link or wait until it expires before deleting the request.');return;}
          if((!isSoftware||hasPaymentOrDeliveryHistory)&&!window.confirm(hasPaymentOrDeliveryHistory?'This software request has been PAID and/or DELIVERED. Are you sure you want to PERMANENTLY DELETE it? The request, its private messages and the payment/delivery details stored on this request will be removed. Razorpay payment records remain in your Razorpay account.':'Permanently delete this customer request and its associated private messages? This cannot be undone.'))return;
          removeRequest.disabled=true;status.classList.remove('admin-error');status.textContent='Permanently deleting customer request…';
          try{
            await backend.rest('rpc/efsi_admin_delete_customer_request',{method:'POST',body:{p_request_id:row.id}});
            const auditOk=await recordAdminAuditEvent('customer_request_deleted',row.id);
            await loadAdminCustomerRequests();status.textContent=auditOk?'Customer request permanently deleted.':'Request deleted, but the activity log entry could not be recorded.';if(!auditOk)status.classList.add('admin-error');
          }catch(error){
            const detail=String(error.message||'');
            status.textContent=/PGRST202|function .*efsi_admin_delete_customer_request.*not found|Could not find the function/i.test(detail)
              ?'The permanent delete service is not available because its database function is missing. The request was not changed; the required migration must be applied safely.'
              :detail||'Customer request could not be deleted.';
            status.classList.add('admin-error');removeRequest.disabled=false;
          }
        });
        save.addEventListener('click',async function(){save.disabled=true;status.textContent='Saving private reply…';status.classList.remove('admin-error');try{const patch={admin_reply:reply.value.trim(),status:statusSelect.value,updated_at:new Date().toISOString()};if(isSoftware){const priceText=String(quotePrice.value||'').trim();if(priceText&&!/^\d+(?:\.\d{1,2})?$/.test(priceText))throw new Error('Enter a valid quote price.');const toPaise=priceText?Math.round(Number(priceText)*100):null;for(const [label,value] of [['Payment link',paymentLink.value],['Delivery link',deliveryLink.value]])if(value){const url=new URL(value);if(url.protocol!=='https:')throw new Error(label+' must use HTTPS.');}if(softwareStatus.value==='paid'&&!['paid','delivered'].includes(String(row.software_status||'').toLowerCase()))throw new Error('Use Verify Razorpay payment to confirm the actual payment before marking this request Paid.');patch.software_status=softwareStatus.value;patch.quoted_price_paise=toPaise;patch.software_payment_link=paymentLink.value.trim()||null;patch.software_delivery_url=deliveryLink.value.trim()||null;if(['quoted','awaiting_payment','paid','delivered'].includes(softwareStatus.value)&&!(toPaise>0))throw new Error('Enter the confirmed software price before this status.');if(['awaiting_payment','paid','delivered'].includes(softwareStatus.value)&&!patch.software_payment_link)throw new Error('Add the payment link before this status.');if(softwareStatus.value==='delivered'&&!row.software_delivery_path)throw new Error('Upload a private software file before marking Delivered.');if(softwareStatus.value==='delivered'&&row.software_status!=='paid'&&row.software_status!=='delivered')throw new Error('Mark the request Paid only after verifying payment, then upload the private file.');patch.status=softwareStatus.value==='awaiting_payment'?'waiting_for_customer':softwareStatus.value==='delivered'?'resolved':softwareStatus.value==='cancelled'?'closed':softwareStatus.value==='requested'?'open':'in_review';}await backend.rest('forum_customer_requests?id=eq.'+encodeURIComponent(row.id),{method:'PATCH',body:patch,prefer:'return=minimal'});const auditOk=isSoftware?true:await recordAdminAuditEvent('customer_reply_status_saved',row.id);await loadAdminCustomerRequests();status.textContent='Private reply saved. It will appear in the member account under Messages.';if(!auditOk){status.textContent+=' Activity log entry could not be recorded.';status.classList.add('admin-error');}}catch(error){status.textContent=error.message||'Could not save the reply.';status.classList.add('admin-error');}finally{save.disabled=false;}});
        if(isSoftware){
          const workflow=document.createElement('div');workflow.className='admin-software-request-fields';workflow.style.cssText='display:grid;gap:10px;padding:12px;border:1px solid #dce4d8;background:#f6f8f2;margin:10px 0';
          const label=document.createElement('label');label.textContent='Software order status';label.append(softwareStatus);workflow.append(label,...softwareFields);
          const manage=document.createElement('details');manage.className='admin-software-order-manage';manage.style.cssText='margin-top:10px;border-top:1px solid #e1e7e2;padding-top:10px';
          const manageSummary=document.createElement('summary');manageSummary.textContent='Manage quote, payment & delivery';manageSummary.style.cssText='cursor:pointer;font-weight:700;padding:8px 0';
          manage.append(manageSummary,body,reply,workflow,save,archive,deleteRestriction,removeRequest);
          card.append(type,heading,meta,customer,manage);
        }else{
          card.append(type,heading,meta,customer,body,reply,statusSelect,save,archive,deleteRestriction,removeRequest);
        }
        targetList.append(card);
      });
      updateAdminFolderBadges();
    }catch(error){adminRequestRows=[];list.replaceChildren();softwareList.replaceChildren();const empty=document.createElement('p');empty.className='admin-message admin-error';empty.textContent='Customer requests could not load. Apply the forum live desk migration after reviewing it, then refresh.';list.append(empty);status.textContent=error.message||'Request inbox unavailable.';status.classList.add('admin-error');updateAdminFolderBadges();}
  }


  const memberList=document.querySelector('#member-list');
  const memberMessage=document.querySelector('#member-management-message');
  const memberSearch=document.querySelector('#member-search');
  const inviteForm=document.querySelector('#member-invite-form');
  let memberUsers=[];
  function memberStatus(user){return user.banned_until&&new Date(user.banned_until).getTime()>Date.now()?'Suspended':'Account enabled';}
  async function memberRequest(method,body,page){
    const token=await backend.getAccessToken();
    const endpoint='/api/admin/users'+(method==='GET'?'?page='+encodeURIComponent(page||1):'');
    const response=await fetch(endpoint,{method,headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
    const result=await parseJson(response);
    if(!response.ok)throw new Error(result.error||'Member action failed.');
    return result;
  }
  let memberPage=1;
  const memberPageSize=100;
  function renderMembers(){
    const q=String(memberSearch?.value||'').trim().toLowerCase();
    const filtered=memberUsers.filter(u=>(u.email+' '+u.id).toLowerCase().includes(q));
    const memberCount=memberUsers.filter(u=>u.role!=='admin').length;
    const adminCount=memberUsers.length-memberCount;
    const summary=document.querySelector('#member-summary');
    if(summary)summary.innerHTML='<div class="admin-member-metric"><span>Total accounts</span><strong>'+memberUsers.length+'</strong></div><div class="admin-member-metric"><span>Members</span><strong>'+memberCount+'</strong></div><div class="admin-member-metric"><span>Administrators</span><strong>'+adminCount+'</strong></div>';
    const pageCount=Math.max(1,Math.ceil(filtered.length/memberPageSize));
    memberPage=Math.min(memberPage,pageCount);
    const rows=filtered.slice((memberPage-1)*memberPageSize,memberPage*memberPageSize);
    if(!rows.length){memberList.innerHTML='<p>'+(memberUsers.length?'No members match this search.':'No member accounts have been created yet.')+'</p>';memberPrev.disabled=memberPage<=1;memberNext.disabled=true;return;}
    memberList.innerHTML=rows.map(u=>{
      const status=memberStatus(u),safeId=escape(u.id),safeEmail=escape(u.email||'(no email)');
      const created=u.created_at?new Date(u.created_at).toLocaleDateString():'—';
      const last=u.last_sign_in_at?new Date(u.last_sign_in_at).toLocaleString('en-IN',{dateStyle:'medium',timeStyle:'short'}):'Never signed in';
      const approvedAdminTarget=String(u.email||'').trim().toLowerCase()==='kovaimotors4712@gmail.com';
      return '<article style="border:1px solid #dce3df;border-radius:10px;padding:14px;margin:10px 0;display:grid;gap:8px"><div style="display:flex;gap:12px;justify-content:space-between;flex-wrap:wrap"><strong style="overflow-wrap:anywhere">'+safeEmail+'</strong><span>'+status+' · '+(u.role==='admin'?'Administrator':'Member')+'</span></div><small>Created '+created+' · Last sign-in '+last+'</small><small style="overflow-wrap:anywhere;color:#68756f">ID: '+safeId+'</small>'+(u.role==='admin'?'<p>Protected administrator account</p>':'<div style="display:flex;gap:8px;flex-wrap:wrap">'+(approvedAdminTarget?'<button type="button" class="button button-ghost" data-member-action="grant_admin" data-member-id="'+safeId+'">Make Admin</button>':'')+'<button type="button" class="button button-ghost" data-member-action="'+(status==='Suspended'?'unban':'ban')+'" data-member-id="'+safeId+'">'+(status==='Suspended'?'Restore access':'Suspend access')+'</button><button type="button" class="button button-ghost" data-member-action="delete" data-member-id="'+safeId+'" style="border-color:#b91c1c;color:#b91c1c">Delete account</button></div>')+'</article>';
    }).join('');
    memberPrev.disabled=memberPage<=1;
    memberNext.disabled=memberPage>=pageCount;
  }
  let memberHasNextPage=false;
  const memberPager=document.createElement('div');
  memberPager.className='admin-actions';
  memberPager.style.cssText='display:flex;gap:8px;flex-wrap:wrap;margin:10px 0';
  const memberPrev=document.createElement('button');
  memberPrev.type='button';memberPrev.className='button button-ghost';memberPrev.textContent='Previous 100';
  const memberNext=document.createElement('button');
  memberNext.type='button';memberNext.className='button button-ghost';memberNext.textContent='Next 100';
  memberPrev.addEventListener('click',()=>{if(memberPage>1){memberPage--;renderMembers();}});
  memberNext.addEventListener('click',()=>{memberPage++;renderMembers();});
  memberPager.append(memberPrev,memberNext);
  memberList.parentElement.insertBefore(memberPager,memberList);
  async function loadMembers(){
    memberList.textContent='Loading all member accounts…';memberMessage.textContent='';
    memberPrev.disabled=true;memberNext.disabled=true;
    try{
      const allUsers=[];let page=1,batch=[];
      do{const result=await memberRequest('GET',undefined,page);batch=Array.isArray(result.users)?result.users:[];allUsers.push(...batch);page++;}while(batch.length===100&&page<=1000);
      memberUsers=allUsers;memberPage=1;memberHasNextPage=memberUsers.length>memberPageSize;
      renderMembers();
      memberMessage.textContent='Loaded '+memberUsers.length+' total accounts. Account enabled means the account is not suspended.';
    }catch(error){
      memberList.textContent='Member accounts could not be loaded.';
      memberMessage.textContent=error.message;memberMessage.classList.add('admin-error');
      memberPrev.disabled=memberPage<=1;memberNext.disabled=true;
    }
  }
  inviteForm.addEventListener('submit',async function(event){
    event.preventDefault();const button=inviteForm.querySelector('button[type="submit"]');button.disabled=true;memberMessage.classList.remove('admin-error');
    try{const email=document.querySelector('#member-invite-email').value.trim();await memberRequest('POST',{email});inviteForm.reset();memberMessage.textContent='Invitation sent to '+email+'.';await loadMembers();}
    catch(error){memberMessage.textContent=error.message;memberMessage.classList.add('admin-error');}
    finally{button.disabled=false;}
  });
  memberList.addEventListener('click',async function(event){
    const button=event.target.closest('button[data-member-action]');if(!button)return;
    const id=button.dataset.memberId,action=button.dataset.memberAction;
    if(action==='delete'&&!confirm('Permanently delete this member account? This may affect their sign-in and related records.'))return;
    if(action==='grant_admin'&&!confirm('Grant full administrator access to kovaimotors4712@gmail.com? The existing administrator account will remain unchanged.'))return;
    if(action!=='delete'&&action!=='grant_admin'&&!confirm(action==='ban'?'Suspend this member’s sign-in access?':'Restore this member’s sign-in access?'))return;
    button.disabled=true;memberMessage.classList.remove('admin-error');
    try{await memberRequest(action==='delete'?'DELETE':'PATCH',{id,action});memberMessage.textContent=action==='delete'?'Member account deleted.':action==='grant_admin'?'Administrator access granted.':'Member access '+(action==='ban'?'suspended.':'restored.');await loadMembers();}
    catch(error){memberMessage.textContent=error.message;memberMessage.classList.add('admin-error');button.disabled=false;}
  });
  if(memberSearch)memberSearch.addEventListener('input',renderMembers);
  document.querySelector('#refresh-members').addEventListener('click',loadMembers);

  const moderationList = document.querySelector('#central-moderation-list');
  const moderationMessage = document.querySelector('#central-moderation-message');
  const moderationFilter = document.querySelector('#central-moderation-filter');
  const auditList = document.querySelector('#central-admin-audit-list');
  const moderationSearch = document.querySelector('#central-moderation-search');
  const moderationPrev = document.querySelector('#central-moderation-prev');
  const moderationNext = document.querySelector('#central-moderation-next');
  const moderationPageLabel = document.querySelector('#central-moderation-page-label');
  const auditPrev = document.querySelector('#central-audit-prev');
  const auditNext = document.querySelector('#central-audit-next');
  const auditPageLabel = document.querySelector('#central-audit-page-label');
  let centralModerationItems = [];
  let centralModerationPage = 1;
  let centralAuditPage = 1;
  let centralModerationHasMore = false;
  let centralAuditHasMore = false;

  async function centralModerationRequest(method='GET', body=null) {
    const session=backend.getSession();
    const token=session?.access_token;
    if(!token)throw new Error('Admin sign-in expired. Please sign in again.');
    const selectedType=moderationFilter?.value||'all';
    const requestType=method==='GET'&&['forum_reports','workshop_reports'].includes(selectedType)?'all':selectedType;
    const url='/api/admin/moderation'+(method==='GET'?'?type='+encodeURIComponent(requestType)+'&limit=50&page='+centralModerationPage+'&auditPage='+centralAuditPage:'');
    const response=await fetch(url,{method,headers:{Authorization:'Bearer '+token,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
    const result=await parseJson(response);
    if(!response.ok)throw new Error(result.error||'Moderation request failed.');
    return result;
  }
  function moderationRelatedContext(item, items) {
    if(item.content_type==='forum_reports') {
      const reply=items.find(row=>row.content_type==='forum_replies'&&row.id===item.reply_id);
      const topic=items.find(row=>row.content_type==='forum_topics'&&row.id===(item.topic_id||reply?.topic_id));
      return [topic?.title,reply?.body||(!item.reply_id?topic?.body:'')].filter(Boolean).join(' — ');
    }
    if(item.content_type==='workshop_reports') {
      const review=items.find(row=>row.content_type==='workshop_reviews'&&row.id===item.review_id);
      const workshop=items.find(row=>row.content_type==='workshops'&&row.id===(item.workshop_id||review?.workshop_id));
      return [workshop?.name,review?.title,review?.body||(!item.review_id?workshop?.description:'')].filter(Boolean).join(' — ');
    }
    return '';
  }
  function moderationPreview(item, items) {
    const base=[item.title,item.name,item.body,item.description,item.reason,item.admin_note,item.city,item.state].filter(Boolean).join(' — ');
    const context=moderationRelatedContext(item,items);
    return [base,context&&context!==base?'Reported content: '+context:''].filter(Boolean).join(' | ').slice(0,900);
  }
  function moderationStatus(item) {
    if(item.is_hidden===true)return 'Hidden';
    if(item.content_type==='forum_topics'&&item.is_locked===true)return 'Locked';
    if(item.content_type==='forum_categories')return item.is_active===false?'Inactive':'Active';
    return String(item.status||'Visible').replaceAll('_',' ');
  }
  function renderCentralModeration(items) {
    if(!moderationList)return;
    const query=(moderationSearch?.value||'').trim().toLowerCase();
    const selectedType=moderationFilter?.value||'all';
    const filtered=items.filter(item=>(selectedType==='all'||item.content_type===selectedType)&&(!query||[item.title,item.name,item.body,item.description,item.reason,item.admin_note,item.author_display_name,item.city,item.state,item.id,item.reporter_id,moderationRelatedContext(item,items)].some(value=>String(value||'').toLowerCase().includes(query))));
    if(!filtered.length){moderationList.textContent='No matching moderation records found.';return;}
    moderationList.innerHTML=filtered.map(item=>{
      const type=escape(item.content_type||'');
      const id=escape(item.id||'');
      const preview=escape(moderationPreview(item,items));
      const label=escape((item.content_type||'').replaceAll('_',' '));
      const status=escape(moderationStatus(item));
      const date=item.created_at?new Date(item.created_at).toLocaleString():'';
      const isReport=type==='forum_reports'||type==='workshop_reports';
      const hidden=item.is_hidden===true||item.status==='hidden'||(type==='forum_categories'&&item.is_active===false)||(type==='workshops'&&['suspended','rejected'].includes(item.status));
      const isResolved=['resolved','dismissed'].includes(item.status);
      const canHide=['forum_categories','forum_topics','forum_replies','forum_chat_messages','workshop_reviews','workshops'].includes(type);
      const canEdit=['forum_categories','forum_topics','forum_replies','forum_chat_messages','workshop_reviews','workshops'].includes(type);
      const lockAction=type==='forum_topics'?'<button type="button" class="button button-ghost" data-central-action="'+(item.is_locked?'unlock':'lock')+'" data-central-type="'+type+'" data-central-id="'+id+'">'+(item.is_locked?'Unlock topic':'Lock topic')+'</button>':'';
      const reportActions=isReport&&!isResolved?((type==='workshop_reports'?'<button type="button" class="button button-ghost" data-central-action="investigate" data-central-type="'+type+'" data-central-id="'+id+'">Investigate</button>':'')+'<button type="button" class="button button-ghost" data-central-action="resolve" data-central-type="'+type+'" data-central-id="'+id+'">Resolve</button><button type="button" class="button button-ghost" data-central-action="dismiss" data-central-type="'+type+'" data-central-id="'+id+'">Dismiss</button>'):'';
      const visibilityAction=type==='workshop_reviews'?(item.status==='pending'?'publish':hidden?'restore':'hide'):type==='workshops'?(item.status==='approved'?'hide':hidden?'restore':'publish'):(hidden?'restore':'hide');
      const visibilityLabel=type==='workshops'&&visibilityAction==='publish'?'Approve':visibilityAction==='publish'?'Publish':visibilityAction==='restore'?'Restore':'Hide';
      const visibilityActions=canHide?'<button type="button" class="button button-ghost" data-central-action="'+visibilityAction+'" data-central-type="'+type+'" data-central-id="'+id+'">'+visibilityLabel+'</button>':'';
      const editAction=canEdit?'<button type="button" class="button button-ghost" data-central-action="edit" data-central-type="'+type+'" data-central-id="'+id+'">Edit</button>':'';
      const removeAction=['workshops','forum_categories'].includes(type)?'':'<button type="button" class="button button-ghost" style="border-color:#b91c1c;color:#b91c1c" data-central-action="delete" data-central-type="'+type+'" data-central-id="'+id+'">Delete</button>';
      const reporter=isReport&&item.reporter_id?'<small>Reported by member ID: '+escape(item.reporter_id)+'</small>':'';
      return '<article data-central-id="'+id+'" data-current-title="'+escape(item.title||item.name||'')+'" data-current-body="'+escape(item.body||item.description||'')+'" data-current-services="'+escape(Array.isArray(item.services)?item.services.join('\n'):String(item.services||''))+'" data-current-address="'+escape(item.address||'')+'" data-current-city="'+escape(item.city||'')+'" data-current-state="'+escape(item.state||'')+'" data-current-pincode="'+escape(item.pincode||'')+'" data-current-hours="'+escape(item.opening_hours||'')+'" style="border:1px solid #dce3df;border-radius:10px;padding:14px;margin:10px 0;display:grid;gap:8px"><div style="display:flex;gap:10px;justify-content:space-between;flex-wrap:wrap"><strong>'+label+'</strong><span>'+status+'</span></div><p style="margin:0;white-space:pre-wrap;overflow-wrap:anywhere">'+preview+'</p>'+reporter+'<small>'+escape(date)+' · ID: '+id+'</small><div style="display:flex;gap:8px;flex-wrap:wrap">'+visibilityActions+editAction+lockAction+reportActions+removeAction+'</div></article>';
    }).join('');
  }
  function renderCentralAudit(items) {
    if(!auditList)return;
    if(!items?.length){auditList.textContent='No recorded admin activity yet.';return;}
    auditList.innerHTML=items.map(item=>{
      const details=item.details&&typeof item.details==='object'?JSON.stringify(item.details):'';
      return '<article style="border-bottom:1px solid #e2e8e4;padding:10px 4px;display:grid;gap:4px"><strong>'+escape(String(item.action||'Action').replaceAll('_',' '))+' · '+escape(String(item.target_type||'content').replaceAll('_',' '))+'</strong><small>'+escape(item.created_at?new Date(item.created_at).toLocaleString():'')+' · Admin ID: '+escape(item.actor_id||'')+'</small><small style="overflow-wrap:anywhere">'+escape(details.slice(0,300))+'</small></article>';
    }).join('');
  }
  async function loadCentralModeration() {
    if(!moderationList)return;
    moderationList.textContent='Loading moderation records…';
    moderationMessage.textContent='';
    moderationMessage.classList.remove('admin-error');
    try {
      const result=await centralModerationRequest('GET');
      centralModerationItems=Array.isArray(result.items)?result.items:[];
      centralModerationHasMore=Object.values(result.hasMoreByType||{}).some(Boolean);
      centralAuditHasMore=result.auditHasMore===true;
      renderCentralModeration(centralModerationItems);
      renderCentralAudit(result.audit||[]);
      if(moderationPrev)moderationPrev.disabled=centralModerationPage<=1;
      if(moderationNext)moderationNext.disabled=!centralModerationHasMore;
      if(moderationPageLabel)moderationPageLabel.textContent='Page '+centralModerationPage+' · 50 per content type';
      if(auditPrev)auditPrev.disabled=centralAuditPage<=1;
      if(auditNext)auditNext.disabled=!centralAuditHasMore;
      if(auditPageLabel)auditPageLabel.textContent='Page '+centralAuditPage+' · 50 activity entries';
      moderationMessage.textContent='Loaded page '+centralModerationPage+' ('+(result.items?.length||0)+' content records). Older records can be opened with Next. Hidden content remains stored and can be restored.';
    } catch(error) {
      moderationList.textContent='Moderation records could not be loaded.';
      moderationMessage.textContent=error.message;
      moderationMessage.classList.add('admin-error');
    }
  }
  async function runCentralModerationAction(type,id,action) {
    const itemType=type;
    let body={type:itemType,id,action};
    if(action==='delete') {
      if(!confirm('Permanently delete this content? This cannot be undone. Related replies or reports may also be removed.'))return;
      body.confirmPermanentDelete=true;
    }
    if(action==='hide'&&!confirm('Hide this content from public visitors? You can restore it later.'))return;
    if(action==='restore'&&!confirm('Restore this content to public view?'))return;
    if(action==='edit') {
      const card=moderationList.querySelector('[data-central-id="'+CSS.escape(id)+'"]')?.closest('article');
      const current=card?.dataset.currentBody||'';
      if(itemType==='workshops') {
        const ask=(label,key)=>prompt('Edit workshop '+label+':',card?.dataset[key]||'');
        const name=ask('name','currentTitle'); if(name===null)return;
        const description=ask('description','currentBody'); if(description===null)return;
        const services=ask('services','currentServices'); if(services===null)return;
        const address=ask('address','currentAddress'); if(address===null)return;
        const city=ask('city','currentCity'); if(city===null)return;
        const state=ask('state','currentState'); if(state===null)return;
        const pincode=ask('postal code','currentPincode'); if(pincode===null)return;
        const openingHours=ask('opening hours','currentHours'); if(openingHours===null)return;
        body.title=name;body.body=description;body.services=services;body.address=address;
        body.city=city;body.state=state;body.pincode=pincode;body.opening_hours=openingHours;
      } else {
        const next=prompt('Edit the content:',current);
        if(next===null)return;
        if(itemType==='forum_categories'||itemType==='forum_topics'||itemType==='workshop_reviews') {
          const currentTitle=card?.dataset.currentTitle||'';
          const title=prompt('Edit the title:',currentTitle);
          if(title===null)return;
          body.title=title;body.body=next;
        } else body.body=next;
      }
    }
    if(type==='workshop_reports'&&(action==='resolve'||action==='dismiss'||action==='investigate')) {
      const note=prompt('Optional moderation note (leave blank if not needed):','');
      if(note===null)return;
      body.admin_note=note;
    }
    try {
      const result=await centralModerationRequest('POST',body);
      moderationMessage.textContent=action.charAt(0).toUpperCase()+action.slice(1)+' completed.';
      await loadCentralModeration();
      if(result.auditLogged===false){moderationMessage.textContent='Action completed, but the activity log could not be saved. Please record this action for follow-up.';moderationMessage.classList.add('admin-error');}
    } catch(error) {
      moderationMessage.textContent=error.message;
      moderationMessage.classList.add('admin-error');
    }
  }
  moderationList?.addEventListener('click',event=>{
    const button=event.target.closest('button[data-central-action]');
    if(!button)return;
    button.disabled=true;
    runCentralModerationAction(button.dataset.centralType,button.dataset.centralId,button.dataset.centralAction).finally(()=>{button.disabled=false;});
  });
  document.querySelector('#central-moderation-refresh')?.addEventListener('click',loadCentralModeration);
  moderationFilter?.addEventListener('change',()=>{centralModerationPage=1;loadCentralModeration();});
  moderationSearch?.addEventListener('input',()=>renderCentralModeration(centralModerationItems));
  moderationPrev?.addEventListener('click',()=>{if(centralModerationPage>1){centralModerationPage--;loadCentralModeration();}});
  moderationNext?.addEventListener('click',()=>{if(centralModerationHasMore){centralModerationPage++;loadCentralModeration();}});
  auditPrev?.addEventListener('click',()=>{if(centralAuditPage>1){centralAuditPage--;loadCentralModeration();}});
  auditNext?.addEventListener('click',()=>{if(centralAuditHasMore){centralAuditPage++;loadCentralModeration();}});

  const adminForumForm = document.querySelector('#admin-forum-post-form');
  const adminForumCategory = document.querySelector('#admin-forum-category');
  const adminForumMessage = document.querySelector('#admin-forum-post-message');
  const adminForumPublisherName = 'ECU File Service India';
  async function loadAdminForumCategories() {
    if (!adminForumCategory) return;
    try {
      const rows = await backend.rest('forum_categories?select=id,title&is_active=eq.true&order=sort_order.asc');
      adminForumCategory.innerHTML = '<option value="">Select a category</option>' + (Array.isArray(rows) ? rows : []).map(row => '<option value="' + escape(row.id) + '">' + escape(row.title) + '</option>').join('');
      if (!rows || !rows.length) adminForumCategory.innerHTML = '<option value="">No active categories found</option>';
    } catch (error) {
      adminForumCategory.innerHTML = '<option value="">Could not load categories</option>';
      adminForumMessage.textContent = error.message || 'Forum categories could not be loaded.';
      adminForumMessage.classList.add('admin-error');
    }
  }
  if (adminForumForm) {
    adminForumForm.addEventListener('submit', async function(event) {
      event.preventDefault();
      const session = backend.getSession();
      const actor = session && session.user;
      if (!actor || actor.app_metadata?.role !== 'admin') {
        adminForumMessage.textContent = 'Administrator sign-in is required.';
        adminForumMessage.classList.add('admin-error');
        return;
      }
      const data = new FormData(adminForumForm);
      const categoryId = String(data.get('category_id') || '');
      const title = String(data.get('title') || '').trim();
      const question = String(data.get('question') || '').trim();
      const answer = String(data.get('answer') || '').trim();
      if (!categoryId || title.length < 8 || title.length > 160 || question.length < 20 || question.length > 12000 || !answer || answer.length > 8000) {
        adminForumMessage.textContent = 'Complete the category, title, question and answer.';
        adminForumMessage.classList.add('admin-error');
        return;
      }
      const button = adminForumForm.querySelector('button[type="submit"]');
      button.disabled = true;
      adminForumMessage.classList.remove('admin-error');
      adminForumMessage.textContent = 'Publishing question…';
      try {
        await backend.rest('rpc/admin_create_forum_post_pair', {
          method: 'POST',
          body: {
            p_category_id: categoryId,
            p_title: title,
            p_question: question,
            p_answer: answer,
            p_question_name: adminForumPublisherName,
            p_answer_name: adminForumPublisherName
          }
        });
        const auditOk = await recordAdminAuditEvent('forum_qa_published');
        adminForumMessage.textContent = auditOk ? 'Question and answer published under ECU File Service India.' : 'Question and answer published, but the activity log entry could not be recorded.';
        if (!auditOk) adminForumMessage.classList.add('admin-error');
        adminForumForm.elements.namedItem('title').value = '';
        adminForumForm.elements.namedItem('question').value = '';
        adminForumForm.elements.namedItem('answer').value = '';
      } catch (error) {
        adminForumMessage.textContent = error.message || 'Forum post could not be published.';
        adminForumMessage.classList.add('admin-error');
      } finally {
        button.disabled = false;
      }
    });
  }

  async function enterAdmin(){
    const session = backend.getSession();
    if (!session?.user) { setSignedOut(); return; }
    if (session.user.app_metadata?.role !== 'admin') {
      showDenied('This account is signed in but has no trusted administrator role.');
      return;
    }
    // Do not let an expired/unrefreshable session silently query Supabase as anon.
    // RLS can return empty arrays for anon reads, which looks like every dashboard
    // count is zero even though the records still exist.
    const accessToken = await backend.getAccessToken();
    if (!accessToken) {
      setSignedOut();
      message.textContent = 'Your administrator session could not be refreshed. Please sign in again to load dashboard records.';
      message.classList.add('admin-error');
      return;
    }
    loginPanel.hidden = true;
    deniedPanel.hidden = true;
    dashboard.hidden = false;
    document.querySelector('#admin-signout').hidden = false;
    setupAdminFolders();

    // Start each dashboard section independently. A slow moderation or settings
    // request must not prevent Orders, Members or the Customer Inbox from loading.
    const memberTask = loadMembers().then(() => loadAdminCustomerRequests());
    const dashboardTasks = [
      loadOrders(),
      loadPricing(),
      loadAdvertisingInquiries(),
      loadAdvertisingQuotes(),
      loadSiteContent(),
      loadSitePageContent(),
      loadSoftwareProducts(),
      loadAdminForumCategories(),
      loadCentralModeration(),
      memberTask,
      loadPublicContactSettings()
    ];
    subscribeRealtime();
    await refreshAdminMessageNotifications();
    await Promise.allSettled(dashboardTasks);
  }

  document.querySelector('#admin-auth').addEventListener('submit', async function(event) {
    event.preventDefault();
    message.classList.remove('admin-error');
    message.textContent = 'Authenticating...';
    try {
      const isConfigured = await configured();
      if (!isConfigured) throw new Error('Supabase is not configured on this server.');
      await backend.signIn(document.querySelector('#admin-email').value.trim(), document.querySelector('#admin-password').value);
      document.querySelector('#admin-password').value = '';
      const session = backend.getSession();
      if (!session?.user) throw new Error('Sign-in failed.');
      if (session.user.app_metadata?.role !== 'admin') {
         showDenied('This account is signed in but has no trusted administrator role.');
         return;
      }
      await enterAdmin();
    } catch (error) {
      message.textContent = error.message;
      message.classList.add('admin-error');
    }
  });

  window.openAdminMessages = async function(orderId) {
    const dialog = document.createElement('dialog');
    dialog.className = 'admin-dialog';
    dialog.innerHTML = `<div style="padding:20px;max-width:500px">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:15px">
        <h3 style="margin:0;font-size:16px">Admin Reply: ${escape(orderId.slice(0, 8))}</h3>
        <button type="button" class="dialog-close-btn">Close</button>
      </div>
      <div class="messages-list" style="max-height:300px;overflow-y:auto;border:1px solid #ddd;padding:10px;margin-bottom:15px;background:#f9f9f9;display:grid;gap:8px">Loading...</div>
      <form class="message-reply-form" style="display:flex;gap:8px">
        <textarea name="message" required placeholder="Reply to customer..." maxlength="2000" style="flex:1;height:60px;padding:8px"></textarea>
        <button type="submit" class="button button-dark">Send Reply</button>
      </form>
    </div>`;
    document.body.appendChild(dialog);
    dialog.showModal();

    dialog.querySelector('.dialog-close-btn').addEventListener('click', () => dialog.close());
    const list = dialog.querySelector('.messages-list');
    const form = dialog.querySelector('.message-reply-form');
    let latestMessages = [];

    async function loadMessages() {
      try {
        const token = await backend.getAccessToken();
        const res = await fetch(`/api/admin/orders/messages?orderId=${encodeURIComponent(orderId)}`, { headers: { Authorization: `Bearer ${token}` } });
        const result = await res.json();
        if (!res.ok) throw new Error(result?.error || 'Failed to load messages.');
        latestMessages = Array.isArray(result.messages) ? result.messages : [];
        list.innerHTML = latestMessages.length ? latestMessages.map(m => `
          <div style="padding:8px 12px;border-radius:6px;background:${m.sender_type==='admin'?'#eef3ec':'#f1f5f9'};font-size:12px">
            <div style="display:flex;justify-content:space-between;margin-bottom:4px;font:750 10px var(--mono);color:#55605b">
              <span>${m.sender_type==='admin'?'YOU (ADMIN)':'CUSTOMER'}</span>
              <span>${new Date(m.created_at).toLocaleString()}</span>
            </div>
            <div style="white-space:pre-wrap;word-break:break-word">${escape(m.message)}</div>
            ${m.sender_type==='admin' ? '<div style="display:flex;gap:6px;margin-top:8px"><button type="button" class="button button-ghost" data-admin-edit-message="'+escape(m.id)+'">Edit</button><button type="button" class="button button-ghost" data-admin-delete-message="'+escape(m.id)+'">Delete</button></div>' : ''}
          </div>
        `).join('') : '<p>No messages yet.</p>';
        list.scrollTop = list.scrollHeight;
        await refreshAdminMessageNotifications();
      } catch (e) { list.innerHTML = `<p style="color:red">${escape(e.message)}</p>`; }
    }

    list.addEventListener('click', async event => {
      const editButton=event.target.closest('button[data-admin-edit-message]');
      const deleteButton=event.target.closest('button[data-admin-delete-message]');
      const target=editButton||deleteButton;
      if(!target)return;
      const messageId=target.dataset.adminEditMessage||target.dataset.adminDeleteMessage;
      const existing=latestMessages.find(item=>String(item.id)===String(messageId)&&item.sender_type==='admin');
      if(!existing)return;
      try{
        if(editButton){
          const revised=window.prompt('Edit the message sent to the customer:',existing.message);
          if(revised===null)return;
          if(!revised.trim())throw new Error('Message cannot be empty.');
          target.disabled=true;
          await adminApi('/api/admin/orders/messages/manage',{method:'PATCH',body:JSON.stringify({orderId,messageId,message:revised})});
        }else{
          if(!window.confirm('Delete this message from the customer conversation?'))return;
          target.disabled=true;
          await adminApi('/api/admin/orders/messages/manage',{method:'DELETE',body:JSON.stringify({orderId,messageId})});
        }
        await loadMessages();
      }catch(error){window.alert(error.message);target.disabled=false;}
    });

    loadMessages();

    form.addEventListener('submit', async e => {
      e.preventDefault();
      const textarea = form.querySelector('textarea');
      const msg = textarea.value.trim();
      if (!msg) return;
      try {
        const token = await backend.getAccessToken();
        const res = await fetch('/api/admin/orders/messages/reply', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ orderId, message: msg }) });
        const result = await res.json();
        if (!res.ok) throw new Error(result?.error || 'Failed to send reply.');
        textarea.value = '';
        loadMessages();
      } catch (e) { alert(e.message); }
    });

    dialog.addEventListener('close', () => dialog.remove());
  };

  document.querySelector('#admin-signout').addEventListener('click', async function() { await backend.signOut(); setSignedOut(); });
  document.querySelector('#admin-denied-signout').addEventListener('click', async function() { await backend.signOut(); setSignedOut(); });
  document.querySelector('#refresh-orders').addEventListener('click', loadOrders);

  if (searchInput) searchInput.addEventListener('input', renderOrders);
  if (statusFilter) statusFilter.addEventListener('change', renderOrders);
  if (resultFilter) resultFilter.addEventListener('change', renderOrders);
  if (sortSelect) sortSelect.addEventListener('change', renderOrders);

  enterAdmin();
})();
