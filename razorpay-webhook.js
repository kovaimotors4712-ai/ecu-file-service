'use strict';

const crypto = require('node:crypto');

async function readRawBody(request, limit = 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw Object.assign(new Error('Webhook payload is too large.'), { statusCode: 413 });
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

function verifySignature(rawBody, signature, secret) {
  if (!secret || !/^[a-f0-9]{64}$/i.test(String(signature || ''))) return false;
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest();
  const actual = Buffer.from(String(signature), 'hex');
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

async function rows(deps, table, query) {
  const result = await deps.supabaseRequest(deps.serviceToken(), 'rest/v1/' + table + '?' + query, { timeoutMs: 15000 });
  if (!result.ok) throw new Error('Could not load the saved ' + table + ' payment record.');
  const data = await result.json();
  return Array.isArray(data) ? data : [];
}

async function patch(deps, table, query, body) {
  const result = await deps.supabaseRequest(deps.serviceToken(), 'rest/v1/' + table + '?' + query, {
    method: 'PATCH', prefer: 'return=representation', body, timeoutMs: 15000
  });
  if (!result.ok) throw new Error('Could not save the verified ' + table + ' payment status.');
  return result.json();
}

async function verifyCapturedPayment(deps, payment, expectedOrderId, expectedAmount, expectedCurrency) {
  if (!payment || payment.id == null || payment.status !== 'captured' ||
      payment.order_id !== expectedOrderId ||
      Number(payment.amount) !== Number(expectedAmount) ||
      payment.currency !== expectedCurrency) {
    throw new Error('Razorpay payment details do not match the saved payment request.');
  }
  const providerPayment = await deps.razorpayApi('payments/' + encodeURIComponent(payment.id));
  if (providerPayment?.id !== payment.id || providerPayment?.order_id !== expectedOrderId ||
      providerPayment?.status !== 'captured' ||
      Number(providerPayment.amount) !== Number(expectedAmount) ||
      providerPayment.currency !== expectedCurrency) {
    throw new Error('Razorpay has not independently confirmed this captured payment.');
  }
  return providerPayment;
}

async function finalizeFirstStage(deps, order, payment) {
  const notes = order?.notes || {};
  const intentId = String(notes.checkout_intent_id || '');
  const customerId = String(notes.customer_id || '');
  if (!/^[0-9a-f-]{36}$/i.test(intentId) || !/^[0-9a-f-]{36}$/i.test(customerId)) throw new Error('Checkout payment metadata is invalid.');
  const intents = await rows(deps, 'checkout_intents',
    'select=id,customer_id,status,payment_status,payment_provider,provider_order_id,provider_payment_id,request_sha256,amount_paise,currency,expires_at&id=eq.' + encodeURIComponent(intentId) + '&limit=1');
  const intent = intents[0];
  if (!intent || intent.customer_id !== customerId || intent.provider_order_id !== order.id ||
      intent.request_sha256 !== notes.request_sha256 || Number(intent.amount_paise) !== Number(payment.amount) ||
      intent.currency !== payment.currency || intent.payment_provider !== 'razorpay') {
    throw new Error('Razorpay order does not match the saved file-verification checkout.');
  }
  if (intent.status === 'PAID' && intent.payment_status === 'PAID') {
    if (intent.provider_payment_id === payment.id && intent.provider_order_id === order.id) return;
    throw new Error('Checkout was already paid with different Razorpay payment references.');
  }
  const proof = deps.paymentProof(customerId, intent.id, 'razorpay', order.id, payment.id, intent.amount_paise, intent.request_sha256);
  const result = await deps.supabaseRequest(deps.serviceToken(), 'rest/v1/rpc/efsi_finalize_paid_checkout_webhook', {
    method: 'POST',
    body: {
      p_customer_id: customerId,
      p_intent_id: intent.id,
      p_payment_provider: 'razorpay',
      p_provider_order_id: order.id,
      p_provider_payment_id: payment.id,
      p_amount_paise: intent.amount_paise,
      p_currency: intent.currency,
      p_paid_at: new Date((payment.created_at || Math.floor(Date.now() / 1000)) * 1000).toISOString(),
      p_payment_proof: proof
    },
    timeoutMs: 20000
  });
  if (!result.ok) throw new Error('The verified checkout could not be finalized. Razorpay will retry this webhook.');
  const orderId = await result.json();
  const id = typeof orderId === 'string' ? orderId : orderId?.id;
  if (id && /^[0-9a-f-]{36}$/i.test(id)) {
    await deps.createCustomerOrderNotification(customerId, id, 'Your payment has been received and verified. Your file service order is confirmed. Open My Account → My Orders to view your order.');
    deps.triggerNotificationWorker();
  }
}

async function finalizeAdvertising(deps, order, payment) {
  const notes = order?.notes || {};
  const quoteId = String(notes.advertising_quote_id || '');
  const paymentRowId = String(notes.advertising_payment_id || '');
  if (!/^[0-9a-f-]{36}$/i.test(quoteId) || !/^[0-9a-f-]{36}$/i.test(paymentRowId)) throw new Error('Advertising payment metadata is invalid.');
  const savedPayments = await rows(deps, 'advertising_payments',
    'select=id,quote_id,status,amount_paise,currency,provider_order_id,provider_payment_id&id=eq.' + encodeURIComponent(paymentRowId) + '&quote_id=eq.' + encodeURIComponent(quoteId) + '&limit=1');
  const saved = savedPayments[0];
  const quotes = await rows(deps, 'advertising_quotes',
    'select=id,status,amount_paise,currency&id=eq.' + encodeURIComponent(quoteId) + '&limit=1');
  const quote = quotes[0];
  if (!saved || !quote || saved.provider_order_id !== order.id ||
      Number(saved.amount_paise) !== Number(payment.amount) || Number(quote.amount_paise) !== Number(payment.amount) ||
      saved.currency !== payment.currency || quote.currency !== payment.currency) {
    throw new Error('Advertising payment does not match its saved quote.');
  }
  const result = await deps.supabaseRequest(deps.serviceToken(), 'rest/v1/rpc/efsi_finalize_advertising_payment', {
    method: 'POST',
    body: {
      p_quote_id: quote.id, p_payment_id: saved.id, p_provider_order_id: order.id,
      p_provider_payment_id: payment.id, p_amount_paise: saved.amount_paise, p_currency: saved.currency
    },
    timeoutMs: 15000
  });
  if (!result.ok || (await result.json().catch(() => false)) !== true) throw new Error('Verified advertising payment could not be finalized.');
  if (saved.status !== 'verified' && deps.sendTelegramAdminMessage) await deps.sendTelegramAdminMessage('Advertising payment verified by Razorpay for quote ' + quote.id + ' (' + (Number(payment.amount) / 100).toFixed(2) + ' INR).').catch(() => {});
}

async function handleCapturedEvent(deps, event) {
  const payment = event?.payload?.payment?.entity;
  if (!payment || payment.status !== 'captured' || !/^pay_[A-Za-z0-9]+$/.test(String(payment.id || '')) ||
      !/^order_[A-Za-z0-9]+$/.test(String(payment.order_id || ''))) return;
  const order = await deps.razorpayApi('orders/' + encodeURIComponent(payment.order_id));
  if (order?.id !== payment.order_id || Number(order.amount) !== Number(payment.amount) ||
      order.currency !== payment.currency) throw new Error('Captured payment does not match its Razorpay order.');
  const notes = order.notes || {};
  if (notes.checkout_intent_id) {
    await verifyCapturedPayment(deps, payment, order.id, order.amount, order.currency);
    return finalizeFirstStage(deps, order, payment);
  }
  if (notes.advertising_quote_id) {
    await verifyCapturedPayment(deps, payment, order.id, order.amount, order.currency);
    return finalizeAdvertising(deps, order, payment);
  }
}

async function handlePaymentLinkPaid(deps, event) {
  const linkEvent = event?.payload?.payment_link?.entity;
  const paymentEvent = event?.payload?.payment?.entity;
  const linkId = String(linkEvent?.id || '');
  const paymentId = String(paymentEvent?.id || '');
  if (!/^plink_[A-Za-z0-9]+$/.test(linkId) || !/^pay_[A-Za-z0-9]+$/.test(paymentId)) throw new Error('Payment Link webhook is missing its payment references.');
  const link = await deps.razorpayApi('payment_links/' + encodeURIComponent(linkId));
  if (link?.id !== linkId || String(link.status).toLowerCase() !== 'paid' ||
      Number(link.amount) < 1 || Number(link.amount_paid) !== Number(link.amount) ||
      link.currency !== 'INR') throw new Error('Razorpay has not confirmed the full Payment Link amount.');
  const payment = await deps.razorpayApi('payments/' + encodeURIComponent(paymentId));
  if (payment?.id !== paymentId || payment.status !== 'captured' ||
      payment.payment_link_id !== linkId || Number(payment.amount) !== Number(link.amount) ||
      payment.currency !== link.currency) throw new Error('Payment does not match the paid Razorpay Payment Link.');
  const notes = link.notes || {};
  if (notes.type === 'second_stage') {
    const orderId = String(notes.order_id || '');
    if (!/^[0-9a-f-]{36}$/i.test(orderId)) throw new Error('Second-stage order reference is invalid.');
    const found = await rows(deps, 'orders',
      'select=id,customer_id,status,second_stage_status,second_stage_amount,second_stage_payment_link,second_stage_payment_link_id,payment_status&id=eq.' + encodeURIComponent(orderId) + '&limit=1');
    const order = found[0];
    const legacyLinkMatch = Boolean(order && !order.second_stage_payment_link_id && order.second_stage_payment_link &&
      [link.short_url, link.url].filter(Boolean).includes(order.second_stage_payment_link));
    if (!order || (order.second_stage_payment_link_id !== linkId && !legacyLinkMatch) ||
        String(link.notes?.order_id || '') !== orderId ||
        String(order.payment_status).toUpperCase() !== 'PAID' ||
        Number(order.second_stage_amount) !== Number(link.amount)) throw new Error('Payment Link does not match the saved second-stage order.');
    if (order.second_stage_status === 'paid') {
      if (order.status === 'Possible') {
        const moved = await patch(deps, 'orders', 'id=eq.' + encodeURIComponent(orderId) + '&status=eq.Possible', { status: 'Processing' });
        if (Array.isArray(moved) && moved.length) {
          await deps.createCustomerOrderNotification(order.customer_id, orderId, 'Your second-stage payment has been received and verified. Your file is now in Processing.');
          if (deps.sendTelegramAdminMessage) await deps.sendTelegramAdminMessage('Second-stage payment verified by Razorpay; order moved to Processing: ' + orderId + ' (' + (Number(link.amount) / 100).toFixed(2) + ' INR).').catch(() => {});
        }
      }
      return;
    }
    if (order.status !== 'Possible' || order.second_stage_status !== 'pending') throw new Error('Second-stage payment is not awaiting payment for this order.');
    const savedFilter = legacyLinkMatch
      ? 'id=eq.' + encodeURIComponent(orderId) + '&status=eq.Possible&second_stage_status=eq.pending&second_stage_payment_link_id=is.null&second_stage_payment_link=eq.' + encodeURIComponent(order.second_stage_payment_link)
      : 'id=eq.' + encodeURIComponent(orderId) + '&status=eq.Possible&second_stage_status=eq.pending&second_stage_payment_link_id=eq.' + encodeURIComponent(linkId);
    const saved = await patch(deps, 'orders', savedFilter, {
      second_stage_status: 'paid', second_stage_paid_at: new Date().toISOString(),
      second_stage_razorpay_payment_id: paymentId,
      second_stage_payment_link_id: linkId
    });
    if (Array.isArray(saved) && saved.length) {
      const moved = await patch(deps, 'orders', 'id=eq.' + encodeURIComponent(orderId) + '&status=eq.Possible', { status: 'Processing' });
      if (!Array.isArray(moved) || !moved.length) throw new Error('Payment is verified, but the order could not be moved to Processing yet.');
      await deps.createCustomerOrderNotification(order.customer_id, orderId, 'Your second-stage payment has been received and verified. Your file is now in Processing.');
      if (deps.sendTelegramAdminMessage) await deps.sendTelegramAdminMessage('Second-stage payment verified by Razorpay; order moved to Processing: ' + orderId + ' (' + (Number(link.amount) / 100).toFixed(2) + ' INR).').catch(() => {});
    }
    return;
  }
  if (notes.type === 'software_purchase') {
    const found = await rows(deps, 'forum_customer_requests',
      'select=id,user_id,request_type,software_status,quoted_price_paise,software_payment_link_id&id=eq.' + encodeURIComponent(String(notes.request_id || '')) + '&limit=1');
    const row = found[0];
    if (!row || row.request_type !== 'software_requirement' || row.software_payment_link_id !== linkId ||
        Number(row.quoted_price_paise) !== Number(link.amount)) throw new Error('Payment Link does not match the saved software request.');
    const currentStatus = String(row.software_status || '').toLowerCase();
    if (!['awaiting_payment', 'paid', 'delivered'].includes(currentStatus)) throw new Error('Software request is not awaiting payment.');
    if (currentStatus === 'paid' || currentStatus === 'delivered') {
      if (!row.software_payment_verified_at || !row.software_razorpay_payment_id) {
        await patch(deps, 'forum_customer_requests', 'id=eq.' + encodeURIComponent(row.id) + '&software_payment_link_id=eq.' + encodeURIComponent(linkId), {
          software_payment_verified_at: row.software_payment_verified_at || new Date().toISOString(),
          software_razorpay_payment_id: row.software_razorpay_payment_id || paymentId,
          updated_at: new Date().toISOString()
        });
      }
      return;
    }
    const saved = await patch(deps, 'forum_customer_requests', 'id=eq.' + encodeURIComponent(row.id) + '&software_status=eq.awaiting_payment&software_payment_link_id=eq.' + encodeURIComponent(linkId), {
      software_status: 'paid', status: 'in_review', software_payment_verified_at: new Date().toISOString(),
      software_razorpay_payment_id: paymentId, admin_reply: 'Payment received and verified by Razorpay. We will prepare your software and add the secure download here.',
      updated_at: new Date().toISOString()
    });
    if (Array.isArray(saved) && saved.length && deps.sendTelegramAdminMessage) await deps.sendTelegramAdminMessage('Software payment verified by Razorpay for request ' + row.id + ' (' + (Number(link.amount) / 100).toFixed(2) + ' INR).').catch(() => {});
    return;
  }
}

async function claimWebhookEvent(deps, eventId, eventType) {
  const query = 'select=event_id,event_type,status,attempts,processing_started_at&event_id=eq.' + encodeURIComponent(eventId) + '&limit=1';
  const existing = (await rows(deps, 'razorpay_webhook_events', query))[0];
  const now = new Date();
  if (!existing) {
    const inserted = await deps.supabaseRequest(deps.serviceToken(), 'rest/v1/razorpay_webhook_events', {
      method: 'POST',
      body: { event_id: eventId, event_type: eventType, status: 'processing', attempts: 1, processing_started_at: now.toISOString() },
      prefer: 'return=minimal',
      timeoutMs: 12000
    });
    if (inserted.ok) return { claimed: true };
    if (inserted.status !== 409) throw new Error('Webhook event could not be recorded.');
    const raced = (await rows(deps, 'razorpay_webhook_events', query))[0];
    if (!raced) throw new Error('Webhook event claim could not be confirmed.');
    return claimExistingWebhookEvent(deps, raced, eventId, eventType);
  }
  return claimExistingWebhookEvent(deps, existing, eventId, eventType);
}

async function claimExistingWebhookEvent(deps, existing, eventId, eventType) {
  if (existing.event_type && existing.event_type !== eventType) throw new Error('Webhook event reference conflicts with an existing event.');
  if (existing.status === 'processed') return { duplicate: true };
  const startedAt = Date.parse(existing.processing_started_at || '');
  const stale = existing.status === 'processing' && Number.isFinite(startedAt) && Date.now() - startedAt > 5 * 60 * 1000;
  if (existing.status === 'processing' && !stale) return { inProgress: true };
  if (!['failed', 'processing'].includes(existing.status)) return { inProgress: true };
  const filter = 'event_id=eq.' + encodeURIComponent(eventId) +
    '&status=eq.' + encodeURIComponent(existing.status) +
    (existing.status === 'processing' ? '&processing_started_at=eq.' + encodeURIComponent(existing.processing_started_at || '') : '');
  const updated = await patch(deps, 'razorpay_webhook_events', filter, {
    status: 'processing',
    attempts: Math.min(100, Number(existing.attempts || 0) + 1),
    processing_started_at: new Date().toISOString(),
    last_error: null
  });
  if (Array.isArray(updated) && updated.length) return { claimed: true };
  return { inProgress: true };
}

async function handleRazorpayWebhook(request, response, deps) {
  if (request.method !== 'POST') {
    deps.jsonResponse(response, 405, { error: 'Method Not Allowed' });
    return true;
  }
  if (!deps.webhookSecret || !deps.serviceRoleAvailable || !deps.razorpayConfigured) {
    deps.jsonResponse(response, 503, { error: 'Razorpay webhook verification is not configured.' });
    return true;
  }
  let raw;
  let claimedEventId = '';
  try {
    raw = await readRawBody(request);
    const signature = request.headers['x-razorpay-signature'];
    if (!verifySignature(raw, signature, deps.webhookSecret)) {
      deps.jsonResponse(response, 401, { error: 'Invalid Razorpay webhook signature.' });
      return true;
    }
    const event = JSON.parse(raw.toString('utf8'));
    const eventType = String(event?.event || '');
    const eventId = String(request.headers['x-razorpay-event-id'] || crypto.createHash('sha256').update(raw).digest('hex')).slice(0, 160);
    if (!['payment.captured', 'payment_link.paid'].includes(eventType)) {
      deps.jsonResponse(response, 200, { received: true, ignored: true });
      return true;
    }
    const claim = await claimWebhookEvent(deps, eventId, eventType);
    if (claim.duplicate) {
      deps.jsonResponse(response, 200, { received: true, duplicate: true });
      return true;
    }
    if (claim.inProgress) {
      deps.jsonResponse(response, 503, { received: true, processing: true, retry: true });
      return true;
    }
    claimedEventId = eventId;
    if (eventType === 'payment.captured') await handleCapturedEvent(deps, event);
    else await handlePaymentLinkPaid(deps, event);
    const finalizedEvent = await patch(deps, 'razorpay_webhook_events', 'event_id=eq.' + encodeURIComponent(eventId), {
      status: 'processed', processed_at: new Date().toISOString(), processing_started_at: null, last_error: null
    });
    if (!Array.isArray(finalizedEvent) || !finalizedEvent.length) throw new Error('Webhook completion could not be recorded; Razorpay should retry this event.');
    deps.jsonResponse(response, 200, { received: true, processed: true });
  } catch (error) {
    if (claimedEventId) {
      await patch(deps, 'razorpay_webhook_events', 'event_id=eq.' + encodeURIComponent(claimedEventId), {
        status: 'failed', processing_started_at: null,
        last_error: String(error.message || 'Webhook processing failed.').slice(0, 400)
      }).catch(() => {});
    }
    deps.jsonResponse(response, error.statusCode || 500, { error: error.message || 'Razorpay webhook processing failed.' });
  }
  return true;
}

module.exports = { handleRazorpayWebhook, verifySignature };
