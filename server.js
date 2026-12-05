const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { handleRazorpayWebhook } = require('./razorpay-webhook');

const root = __dirname;
const { buildSoftwareSitemapEntries, isIndexableSoftwareProduct, publicProductDescription, publicProductTitle, productIdFromPath, renderSoftwareProductPage, softwareProductPath, softwareCoverUrl } = require('./software-seo');
try {
  const envText = fs.readFileSync(path.join(root, '.env'), 'utf8');
  for (const line of envText.split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (match && (!process.env[match[1]] || process.env[match[1]].trim() === '')) process.env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2');
  }
} catch {}

const port = Number(process.env.PORT) || 4173;
const pricingFile = path.join(root, 'pricing.local.json');
const defaultFileVerificationPricePaise = 9900;
const maxFileVerificationPricePaise = 100000000;
const maxOriginalFileBytes = 50 * 1024 * 1024;
const maxAirbagPhotoBytes = 10 * 1024 * 1024;
const allowedAirbagPhotoMimes = new Set(['image/jpeg', 'image/png', 'image/webp']);
const allowedCorsOrigins = new Set(['https://ecufileservice.in', 'https://www.ecufileservice.in']);
const electricOnlyModels = {
  'Tata Motors':['Nexon EV','Tiago EV','Tigor EV','Punch EV','Curvv EV','Harrier EV','Sierra EV'],
  'Tata Motors Commercial Vehicles':['Ace EV'],
  'Mahindra':['XUV400','BE 6','XEV 9e','eVerito','e2o'],
  'Hyundai':['Kona','Ioniq','Ioniq 5','Ioniq 6'],
  'MG Motor':['Comet','ZS','Windsor','Cyberster'],
  'BMW':['i3','i4','i5','i7','iX','iX1','iX2','iX3'],
  'Mercedes-Benz':['EQA','EQB','EQC','EQE','EQS'],
  'Audi':['e-tron','Q4 e-tron','Q8 e-tron'],
  'Porsche':['Taycan'],
  'Volvo':['EX30','EX40','EC40','EX90'],
  'Nissan':['Leaf','Ariya'],
  'Renault':['Zoe','Megane E-Tech'],
  'Citroën':['e-C3','ë-C3','eC3'],
  'Maruti Suzuki':['e Vitara'],
  'Kia':['EV6','EV9','Carens Clavis EV'],
  'Jaguar':['I-Pace'],
  'Mini':['Cooper SE','Electric'],
  'Lexus':['RZ'],
  'Volkswagen':['ID.3','ID.4','ID.5','ID.7','ID Buzz'],
  'Ford':['Mustang Mach-E','F-150 Lightning'],
  'Toyota':['bZ4X']
};
const twoWheelerOnlyBrands = new Set(['Aprilia','Bajaj','Benelli','BMW Motorrad','Ducati','Harley-Davidson','Kawasaki','KTM','Moto Guzzi','MV Agusta','Polaris','Triumph','TVS','Yamaha']);
function isUnsupportedElectricModel(brand, model) {
  const raw = String(model || '').trim();
  if (/\b(?:EV|BEV|electric)\b/i.test(raw)) return true;
  const normalize = value => String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const candidate = normalize(raw);
  return (electricOnlyModels[String(brand || '').trim()] || []).some(name => {
    const blocked = normalize(name);
    return candidate === blocked || candidate.startsWith(blocked + ' ');
  });
}

const publicFiles = new Set(['index.html', 'manifest.json', 'sw.js', 'app-icon-192.svg', 'app-icon-512.svg', 'software-cover-ecu.svg', 'software-cover-diagnostics.svg', 'software-cover-immobilizer.svg', 'software-cover-airbag.svg', 'software-cover-emissions.svg', 'software-cover-adas.svg', 'software-cover-dashboard.svg', 'software-cover-electronics.svg', 'software-cover-workshop.svg', 'car-diagnostic-help.html', 'dtc-search.html', 'car-electrical-diagnostics.html', 'workshops.html', 'admin.html', 'moderation.html', 'moderation.js', 'advertising-quote.html', 'styles.css', 'admin.css', 'app.js', 'auth.js', 'supabase.js', 'admin.js', 'site-page-content.js', 'robots.txt', 'sitemap.xml', 'ecu-file-services.html', 'airbag-crash-clear.html', 'guides.html', 'ecu-fault-code-diagnosis.html', 'ecu-file-identification-original-backup.html', 'guides.css', 'forum.html', 'forum.css', 'forum.js', 'store.html', 'membership.html', 'announcements.html', 'advertise.html', 'terms.html', 'privacy.html', 'contact.html', 'about.html', 'international-ecu-file-support.html', 'vehicle-ecu-wiring-diagnostic-guide.html', 'googlea2bbe9d2fd8bede2.html', '9f6a3d1c8b7e4a2f9d0c6b5e1a8f3c7d.txt']);
const mime = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml', '.json': 'application/json; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8'
};

const supabaseUrl = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
const supabaseAnonKey = process.env.SUPABASE_ANON_KEY || '';
const supabaseServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const supabaseHostname = (() => { try { return new URL(supabaseUrl).hostname; } catch { return ''; } })();
const razorpayKeyId = process.env.RAZORPAY_KEY_ID || '';
const razorpayKeySecret = process.env.RAZORPAY_KEY_SECRET || '';
const razorpayWebhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET || '';
const paypalClientId = process.env.PAYPAL_CLIENT_ID || '';
const paypalClientSecret = process.env.PAYPAL_CLIENT_SECRET || '';
const paypalBaseUrl = (process.env.PAYPAL_BASE_URL || 'https://api-m.sandbox.paypal.com').replace(/\/$/, '');
const resendApiKey = process.env.RESEND_API_KEY || '';
const emailFrom = process.env.EMAIL_FROM || '';
const adminNotificationEmail = process.env.ADMIN_NOTIFICATION_EMAIL || '';
const telegramBotToken = process.env.TELEGRAM_BOT_TOKEN || '';
const telegramAdminChatId = process.env.TELEGRAM_ADMIN_CHAT_ID || '';
const paymentGateProofSecret = process.env.PAYMENT_GATE_PROOF_SECRET || '';
const paymentGateSchemaReady = process.env.PAYMENT_GATE_SCHEMA_READY === 'true';
const maxJsonBytes = 64 * 1024;
const paymentAttempts = new Map();
const completingPayments = new Map();
// Serialize Payment Link creation per saved request within this single Render web process.
const paymentLinkCreationLocks = new Set();
const customerAuthTimeoutMs = 20000;
const outboundHttpsAgent = new https.Agent({ keepAlive: true, maxSockets: 32, rejectUnauthorized: true });
const maxUpstreamResponseBytes = 75 * 1024 * 1024;
let testUpstreamRequest = null;
let notificationWorkerTimer = null;
let notificationWorkerRunning = false;
let cleanupWorkerTimer = null;

function isPublicClientKey(key) {
  if (!key || /^sb_secret_/i.test(key)) return false;
  const parts = key.split('.');
  if (parts.length === 3) {
    try { return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')).role === 'anon'; } catch { return false; }
  }
  return /^sb_publishable_/.test(key);
}
function isLegacyAnonJwt(key) {
  const parts = key.split('.');
  if (parts.length !== 3) return false;
  try { return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')).role === 'anon'; } catch { return false; }
}
const hasSafeSupabaseConfig = /^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(supabaseUrl) && isPublicClientKey(supabaseAnonKey);
function paymentStateReady() { return paymentGateProofSecret.length >= 32 && paymentGateSchemaReady; }
function hasRazorpayConfig() {
  return /^rzp_(?:test|live)_[A-Za-z0-9]+$/.test(razorpayKeyId) && razorpayKeySecret.length >= 16;
}
function hasPayPalConfig() {
  const hostOk = paypalBaseUrl === 'https://api-m.sandbox.paypal.com' || paypalBaseUrl === 'https://api-m.paypal.com';
  return hostOk && paypalClientId.length >= 10 && paypalClientSecret.length >= 10;
}
function hasResendConfig() {
  return /^re_[A-Za-z0-9_-]{10,}$/.test(resendApiKey) && emailFrom.includes('@') && adminNotificationEmail.includes('@');
}
function hasTelegramConfig() {
  return /^[0-9]+:[A-Za-z0-9_-]{20,}$/.test(telegramBotToken) && /^-?[0-9]+$/.test(telegramAdminChatId);
}
async function sendTelegramAdminMessage(message) {
  if (!hasTelegramConfig()) return false;
  const response = await requestHttps(`https://api.telegram.org/bot${telegramBotToken}/sendMessage`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: telegramAdminChatId, text: String(message || '').slice(0, 3900), disable_web_page_preview: true }),
    timeoutMs: 12000
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload?.ok !== true) throw new Error(String(payload?.description || `Telegram returned HTTP ${response.status}`).slice(0, 250));
  return true;
}
function paymentsConfigured() { return hasSafeSupabaseConfig && Boolean(supabaseServiceRoleKey) && paymentStateReady() && hasRazorpayConfig(); }
function paymentReadinessChecks() {
  return {
    supabaseUrl: /^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(supabaseUrl),
    supabasePublicKey: isPublicClientKey(supabaseAnonKey),
    razorpay: hasRazorpayConfig(),
    paypal: false,
    resend: hasResendConfig(),
    paymentProofSecret: paymentGateProofSecret.length >= 32,
    schemaReady: paymentGateSchemaReady,
    serviceRoleAvailable: Boolean(supabaseServiceRoleKey)
  };
}

function isAllowedCorsOrigin(origin) {
  try {
    const url = new URL(origin);
    return url.origin === origin && (allowedCorsOrigins.has(origin) || (url.protocol === 'https:' && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.onrender\.com$/i.test(url.hostname)));
  } catch { return false; }
}

function requestHttps(urlValue, { method = 'GET', headers = {}, body, timeoutMs = 15000, streamResponse = false } = {}) {
  if (testUpstreamRequest) return testUpstreamRequest(urlValue, { method, headers, body, timeoutMs });
  const url = new URL(urlValue);
  const allowed = url.protocol === 'https:' && (
    (supabaseHostname && url.hostname === supabaseHostname) ||
    url.hostname === 'api.razorpay.com' ||
    url.hostname === 'api.resend.com' ||
    url.hostname === 'api.telegram.org' ||
    url.hostname === 'foerbsnavi.github.io'
  );
  if (!allowed) return Promise.reject(new Error('Blocked unsupported upstream HTTPS destination.'));
  const payload = body === undefined || body === null ? null : Buffer.isBuffer(body) ? body : Buffer.from(String(body));
  const requestHeaders = { ...headers };
  if (payload && !Object.keys(requestHeaders).some(name => name.toLowerCase() === 'content-length')) requestHeaders['Content-Length'] = String(payload.length);
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer;
    const done = (callback, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      callback(value);
    };
    const req = https.request(url, { method, headers: requestHeaders, agent: outboundHttpsAgent, rejectUnauthorized: true }, response => {
      if (streamResponse) {
        response.status = response.statusCode || 0;
        response.ok = response.status >= 200 && response.status < 300;
        settled = true;
        clearTimeout(timer);
        resolve(response);
        return;
      }
      const chunks = [];
      let responseBytes = 0;
      response.on('data', chunk => {
        responseBytes += chunk.length;
        if (responseBytes > maxUpstreamResponseBytes) {
          const error = new Error('Upstream response exceeded the allowed size.');
          error.code = 'UPSTREAM_RESPONSE_TOO_LARGE';
          response.destroy(error);
          return;
        }
        chunks.push(chunk);
      });
      response.once('error', error => done(reject, error));
      response.once('end', () => {
        const responseBody = Buffer.concat(chunks, responseBytes);
        const headersView = { get: name => {
          const value = response.headers[String(name).toLowerCase()];
          return Array.isArray(value) ? value.join(', ') : value || null;
        } };
        done(resolve, {
          status: response.statusCode || 0,
          ok: (response.statusCode || 0) >= 200 && (response.statusCode || 0) < 300,
          headers: headersView,
          body: { cancel: async () => {} },
          json: async () => JSON.parse(responseBody.toString('utf8')),
          text: async () => responseBody.toString('utf8'),
          arrayBuffer: async () => responseBody.buffer.slice(responseBody.byteOffset, responseBody.byteOffset + responseBody.byteLength)
        });
      });
    });
    req.once('error', error => done(reject, error));
    timer = setTimeout(() => {
      const error = new Error('Upstream HTTPS request timed out.');
      error.code = 'ETIMEDOUT';
      req.destroy(error);
    }, timeoutMs);
    req.end(payload || undefined);
  });
}

function jsonResponse(response, status, payload) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  response.end(JSON.stringify(payload));
}
function bearerToken(request) {
  const match = String(request.headers.authorization || '').match(/^Bearer\s+([A-Za-z0-9._~-]+)$/i);
  return match?.[1] || null;
}
async function readJson(request, limit = maxJsonBytes) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request) {
    bytes += chunk.length;
    if (bytes > limit) throw Object.assign(new Error('Request body is too large.'), { statusCode: 413 });
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw Object.assign(new Error('Request body must be valid JSON.'), { statusCode: 400 }); }
}

async function requireCustomer(request) {
  const token = bearerToken(request);
  if (!token || !hasSafeSupabaseConfig) return null;
  let response;
  try {
    response = await requestHttps(`${supabaseUrl}/auth/v1/user`, { headers: { apikey: supabaseAnonKey, Authorization: `Bearer ${token}` }, timeoutMs: customerAuthTimeoutMs });
  } catch (error) {
    const e = new Error(error.code === 'ETIMEDOUT' ? 'Supabase sign-in verification timed out. Please retry.' : 'Supabase could not verify your sign-in. Please retry.');
    e.statusCode = error.code === 'ETIMEDOUT' ? 504 : 502;
    throw e;
  }
  if (!response.ok) { await response.body?.cancel(); return null; }
  const user = await response.json();
  return user?.id ? { id: user.id, token, user } : null;
}
async function requireAdmin(request) {
  const customer = await requireCustomer(request);
  if (!customer) return null;
  if (customer.user?.app_metadata?.role !== 'admin') return null;
  return customer;
}

async function requireCommunityModerator(request) {
  const customer = await requireCustomer(request);
  if (!customer) return null;
  if (!['admin','moderator'].includes(customer.user?.app_metadata?.role)) return null;
  return customer;
}

async function supabaseRequest(token, route, { method = 'GET', body, prefer, headers = {}, timeoutMs = 30000 } = {}) {
  const apikey = (token && supabaseServiceRoleKey && token === supabaseServiceRoleKey) ? supabaseServiceRoleKey : supabaseAnonKey;
  return requestHttps(`${supabaseUrl}/${route}`, {
    method,
    headers: {
      apikey,
      Authorization: `Bearer ${token}`,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(prefer ? { Prefer: prefer } : {}),
      ...headers
    },
    ...(body !== undefined ? { body: Buffer.isBuffer(body) ? body : JSON.stringify(body) } : {}),
    timeoutMs
  });
}
function serviceToken() { return supabaseServiceRoleKey || supabaseAnonKey; }
async function createCustomerOrderNotification(customerId, orderId, message) {
  if (!customerId || !orderId || !message || !supabaseServiceRoleKey) return false;
  try {
    const result = await supabaseRequest(serviceToken(), 'rest/v1/notifications', {
      method: 'POST', prefer: 'return=minimal',
      body: { customer_id: customerId, order_id: orderId, message: String(message).slice(0, 500), is_read: false },
      timeoutMs: 12000
    });
    if (!result.ok) {
      const detail = await result.text().catch(() => '');
      console.warn('[customer-notification] Could not save notification', { orderId, status: result.status, detail: String(detail || '').slice(0, 200) });
      return false;
    }
    return true;
  } catch (error) {
    console.warn('[customer-notification] Notification write failed', { orderId, message: String(error.message || 'Unknown error').slice(0, 200) });
    return false;
  }
}

function sanitizeFileName(value) {
  return String(value || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
}
function orderHash(order) { return crypto.createHash('sha256').update(JSON.stringify(order)).digest('hex'); }
function paymentProof(customerId, intentId, provider, providerOrderId, providerPaymentId, amount, requestSha256) {
  return crypto.createHmac('sha256', paymentGateProofSecret)
    .update(['EFSI_PAYMENT_CONFIRMATION_V2', customerId, intentId, provider, providerOrderId, providerPaymentId, amount, requestSha256].join('|')).digest('hex');
}
async function cancelUnattachedRazorpayPaymentLink(paymentLinkId) {
  if (!/^plink_[A-Za-z0-9]+$/.test(String(paymentLinkId || ''))) return false;
  try {
    const result = await razorpayApi('payment_links/' + encodeURIComponent(paymentLinkId) + '/cancel', { method: 'POST' });
    return String(result?.status || '').toLowerCase() === 'cancelled';
  } catch (error) {
    console.warn('[payment-link] Could not cancel an unsaved Payment Link.', {
      paymentLinkId: String(paymentLinkId), message: String(error.message || 'Cancellation failed.').slice(0, 160)
    });
    return false;
  }
}

function safeEqualHex(left, right) {
  if (!/^[a-f0-9]{64}$/i.test(left) || !/^[a-f0-9]{64}$/i.test(right)) return false;
  return crypto.timingSafeEqual(Buffer.from(left, 'hex'), Buffer.from(right, 'hex'));
}

function normalizePaymentRequest(value) {
  const allowedCategories = ['ECU', 'AIRBAG']; // Dashboard remains readable for historical orders, but is not offered for new orders.
  const allowedEcuServices = ['DTC OFF', 'DPF OFF', 'AdBlue / SCR OFF', 'EGR OFF', 'O2 Remove', 'EVAP OFF', 'Decat', 'IMMO OFF', 'Speed Limit', 'Custom Request', 'Stage 1 Tuning', 'Stage 1 Economy Tuning', 'Stage 1+ Custom Tuning', 'Stage 2 Hardware-Supported Tuning', 'Custom ECU Calibration'];
  const clean = item => typeof item === 'string' ? item.trim() : '';
  const category = clean(value?.category);
  const services = Array.isArray(value?.selectedServices) ? [...new Set(value.selectedServices.filter(item => typeof item === 'string'))] : [];
  const yearText = clean(value?.vehicleYear);
  const year = yearText ? Number(yearText) : null;
  const email = clean(value?.contactEmail).slice(0, 254);
  if (!allowedCategories.includes(category)) throw new Error('Choose ECU or Airbag for a new order.');
  if (!clean(value?.vehicleBrand) || !clean(value?.vehicleType) || !clean(value?.vehicleModel) || !clean(value?.contactName) || !clean(value?.contactPhone) || !email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('Complete the required vehicle, contact and valid email details.');
  }
  if (isUnsupportedElectricModel(clean(value?.vehicleBrand), clean(value?.vehicleModel))) throw new Error('Electric vehicles are not currently supported. Select a non-EV vehicle variant.');
  if (clean(value?.vehicleType) !== 'Two-wheeler' && twoWheelerOnlyBrands.has(clean(value?.vehicleBrand))) throw new Error('Select the imported/premium two-wheeler vehicle type for this motorcycle brand.');
  if (year !== null && (!Number.isInteger(year) || year < 1950 || year > 2100)) throw new Error('Enter a valid vehicle year.');
  if (category === 'AIRBAG' && year === null) throw new Error('Year is required for Airbag Crash Clear requests.');
  if (category === 'AIRBAG' && (services.length !== 1 || services[0] !== 'Crash Clear')) throw new Error('Airbag requests support Crash Clear only.');
  if (category === 'ECU' && (services.length === 0 || services.some(service => !allowedEcuServices.includes(service)))) throw new Error('Select a valid ECU file service.');
  const isEcu = category === 'ECU';
  const result = {
    category,
    vehicleBrand: clean(value.vehicleBrand).slice(0, 100), vehicleType: clean(value.vehicleType).slice(0, 100), vehicleModel: clean(value.vehicleModel).slice(0, 160), vehicleYear: year,
    ecuManufacturer: isEcu ? (clean(value.ecuManufacturer).slice(0, 100) || null) : null,
    ecuModel: isEcu ? (clean(value.ecuModel).slice(0, 120) || null) : null,
    readingTool: isEcu ? (clean(value.readingTool).slice(0, 100) || null) : null,
    moduleDetails: category === 'AIRBAG' ? clean(value.moduleDetails).slice(0, 1200) : null,
    modulePhoto: null,
    partNumberPhoto: null,
    selectedServices: services,
    notes: clean(value.notes).replace(/\[EFSI_[A-Z0-9_]+\]/gi, '').slice(0, 3600) || null,
    contactName: clean(value.contactName).slice(0, 120), contactPhone: clean(value.contactPhone).slice(0, 40), contactEmail: email,
    originalName: clean(value.originalName).slice(0, 255), originalMime: /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i.test(clean(value.originalMime)) ? clean(value.originalMime).slice(0, 120) : 'application/octet-stream',
    originalSize: Number(value.originalSize), originalSha256: clean(value.originalSha256).toLowerCase()
  };
  if (!result.originalName || !Number.isSafeInteger(result.originalSize) || result.originalSize < 1 || result.originalSize > maxOriginalFileBytes || !/^[a-f0-9]{64}$/.test(result.originalSha256)) throw new Error('Select a valid original file up to 50 MB and try again.');
  if (category === 'AIRBAG') {
    if (!result.moduleDetails) throw new Error('Airbag module details are required.');
    const normalizePhoto = (photo, label) => {
      const name = clean(photo?.name).slice(0, 255);
      const mime = clean(photo?.mime).toLowerCase();
      const size = Number(photo?.size);
      const sha256 = clean(photo?.sha256).toLowerCase();
      const storagePath = clean(photo?.storagePath);
      if (!name || !allowedAirbagPhotoMimes.has(mime) || !Number.isSafeInteger(size) || size < 1 || size > maxAirbagPhotoBytes || !/^[a-f0-9]{64}$/.test(sha256) || !/^content\/[a-f0-9]{64}$/.test(storagePath)) {
        throw new Error(`Select a valid airbag ${label} (JPG, PNG or WEBP up to 10 MB).`);
      }
      return { name, mime, size, sha256, storagePath };
    };
    result.modulePhoto = normalizePhoto(value.modulePhoto, 'module photo');
    result.partNumberPhoto = normalizePhoto(value.partNumberPhoto, 'part-number photo');
  }
  return result;
}

function intentStoragePath() { return `content/${crypto.randomBytes(32).toString('hex')}`; }

async function fetchIntent(customer, intentId) {
  if (!/^[0-9a-f-]{36}$/i.test(String(intentId || ''))) return null;
  const select = 'id,customer_id,status,payment_status,payment_provider,provider_order_id,provider_payment_id,request_sha256,request_json,original_name,original_mime,original_size,original_sha256,storage_path,amount_paise,currency,expires_at,file_staged_at,paid_at,order_id,updated_at';
  const result = await supabaseRequest(customer.token, `rest/v1/checkout_intents?select=${select}&id=eq.${encodeURIComponent(intentId)}&customer_id=eq.${encodeURIComponent(customer.id)}&limit=1`, { timeoutMs: 15000 });
  if (!result.ok) return null;
  const rows = await result.json();
  return Array.isArray(rows) ? rows[0] || null : null;
}

async function createCheckoutIntent(customer, order, clientAttemptId) {
  const token = serviceToken(), expectedHash = orderHash(order), pricing = readPricing();
  if (!/^[0-9a-f-]{36}$/i.test(String(clientAttemptId || ''))) throw new Error('A valid checkout attempt identifier is required.');
  const attemptFilter = `customer_id=eq.${encodeURIComponent(customer.id)}&client_attempt_id=eq.${encodeURIComponent(clientAttemptId)}`;
  const existing = await supabaseRequest(token, `rest/v1/checkout_intents?select=id,status,amount_paise,currency,request_sha256,original_name,original_size,original_sha256,storage_path,payment_provider,provider_order_id,payment_status,expires_at&${attemptFilter}&limit=1`, { timeoutMs:15000 });
  if (existing.ok) {
    const rows=await existing.json();
    if(rows?.[0]) {
      if (rows[0].request_sha256 !== expectedHash) { const conflict = new Error('This checkout attempt was already used for different request details. Start a new checkout.'); conflict.statusCode = 409; throw conflict; }
      return rows[0];
    }
  }
  const id=crypto.randomUUID();
  const payload={id,customer_id:customer.id,client_attempt_id:clientAttemptId,status:'DRAFT',request_json:order,request_sha256:expectedHash,
    original_name:order.originalName,original_mime:order.originalMime,original_size:order.originalSize,original_sha256:order.originalSha256,
    storage_path:intentStoragePath(),amount_paise:pricing.fileVerificationPricePaise,currency:pricing.currency,payment_status:'PENDING',
    expires_at:new Date(Date.now()+48*60*60*1000).toISOString()};
  const response=await supabaseRequest(token,'rest/v1/checkout_intents',{method:'POST',prefer:'return=representation',body:payload,timeoutMs:15000});
  if(response.status===409){const retry=await supabaseRequest(token,`rest/v1/checkout_intents?select=id,status,amount_paise,currency,request_sha256,original_name,original_mime,original_size,original_sha256,storage_path,payment_provider,provider_order_id,provider_payment_id,payment_status,expires_at,order_id,created_at,updated_at&${attemptFilter}&limit=1`,{timeoutMs:15000});if(retry.ok){const rows=await retry.json();if(rows?.[0]){if(rows[0].request_sha256!==expectedHash){const conflict=new Error('This checkout attempt was already used for different request details. Start a new checkout.');conflict.statusCode=409;throw conflict;}return rows[0];}}}
  if(!response.ok){const errorData=await response.json().catch(()=>null);const errorCode=typeof errorData?.code==='string'?errorData.code.slice(0,32):'UNKNOWN';console.error('[checkout] Supabase insert rejected',{status:response.status,code:errorCode});throw new Error('The secure checkout could not be saved. Please retry.');}
  const rows=await response.json();return rows?.[0]||payload;
}

async function handleCreateCheckoutIntent(request, response) {
  if (request.method !== 'POST') { jsonResponse(response, 405, { error: 'Method Not Allowed' }); return true; }
  try {
    const customer = await requireCustomer(request);
    if (!customer) { jsonResponse(response, 401, { error: 'Sign in before saving a checkout.' }); return true; }
    if (!supabaseServiceRoleKey) { jsonResponse(response, 503, { error: 'Durable checkout storage is not configured on this server.' }); return true; }
    const body = await readJson(request);
    const order = normalizePaymentRequest(body?.request);
    console.info('[checkout] Request accepted for validation:', JSON.stringify({ category: order.category, originalSize: order.originalSize, serviceCount: order.selectedServices.length, hasEmail: Boolean(order.contactEmail), hasAirbagPhotos: Boolean(order.modulePhoto && order.partNumberPhoto) }));
    const clientAttemptId = String(body?.clientAttemptId || '');
    const intent = await createCheckoutIntent(customer, order, clientAttemptId);
    console.info('[checkout] Intent saved:', intent.id);
    jsonResponse(response, 200, { intentId: intent.id, status: intent.status, amount: intent.amount_paise, currency: intent.currency, storagePath: intent.storage_path, expiresAt: intent.expires_at, requestSha256: intent.request_sha256 });
  } catch (error) {
    console.error('[checkout] Intent creation failed:', String(error.message || 'unknown error').slice(0, 240));
    if (error.statusCode) {
      jsonResponse(response, error.statusCode, { error: error.message });
    } else {
      jsonResponse(response, 400, { error: `Checkout save failed: ${error.message}` });
    }
  }
  return true;
}

async function verifyStoredObject(customer, intent) {
  if (!intent?.storage_path || !/^content\/[a-f0-9]{64}$/.test(intent.storage_path)) return { ok:false, status:400, error:'The private storage reference is invalid.' };
  if (!Number.isSafeInteger(Number(intent.original_size)) || Number(intent.original_size) < 1 || Number(intent.original_size) > maxOriginalFileBytes) return { ok:false, status:400, error:'The staged file metadata is invalid.' };
  const encoded = intent.storage_path.split('/').map(encodeURIComponent).join('/');
  // In tests the upstream mock returns a fetch-like response. In production, the file is
  // streamed through Node in bounded chunks and hashed without buffering the whole file.
  if (testUpstreamRequest) {
    const response = await supabaseRequest(serviceToken(), `storage/v1/object/private-ecu-files/${encoded}`, { method:'GET', timeoutMs:60000 });
    if (!response.ok) return { ok:false, status:409, error:'The original file is not present in private storage. Upload it again.' };
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length !== Number(intent.original_size)) return { ok:false, status:409, error:'The staged file size does not match the saved checkout.' };
    const digest = crypto.createHash('sha256').update(bytes).digest('hex');
    return safeEqualHex(digest, intent.original_sha256) ? { ok:true } : { ok:false, status:409, error:'The staged file hash does not match the saved checkout. Upload the original file again.' };
  }
  let response;
  try {
    response = await requestHttps(`${supabaseUrl}/storage/v1/object/private-ecu-files/${encoded}`, { method:'GET', headers:{ apikey:supabaseAnonKey, Authorization:`Bearer ${serviceToken()}` }, timeoutMs:60000, streamResponse:true });
  } catch {
    // requestHttps intentionally buffers normal calls; the streamResponse branch is available below.
    return { ok:false, status:502, error:'The private file could not be verified right now. Please retry.' };
  }
  const stream = response;
  if (!stream.ok) { stream.destroy?.(); return { ok:false, status:409, error:'The original file is not present in private storage. Upload it again.' }; }
  let total=0; const digest=crypto.createHash('sha256');
  return await new Promise(resolve=>{
    let done=false;
    const finish=result=>{ if(done)return; done=true; clearTimeout(timer); resolve(result); };
    const timer=setTimeout(()=>{ stream.destroy?.(); finish({ok:false,status:504,error:'The private file verification timed out. Please retry.'}); },60000);
    stream.on('data',chunk=>{ total += chunk.length; if(total > maxOriginalFileBytes){ stream.destroy?.(); finish({ok:false,status:413,error:'The staged file exceeds the 50 MB limit.'}); return; } digest.update(chunk); });
    stream.once('error',()=>finish({ok:false,status:502,error:'The private file could not be read for verification.'}));
    stream.once('end',()=>{
      if(total !== Number(intent.original_size)) return finish({ok:false,status:409,error:'The staged file size does not match the saved checkout.'});
      const got=digest.digest('hex');
      finish(safeEqualHex(got,intent.original_sha256)?{ok:true}:{ok:false,status:409,error:'The staged file hash does not match the saved checkout. Upload the original file again.'});
    });
  });
}

function matchesAirbagPhotoSignature(bytes, mime) {
  if (!Buffer.isBuffer(bytes)) bytes = Buffer.from(bytes || []);
  if (mime === 'image/jpeg') return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (mime === 'image/png') return bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]));
  if (mime === 'image/webp') return bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
  return false;
}

async function verifyStagedAirbagPhoto(intent, photo, label) {
  if (!photo || !allowedAirbagPhotoMimes.has(String(photo.mime || '').toLowerCase()) ||
      !Number.isSafeInteger(Number(photo.size)) || Number(photo.size) < 1 || Number(photo.size) > maxAirbagPhotoBytes ||
      !/^[a-f0-9]{64}$/.test(String(photo.sha256 || '')) || !/^content\/[a-f0-9]{64}$/.test(String(photo.storagePath || ''))) {
    return { ok:false, status:400, error:`The ${label} metadata is invalid. Upload the photo again.` };
  }
  const encoded = photo.storagePath.split('/').map(encodeURIComponent).join('/');
  const stored = await supabaseRequest(serviceToken(), `storage/v1/object/private-ecu-files/${encoded}`, { method:'GET', timeoutMs:30000 });
  if (!stored.ok) return { ok:false, status:409, error:`The ${label} is not present in private storage. Upload it again.` };
  const bytes = Buffer.from(await stored.arrayBuffer());
  if (bytes.length !== Number(photo.size) || bytes.length > maxAirbagPhotoBytes) return { ok:false, status:409, error:`The ${label} size does not match the saved checkout.` };
  if (!matchesAirbagPhotoSignature(bytes, String(photo.mime || '').toLowerCase())) return { ok:false, status:415, error:`The ${label} content is not a valid ${photo.mime} image. Upload a JPG, PNG or WEBP photo.` };
  const digest = crypto.createHash('sha256').update(bytes).digest('hex');
  return safeEqualHex(digest, String(photo.sha256)) ? { ok:true } : { ok:false, status:409, error:`The ${label} hash does not match the saved checkout. Upload it again.` };
}

async function handleStageCheckoutIntent(request, response, intentId) {
  if (request.method !== 'POST') { jsonResponse(response, 405, { error: 'Method Not Allowed' }); return true; }
  try {
    const customer = await requireCustomer(request);
    if (!customer) { jsonResponse(response, 401, { error: 'Sign in before staging a file.' }); return true; }
    const intent = await fetchIntent(customer, intentId);
    if (!intent) { jsonResponse(response, 404, { error: 'Checkout request not found.' }); return true; }
    if (new Date(intent.expires_at).getTime() <= Date.now()) { jsonResponse(response, 410, { error: 'This checkout expired. Start a new request.' }); return true; }
    if (!['DRAFT','FILE_STAGED','PAYMENT_PENDING'].includes(intent.status) || intent.payment_status !== 'PENDING') { jsonResponse(response, 409, { error: 'This checkout is no longer awaiting file staging.' }); return true; }
    const integrity = await verifyStoredObject(customer, intent);
    if (!integrity.ok) { jsonResponse(response, integrity.status || 409, { error: integrity.error }); return true; }
    if (intent.request_json?.category === 'AIRBAG') {
      for (const [photo, label] of [[intent.request_json.modulePhoto, 'Airbag module photo'], [intent.request_json.partNumberPhoto, 'Airbag part-number photo']]) {
        const photoCheck = await verifyStagedAirbagPhoto(intent, photo, label);
        if (!photoCheck.ok) { jsonResponse(response, photoCheck.status || 409, { error: photoCheck.error }); return true; }
      }
    }
    const patch = await supabaseRequest(serviceToken(), `rest/v1/checkout_intents?id=eq.${encodeURIComponent(intent.id)}&customer_id=eq.${encodeURIComponent(customer.id)}`, { method: 'PATCH', prefer: 'return=representation', body: { status: 'FILE_STAGED', file_staged_at: new Date().toISOString() }, timeoutMs: 15000 });
    if (!patch.ok) throw new Error('The secure file stage could not be saved.');
    const rows = await patch.json();
    const saved = rows?.[0] || { ...intent, status: 'FILE_STAGED' };
    jsonResponse(response, 200, { intentId: saved.id, status: saved.status, amount: saved.amount_paise, currency: saved.currency, provider: saved.payment_provider || null, providerOrderId: saved.provider_order_id || null });
  } catch (error) { jsonResponse(response, error.statusCode || 400, { error: error.message || 'File staging failed.' }); }
  return true;
}

function readPricing() {
  try {
    const saved = JSON.parse(fs.readFileSync(pricingFile, 'utf8'));
    const price = saved.fileVerificationPricePaise;
    if (!Number.isSafeInteger(price) || price < 0 || price > maxFileVerificationPricePaise) throw new Error('Stored pricing configuration is invalid.');
    return { currency: 'INR', fileVerificationPricePaise: price };
  } catch (error) {
    if (error.code === 'ENOENT') return { currency: 'INR', fileVerificationPricePaise: defaultFileVerificationPricePaise };
    throw error;
  }
}

async function razorpayApi(route, { method = 'GET', body } = {}) {
  if (!hasRazorpayConfig()) throw Object.assign(new Error('Razorpay is not configured on this server.'), { statusCode: 503, code: 'RAZORPAY_CONFIG' });
  const credentials = Buffer.from(`${razorpayKeyId}:${razorpayKeySecret}`).toString('base64');
  let response;
  try {
    response = await requestHttps(`https://api.razorpay.com/v1/${route}`, { method, headers: { Authorization: `Basic ${credentials}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}), timeoutMs: 15000 });
  } catch (error) { throw Object.assign(new Error('Razorpay is temporarily unavailable. Please retry.'), { code: 'RAZORPAY_UPSTREAM', statusCode: 502, cause: error }); }
  const payload = await response.json().catch(() => null);
  if (!response.ok) throw Object.assign(new Error(response.status === 401 || response.status === 403 ? 'Razorpay credentials were rejected.' : 'Razorpay rejected the payment request.'), { code: 'RAZORPAY_UPSTREAM', statusCode: response.status >= 500 ? 502 : response.status });
  return payload;
}

async function paypalApiToken() {
  if (!hasPayPalConfig()) throw Object.assign(new Error('PayPal is not configured on this server.'), { statusCode: 503, code: 'PAYPAL_CONFIG' });
  const credentials = Buffer.from(`${paypalClientId}:${paypalClientSecret}`).toString('base64');
  const response = await requestHttps(`${paypalBaseUrl}/v1/oauth2/token`, { method: 'POST', headers: { Authorization: `Basic ${credentials}`, 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body: 'grant_type=client_credentials', timeoutMs: 15000 });
  const body = await response.json().catch(() => null);
  if (!response.ok || !body?.access_token) throw Object.assign(new Error('PayPal authentication failed.'), { code: 'PAYPAL_UPSTREAM', statusCode: response.status >= 500 ? 502 : 503 });
  return body.access_token;
}
async function paypalApi(route, { method = 'GET', body, token } = {}) {
  const access = token || await paypalApiToken();
  const response = await requestHttps(`${paypalBaseUrl}/${route}`, { method, headers: { Authorization: `Bearer ${access}`, 'Content-Type': 'application/json', Accept: 'application/json', ...(method === 'POST' ? { 'PayPal-Request-Id': crypto.randomUUID() } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}), timeoutMs: 20000 });
  const payload = await response.json().catch(() => null);
  if (!response.ok) throw Object.assign(new Error('PayPal payment request was rejected.'), { code: 'PAYPAL_UPSTREAM', statusCode: response.status >= 500 ? 502 : response.status, payload });
  return payload;
}
async function paypalApiIdempotent(route, { method = 'POST', body, requestId }) {
  const access = await paypalApiToken();
  const response = await requestHttps(`${paypalBaseUrl}/${route}`, { method, headers: { Authorization: `Bearer ${access}`, 'Content-Type': 'application/json', Accept: 'application/json', 'PayPal-Request-Id': requestId }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}), timeoutMs: 20000 });
  const payload = await response.json().catch(() => null);
  if (!response.ok) throw Object.assign(new Error('PayPal payment request was rejected.'), { code: 'PAYPAL_UPSTREAM', statusCode: response.status >= 500 ? 502 : response.status, payload });
  return payload;
}

async function updateIntent(customer, intentId, body) {
  const response = await supabaseRequest(serviceToken(), `rest/v1/checkout_intents?id=eq.${encodeURIComponent(intentId)}&customer_id=eq.${encodeURIComponent(customer.id)}`, { method: 'PATCH', prefer: 'return=representation', body, timeoutMs: 15000 });
  if (!response.ok) throw new Error('The payment state could not be saved.');
  const rows = await response.json();
  return rows?.[0] || null;
}

async function getOrCreateRazorpayOrder(customer, intent) {
  const existingProvider = String(intent.payment_provider || '');
  const existingProviderOrder = String(intent.provider_order_id || '');
  if (existingProvider && existingProvider !== 'razorpay' && existingProviderOrder) throw Object.assign(new Error('This checkout already has a PayPal payment session. Resume it or start a new request.'), { statusCode: 409 });
  const price = Number(intent.amount_paise);
  if (!Number.isSafeInteger(price) || price < 1) throw new Error('The checkout amount is invalid.');
  if (intent.payment_provider === 'razorpay' && /^order_[A-Za-z0-9]+$/.test(String(intent.provider_order_id || ''))) return { id: intent.provider_order_id, amount: price, currency: 'INR' };
  const requestId = crypto.randomUUID();
  const order = await razorpayApi('orders', { method: 'POST', body: { amount: price, currency: 'INR', receipt: `efsi_${requestId.replaceAll('-', '').slice(0, 32)}`, notes: { customer_id: customer.id, request_sha256: intent.request_sha256, checkout_intent_id: intent.id, verification_amount_paise: String(price) } } });
  if (!/^order_[A-Za-z0-9]+$/.test(String(order?.id || '')) || order.amount !== price || order.currency !== 'INR' || order?.notes?.customer_id !== customer.id || order?.notes?.checkout_intent_id !== intent.id || order?.notes?.request_sha256 !== intent.request_sha256) throw Object.assign(new Error('Razorpay returned an invalid checkout order.'), { statusCode: 502 });
  await updateIntent(customer, intent.id, { status: 'PAYMENT_PENDING', payment_provider: 'razorpay', provider_order_id: order.id, payment_status: 'PENDING' });
  return order;
}
async function handleCreateRazorpayOrder(request, response) {
  if (request.method !== 'POST') { jsonResponse(response, 405, { error: 'Method Not Allowed' }); return true; }
  try {
    const customer = await requireCustomer(request);
    if (!customer) { jsonResponse(response, 401, { error: 'Sign in before paying.' }); return true; }
    const body = await readJson(request);
    const intent = await fetchIntent(customer, body?.intentId);
    if (!intent) { jsonResponse(response, 404, { error: 'Checkout request not found.' }); return true; }
    if (!['FILE_STAGED', 'PAYMENT_PENDING'].includes(intent.status) || new Date(intent.expires_at).getTime() <= Date.now()) { jsonResponse(response, 409, { error: 'Complete file upload before starting payment, or start a new checkout.' }); return true; }
    const order = await getOrCreateRazorpayOrder(customer, intent);
    jsonResponse(response, 200, { provider: 'razorpay', keyId: razorpayKeyId, providerOrderId: order.id, amount: order.amount, currency: order.currency, businessName: 'ECU FILE SERVICE INDIA', intentId: intent.id });
  } catch (error) { jsonResponse(response, error.statusCode || (error.code === 'RAZORPAY_UPSTREAM' ? 502 : 400), { error: error.message || 'Razorpay checkout could not be created.' }); }
  return true;
}

async function getOrCreatePayPalOrder(customer, intent) {
  const existingProvider = String(intent.payment_provider || '');
  const existingProviderOrder = String(intent.provider_order_id || '');
  if (existingProvider === 'razorpay' && existingProviderOrder) throw Object.assign(new Error('This checkout already has a Razorpay payment session. Resume it or start a new request.'), { statusCode: 409 });
  const price = Number(intent.amount_paise);
  const existing = String(intent.provider_order_id || '');
  if (intent.payment_provider === 'paypal' && /^[A-Z0-9-]+$/.test(existing)) {
    const current = await paypalApi(`v2/checkout/orders/${encodeURIComponent(existing)}`, { method: 'GET' });
    const approval = Array.isArray(current?.links) ? current.links.find(link => link.rel === 'approve') : null;
    if (current?.id === existing && current?.status !== 'COMPLETED' && approval?.href) return { ...current, links: current.links };
    if (current?.status === 'COMPLETED') return { ...current, links: [], alreadyCompleted: true };
  }
  const paypalOrder = await paypalApiIdempotent('v2/checkout/orders', {
    requestId: `efsi/${intent.id}`,
    body: {
      intent: 'CAPTURE',
      purchase_units: [{ reference_id: intent.id, custom_id: intent.id, invoice_id: intent.id, amount: { currency_code: 'INR', value: (price / 100).toFixed(2) } }],
      application_context: { brand_name: 'ECU FILE SERVICE INDIA', user_action: 'PAY_NOW', return_url: `${process.env.PUBLIC_APP_URL || 'https://ecufileservice.in'}/?paypal_return=1&intent=${encodeURIComponent(intent.id)}`, cancel_url: `${process.env.PUBLIC_APP_URL || 'https://ecufileservice.in'}/?paypal_cancel=1&intent=${encodeURIComponent(intent.id)}` }
    }
  });
  if (!/^[A-Z0-9-]+$/.test(String(paypalOrder?.id || '')) || paypalOrder?.intent !== 'CAPTURE') throw Object.assign(new Error('PayPal returned an invalid checkout order.'), { statusCode: 502 });
  const approval = Array.isArray(paypalOrder.links) ? paypalOrder.links.find(link => link.rel === 'approve') : null;
  if (!approval?.href) throw Object.assign(new Error('PayPal approval link was not returned.'), { statusCode: 502 });
  await updateIntent(customer, intent.id, { status: 'PAYMENT_PENDING', payment_provider: 'paypal', provider_order_id: paypalOrder.id, payment_status: 'PENDING' });
  return paypalOrder;
}
async function handleCreatePayPalOrder(request, response) {
  if (request.method !== 'POST') { jsonResponse(response, 405, { error: 'Method Not Allowed' }); return true; }
  try {
    const customer = await requireCustomer(request);
    if (!customer) { jsonResponse(response, 401, { error: 'Sign in before paying.' }); return true; }
    const body = await readJson(request);
    const intent = await fetchIntent(customer, body?.intentId);
    if (!intent) { jsonResponse(response, 404, { error: 'Checkout request not found.' }); return true; }
    if (!['FILE_STAGED', 'PAYMENT_PENDING'].includes(intent.status) || new Date(intent.expires_at).getTime() <= Date.now()) { jsonResponse(response, 409, { error: 'Complete file upload before starting payment, or start a new checkout.' }); return true; }
    const paypalOrder = await getOrCreatePayPalOrder(customer, intent);
    if (paypalOrder?.alreadyCompleted) {
      const purchase = paypalOrder?.purchase_units?.[0];
      const capture = purchase?.payments?.captures?.[0];
      const paymentId = String(capture?.id || '');
      const amount = purchase?.amount;
      if (paypalOrder.id === intent.provider_order_id && purchase?.custom_id === intent.id && capture?.status === 'COMPLETED' && amount?.currency_code === intent.currency && Number(amount?.value) === Number((Number(intent.amount_paise) / 100).toFixed(2)) && paymentId) {
        const orderId = await finalizePaidCheckout(customer, intent, { provider:'paypal', providerOrderId:paypalOrder.id, providerPaymentId:paymentId });
        triggerNotificationWorker();
        jsonResponse(response, 200, { provider:'paypal', providerOrderId:paypalOrder.id, approvalUrl:null, intentId:intent.id, status:'PAID', orderId });
        return true;
      }
      throw new Error('PayPal reported a completed checkout, but its verified capture data could not be recovered safely.');
    }
    const approval = Array.isArray(paypalOrder.links) ? paypalOrder.links.find(link => link.rel === 'approve') : null;
    jsonResponse(response, 200, { provider: 'paypal', providerOrderId: paypalOrder.id, approvalUrl: approval?.href || null, intentId: intent.id });
  } catch (error) { jsonResponse(response, error.statusCode || (error.code === 'PAYPAL_UPSTREAM' ? 502 : 400), { error: error.message || 'PayPal checkout could not be created.' }); }
  return true;
}

async function finalizePaidCheckout(customer, intent, payment) {
  const proof = paymentProof(customer.id, intent.id, payment.provider, payment.providerOrderId, payment.providerPaymentId, intent.amount_paise, intent.request_sha256);
  const body = {
    p_intent_id: intent.id,
    p_payment_provider: payment.provider,
    p_provider_order_id: payment.providerOrderId,
    p_provider_payment_id: payment.providerPaymentId,
    p_amount_paise: intent.amount_paise,
    p_currency: intent.currency,
    p_paid_at: new Date().toISOString(),
    p_payment_proof: proof
  };
  const response = await supabaseRequest(customer.token, 'rest/v1/rpc/efsi_finalize_paid_checkout', { method: 'POST', body, timeoutMs: 20000 });
  if (!response.ok) {
    const details = await response.json().catch(() => null);
    console.error('[payment-finalization] Supabase RPC failed', { intentId: intent.id, status: response.status, message: String(details?.message || 'No error message returned').slice(0, 300), code: details?.code || null });
    const error = new Error(details?.message || 'Payment was verified, but the order could not be finalized. Keep your account open and retry; do not pay again.');
    error.statusCode = response.status >= 500 ? 502 : 400;
    throw error;
  }
  const result = await response.json().catch(() => null);
  const orderId = result?.id || result?.orderId || result || intent.id;
  if (typeof orderId === 'string' && /^[0-9a-f-]{36}$/i.test(orderId)) {
    await createCustomerOrderNotification(customer.id, orderId, 'Your payment has been received and verified. Your file service order is confirmed. Open My Account → My Orders to view your order.');
  }
  return orderId;
}

async function handleVerifyRazorpay(request, response, { reconcile = false, bodyData = null } = {}) {
  if (request.method !== 'POST') { jsonResponse(response, 405, { error: 'Method Not Allowed' }); return true; }
  try {
    const customer = await requireCustomer(request);
    if (!customer) { jsonResponse(response, 401, { error: 'Your customer session expired. Sign in and retry.' }); return true; }
    const body = bodyData || await readJson(request);
    const intentId = String(body?.intentId || '');
    const intent = await fetchIntent(customer, intentId);
    if (!intent) { jsonResponse(response, 404, { error: 'Checkout request could not be found.' }); return true; }
    if (intent.status === 'PAID' && intent.payment_status === 'PAID') { jsonResponse(response, 200, { status: 'PAID', orderId: intent.order_id || intent.id }); return true; }
    const providerOrderId = String(body?.razorpayOrderId || body?.razorpay_order_id || intent.provider_order_id || '');
    const paymentId = String(body?.razorpayPaymentId || body?.razorpay_payment_id || '');
    const signature = String(body?.razorpaySignature || body?.razorpay_signature || '');
    if (!/^order_[A-Za-z0-9]+$/.test(providerOrderId) || !/^pay_[A-Za-z0-9]+$/.test(paymentId)) { jsonResponse(response, 400, { error: 'Valid Razorpay references are required.' }); return true; }
    if (!reconcile) {
      const expected = crypto.createHmac('sha256', razorpayKeySecret).update(`${providerOrderId}|${paymentId}`).digest('hex');
      if (!safeEqualHex(signature, expected)) { jsonResponse(response, 402, { error: 'Payment signature could not be verified.' }); return true; }
    }
    const razorOrder = await razorpayApi(`orders/${encodeURIComponent(providerOrderId)}`);
    if (razorOrder?.id !== providerOrderId || Number(razorOrder?.amount) !== Number(intent.amount_paise) || razorOrder?.currency !== intent.currency || razorOrder?.notes?.checkout_intent_id !== intent.id || razorOrder?.notes?.customer_id !== customer.id || razorOrder?.notes?.request_sha256 !== intent.request_sha256) { jsonResponse(response, 402, { error: 'The payment order does not match this checkout.' }); return true; }
    const payment = await razorpayApi(`payments/${encodeURIComponent(paymentId)}`);
    if (payment?.order_id !== providerOrderId || payment?.status !== 'captured' || Number(payment?.amount) !== Number(intent.amount_paise) || payment?.currency !== intent.currency) { jsonResponse(response, 402, { error: 'The payment is not confirmed as captured for the required amount.' }); return true; }
    const existing = completingPayments.get(intent.id);
    if (existing) { const orderId = await existing; jsonResponse(response, 200, { status: 'PAID', orderId }); return true; }
    const task = finalizePaidCheckout(customer, intent, { provider: 'razorpay', providerOrderId, providerPaymentId: paymentId });
    completingPayments.set(intent.id, task);
    try {
      const orderId = await task;
      jsonResponse(response, 200, { status: 'PAID', orderId });
      triggerNotificationWorker();
    } finally { completingPayments.delete(intent.id); }
  } catch (error) { jsonResponse(response, error.statusCode || (error.code === 'RAZORPAY_UPSTREAM' ? 502 : 400), { error: error.message || 'Razorpay payment could not be verified.' }); }
  return true;
}

async function handleCapturePayPal(request, response, { reconcile = false, bodyData = null } = {}) {
  if (request.method !== 'POST') { jsonResponse(response, 405, { error: 'Method Not Allowed' }); return true; }
  try {
    const customer = await requireCustomer(request);
    if (!customer) { jsonResponse(response, 401, { error: 'Your customer session expired. Sign in and retry.' }); return true; }
    const body = bodyData || await readJson(request);
    const intent = await fetchIntent(customer, body?.intentId);
    if (!intent) { jsonResponse(response, 404, { error: 'Checkout request could not be found.' }); return true; }
    if (intent.status === 'PAID' && intent.payment_status === 'PAID') { jsonResponse(response, 200, { status: 'PAID', orderId: intent.order_id || intent.id }); return true; }
    if (intent.payment_provider && intent.payment_provider !== 'paypal') { jsonResponse(response, 409, { error: 'This checkout is already reserved for another payment provider.' }); return true; }
    const providerOrderId = String(body?.paypalOrderId || body?.paypal_order_id || intent.provider_order_id || '');
    if (!/^[A-Z0-9-]+$/.test(providerOrderId)) { jsonResponse(response, 400, { error: 'Valid PayPal order reference is required.' }); return true; }
    const existing = completingPayments.get(intent.id);
    if (existing) { const orderId = await existing; jsonResponse(response, 200, { status: 'PAID', orderId }); return true; }
    const paypalOrder = await paypalApi(`v2/checkout/orders/${encodeURIComponent(providerOrderId)}`, { method: 'GET' });
    const purchase = paypalOrder?.purchase_units?.[0];
    const amount = purchase?.amount;
    const matches = paypalOrder?.id === providerOrderId && purchase?.custom_id === intent.id && amount?.currency_code === intent.currency && Number(amount?.value) === Number((Number(intent.amount_paise) / 100).toFixed(2));
    if (!matches) { jsonResponse(response, 402, { error: 'The PayPal order does not match this checkout.' }); return true; }
    let captured = paypalOrder;
    if (paypalOrder.status !== 'COMPLETED') {
      captured = await paypalApiIdempotent(`v2/checkout/orders/${encodeURIComponent(providerOrderId)}/capture`, { requestId: `efsi-capture/${intent.id}`, body: {} });
    }
    const capture = captured?.purchase_units?.[0]?.payments?.captures?.[0];
    const captureAmount = capture?.amount;
    if (captured?.status !== 'COMPLETED' || capture?.status !== 'COMPLETED' || captureAmount?.currency_code !== intent.currency || Number(captureAmount?.value) !== Number((Number(intent.amount_paise) / 100).toFixed(2))) { jsonResponse(response, 402, { error: 'PayPal payment was not confirmed as captured.' }); return true; }
    const paymentId = String(capture.id || '');
    if (!paymentId) { jsonResponse(response, 502, { error: 'PayPal did not return a capture reference.' }); return true; }
    const task = finalizePaidCheckout(customer, intent, { provider: 'paypal', providerOrderId, providerPaymentId: paymentId });
    completingPayments.set(intent.id, task);
    try { const orderId = await task; jsonResponse(response, 200, { status: 'PAID', orderId }); triggerNotificationWorker(); }
    finally { completingPayments.delete(intent.id); }
  } catch (error) { jsonResponse(response, error.statusCode || (error.code === 'PAYPAL_UPSTREAM' ? 502 : 400), { error: error.message || 'PayPal payment could not be captured.' }); }
  return true;
}

async function handleReconcilePayment(request, response) {
  if (request.method !== 'POST') { jsonResponse(response, 405, { error: 'Method Not Allowed' }); return true; }
  let recoveryIntentId = null;
  try {
    const customer = await requireCustomer(request);
    if (!customer) { jsonResponse(response, 401, { error: 'Sign in to recover your checkout.' }); return true; }
    const body = await readJson(request);
    recoveryIntentId = String(body?.intentId || '');
    const intent = await fetchIntent(customer, recoveryIntentId);
    if (!intent) { jsonResponse(response, 404, { error: 'Checkout request could not be recovered.' }); return true; }
    if (intent.status === 'PAID' && intent.payment_status === 'PAID') { jsonResponse(response, 200, { status: 'PAID', orderId: intent.order_id || intent.id }); return true; }
    if (intent.payment_provider === 'razorpay') {
      if (!body.razorpayPaymentId && !body.razorpay_payment_id) {
        const providerOrderId = String(intent.provider_order_id || '');
        if (!/^order_[A-Za-z0-9]+$/.test(providerOrderId)) { jsonResponse(response, 409, { error:'No provider payment session is available to recover yet.' }); return true; }
        const payments = await razorpayApi(`orders/${encodeURIComponent(providerOrderId)}/payments`);
        const candidates = Array.isArray(payments?.items) ? payments.items.filter(item => item?.status === 'captured' && Number(item.amount) === Number(intent.amount_paise) && item.currency === intent.currency && item.order_id === providerOrderId) : [];
        const payment = candidates[0];
        if (!payment?.id) {
          console.warn('[payment-recovery] No captured Razorpay payment matched the saved checkout', {
            intentId: intent.id,
            providerOrderId,
            paymentCount: Array.isArray(payments?.items) ? payments.items.length : 0,
            paymentStatuses: Array.isArray(payments?.items) ? payments.items.map(item => String(item?.status || 'unknown')).slice(0, 8) : []
          });
          jsonResponse(response, 409, { error:'No captured Razorpay payment was found for this saved checkout yet.' });
          return true;
        }
        body.razorpay_payment_id = payment.id;
        body.razorpay_order_id = providerOrderId;
      }
      return handleVerifyRazorpay(request, response, { reconcile: true, bodyData: body });
    }
    if (intent.payment_provider === 'paypal') { jsonResponse(response, 410, { error: 'PayPal payment recovery is disabled. Contact support before retrying this saved checkout.' }); return true; }
    jsonResponse(response, 409, { error: 'This checkout has not started payment yet.' });
  } catch (error) {
    console.error('[payment-recovery] Failed', { intentId: recoveryIntentId, statusCode: error.statusCode || null, code: error.code || null, message: String(error.message || 'Payment recovery failed.').slice(0, 300) });
    jsonResponse(response, error.statusCode || 400, { error: error.message || 'Payment recovery failed.' });
  }
  return true;
}

async function handleAdminProcessedFileNotification(request, response) {
  if (request.method !== 'POST') { jsonResponse(response, 405, { error: 'Method Not Allowed' }); return true; }
  try {
    const admin = await requireAdmin(request);
    if (!admin) { jsonResponse(response, 403, { error: 'Administrator role is required.' }); return true; }
    const body = await readJson(request, 4096);
    const orderId = String(body?.orderId || '');
    if (!/^[0-9a-f-]{36}$/i.test(orderId)) { jsonResponse(response, 400, { error: 'Invalid order reference.' }); return true; }
    const orderRes = await supabaseRequest(admin.token, `rest/v1/orders?select=id,customer_id&id=eq.${encodeURIComponent(orderId)}&limit=1`, { timeoutMs: 12000 });
    if (!orderRes.ok) { jsonResponse(response, 502, { error: 'Order could not be checked for its file notification.' }); return true; }
    const order = (await orderRes.json())?.[0];
    if (!order?.customer_id) { jsonResponse(response, 404, { error: 'Order not found.' }); return true; }
    const fileRes = await supabaseRequest(admin.token, `rest/v1/order_files?select=id&order_id=eq.${encodeURIComponent(orderId)}&owner_id=eq.${encodeURIComponent(order.customer_id)}&kind=eq.processed&order=created_at.desc&limit=1`, { timeoutMs: 12000 });
    if (!fileRes.ok || !(await fileRes.json())?.length) { jsonResponse(response, 409, { error: 'A processed file must be registered before sending this notification.' }); return true; }
    const message = body?.isReplacement === true
      ? 'Your processed ECU file has been updated. Please download the latest version from My Account → My Orders.'
      : 'A processed ECU file has been uploaded for your order. Open My Account → My Orders to download it.';
    const saved = await createCustomerOrderNotification(order.customer_id, orderId, message);
    if (!saved) { jsonResponse(response, 502, { error: 'The file was uploaded, but its account notification could not be saved.' }); return true; }
    jsonResponse(response, 201, { notified: true });
  } catch (error) {
    jsonResponse(response, error.statusCode || 400, { error: error.message || 'Processed-file notification failed.' });
  }
  return true;
}

async function handleAdminRevisionStatus(request, response) {
  if (request.method !== 'GET') { jsonResponse(response, 405, { error: 'Method Not Allowed' }); return true; }
  try {
    const admin = await requireAdmin(request);
    if (!admin) { jsonResponse(response, 403, { error: 'Administrator role is required.' }); return true; }
    if (!supabaseServiceRoleKey) { jsonResponse(response, 503, { error: 'Revision status history is temporarily unavailable.' }); return true; }
    const result = await supabaseRequest(serviceToken(), 'rest/v1/notifications?select=order_id,message,created_at&order=created_at.desc&limit=500', { timeoutMs: 15000 });
    if (!result.ok) { jsonResponse(response, 502, { error: 'Revision status history could not be loaded.' }); return true; }
    const rows = await result.json();
    const notifications = (Array.isArray(rows) ? rows : []).filter(item => /^(Revision Requested|Revision In Progress|Updated File Delivered):/.test(String(item.message || '')));
    jsonResponse(response, 200, { notifications });
  } catch (error) {
    jsonResponse(response, error.statusCode || 500, { error: 'Revision status history could not be loaded.' });
  }
  return true;
}

async function handleAdminStatus(request, response) {
  if (request.method !== 'POST') { jsonResponse(response, 405, { error: 'Method Not Allowed' }); return true; }
  try {
    const admin = await requireAdmin(request);
    if (!admin) { jsonResponse(response, 403, { error: 'Administrator role is required.' }); return true; }
    const body = await readJson(request);
    if (!/^[0-9a-f-]{36}$/i.test(String(body?.orderId || ''))) { jsonResponse(response, 400, { error: 'Invalid order reference.' }); return true; }
    const revisionStatuses = ['Revision Requested', 'Revision In Progress', 'Updated File Delivered'];
    const statuses = ['New', 'File Review', 'Processing', 'Possible', 'Not Possible', 'Completed', 'Cancelled', 'Payment Pending', ...revisionStatuses];
    if (!statuses.includes(body?.status)) { jsonResponse(response, 400, { error: 'Invalid order status.' }); return true; }
    const orderId = String(body.orderId);
    const responseDb = await supabaseRequest(admin.token, `rest/v1/orders?id=eq.${encodeURIComponent(orderId)}&select=id,customer_id,status,payment_status,updated_at,second_stage_amount,second_stage_status,second_stage_payment_link,second_stage_payment_link_id`, { timeoutMs: 15000 });
    if (!responseDb.ok) { jsonResponse(response, 404, { error: 'Order could not be loaded.' }); return true; }
    const rows = await responseDb.json();
    const current = rows?.[0];
    if (!current) { jsonResponse(response, 404, { error: 'Order not found.' }); return true; }

    if (current.status === 'Possible' && ['Processing', 'Completed'].includes(body.status) &&
        current.second_stage_amount != null && current.second_stage_status !== 'paid') {
      jsonResponse(response, 409, { error: 'The second-stage Razorpay payment must be verified before moving this order into Processing or Completed.' });
      return true;
    }
    if (current.status === 'Possible' && body.status !== 'Possible' &&
        current.second_stage_status !== 'paid' &&
        (current.second_stage_payment_link_id || current.second_stage_payment_link)) {
      if (!current.second_stage_payment_link_id) {
        jsonResponse(response, 409, { error: 'A legacy second-stage payment link is still saved. Resolve or cancel that Razorpay link before changing the order status.' });
        return true;
      }
      const activeLink = await razorpayApi('payment_links/' + encodeURIComponent(current.second_stage_payment_link_id));
      const linkStatus = String(activeLink?.status || '').toLowerCase();
      if (linkStatus === 'paid') {
        jsonResponse(response, 409, { error: 'Razorpay reports the second-stage payment as paid. Wait for automatic verification before changing the order status.' });
        return true;
      }
      if (!['expired', 'cancelled'].includes(linkStatus)) {
        jsonResponse(response, 409, { error: 'The second-stage payment link is still active. Cancel it in Razorpay or wait for it to expire before changing the order status.' });
        return true;
      }
    }

    // Revision progress is stored as customer notifications, not by changing the
    // original order status. This preserves the first Completed delivery and avoids
    // the database's intentional status-transition guard.
    if (revisionStatuses.includes(body.status)) {
      if (current.status !== 'Completed') {
        jsonResponse(response, 409, { error: 'A revision can only be started after the original order is Completed.' });
        return true;
      }
      const [notificationResponse, fileResponse] = await Promise.all([
        supabaseRequest(admin.token, `rest/v1/notifications?select=message,created_at&order_id=eq.${encodeURIComponent(orderId)}&order=created_at.desc&limit=100`, { timeoutMs: 15000 }),
        supabaseRequest(admin.token, `rest/v1/order_files?select=id,created_at&order_id=eq.${encodeURIComponent(orderId)}&owner_id=eq.${encodeURIComponent(current.customer_id)}&kind=eq.processed&order=created_at.desc&limit=100`, { timeoutMs: 15000 })
      ]);
      if (!notificationResponse.ok || !fileResponse.ok) {
        jsonResponse(response, 502, { error: 'Revision history or uploaded files could not be checked. Please retry.' });
        return true;
      }
      const notificationRows = await notificationResponse.json();
      const fileRows = await fileResponse.json();
      const latestRevision = (Array.isArray(notificationRows) ? notificationRows : [])
        .filter(item => /^(Revision Requested|Revision In Progress|Updated File Delivered):/.test(String(item.message || '')))
        .sort((a, b) => new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime())[0] || null;
      const latestRevisionState = latestRevision?.message.match(/^(Revision Requested|Revision In Progress|Updated File Delivered):/)?.[1] || null;
      const latestFile = (Array.isArray(fileRows) ? fileRows : [])
        .sort((a, b) => new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime())[0] || null;
      const revisionMessages = {
        'Revision Requested': 'Revision Requested: We have received your file modification request. Our team will review the requested changes.',
        'Revision In Progress': 'Revision In Progress: Our team is working on the requested file corrections.',
        'Updated File Delivered': 'Updated File Delivered: Your revised ECU file is ready. Open My Account → My Orders to download the latest version.'
      };
      if (body.status === 'Revision Requested') {
        if (!latestFile) { jsonResponse(response, 409, { error: 'The original processed file is missing. Upload the original result before starting a revision.' }); return true; }
        if (latestRevisionState && latestRevisionState !== 'Updated File Delivered') {
          jsonResponse(response, 409, { error: 'This order already has a revision in progress.' });
          return true;
        }
      } else if (body.status === 'Revision In Progress') {
        if (latestRevisionState !== 'Revision Requested') {
          jsonResponse(response, 409, { error: 'Set Revision Requested before moving the order to Revision In Progress.' });
          return true;
        }
      } else {
        if (latestRevisionState !== 'Revision In Progress') {
          jsonResponse(response, 409, { error: 'Set Revision In Progress and upload the revised file before marking it delivered.' });
          return true;
        }
        if (!latestFile || new Date(latestFile.created_at || 0).getTime() <= new Date(latestRevision.created_at || 0).getTime()) {
          jsonResponse(response, 409, { error: 'Upload the new revised file after setting Revision In Progress, then mark it Updated File Delivered.' });
          return true;
        }
      }
      const saved = await createCustomerOrderNotification(current.customer_id, orderId, revisionMessages[body.status]);
      if (!saved) { jsonResponse(response, 503, { error: 'The revision status could not be saved. Please check server notification configuration.' }); return true; }
      jsonResponse(response, 200, { order: current, revisionStatus: body.status });
      return true;
    }

    if (body.status === 'Completed') {
      const files = await supabaseRequest(admin.token, `rest/v1/order_files?select=id&order_id=eq.${encodeURIComponent(orderId)}&kind=eq.processed&limit=1`, { timeoutMs: 15000 });
      if (!files.ok || (await files.json()).length === 0) { jsonResponse(response, 409, { error: 'Upload a processed file before marking the order Completed.' }); return true; }
    }
    const updated = await supabaseRequest(admin.token, `rest/v1/orders?id=eq.${encodeURIComponent(orderId)}`, { method: 'PATCH', prefer: 'return=representation', body: { status: body.status }, timeoutMs: 15000 });
    if (!updated.ok) {
      const err = await updated.json().catch(() => null);
      jsonResponse(response, updated.status >= 500 ? 502 : 409, { error: err?.message || 'The order status could not be saved.' }); return true;
    }
    const updatedOrder = (await updated.json())?.[0] || null;
    if (updatedOrder && current.status !== body.status) {
      const message = body.status === 'Completed'
        ? 'Your ECU file is ready for download. Open My Account → My Orders to download your processed file.'
        : `Your order status has been updated to: ${body.status}. Open My Account → My Orders to view the latest details.`;
      await createCustomerOrderNotification(current.customer_id, orderId, message);
    }
    jsonResponse(response, 200, { order: updatedOrder });
  } catch (error) { jsonResponse(response, error.statusCode || 400, { error: error.message || 'Admin status update failed.' }); }
  return true;
}

function extractPaymentMeta(order) {
  return {
    provider: order.payment_provider || null,
    providerOrderId: order.provider_order_id || order.razorpay_order_id || null,
    providerPaymentId: order.provider_payment_id || order.razorpay_payment_id || null,
    status: order.payment_status || 'PENDING'
  };
}

async function handleAdminPaymentStatus(request, response) {
  if (request.method !== 'POST') { jsonResponse(response, 405, { error: 'Method Not Allowed' }); return true; }
  try {
    const admin = await requireAdmin(request);
    if (!admin) { jsonResponse(response, 403, { error: 'Administrator role is required.' }); return true; }
    const body = await readJson(request, 16384);
    const ids = [...new Set(Array.isArray(body?.orderIds) ? body.orderIds.filter(id => /^[0-9a-f-]{36}$/i.test(id)) : [])].slice(0, 100);
    if (!ids.length) { jsonResponse(response, 200, { verified: {} }); return true; }
    const query = `rest/v1/orders?select=id,payment_provider,provider_order_id,provider_payment_id,payment_status,razorpay_order_id,razorpay_payment_id&id=in.(${ids.join(',')})`;
    const rowsResponse = await supabaseRequest(admin.token, query, { timeoutMs: 15000 });
    if (!rowsResponse.ok) { jsonResponse(response, 502, { error: 'Payment records could not be loaded.' }); return true; }
    const rows = await rowsResponse.json();
    jsonResponse(response, 200, { verified: Object.fromEntries(rows.map(order => [order.id, extractPaymentMeta(order)])) });
  } catch (error) { jsonResponse(response, error.statusCode || 400, { error: error.message || 'Payment records could not be loaded.' }); }
  return true;
}

async function handleAdminCreateSecondStagePaymentLink(request, response) {
  if (request.method !== 'POST') { jsonResponse(response, 405, { error: 'Method Not Allowed' }); return true; }
  let creationLockKey = '';
  let creationLockAcquired = false;
  try {
    const admin = await requireAdmin(request);
    if (!admin) { jsonResponse(response, 403, { error: 'Administrator role is required.' }); return true; }
    const body = await readJson(request);
    const orderId = String(body?.orderId || '');
    if (!/^[0-9a-f-]{36}$/i.test(orderId)) { jsonResponse(response, 400, { error: 'Invalid order reference.' }); return true; }
    creationLockKey = 'second_stage:' + orderId;
    if (paymentLinkCreationLocks.has(creationLockKey)) {
      jsonResponse(response, 409, { error: 'A second-stage payment link is already being created for this order. Wait a moment and refresh.' });
      return true;
    }
    paymentLinkCreationLocks.add(creationLockKey);
    creationLockAcquired = true;

    let amountPaise;
    if (body?.amountRupees !== undefined) {
      const rupees = Number(body.amountRupees);
      if (!Number.isFinite(rupees) || rupees <= 0) {
        jsonResponse(response, 400, { error: 'Enter a valid positive amount in rupees.' });
        return true;
      }
      amountPaise = Math.round(rupees * 100);
    } else if (body?.amountPaise !== undefined || body?.amount !== undefined) {
      const val = Number(body.amountPaise ?? body.amount);
      if (!Number.isSafeInteger(val) || val <= 0) {
        jsonResponse(response, 400, { error: 'Enter a valid positive amount.' });
        return true;
      }
      amountPaise = body.amountPaise !== undefined ? Number(body.amountPaise) : (val <= 100000 && !body.amountPaise ? Math.round(val * 100) : val);
    } else {
      jsonResponse(response, 400, { error: 'Enter a valid amount in rupees.' });
      return true;
    }

    if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0) {
      jsonResponse(response, 400, { error: 'Enter a valid positive amount.' });
      return true;
    }

    const orderRes = await supabaseRequest(admin.token, `rest/v1/orders?id=eq.${encodeURIComponent(orderId)}&select=id,customer_id,status,payment_status,contact_name,contact_email,contact_phone,second_stage_status,second_stage_amount,second_stage_payment_link,second_stage_payment_link_id`, { timeoutMs: 15000 });
    if (!orderRes.ok) { jsonResponse(response, 404, { error: 'Order could not be loaded.' }); return true; }
    const rows = await orderRes.json();
    const order = rows?.[0];
    if (!order) { jsonResponse(response, 404, { error: 'Order not found.' }); return true; }
    if (order.status !== 'Possible') {
      jsonResponse(response, 409, { error: 'Second-stage payment can only be created when the order is in Possible status.' });
      return true;
    }
    if (String(order.payment_status || '').toUpperCase() !== 'PAID') {
      jsonResponse(response, 400, { error: 'Original payment must be completed before creating second-stage payment.' });
      return true;
    }
    if (String(order.second_stage_status || '').toLowerCase() === 'paid') {
      jsonResponse(response, 409, { error: 'The second-stage payment is already verified. A new payment link cannot be created.' });
      return true;
    }
    if (order.second_stage_payment_link && !order.second_stage_payment_link_id) {
      jsonResponse(response, 409, { error: 'A legacy second-stage payment link is already saved. Use that existing link; a new link cannot be issued until its payment is verified or the old link is resolved.' });
      return true;
    }
    if (order.second_stage_payment_link_id) {
      const previousLink = await razorpayApi('payment_links/' + encodeURIComponent(order.second_stage_payment_link_id));
      const previousStatus = String(previousLink?.status || '').toLowerCase();
      if (!['expired', 'cancelled'].includes(previousStatus)) {
        jsonResponse(response, 409, { error: previousStatus === 'paid' ? 'Razorpay reports this second-stage payment link as paid. Wait for automatic verification; do not create another link.' : 'An active second-stage Razorpay payment link already exists. Use the existing link or wait until it expires before creating another.' });
        return true;
      }
    }

    // Call Razorpay Payment Links API using server-side credentials
    const plinkRes = await razorpayApi('payment_links', {
      method: 'POST',
      body: {
        amount: amountPaise,
        currency: 'INR',
        accept_partial: false,
        description: `Second-stage payment for order ${order.id}`,
        customer: {
          name: order.contact_name || 'Customer',
          email: order.contact_email || undefined,
          contact: order.contact_phone || undefined
        },
        notify: { sms: true, email: true },
        reminder_enable: true,
        notes: { order_id: order.id, type: 'second_stage' }
      }
    });

    const paymentLinkUrl = String(plinkRes?.short_url || plinkRes?.url || '').trim();
    if (!/^plink_[A-Za-z0-9]+$/.test(String(plinkRes?.id || ''))) throw Object.assign(new Error('Razorpay did not return a valid Payment Link reference.'), { statusCode: 502 });
    try {
      const parsedUrl = new URL(paymentLinkUrl);
      if (!paymentLinkUrl || parsedUrl.protocol !== 'https:' || !/(?:^|\.)(?:rzp\.io|razorpay\.com)$/i.test(parsedUrl.hostname) || parsedUrl.username || parsedUrl.password) {
        throw new Error('Invalid payment link URL domain');
      }
    } catch {
      throw Object.assign(new Error('Razorpay returned an invalid payment link URL.'), { statusCode: 502 });
    }

    const patchBody = {
      second_stage_amount: amountPaise,
      second_stage_payment_link: paymentLinkUrl,
      second_stage_payment_link_id: String(plinkRes?.id || ''),
      second_stage_status: 'pending',
      second_stage_paid_at: null
    };

    const updated = await supabaseRequest(admin.token, `rest/v1/orders?id=eq.${encodeURIComponent(orderId)}&select=*`, {
      method: 'PATCH',
      prefer: 'return=representation',
      body: patchBody,
      timeoutMs: 15000
    });
    if (!updated.ok) {
      await cancelUnattachedRazorpayPaymentLink(plinkRes.id);
      const err = await updated.json().catch(() => null);
      jsonResponse(response, updated.status >= 500 ? 502 : 409, { error: err?.message || 'Second-stage payment link could not be saved. The new Razorpay link was cancelled where possible.' });
      return true;
    }
    const updatedRows = await updated.json();
    if (!Array.isArray(updatedRows) || updatedRows.length !== 1 || updatedRows[0]?.second_stage_payment_link_id !== plinkRes.id) {
      await cancelUnattachedRazorpayPaymentLink(plinkRes.id);
      jsonResponse(response, 409, { error: 'The second-stage payment link was not attached to the order. The new Razorpay link was cancelled where possible; refresh the order before retrying.' });
      return true;
    }
    if (order.second_stage_payment_link !== paymentLinkUrl) {
      await createCustomerOrderNotification(order.customer_id, orderId, 'Your second-stage payment link is ready. Open My Account → My Orders to review the details and pay securely.');
    }
    jsonResponse(response, 200, { order: updatedRows?.[0] || null });
  } catch (error) {
    jsonResponse(response, error.statusCode || (error.code === 'RAZORPAY_UPSTREAM' ? 502 : 400), { error: error.message || 'Failed to create second-stage Razorpay payment link.' });
  } finally {
    if (creationLockAcquired) paymentLinkCreationLocks.delete(creationLockKey);
  }
  return true;
}

async function handleAdminMarkSecondStagePaid(request, response) {
  jsonResponse(response, 410, { error: 'Second-stage payment status is updated automatically after Razorpay verifies payment.' });
  return true;
}

async function handleAdminMarkSecondStageUnpaid(request, response) {
  jsonResponse(response, 410, { error: 'Verified payments cannot be manually reversed. Use the official refund process if a refund is required.' });
  return true;
}

function sanitizeMessageText(text) {
  return String(text || '').trim().replace(/[&<>'"]/g, tag => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    "'": '&#39;',
    '"': '&quot;'
  }[tag] || tag));
}

async function handleGetMessages(request, response, url) {
  try {
    const customer = await requireCustomer(request);
    if (!customer) { jsonResponse(response, 401, { error: 'Sign in to view messages.' }); return true; }
    const orderId = String(url.searchParams.get('orderId') || '');
    if (!/^[0-9a-f-]{36}$/i.test(orderId)) { jsonResponse(response, 400, { error: 'Invalid order reference.' }); return true; }

    // Verify order belongs to customer
    const orderRes = await supabaseRequest(customer.token, `rest/v1/orders?select=id,customer_id&id=eq.${encodeURIComponent(orderId)}&customer_id=eq.${encodeURIComponent(customer.id)}&limit=1`, { timeoutMs: 15000 });
    if (!orderRes.ok || (await orderRes.json()).length === 0) { jsonResponse(response, 404, { error: 'Order not found.' }); return true; }

    // Fetch messages
    const messagesRes = await supabaseRequest(customer.token, `rest/v1/order_messages?select=id,order_id,customer_id,sender_type,message,is_read,created_at&order_id=eq.${encodeURIComponent(orderId)}&customer_id=eq.${encodeURIComponent(customer.id)}&order=created_at.asc`, { timeoutMs: 15000 });
    if (!messagesRes.ok) { jsonResponse(response, 502, { error: 'Messages could not be loaded.' }); return true; }
    const messages = await messagesRes.json();

    // Mark unread admin messages as read
    const unreadAdminIds = messages.filter(m => m.sender_type === 'admin' && !m.is_read).map(m => m.id);
    if (unreadAdminIds.length > 0) {
      await supabaseRequest(customer.token, `rest/v1/order_messages?id=in.(${unreadAdminIds.join(',')})`, {
        method: 'PATCH',
        prefer: 'return=minimal',
        body: { is_read: true },
        timeoutMs: 15000
      }).catch(() => {});
    }

    jsonResponse(response, 200, { messages });
  } catch (error) { jsonResponse(response, error.statusCode || 400, { error: error.message || 'Failed to load messages.' }); }
  return true;
}

async function handleSendMessage(request, response) {
  try {
    const customer = await requireCustomer(request);
    if (!customer) { jsonResponse(response, 401, { error: 'Sign in to send messages.' }); return true; }
    const body = await readJson(request, 8192);
    const orderId = String(body?.orderId || '');
    if (!/^[0-9a-f-]{36}$/i.test(orderId)) { jsonResponse(response, 400, { error: 'Invalid order reference.' }); return true; }

    const rawMessage = String(body?.message || '');
    const cleanMessage = sanitizeMessageText(rawMessage);
    if (cleanMessage.length < 1 || cleanMessage.length > 2000) {
      jsonResponse(response, 400, { error: 'Message must be between 1 and 2000 characters.' });
      return true;
    }

    // Verify order belongs to customer
    const orderRes = await supabaseRequest(customer.token, `rest/v1/orders?select=id,customer_id,contact_name,category,vehicle_brand,vehicle_model&id=eq.${encodeURIComponent(orderId)}&customer_id=eq.${encodeURIComponent(customer.id)}&limit=1`, { timeoutMs: 15000 });
    const orderRows = orderRes.ok ? await orderRes.json().catch(() => []) : [];
    if (!Array.isArray(orderRows) || orderRows.length === 0) { jsonResponse(response, 404, { error: 'Order not found.' }); return true; }
    const order = orderRows[0];

    const insertRes = await supabaseRequest(customer.token, 'rest/v1/order_messages', {
      method: 'POST',
      prefer: 'return=representation',
      body: {
        order_id: orderId,
        customer_id: customer.id,
        sender_type: 'customer',
        message: cleanMessage,
        is_read: false
      },
      timeoutMs: 15000
    });
    if (!insertRes.ok) {
      const err = await insertRes.json().catch(() => null);
      jsonResponse(response, insertRes.status >= 500 ? 502 : 409, { error: err?.message || 'Message could not be sent.' });
      return true;
    }
    const inserted = await insertRes.json();
    let telegramSent = false;
    if (hasTelegramConfig()) {
      const alertLines = [
        'NEW CUSTOMER MESSAGE',
        'Customer: ' + String(customer.user?.email || order.contact_name || 'Customer').slice(0, 180),
        'Order: ' + String(order.id).slice(0, 8).toUpperCase(),
        'Vehicle: ' + [order.vehicle_brand, order.vehicle_model].filter(Boolean).join(' ') .slice(0, 140),
        'Message: ' + cleanMessage.replace(/\s+/g, ' ').slice(0, 900),
        'Admin: ' + (process.env.PUBLIC_APP_URL || 'https://ecufileservice.in').replace(/\/$/, '') + '/admin.html'
      ];
      try {
        telegramSent = await sendTelegramAdminMessage(alertLines.join('\n'));
      } catch (telegramError) {
        console.error('[customer-message] Telegram alert failed', { orderId, message: String(telegramError.message || 'Telegram failed').slice(0, 200) });
      }
    }
    jsonResponse(response, 201, { message: inserted?.[0] || null, telegramSent });
  } catch (error) { jsonResponse(response, error.statusCode || 400, { error: error.message || 'Failed to send message.' }); }
  return true;
}

async function handleAdminGetMessages(request, response, url) {
  try {
    const admin = await requireAdmin(request);
    if (!admin) { jsonResponse(response, 403, { error: 'Administrator role is required.' }); return true; }
    const orderId = String(url.searchParams.get('orderId') || '');
    if (!/^[0-9a-f-]{36}$/i.test(orderId)) { jsonResponse(response, 400, { error: 'Invalid order reference.' }); return true; }

    const orderRes = await supabaseRequest(admin.token, `rest/v1/orders?select=id,customer_id&id=eq.${encodeURIComponent(orderId)}&limit=1`, { timeoutMs: 15000 });
    const orderRows = orderRes.ok ? await orderRes.json().catch(() => []) : [];
    if (!Array.isArray(orderRows) || orderRows.length === 0) { jsonResponse(response, 404, { error: 'Order not found.' }); return true; }
    const orderData = orderRows[0];

    const messagesRes = await supabaseRequest(admin.token, `rest/v1/order_messages?select=id,order_id,customer_id,sender_type,message,is_read,created_at&order_id=eq.${encodeURIComponent(orderId)}&order=created_at.asc`, { timeoutMs: 15000 });
    if (!messagesRes.ok) { jsonResponse(response, 502, { error: 'Messages could not be loaded.' }); return true; }
    const messages = await messagesRes.json();

    // Mark unread customer messages as read
    const unreadCustomerIds = messages.filter(m => m.sender_type === 'customer' && !m.is_read).map(m => m.id);
    if (unreadCustomerIds.length > 0) {
      await supabaseRequest(admin.token, `rest/v1/order_messages?id=in.(${unreadCustomerIds.join(',')})`, {
        method: 'PATCH',
        prefer: 'return=minimal',
        body: { is_read: true },
        timeoutMs: 15000
      }).catch(() => {});
    }

    jsonResponse(response, 200, { messages });
  } catch (error) { jsonResponse(response, error.statusCode || 400, { error: error.message || 'Failed to load messages.' }); }
  return true;
}

async function handleAdminReply(request, response) {
  try {
    const admin = await requireAdmin(request);
    if (!admin) { jsonResponse(response, 403, { error: 'Administrator role is required.' }); return true; }
    const body = await readJson(request, 8192);
    const orderId = String(body?.orderId || '');
    if (!/^[0-9a-f-]{36}$/i.test(orderId)) { jsonResponse(response, 400, { error: 'Invalid order reference.' }); return true; }

    const rawMessage = String(body?.message || '');
    const cleanMessage = sanitizeMessageText(rawMessage);
    if (cleanMessage.length < 1 || cleanMessage.length > 2000) {
      jsonResponse(response, 400, { error: 'Message must be between 1 and 2000 characters.' });
      return true;
    }

    const orderRes = await supabaseRequest(admin.token, `rest/v1/orders?select=id,customer_id&id=eq.${encodeURIComponent(orderId)}&limit=1`, { timeoutMs: 15000 });
    const orderRows = orderRes.ok ? await orderRes.json().catch(() => []) : [];
    if (!Array.isArray(orderRows) || orderRows.length === 0) { jsonResponse(response, 404, { error: 'Order not found.' }); return true; }
    const orderData = orderRows[0];

    const insertRes = await supabaseRequest(admin.token, 'rest/v1/order_messages', {
      method: 'POST',
      prefer: 'return=representation',
      body: {
        order_id: orderId,
        customer_id: orderData.customer_id,
        sender_type: 'admin',
        message: cleanMessage,
        is_read: false
      },
      timeoutMs: 15000
    });
    if (!insertRes.ok) {
      const err = await insertRes.json().catch(() => null);
      jsonResponse(response, insertRes.status >= 500 ? 502 : 409, { error: err?.message || 'Reply could not be saved.' });
      return true;
    }
    const inserted = await insertRes.json();
    jsonResponse(response, 201, { message: inserted?.[0] || null });
  } catch (error) { jsonResponse(response, error.statusCode || 400, { error: error.message || 'Failed to send reply.' }); }
  return true;
}


async function handleAdminDeleteProcessedFile(request, response) {
  if (request.method !== 'DELETE') { jsonResponse(response, 405, { error: 'Method Not Allowed' }); return true; }
  try {
    const admin = await requireAdmin(request);
    if (!admin) { jsonResponse(response, 403, { error: 'Administrator role is required.' }); return true; }
    if (!supabaseServiceRoleKey) { jsonResponse(response, 503, { error: 'Secure file deletion is temporarily unavailable.' }); return true; }
    const body = await readJson(request, 4096);
    const orderId = String(body?.orderId || '');
    const fileId = String(body?.fileId || '');
    if (!/^[0-9a-f-]{36}$/i.test(orderId) || !/^[A-Za-z0-9-]{1,80}$/.test(fileId)) {
      jsonResponse(response, 400, { error: 'Invalid order or file reference.' }); return true;
    }
    const orderRes = await supabaseRequest(admin.token, 'rest/v1/orders?select=id,customer_id&id=eq.' + encodeURIComponent(orderId) + '&limit=1', { timeoutMs: 12000 });
    const orderRows = orderRes.ok ? await orderRes.json().catch(() => []) : [];
    const order = Array.isArray(orderRows) ? orderRows[0] : null;
    if (!order?.customer_id) { jsonResponse(response, 404, { error: 'Order not found.' }); return true; }

    const fileQuery = 'rest/v1/order_files?select=id,order_id,owner_id,kind,bucket_id,object_path,original_name,mime_type,size_bytes,uploaded_by,created_at&id=eq.' + encodeURIComponent(fileId) + '&order_id=eq.' + encodeURIComponent(orderId) + '&owner_id=eq.' + encodeURIComponent(order.customer_id) + '&kind=eq.processed&limit=1';
    const fileRes = await supabaseRequest(admin.token, fileQuery, { timeoutMs: 12000 });
    const fileRows = fileRes.ok ? await fileRes.json().catch(() => []) : [];
    const file = Array.isArray(fileRows) ? fileRows[0] : null;
    const expectedPrefix = order.customer_id + '/' + orderId + '/processed/';
    if (!file || file.bucket_id !== 'private-ecu-files' || typeof file.object_path !== 'string' || !file.object_path.startsWith(expectedPrefix)) {
      jsonResponse(response, 404, { error: 'Processed file not found for this order.' }); return true;
    }

    // Remove the database link first. If Storage removal fails, restore the exact row.
    const deleteQuery = 'rest/v1/order_files?id=eq.' + encodeURIComponent(fileId) + '&order_id=eq.' + encodeURIComponent(orderId) + '&owner_id=eq.' + encodeURIComponent(order.customer_id) + '&kind=eq.processed';
    const rowDelete = await supabaseRequest(serviceToken(), deleteQuery, { method: 'DELETE', prefer: 'return=representation', timeoutMs: 15000 });
    if (!rowDelete.ok) { jsonResponse(response, 502, { error: 'The processed-file record could not be removed.' }); return true; }
    const deletedRows = await rowDelete.json().catch(() => []);
    if (!Array.isArray(deletedRows) || deletedRows.length === 0) { jsonResponse(response, 409, { error: 'The processed-file record changed. Refresh and try again.' }); return true; }

    const storageDelete = await supabaseRequest(serviceToken(), 'storage/v1/object/private-ecu-files', {
      method: 'DELETE', body: { prefixes: [file.object_path] }, timeoutMs: 20000
    });
    if (!storageDelete.ok) {
      const restore = await supabaseRequest(serviceToken(), 'rest/v1/order_files', {
        method: 'POST', prefer: 'return=minimal', body: file, timeoutMs: 15000
      });
      if (!restore.ok) console.error('[admin-file-delete] Storage delete failed and record restore also failed.', { orderId, fileId, storageStatus: storageDelete.status, restoreStatus: restore.status });
      jsonResponse(response, 502, { error: restore.ok ? 'Storage could not delete the file. The file record was restored; please retry.' : 'Storage deletion failed and the file record could not be restored. Contact support before changing this order.' });
      return true;
    }
    jsonResponse(response, 200, { deleted: true, fileId });
  } catch (error) {
    jsonResponse(response, error.statusCode || 400, { error: error.message || 'Processed file could not be deleted.' });
  }
  return true;
}

async function handleAdminManageMessage(request, response) {
  try {
    const admin = await requireAdmin(request);
    if (!admin) { jsonResponse(response, 403, { error: 'Administrator role is required.' }); return true; }
    if (!['PATCH', 'DELETE'].includes(request.method)) { jsonResponse(response, 405, { error: 'Method Not Allowed' }); return true; }
    if (!supabaseServiceRoleKey) { jsonResponse(response, 503, { error: 'Secure message management is temporarily unavailable.' }); return true; }
    const body = await readJson(request, 8192);
    const orderId = String(body?.orderId || '');
    const messageId = String(body?.messageId || '');
    if (!/^[0-9a-f-]{36}$/i.test(orderId) || !/^[A-Za-z0-9-]{1,80}$/.test(messageId)) {
      jsonResponse(response, 400, { error: 'Invalid order or message reference.' }); return true;
    }
    const filter = 'id=eq.' + encodeURIComponent(messageId) + '&order_id=eq.' + encodeURIComponent(orderId) + '&sender_type=eq.admin';
    const existingRes = await supabaseRequest(serviceToken(), 'rest/v1/order_messages?select=id,order_id,customer_id,sender_type,message&' + filter + '&limit=1', { timeoutMs: 12000 });
    const existingRows = existingRes.ok ? await existingRes.json().catch(() => []) : [];
    const existing = Array.isArray(existingRows) ? existingRows[0] : null;
    if (!existing) { jsonResponse(response, 404, { error: 'Only an administrator message for this order can be changed.' }); return true; }

    if (request.method === 'PATCH') {
      const cleanMessage = sanitizeMessageText(String(body?.message || ''));
      if (cleanMessage.length < 1 || cleanMessage.length > 2000) {
        jsonResponse(response, 400, { error: 'Message must be between 1 and 2000 characters.' }); return true;
      }
      const updateRes = await supabaseRequest(serviceToken(), 'rest/v1/order_messages?' + filter, {
        method: 'PATCH', prefer: 'return=representation', body: { message: cleanMessage }, timeoutMs: 15000
      });
      if (!updateRes.ok) { jsonResponse(response, 502, { error: 'Message could not be updated.' }); return true; }
      const updatedRows = await updateRes.json().catch(() => []);
      if (!Array.isArray(updatedRows) || !updatedRows.length) { jsonResponse(response, 409, { error: 'Message was not updated. Refresh and try again.' }); return true; }
      jsonResponse(response, 200, { message: updatedRows[0] });
      return true;
    }

    const deleteRes = await supabaseRequest(serviceToken(), 'rest/v1/order_messages?' + filter, {
      method: 'DELETE', prefer: 'return=representation', timeoutMs: 15000
    });
    if (!deleteRes.ok) { jsonResponse(response, 502, { error: 'Message could not be deleted.' }); return true; }
    const deletedRows = await deleteRes.json().catch(() => []);
    if (!Array.isArray(deletedRows) || !deletedRows.length) { jsonResponse(response, 404, { error: 'Only an administrator message for this order can be deleted.' }); return true; }
    jsonResponse(response, 200, { deleted: true, messageId });
  } catch (error) {
    jsonResponse(response, error.statusCode || 400, { error: error.message || 'Message could not be changed.' });
  }
  return true;
}

async function handleAdminUnreadMessageNotifications(request, response) {
  try {
    const admin = await requireAdmin(request);
    if (!admin) { jsonResponse(response, 403, { error: 'Administrator role is required.' }); return true; }
    const result = await supabaseRequest(admin.token, 'rest/v1/order_messages?select=id,order_id,customer_id,message,created_at&sender_type=eq.customer&is_read=eq.false&order=created_at.desc&limit=50', { timeoutMs: 15000 });
    if (!result.ok) { jsonResponse(response, 502, { error: 'Unread customer messages could not be loaded.' }); return true; }
    const messages = await result.json().catch(() => []);
    jsonResponse(response, 200, { messages: Array.isArray(messages) ? messages : [], unreadCount: Array.isArray(messages) ? messages.length : 0 });
  } catch (error) { jsonResponse(response, error.statusCode || 400, { error: error.message || 'Unread messages could not be loaded.' }); }
  return true;
}

async function handlePricing(request, response) {
  if (request.method === 'GET') {
    try { jsonResponse(response, 200, readPricing()); } catch { jsonResponse(response, 500, { error: 'Pricing configuration could not be loaded.' }); }
    return true;
  }
  if (request.method !== 'PATCH') { jsonResponse(response, 405, { error: 'Method Not Allowed' }); return true; }
  try {
    const admin = await requireAdmin(request);
    if (!admin) { jsonResponse(response, 403, { error: 'Administrator role is required.' }); return true; }
    const body = await readJson(request, 4096);
    const price = body?.fileVerificationPricePaise;
    if (!Number.isSafeInteger(price) || price < 0 || price > maxFileVerificationPricePaise) { jsonResponse(response, 400, { error: 'Enter a whole paise amount from ₹0 to ₹1,000,000.' }); return true; }
    const temp = `${pricingFile}.${crypto.randomUUID()}.tmp`;
    await fs.promises.writeFile(temp, JSON.stringify({ fileVerificationPricePaise: price }, null, 2), { flag: 'wx' });
    await fs.promises.rename(temp, pricingFile);
    jsonResponse(response, 200, { currency: 'INR', fileVerificationPricePaise: price });
  } catch (error) { if (error?.statusCode) jsonResponse(response, error.statusCode, { error: error.message }); else jsonResponse(response, 500, { error: 'Pricing could not be saved.' }); }
  return true;
}

function escapeSqlText(value) { return String(value || '').replace(/[^a-zA-Z0-9._:@/-]+/g, '').slice(0, 256); }
async function flushNotificationOutbox() {
  if (notificationWorkerRunning || !supabaseServiceRoleKey || !hasResendConfig()) return;
  notificationWorkerRunning = true;
  try {
    const token = serviceToken();
    const dueBefore = encodeURIComponent(new Date().toISOString());
    const response = await supabaseRequest(token, `rest/v1/notification_outbox?select=id,order_id,event_type,event_key,payload,attempts,next_attempt_at&status=in.(PENDING,RETRY)&next_attempt_at=lte.${dueBefore}&order=created_at.asc&limit=10`, { timeoutMs: 15000 });
    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      console.error('[notification-worker] Outbox query failed', { status: response.status, detail: String(detail || '').slice(0, 300) });
      return;
    }
    const rows = await response.json();
    if (Array.isArray(rows) && rows.length) console.log('[notification-worker] Queue batch found', { count: rows.length });
    for (const row of rows) {
      const claim = await supabaseRequest(token, `rest/v1/notification_outbox?id=eq.${encodeURIComponent(row.id)}&status=in.(PENDING,RETRY)`, { method: 'PATCH', prefer: 'return=representation', body: { status: 'SENDING', attempts: Number(row.attempts || 0) + 1, updated_at: new Date().toISOString() }, timeoutMs: 15000 });
      if (!claim.ok) { const detail = await claim.text().catch(() => ''); console.error('[notification-worker] Could not claim outbox row', { id: row.id, eventType: row.event_type, status: claim.status, detail: String(detail || '').slice(0, 300) }); continue; }
      const claimedRows = await claim.json().catch(() => []);
      if (!Array.isArray(claimedRows) || !claimedRows.length) continue;
      const orderResponse = await supabaseRequest(token, `rest/v1/orders?select=id,category,vehicle_brand,vehicle_model,vehicle_year,contact_name,contact_phone,contact_email,payment_status,status,payment_provider,provider_order_id,provider_payment_id,created_at,ecu_manufacturer,ecu_model,reading_tool,selected_services,notes,module_details,verification_amount_paise&id=eq.${encodeURIComponent(row.order_id)}&limit=1`, { timeoutMs: 15000 });
      if (!orderResponse.ok) {
        await supabaseRequest(token, `rest/v1/notification_outbox?id=eq.${encodeURIComponent(row.id)}&status=eq.SENDING`, { method:'PATCH', prefer:'return=minimal', body:{ status:'RETRY', next_attempt_at:new Date(Date.now()+15*60*1000).toISOString(), last_error:'Order lookup failed before email delivery.', updated_at:new Date().toISOString() }, timeoutMs:15000 }).catch(()=>{});
        continue;
      }
      const order = (await orderResponse.json())?.[0];
      if (!order) {
        await supabaseRequest(token, `rest/v1/notification_outbox?id=eq.${encodeURIComponent(row.id)}&status=eq.SENDING`, { method:'PATCH', prefer:'return=minimal', body:{ status:'RETRY', next_attempt_at:new Date(Date.now()+15*60*1000).toISOString(), last_error:'Referenced order was not found.', updated_at:new Date().toISOString() }, timeoutMs:15000 }).catch(()=>{});
        continue;
      }
      const fileResponse = await supabaseRequest(token, `rest/v1/order_files?select=original_name&order_id=eq.${encodeURIComponent(order.id)}&kind=eq.original&limit=1`, { timeoutMs: 15000 });
      const fileInfo = fileResponse.ok ? (await fileResponse.json())?.[0] : null;
      const originalFileName = fileInfo?.original_name || 'N/A';
      const esc = (val) => String(val || '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
      const formatAmount = (paise) => paise ? `₹${(Number(paise)/100).toFixed(2)}` : 'N/A';
      const services = Array.isArray(order.selected_services) ? order.selected_services.join(', ') : 'None';
      const vehicle = [order.vehicle_year, order.vehicle_brand, order.vehicle_model].filter(Boolean).join(' ');
      const ecuDetails = order.category === 'ECU' ? `<p><strong>ECU:</strong> ${esc(order.ecu_manufacturer || 'N/A')} ${esc(order.ecu_model || 'N/A')}</p><p><strong>Reading tool:</strong> ${esc(order.reading_tool || 'N/A')}</p>` : '';
      const rowPayload = row.payload && typeof row.payload === 'object' ? row.payload : {};
      const eventType = ['new_order','paid_order','status_change'].includes(row.event_type) ? row.event_type : 'new_order';
      const previousStatus = rowPayload.previous_status || '—';
      const currentStatus = rowPayload.status || order.status || 'New';
      const eventTitle = eventType === 'paid_order' ? 'Payment Confirmed' : eventType === 'status_change' ? `Order Status Updated: ${currentStatus}` : 'New Order Received';
      const adminSubject = eventType === 'paid_order' ? 'Payment Confirmed – ECU File Service India' : eventType === 'status_change' ? `Order Status Updated: ${currentStatus} – ECU File Service India` : 'New Order Received – ECU File Service India';
      const customerSubject = eventType === 'paid_order' ? 'Payment received – ECU File Service India' : eventType === 'status_change' ? `Your order status is now ${currentStatus} – ECU File Service India` : 'We received your order – ECU File Service India';
      const eventIntro = eventType === 'paid_order'
        ? 'Payment has been verified by the server and the order is confirmed.'
        : eventType === 'status_change'
          ? `The order status changed from ${esc(previousStatus)} to ${esc(currentStatus)}.`
          : 'A new customer order was successfully created after verified checkout.';
      const detailHtml = `
        <p><strong>Order ID:</strong> ${esc(order.id)}</p>
        <p><strong>Current status:</strong> ${esc(eventType === 'status_change' ? currentStatus : (order.status || currentStatus))}</p>
        <p><strong>Payment:</strong> ${esc(order.payment_status)} (${esc(order.payment_provider || 'N/A')})</p>
        <p><strong>Verification fee:</strong> ${formatAmount(order.verification_amount_paise)}</p>
        <hr/>
        <p><strong>Customer:</strong> ${esc(order.contact_name)}</p>
        <p><strong>Email:</strong> ${esc(order.contact_email || 'N/A')}</p>
        <p><strong>Phone:</strong> ${esc(order.contact_phone)}</p>
        <hr/>
        <p><strong>Vehicle:</strong> ${esc(vehicle)}</p>
        <p><strong>Category:</strong> ${esc(order.category)}</p>
        ${ecuDetails}
        ${order.category === 'AIRBAG' ? `<p><strong>Airbag module details:</strong> ${esc(order.module_details || 'N/A')}</p>` : ''}
        <p><strong>Service:</strong> ${esc(services)}</p>
        <p><strong>Original file:</strong> ${esc(originalFileName)}</p>
        <p><strong>Created:</strong> ${esc(new Date(order.created_at).toLocaleString())}</p>
        <p><strong>Notes:</strong> ${esc(order.notes || 'None')}</p>
      `.trim();
      const appUrl = (process.env.PUBLIC_APP_URL || 'https://ecufileservice.in').replace(/\/$/, '');
      const adminHtml = `<div style="font-family:sans-serif;line-height:1.5"><h2>${esc(eventTitle)} – ECU File Service India</h2><p>${eventIntro}</p>${detailHtml}<p><a href="${esc(appUrl)}/admin.html">Open Admin Orders</a></p></div>`;
      const customerHtml = `<div style="font-family:sans-serif;line-height:1.5"><h2>${esc(eventTitle)} – ECU File Service India</h2><p>Hi ${esc(order.contact_name || 'Customer')},</p><p>${eventType === 'status_change' ? `Your order status has changed from ${esc(previousStatus)} to <strong>${esc(currentStatus)}</strong>.` : eventType === 'paid_order' ? 'We have verified your payment successfully. Your order is confirmed.' : 'We have received your order successfully. Our team will review it and update you as it progresses.'}</p>${detailHtml}<p>Sign in to your account at <a href="${esc(appUrl)}/">${esc(appUrl)}</a> to review your order.</p><p>Regards,<br>ECU File Service India · ECU File Service India</p></div>`;
      const eventKey = String(row.event_key || `${row.order_id}:${eventType}`).replace(/[^a-zA-Z0-9._:/-]/g, '_').slice(0, 180);
      try {
        if (hasTelegramConfig() && !rowPayload.telegram_sent_at) {
          const alertLines = [eventTitle, `Order: ${String(order.id).slice(0, 8)}`, `Customer: ${order.contact_name || 'N/A'}`, `Phone: ${order.contact_phone || 'N/A'}`, `Email: ${order.contact_email || 'N/A'}`, `Vehicle: ${vehicle || 'N/A'}`, `Category: ${order.category || 'N/A'}`, `ECU: ${[order.ecu_manufacturer, order.ecu_model].filter(Boolean).join(' ') || 'N/A'}`, `Services: ${services}`, `Status: ${currentStatus}`, `Payment: ${order.payment_status || 'N/A'}`, `Admin: ${(process.env.PUBLIC_APP_URL || 'https://ecufileservice.in').replace(/\/$/, '')}/admin.html`];
          try {
            await sendTelegramAdminMessage(alertLines.join('\n'));
            const telegramSentAt = new Date().toISOString();
            await supabaseRequest(token, `rest/v1/notification_outbox?id=eq.${encodeURIComponent(row.id)}`, { method: 'PATCH', prefer: 'return=minimal', body: { payload: { ...rowPayload, telegram_sent_at: telegramSentAt }, updated_at: telegramSentAt }, timeoutMs: 15000 });
          } catch (telegramError) {
            console.error('[notification-worker] Telegram alert failed', { id: row.id, message: String(telegramError.message || 'Telegram failed').slice(0, 200) });
          }
        }
        const sendEmail = async (recipient, subject, html, recipientLabel) => {
          const emailResponse = await requestHttps('https://api.resend.com/emails', {
            method: 'POST',
            headers: { Authorization: `Bearer ${resendApiKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': `efsi/${eventKey}/${recipientLabel}` },
            body: JSON.stringify({ from: emailFrom, to: [recipient], subject, html }), timeoutMs: 15000
          });
          if (!emailResponse.ok) throw new Error((await emailResponse.text()).slice(0, 300));
        };
        // Recipient-scoped idempotency keys allow a retry to safely resume if one send succeeded.
        await sendEmail(adminNotificationEmail, adminSubject, adminHtml, 'admin');
        if (order.contact_email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(order.contact_email))) {
          await sendEmail(order.contact_email, customerSubject, customerHtml, 'customer');
        }
        await supabaseRequest(token, `rest/v1/notification_outbox?id=eq.${encodeURIComponent(row.id)}`, { method: 'PATCH', prefer: 'return=minimal', body: { status: 'SENT', sent_at: new Date().toISOString(), last_error: null, updated_at: new Date().toISOString() }, timeoutMs: 15000 });
      } catch (error) {
        console.error('[notification-worker] Email delivery failed', { id: row.id, eventType, message: String(error.message || 'Email failed').slice(0, 300) });
        const attempts = Number(row.attempts || 0) + 1;
        await supabaseRequest(token, `rest/v1/notification_outbox?id=eq.${encodeURIComponent(row.id)}`, { method: 'PATCH', prefer: 'return=minimal', body: { status: attempts >= 8 ? 'FAILED' : 'RETRY', next_attempt_at: new Date(Date.now() + Math.min(6 * 60 * 60 * 1000, attempts * 10 * 60 * 1000)).toISOString(), last_error: String(error.message || 'Email failed').slice(0, 500), updated_at: new Date().toISOString() }, timeoutMs: 15000 });
      }
    }
  } finally { notificationWorkerRunning = false; }
}
function triggerCleanupWorker(delay = 2000) {
  if (!supabaseServiceRoleKey || cleanupWorkerTimer) return;
  cleanupWorkerTimer = setTimeout(async () => {
    cleanupWorkerTimer = null;
    await cleanupExpiredCheckoutIntents().catch(() => {});
    await cleanupExpiredSoftwareRequests().catch(error => console.error('[software-request-cleanup] Run failed', { message: String(error.message || error).slice(0, 250) }));
    triggerCleanupWorker(60 * 60 * 1000);
  }, delay);
  cleanupWorkerTimer.unref();
}

function triggerNotificationWorker(delay = 500) {
  if (notificationWorkerTimer) return;
  if (!supabaseServiceRoleKey || !hasResendConfig()) {
    console.error('[notification-worker] Not scheduled: configuration incomplete', { serviceRoleAvailable: Boolean(supabaseServiceRoleKey), resendKeyFormatValid: /^re_[A-Za-z0-9_-]{10,}$/.test(resendApiKey), senderConfigured: emailFrom.includes('@'), adminRecipientConfigured: adminNotificationEmail.includes('@') });
    return;
  }
  const run = async () => {
    await flushNotificationOutbox().catch((error) => console.error('[notification-worker] Run failed', { message: String(error.message || error).slice(0, 300) }));
    notificationWorkerTimer = setTimeout(run, 30000);
    notificationWorkerTimer.unref();
  };
  notificationWorkerTimer = setTimeout(async () => {
    await run();
  }, delay);
  notificationWorkerTimer.unref();
}

async function cleanupExpiredSoftwareRequests() {
  if (!supabaseServiceRoleKey) return 0;
  const token = serviceToken();
  const cutoff = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString();
  const eligible = 'request_type=eq.software_requirement&software_status=eq.requested&status=eq.open&admin_archived_at=is.null&customer_hidden_at=is.null&updated_at=lt.' + encodeURIComponent(cutoff) + '&quoted_price_paise=is.null&software_payment_link_id=is.null&software_payment_link=is.null&software_delivery_path=is.null&software_delivery_url=is.null&software_delivery_name=is.null&software_payment_verified_at=is.null';
  const removed = await supabaseRequest(token, 'rest/v1/forum_customer_requests?select=id&' + eligible, {
    method: 'DELETE', prefer: 'return=representation', timeoutMs: 15000
  });
  if (!removed.ok) throw new Error('Could not permanently expire stale software requests.');
  const rows = await removed.json().catch(() => []);
  const expired = Array.isArray(rows) ? rows.length : 0;
  if (expired) console.log('[software-request-cleanup] Permanently expired untouched requests', { count: expired });
  return expired;
}

async function cleanupExpiredCheckoutIntents() {
  if (!supabaseServiceRoleKey) return;
  const token = serviceToken();
  const response = await supabaseRequest(token, 'rest/v1/checkout_intents?select=id,status,storage_path&status=in.(DRAFT,FILE_STAGED,PAYMENT_PENDING)&expires_at=lt.now()&limit=50', { timeoutMs: 15000 });
  if (!response.ok) return;
  const rows = await response.json();
  for (const row of rows) {
    await supabaseRequest(token, `rest/v1/checkout_intents?id=eq.${encodeURIComponent(row.id)}`, { method: 'PATCH', prefer: 'return=minimal', body: { status: 'EXPIRED', payment_status: 'EXPIRED', updated_at: new Date().toISOString() }, timeoutMs: 15000 }).catch(() => {});
    if (row.storage_path) {
      const ref = encodeURIComponent(row.storage_path);
      const orderRef = await supabaseRequest(token, `rest/v1/order_files?select=id&object_path=eq.${ref}&limit=1`, { timeoutMs: 15000 }).catch(() => null);
      const intentRef = await supabaseRequest(token, `rest/v1/checkout_intents?select=id&storage_path=eq.${ref}&status=in.(FILE_STAGED,PAYMENT_PENDING,PAID)&limit=1`, { timeoutMs: 15000 }).catch(() => null);
      const hasOrderRef = Boolean(orderRef?.ok && (await orderRef.json()).length);
      const hasIntentRef = Boolean(intentRef?.ok && (await intentRef.json()).length);
      if (!hasOrderRef && !hasIntentRef) {
        await supabaseRequest(token, `storage/v1/object/private-ecu-files/${row.storage_path.split('/').map(encodeURIComponent).join('/')}`, { method: 'DELETE', timeoutMs: 15000 }).catch(() => {});
      }
    }
  }
}


const advertisingSubmitAttempts = new Map();
function cleanSiteText(value, max = 4000) { return String(value ?? '').trim().slice(0, max); }
function validHttpsUrl(value) {
  if (!value) return true;
  try { const parsed = new URL(value); return parsed.protocol === 'https:' && !parsed.username && !parsed.password; } catch { return false; }
}
function announcementPayload(body, adminId, partial = false) {
  const kinds = ['announcement','offer','ad'];
  const placements = ['banner','homepage','sidebar'];
  const out = {};
  if (!partial || body.kind !== undefined) { if (!kinds.includes(body.kind)) throw Object.assign(new Error('Choose announcement, offer or ad.'), { statusCode: 400 }); out.kind = body.kind; }
  if (!partial || body.title !== undefined) { out.title = cleanSiteText(body.title, 180); if (!out.title) throw Object.assign(new Error('A title is required.'), { statusCode: 400 }); }
  if (!partial || body.body !== undefined) { out.body = cleanSiteText(body.body, 4000); }
  if (!partial || body.advertising_quote_id !== undefined) {
    const quoteId = cleanSiteText(body.advertising_quote_id, 36);
    if (quoteId && !/^[0-9a-f-]{36}$/i.test(quoteId)) throw Object.assign(new Error('Select a valid paid advertising quote.'), { statusCode:400 });
    out.advertising_quote_id = quoteId || null;
  }
  for (const field of ['image_url','cta_url']) {
    if (!partial || body[field] !== undefined) {
      const value = cleanSiteText(body[field], 1000);
      if (!validHttpsUrl(value)) throw Object.assign(new Error(field === 'image_url' ? 'Image URL must use HTTPS.' : 'Link URL must use HTTPS.'), { statusCode: 400 });
      out[field] = value || null;
    }
  }
  if (!partial || body.cta_label !== undefined) out.cta_label = cleanSiteText(body.cta_label, 80) || null;
  if (!partial || body.placement !== undefined) { const value = body.placement || 'banner'; if (!placements.includes(value)) throw Object.assign(new Error('Choose a valid placement.'), { statusCode: 400 }); out.placement = value; }
  for (const field of ['starts_at','ends_at']) {
    if (!partial || body[field] !== undefined) {
      const value = body[field] ? new Date(body[field]) : null;
      if (body[field] && Number.isNaN(value.getTime())) throw Object.assign(new Error('Enter valid start and end dates.'), { statusCode: 400 });
      out[field] = value ? value.toISOString() : (field === 'starts_at' ? new Date().toISOString() : null);
    }
  }
  if (out.starts_at && out.ends_at && new Date(out.ends_at) <= new Date(out.starts_at)) throw Object.assign(new Error('End date must be after start date.'), { statusCode: 400 });
  if (!partial || body.is_published !== undefined) out.is_published = body.is_published === true;

  if (adminId && !partial) out.created_by = adminId;
  out.updated_at = new Date().toISOString();
  return out;
}
async function handlePublicSiteContent(request, response) {
  if (request.method !== 'GET') { jsonResponse(response, 405, { error: 'Method Not Allowed' }); return true; }
  if (!supabaseServiceRoleKey) { jsonResponse(response, 503, { error: 'Site content is temporarily unavailable.' }); return true; }
  const result = await supabaseRequest(serviceToken(), 'rest/v1/site_announcements?select=id,kind,title,body,image_url,cta_label,cta_url,placement,starts_at,ends_at&is_published=eq.true&order=created_at.desc&limit=100', { timeoutMs: 12000 });
  if (!result.ok) {
    const detail = await result.text().catch(() => '');
    console.warn('[site-content] Public query failed', { status: result.status, detail: String(detail || '').slice(0, 300) });
    jsonResponse(response, 502, { error: 'Site content could not be loaded.' }); return true;
  }
  const now = Date.now();
  const rows = await result.json();
  const items = (Array.isArray(rows) ? rows : []).filter(item => {
    const starts = item.starts_at ? new Date(item.starts_at).getTime() : 0;
    const ends = item.ends_at ? new Date(item.ends_at).getTime() : null;
    return starts <= now && (ends === null || ends > now);
  }).slice(0, 30);
  jsonResponse(response, 200, { items });
  return true;
}
async function handlePublicSiteSettings(request, response) {
  if (request.method !== 'GET') { jsonResponse(response, 405, { error:'Method Not Allowed' }); return true; }
  if (!supabaseServiceRoleKey) { jsonResponse(response, 200, { settings:{ telegram_url:'' } }); return true; }
  // Only Telegram contact details are stored and exposed.
  const result = await supabaseRequest(serviceToken(), 'rest/v1/site_public_settings?select=telegram_url&id=eq.true&limit=1', { timeoutMs:12000 });
  if (!result.ok) { jsonResponse(response, 200, { settings:{ telegram_url:'' } }); return true; }
  const row = (await result.json())?.[0] || {};
  const stored=String(row.telegram_url||'');
  const valid=/^https:\/\/t\.me\/[A-Za-z0-9_]{5,32}\/?$/.test(stored) ? stored.replace(/\/$/,'') : '';
  jsonResponse(response, 200, { settings:{ telegram_url:valid } });
  return true;
}
async function handleAdminSiteSettings(request, response) {
  const admin = await requireAdmin(request);
  if (!admin) { jsonResponse(response, 403, { error:'Administrator role is required.' }); return true; }
  if (!supabaseServiceRoleKey) { jsonResponse(response, 503, { error:'Public contact settings are unavailable.' }); return true; }
  const token = serviceToken();
  if (request.method === 'GET') {
    const result = await supabaseRequest(token, 'rest/v1/site_public_settings?select=telegram_url&id=eq.true&limit=1', { timeoutMs:12000 });
    if (!result.ok) { jsonResponse(response, 502, { error:'Telegram settings could not be loaded.' }); return true; }
    const row=(await result.json())?.[0]||{};
    const stored=String(row.telegram_url||'');
    const valid=/^https:\/\/t\.me\/[A-Za-z0-9_]{5,32}\/?$/.test(stored) ? stored.replace(/\/$/,'') : '';
    jsonResponse(response,200,{settings:{telegram_url:valid}});return true;
  }
  if (request.method === 'PATCH') {
    try {
      const body=await readJson(request,4096);
      const raw=cleanSiteText(body.telegram_url,300);
      let telegram='';
      if (raw) {
        let parsed;
        try { parsed=new URL(raw); } catch { throw Object.assign(new Error('Enter a valid Telegram link such as https://t.me/YourChannel.'),{statusCode:400}); }
        if (parsed.protocol!=='https:' || parsed.hostname.toLowerCase()!=='t.me' || parsed.username || parsed.password || !/^\/[A-Za-z0-9_]{5,32}\/?$/.test(parsed.pathname) || parsed.hash || parsed.search) {
          throw Object.assign(new Error('Use a Telegram link in this format: https://t.me/YourChannel.'),{statusCode:400});
        }
        telegram='https://t.me/'+parsed.pathname.split('/').filter(Boolean)[0];
      }
      const payload={id:true,telegram_url:telegram,updated_at:new Date().toISOString(),updated_by:admin.id};
      const result=await supabaseRequest(token,'rest/v1/site_public_settings?on_conflict=id',{method:'POST',prefer:'resolution=merge-duplicates,return=representation',body:payload,timeoutMs:12000});
      if(!result.ok){jsonResponse(response,502,{error:'Telegram link could not be saved.'});return true;}
      const auditLogged=await writeCentralAdminAudit(admin,'update','site_settings',null,{setting:'telegram_url'});jsonResponse(response,200,{settings:{telegram_url:telegram},auditLogged});return true;
    } catch(error) { jsonResponse(response,error.statusCode||400,{error:error.message||'Invalid Telegram link.'});return true; }
  }
  jsonResponse(response,405,{error:'Method Not Allowed'});return true;
}

async function resolveSoftwareRequestProduct(admin, row, requestId) {
  if (!row || row.request_type !== 'software_requirement') return null;
  let productId = String(row.software_product_id || '').trim();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(productId)) {
    const match = String(row.body || '').match(/(?:^|\\n)Product ID:\\s*([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\\b/i);
    productId = match ? match[1] : '';
  }
  if (!productId) return null;
  const productResult = await supabaseRequest(admin.token, 'rest/v1/software_products?id=eq.' + encodeURIComponent(productId) + '&select=id&limit=1', { timeoutMs: 12000 });
  if (!productResult.ok || !(await productResult.json())?.length) return null;
  if (String(row.software_product_id || '') !== productId) {
    const repaired = await supabaseRequest(admin.token, 'rest/v1/forum_customer_requests?id=eq.' + encodeURIComponent(requestId), {
      method: 'PATCH', prefer: 'return=minimal',
      body: { software_product_id: productId, software_status: ['not_applicable',''].includes(String(row.software_status || '')) ? 'requested' : row.software_status, updated_at: new Date().toISOString() },
      timeoutMs: 12000
    });
    if (!repaired.ok) return null;
  }
  return productId;
}

async function handleAdminCreateSoftwarePaymentLink(request, response) {
  if (request.method !== 'POST') { jsonResponse(response, 405, { error: 'Method Not Allowed' }); return true; }
  let creationLockKey = '';
  let creationLockAcquired = false;
  try {
    const admin = await requireAdmin(request);
    if (!admin) { jsonResponse(response, 403, { error: 'Administrator role is required.' }); return true; }
    if (!hasRazorpayConfig()) { jsonResponse(response, 503, { error: 'Razorpay is not configured. Configure live/test keys on the server first.' }); return true; }
    const body = await readJson(request);
    const requestId = String(body?.requestId || '');
    const rupees = Number(body?.amountRupees);
    if (!/^[0-9a-f-]{36}$/i.test(requestId)) { jsonResponse(response, 400, { error: 'Invalid software request reference.' }); return true; }
    creationLockKey = 'software:' + requestId;
    if (paymentLinkCreationLocks.has(creationLockKey)) {
      jsonResponse(response, 409, { error: 'A software payment link is already being created for this request. Wait a moment and refresh.' });
      return true;
    }
    paymentLinkCreationLocks.add(creationLockKey);
    creationLockAcquired = true;
    if (!Number.isFinite(rupees) || rupees <= 0 || !Number.isSafeInteger(Math.round(rupees * 100))) { jsonResponse(response, 400, { error: 'Enter a valid price greater than zero.' }); return true; }
    const amountPaise = Math.round(rupees * 100);
    const loaded = await supabaseRequest(admin.token, 'rest/v1/forum_customer_requests?id=eq.'+encodeURIComponent(requestId)+'&select=id,title,body,request_type,software_product_id,software_status,quoted_price_paise,software_payment_link,software_payment_link_id,user_id,admin_reply&limit=1', { timeoutMs: 12000 });
    if (!loaded.ok) { jsonResponse(response, 502, { error: 'Software request could not be loaded.' }); return true; }
    const rows = await loaded.json(); const row = rows?.[0];
    if (!row || row.request_type !== 'software_requirement') { jsonResponse(response, 404, { error: 'Software customer request was not found. Refresh the customer request list and retry.' }); return true; }
    if (['paid','delivered','cancelled'].includes(String(row.software_status || '').toLowerCase())) { jsonResponse(response, 409, { error: 'A payment link cannot be generated for this request status.' }); return true; }
    if (row.software_payment_link_id) {
      const previousLink = await razorpayApi('payment_links/' + encodeURIComponent(row.software_payment_link_id));
      const previousStatus = String(previousLink?.status || '').toLowerCase();
      if (!['expired', 'cancelled'].includes(previousStatus)) {
        jsonResponse(response, 409, { error: previousStatus === 'paid' ? 'Razorpay reports this payment link as paid. Wait for automatic verification; do not create another link.' : 'An active Razorpay payment link already exists. Use the existing link or wait until it expires before creating another.' });
        return true;
      }
    }
    const link = await razorpayApi('payment_links', { method:'POST', body:{
      amount: amountPaise, currency:'INR', accept_partial:false,
      description: String(row.title || 'Software purchase').slice(0,240),
      reference_id: requestId.replace(/-/g,'').slice(0,40),
      reminder_enable:true, notes:{ request_id:requestId, software_product_id:String(row.software_product_id || ''), type:'software_purchase' }
    }});
    const paymentUrl=String(link?.short_url || link?.url || '').trim();
    let parsed; try { parsed=new URL(paymentUrl); } catch { parsed=null; }
    if (!parsed || parsed.protocol!=='https:' || !/(?:^|\.)(?:rzp\.io|razorpay\.com)$/i.test(parsed.hostname) || parsed.username || parsed.password) {
      jsonResponse(response, 502, { error:'Razorpay returned an invalid payment link.' }); return true;
    }
    const paymentLinkId=String(link?.id||''); if(!/^plink_[A-Za-z0-9]+$/.test(paymentLinkId)){jsonResponse(response,502,{error:'Razorpay did not return a valid payment-link reference.'});return true;} const paymentMessage='Your software quote is ready. Use the secure Razorpay Pay now link in My Account → Your orders to complete payment: '+paymentUrl; const priorReply=String(row.admin_reply||'').trim(); const patch={ quoted_price_paise:amountPaise, software_payment_link:paymentUrl, software_payment_link_id:paymentLinkId, software_status:'awaiting_payment', status:'waiting_for_customer', admin_reply:paymentMessage, updated_at:new Date().toISOString() };
    const saved=await supabaseRequest(admin.token,'rest/v1/forum_customer_requests?id=eq.'+encodeURIComponent(requestId)+'&select=id,quoted_price_paise,software_payment_link,software_status,status',{method:'PATCH',prefer:'return=representation',body:patch,timeoutMs:12000});
    if(!saved.ok){await cancelUnattachedRazorpayPaymentLink(paymentLinkId);jsonResponse(response,502,{error:'Payment link was created, but could not be saved to the request. The new Razorpay link was cancelled where possible.'});return true;}
    const savedRows=await saved.json();
    if(!Array.isArray(savedRows)||savedRows.length!==1||savedRows[0]?.software_payment_link_id!==paymentLinkId){
      await cancelUnattachedRazorpayPaymentLink(paymentLinkId);
      jsonResponse(response,409,{error:'The software payment link was not attached to the request. The new Razorpay link was cancelled where possible; refresh before retrying.'});
      return true;
    }
    jsonResponse(response,200,{item:savedRows[0],paymentLink:paymentUrl});
  } catch(error) { jsonResponse(response,error.statusCode || (error.code==='RAZORPAY_UPSTREAM'?502:400),{error:error.message||'Could not create the software payment link.'}); }
  finally { if (creationLockKey) paymentLinkCreationLocks.delete(creationLockKey); }
  return true;
}


async function handleAdminVerifySoftwarePayment(request, response) {
  if (request.method !== 'POST') { jsonResponse(response, 405, { error: 'Method Not Allowed' }); return true; }
  try {
    const admin = await requireAdmin(request);
    if (!admin) { jsonResponse(response, 403, { error: 'Administrator role is required.' }); return true; }
    if (!hasRazorpayConfig()) { jsonResponse(response, 503, { error: 'Razorpay is not configured.' }); return true; }
    const body = await readJson(request);
    const requestId = String(body?.requestId || '');
    if (!/^[0-9a-f-]{36}$/i.test(requestId)) { jsonResponse(response, 400, { error: 'Invalid software request reference.' }); return true; }
    const loaded = await supabaseRequest(admin.token, 'rest/v1/forum_customer_requests?id=eq.'+encodeURIComponent(requestId)+'&select=id,body,request_type,software_product_id,software_status,quoted_price_paise,software_payment_link_id&limit=1', { timeoutMs: 12000 });
    if (!loaded.ok) { jsonResponse(response, 502, { error: 'Software request could not be loaded.' }); return true; }
    const row = (await loaded.json())?.[0];
    if (!row || row.request_type !== 'software_requirement') { jsonResponse(response, 404, { error: 'Software customer request was not found.' }); return true; }
    if (!row.software_payment_link_id || !/^plink_[A-Za-z0-9]+$/.test(String(row.software_payment_link_id))) { jsonResponse(response, 409, { error: 'Create a new Razorpay payment link before verifying payment.' }); return true; }
    if (!(Number(row.quoted_price_paise) > 0)) { jsonResponse(response, 409, { error: 'A valid quoted amount is required.' }); return true; }
    if (String(row.software_status||'').toLowerCase()==='delivered') { jsonResponse(response, 200, { verified:true, alreadyVerified:true, status:row.software_status }); return true; }
    const link = await razorpayApi('payment_links/'+encodeURIComponent(row.software_payment_link_id));
    const expected = Number(row.quoted_price_paise);
    if (String(link?.status||'').toLowerCase() !== 'paid' || Number(link?.amount) !== expected || Number(link?.amount_paid) !== expected) {
      jsonResponse(response, 409, { error: 'Razorpay does not confirm full payment for the quoted amount yet.', paymentStatus:String(link?.status||'unknown') }); return true;
    }
    const patch = { software_status:'paid', status:'in_review', software_payment_verified_at:new Date().toISOString(), admin_reply:'Payment received and verified by Razorpay. We will prepare your software and add the secure download here.', updated_at:new Date().toISOString() };
    const saved = await supabaseRequest(admin.token, 'rest/v1/forum_customer_requests?id=eq.'+encodeURIComponent(requestId)+'&select=id,software_status,status,quoted_price_paise', { method:'PATCH', prefer:'return=representation', body:patch, timeoutMs:12000 });
    if (!saved.ok) { jsonResponse(response, 502, { error: 'Payment was verified by Razorpay, but the request status could not be saved. Refresh and retry verification.' }); return true; }
    jsonResponse(response, 200, { verified:true, item:(await saved.json())?.[0]||null });
  } catch(error) { jsonResponse(response,error.statusCode||(error.code==='RAZORPAY_UPSTREAM'?502:400),{error:error.message||'Could not verify software payment.'}); }
  return true;
}

async function handleCustomerSoftwareRequestNotification(request, response) {
  if (request.method !== 'POST') { jsonResponse(response, 405, { error: 'Method Not Allowed' }); return true; }
  try {
    const customer = await requireCustomer(request);
    if (!customer) { jsonResponse(response, 401, { error: 'Please sign in to submit a software request.' }); return true; }
    const body = await readJson(request);
    const requestId = String(body?.requestId || '');
    if (!/^[0-9a-f-]{36}$/i.test(requestId)) { jsonResponse(response, 400, { error: 'Invalid software request reference.' }); return true; }
    if (!supabaseServiceRoleKey) { jsonResponse(response, 503, { error: 'Request saved, but admin notification could not be checked.' }); return true; }
    const loaded = await supabaseRequest(serviceToken(), 'rest/v1/forum_customer_requests?id=eq.' + encodeURIComponent(requestId) + '&select=id,user_id,request_type,title,body,software_product_id,created_at&limit=1', { timeoutMs: 12000 });
    if (!loaded.ok) { jsonResponse(response, 502, { error: 'Request saved, but admin notification could not be prepared.' }); return true; }
    const row = (await loaded.json())?.[0];
    if (!row || row.user_id !== customer.id || row.request_type !== 'software_requirement' || !row.software_product_id) {
      jsonResponse(response, 404, { error: 'Software request not found.' }); return true;
    }
    if (!hasTelegramConfig()) { jsonResponse(response, 200, { ok: true, telegramConfigured: false, telegramSent: false }); return true; }
    const alertLines = ['New Software Request', 'Request: ' + String(row.id).slice(0, 8), 'Customer: ' + String(customer.user?.email || 'N/A'), 'Software: ' + String(row.title || 'Software request').slice(0, 180), 'Details: ' + String(row.body || '').replace(/\s+/g, ' ').slice(0, 700), 'Admin: ' + (process.env.PUBLIC_APP_URL || 'https://ecufileservice.in').replace(/\/$/, '') + '/admin.html'];
    try {
      const telegramSent = await sendTelegramAdminMessage(alertLines.join('\n'));
      jsonResponse(response, 200, { ok: true, telegramConfigured: true, telegramSent });
    } catch (error) {
      console.error('[software-request] Telegram alert failed', { requestId: row.id, message: String(error.message || 'Telegram failed').slice(0, 200) });
      jsonResponse(response, 200, { ok: true, telegramConfigured: true, telegramSent: false });
    }
    return true;
  } catch (error) {
    jsonResponse(response, error.statusCode || 500, { error: error.message || 'Admin notification could not be sent.' });
    return true;
  }
}

async function handleCustomerSoftwareDownload(request, response) {
  if (request.method !== 'POST') { jsonResponse(response, 405, { error: 'Method Not Allowed' }); return true; }
  try {
    const customer = await requireCustomer(request);
    if (!customer) { jsonResponse(response, 401, { error: 'Please sign in to download your software.' }); return true; }
    const body = await readJson(request);
    const requestId = String(body?.requestId || '');
    if (!/^[0-9a-f-]{36}$/i.test(requestId)) { jsonResponse(response, 400, { error: 'Invalid software request reference.' }); return true; }
    if (!supabaseServiceRoleKey) { jsonResponse(response, 503, { error: 'Secure software delivery is temporarily unavailable.' }); return true; }
    const loaded = await supabaseRequest(serviceToken(), 'rest/v1/forum_customer_requests?id=eq.'+encodeURIComponent(requestId)+'&select=id,user_id,request_type,software_product_id,software_status,software_delivery_path,software_delivery_name&limit=1', { timeoutMs: 12000 });
    if (!loaded.ok) { jsonResponse(response, 502, { error: 'Could not verify software delivery. Please retry.' }); return true; }
    const row = (await loaded.json())?.[0];
    if (!row || row.user_id !== customer.id || row.request_type !== 'software_requirement' || !row.software_product_id) { jsonResponse(response, 404, { error: 'Software delivery not found.' }); return true; }
    if (String(row.software_status || '').toLowerCase() !== 'delivered' || !row.software_delivery_path) { jsonResponse(response, 403, { error: 'Payment verification and software delivery must be completed before download.' }); return true; }
    const objectPath = String(row.software_delivery_path);
    if (!objectPath.startsWith('software-deliveries/'+requestId+'/') || objectPath.includes('..') || objectPath.startsWith('/') || objectPath.includes(String.fromCharCode(92))) { jsonResponse(response, 409, { error: 'The saved software delivery path is invalid.' }); return true; }
    const signed = await supabaseRequest(serviceToken(), 'storage/v1/object/sign/private-ecu-files/'+objectPath.split('/').map(encodeURIComponent).join('/'), { method:'POST', body:{ expiresIn:60 }, timeoutMs:12000 });
    if (!signed.ok) { jsonResponse(response, 502, { error: 'The private software file could not be prepared for download.' }); return true; }
    const data = await signed.json();
    const signedPath = String(data?.signedURL || data?.signedUrl || '');
    if (!signedPath.startsWith('/object/sign/') && !signedPath.startsWith('http')) { jsonResponse(response, 502, { error: 'Storage returned an invalid secure download link.' }); return true; }
    const downloadUrl = signedPath.startsWith('http') ? signedPath : supabaseUrl+'/storage/v1'+(signedPath.startsWith('/')?signedPath:'/'+signedPath);
    let parsed; try { parsed = new URL(downloadUrl); } catch { parsed = null; }
    if (!parsed || parsed.origin !== new URL(supabaseUrl).origin || !parsed.pathname.includes('/object/sign/')) { jsonResponse(response, 502, { error: 'Storage returned an unsafe download link.' }); return true; }
    jsonResponse(response, 200, { downloadUrl, fileName: String(row.software_delivery_name || 'software-file.bin').slice(0,255) });
  } catch (error) { jsonResponse(response, error.statusCode || 400, { error: error.message || 'Secure software download failed.' }); }
  return true;
}

async function handleAdminSiteContent(request, response) {
  const admin = await requireAdmin(request);
  if (!admin) { jsonResponse(response, 403, { error: 'Administrator role is required.' }); return true; }
  if (!supabaseServiceRoleKey) { jsonResponse(response, 503, { error: 'Site content management is unavailable.' }); return true; }
  const token = serviceToken();
  if (request.method === 'GET') {
    const result = await supabaseRequest(token, 'rest/v1/site_announcements?select=*&order=created_at.desc&limit=100', { timeoutMs: 12000 });
    if (!result.ok) { jsonResponse(response, 502, { error: 'Site content could not be loaded.' }); return true; }
    jsonResponse(response, 200, { items: await result.json() }); return true;
  }
  if (request.method === 'POST') {
    try {
      const body = await readJson(request, 8192);
      const payload = announcementPayload(body, admin.id);
      const result = await supabaseRequest(token, 'rest/v1/site_announcements?select=*', { method:'POST', prefer:'return=representation', body:payload, timeoutMs:12000 });
      if (!result.ok) { jsonResponse(response, 502, { error:'Announcement could not be saved.' }); return true; }
      const item=(await result.json())?.[0]||null;const auditLogged=item?await writeCentralAdminAudit(admin,'create','site_announcement',item.id,{kind:item.kind,is_published:item.is_published===true}):false;jsonResponse(response,201,{item,auditLogged});return true;
    } catch (error) { jsonResponse(response, error.statusCode || 400, { error:error.message || 'Invalid content.' }); return true; }
  }
  if (request.method === 'DELETE') {
    try {
      const body = await readJson(request, 2048);
      const id = String(body.id || '');
      if (!/^[0-9a-f-]{36}$/i.test(id)) { jsonResponse(response, 400, { error:'Invalid content reference.' }); return true; }
      const result = await supabaseRequest(token, 'rest/v1/site_announcements?id=eq.'+encodeURIComponent(id)+'&select=id', { method:'DELETE', prefer:'return=representation', timeoutMs:12000 });
      if (!result.ok) { jsonResponse(response, 502, { error:'Announcement could not be deleted.' }); return true; }
      const rows = await result.json();
      if (!rows || !rows.length) { jsonResponse(response, 404, { error:'Announcement not found.' }); return true; }
      const auditLogged=await writeCentralAdminAudit(admin,'delete','site_announcement',id,{content_area:'announcements_offers_ads'});jsonResponse(response,200,{deleted:true,auditLogged});return true;
    } catch (error) { jsonResponse(response, error.statusCode || 400, { error:error.message || 'Announcement could not be deleted.' }); return true; }
  }
  if (request.method === 'PATCH') {
    try {
      const body = await readJson(request, 8192);
      const id = String(body.id || '');
      if (!/^[0-9a-f-]{36}$/i.test(id)) { jsonResponse(response, 400, { error:'Invalid content reference.' }); return true; }
      const payload = announcementPayload(body, admin.id, true);
      const result = await supabaseRequest(token, 'rest/v1/site_announcements?id=eq.'+encodeURIComponent(id)+'&select=*', { method:'PATCH', prefer:'return=representation', body:payload, timeoutMs:12000 });
      if (!result.ok) { jsonResponse(response, 502, { error:'Announcement could not be updated.' }); return true; }
      const rows = await result.json();
      if (!rows?.length) { jsonResponse(response, 404, { error:'Announcement not found.' }); return true; }
      const auditLogged=await writeCentralAdminAudit(admin,'update','site_announcement',id,{fields:Object.keys(payload),is_published:rows[0].is_published===true});jsonResponse(response,200,{item:rows[0],auditLogged});return true;
    } catch (error) { jsonResponse(response, error.statusCode || 400, { error:error.message || 'Invalid content.' }); return true; }
  }
  jsonResponse(response, 405, { error:'Method Not Allowed' }); return true;
}
async function handleAdvertisingInquiry(request, response) {
  if (request.method !== 'POST') { jsonResponse(response, 405, { error:'Method Not Allowed' }); return true; }
  if (!supabaseServiceRoleKey) { jsonResponse(response, 503, { error:'Advertising enquiries are temporarily unavailable.' }); return true; }
  const forwardedFor = String(request.headers['x-forwarded-for'] || '').split(',').map(value => value.trim()).filter(Boolean);
  const ip = String(forwardedFor.length ? forwardedFor[forwardedFor.length - 1] : (request.socket?.remoteAddress || 'unknown')).slice(0, 80);
  const now = Date.now();
  const recent = advertisingSubmitAttempts.get(ip) || [];
  const allowed = recent.filter(t => now - t < 60 * 60 * 1000);
  if (allowed.length >= 5) { jsonResponse(response, 429, { error:'Too many enquiries from this connection. Please try again later.' }); return true; }
  try {
    const body = await readJson(request, 8192);
    if (cleanSiteText(body.website_trap, 100)) { jsonResponse(response, 202, { ok:true }); return true; }
    const item = {
      business_name:cleanSiteText(body.businessName,160), contact_name:cleanSiteText(body.contactName,120),
      email:cleanSiteText(body.email,254).toLowerCase(), phone:cleanSiteText(body.phone,40),
      website:cleanSiteText(body.website,500) || null, ad_type:body.adType, message:cleanSiteText(body.message,2000)
    };
    if (item.business_name.length < 1 || item.contact_name.length < 1 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(item.email) || item.phone.length < 5 || item.message.length < 10 || !['banner','offer','sponsorship','other'].includes(item.ad_type) || !validHttpsUrl(item.website)) {
      jsonResponse(response, 400, { error:'Please complete the required fields and use HTTPS for a website link.' }); return true;
    }
    const result = await supabaseRequest(serviceToken(), 'rest/v1/advertising_inquiries', { method:'POST', prefer:'return=minimal', body:item, timeoutMs:12000 });
    if (!result.ok) { jsonResponse(response, 502, { error:'Your enquiry could not be saved. Please try again later.' }); return true; }
    allowed.push(now); advertisingSubmitAttempts.set(ip, allowed);
    jsonResponse(response, 201, { ok:true, message:'Thank you. Your advertising enquiry has been received.' }); return true;
  } catch (error) { jsonResponse(response, error.statusCode || 400, { error:error.message || 'Enquiry could not be submitted.' }); return true; }
}
async function handleAdminAdvertisingInquiries(request, response) {
  const admin = await requireAdmin(request);
  if (!admin) { jsonResponse(response, 403, { error:'Administrator role is required.' }); return true; }
  if (!supabaseServiceRoleKey) { jsonResponse(response, 503, { error:'Advertising inbox is unavailable.' }); return true; }
  const token = serviceToken();
  if (request.method === 'GET') {
    const result = await supabaseRequest(token, 'rest/v1/advertising_inquiries?select=*&order=created_at.desc&limit=100', { timeoutMs:12000 });
    if (!result.ok) { jsonResponse(response, 502, { error:'Advertising enquiries could not be loaded.' }); return true; }
    jsonResponse(response, 200, { items:await result.json() }); return true;
  }
  if (request.method === 'DELETE') {
    const body = await readJson(request, 2048);
    const id = String(body.id || '');
    if (!/^[0-9a-f-]{36}$/i.test(id)) { jsonResponse(response, 400, { error:'Invalid enquiry reference.' }); return true; }
    const existing = await supabaseRequest(token, 'rest/v1/advertising_inquiries?id=eq.'+encodeURIComponent(id)+'&select=id,status&limit=1', { timeoutMs:12000 });
    if (!existing.ok) { jsonResponse(response, 502, { error:'Enquiry could not be checked before deletion.' }); return true; }
    const inquiry = (await existing.json())?.[0];
    if (!inquiry) { jsonResponse(response, 404, { error:'Enquiry not found.' }); return true; }
    const quotes = await supabaseRequest(token, 'rest/v1/advertising_quotes?inquiry_id=eq.'+encodeURIComponent(id)+'&select=id&limit=1', { timeoutMs:12000 });
    if (!quotes.ok) { jsonResponse(response, 502, { error:'Quote/payment history could not be checked; enquiry was not deleted.' }); return true; }
    if ((await quotes.json()).length) { jsonResponse(response, 409, { error:'This enquiry has quote or payment history. Set its status to Closed instead; financial records are retained.' }); return true; }
    const removed = await supabaseRequest(token, 'rest/v1/advertising_inquiries?id=eq.'+encodeURIComponent(id)+'&select=id', { method:'DELETE', prefer:'return=representation', timeoutMs:12000 });
    if (!removed.ok) { jsonResponse(response, 502, { error:'Enquiry could not be deleted.' }); return true; }
    if (!(await removed.json())?.length) { jsonResponse(response, 404, { error:'Enquiry not found.' }); return true; }
    jsonResponse(response, 200, { deleted:true }); return true;
  }
  if (request.method === 'PATCH') {
    const body = await readJson(request, 4096);
    if (!/^[0-9a-f-]{36}$/i.test(String(body.id || '')) || !['new','contacted','approved','declined','closed'].includes(body.status)) { jsonResponse(response, 400, { error:'Invalid enquiry reference or status.' }); return true; }
    const result = await supabaseRequest(token, 'rest/v1/advertising_inquiries?id=eq.'+encodeURIComponent(body.id)+'&select=id,status', { method:'PATCH', prefer:'return=representation', body:{ status:body.status, updated_at:new Date().toISOString() }, timeoutMs:12000 });
    if (!result.ok) { jsonResponse(response, 502, { error:'Enquiry status could not be updated.' }); return true; }
    const rows = await result.json();
    if (!rows?.length) { jsonResponse(response, 404, { error:'Enquiry not found.' }); return true; }
    jsonResponse(response, 200, { item:rows[0] }); return true;
  }
  jsonResponse(response, 405, { error:'Method Not Allowed' }); return true;
}


function advertisingTokenHash(token) {
  return crypto.createHash('sha256').update(String(token || '')).digest('hex');
}
async function findAdvertisingQuoteByToken(token) {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const digest = advertisingTokenHash(token);
  const result = await supabaseRequest(serviceToken(), 'rest/v1/advertising_quotes?select=id,inquiry_id,quote_version,status,amount_paise,currency,placement,starts_at,ends_at,expires_at,terms_snapshot,creative_requirements,acceptance_token_hash,issued_at,accepted_at,paid_at,created_at,updated_at&id=not.is.null&acceptance_token_hash=eq.' + encodeURIComponent(digest) + '&limit=1', { timeoutMs: 12000 });
  if (!result.ok) throw Object.assign(new Error('Advertising quote could not be loaded.'), { statusCode: 502 });
  return (await result.json())?.[0] || null;
}
function validAdvertisingQuoteInput(body) {
  const amountPaise = body?.amountPaise;
  const placement = body?.placement;
  const startsAt = new Date(body?.startsAt);
  const endsAt = new Date(body?.endsAt);
  const expiresAt = new Date(body?.expiresAt);
  const terms = cleanSiteText(body?.terms, 8000);
  const creativeRequirements = cleanSiteText(body?.creativeRequirements, 4000);
  if (!Number.isSafeInteger(amountPaise) || amountPaise < 1 || amountPaise > 100000000000) throw Object.assign(new Error('Enter a valid advertising quote amount in paise.'), { statusCode: 400 });
  if (!['banner','homepage','sidebar'].includes(placement)) throw Object.assign(new Error('Choose a valid advertising placement.'), { statusCode: 400 });
  if ([startsAt, endsAt, expiresAt].some(date => Number.isNaN(date.getTime())) || endsAt <= startsAt || expiresAt <= new Date()) throw Object.assign(new Error('Enter valid advertising start, end, and quote-expiry dates.'), { statusCode: 400 });
  if (!terms) throw Object.assign(new Error('Written quote terms are required.'), { statusCode: 400 });
  return { amount_paise: amountPaise, currency:'INR', placement, starts_at:startsAt.toISOString(), ends_at:endsAt.toISOString(), expires_at:expiresAt.toISOString(), terms_snapshot:terms, creative_requirements:creativeRequirements };
}
async function writeAdvertisingAudit(eventType, quoteId, paymentId, actorId, details = {}) {
  const result = await supabaseRequest(serviceToken(), 'rest/v1/advertising_payment_audit', { method:'POST', prefer:'return=minimal', body:{ event_type:eventType, quote_id:quoteId || null, payment_id:paymentId || null, actor_user_id:actorId || null, details }, timeoutMs:12000 });
  if (!result.ok) console.warn('[advertising] Audit insert failed', { eventType, status:result.status });
}
async function handleAdminAdvertisingQuotes(request, response) {
  const admin = await requireAdmin(request);
  if (!admin) { jsonResponse(response, 403, { error:'Administrator role is required.' }); return true; }
  if (!supabaseServiceRoleKey) { jsonResponse(response, 503, { error:'Advertising quote management is unavailable.' }); return true; }
  const token = serviceToken();
  if (request.method === 'GET') {
    const result = await supabaseRequest(token, 'rest/v1/advertising_quotes?select=id,inquiry_id,quote_version,status,amount_paise,currency,placement,starts_at,ends_at,expires_at,terms_snapshot,creative_requirements,issued_at,accepted_at,paid_at,created_by,created_at,updated_at,advertising_inquiries(business_name,contact_name,email,phone,ad_type),advertising_payments(id,status,provider_order_id,provider_payment_id,verified_at,amount_paise,currency,created_at)&order=created_at.desc&limit=100', { timeoutMs:12000 });
    if (!result.ok) { jsonResponse(response, 502, { error:'Advertising quotes could not be loaded.' }); return true; }
    jsonResponse(response, 200, { items:await result.json() }); return true;
  }
  if (request.method === 'POST') {
    try {
      const body = await readJson(request, 12000);
      const inquiryId = String(body?.inquiryId || '');
      if (!/^[0-9a-f-]{36}$/i.test(inquiryId)) { jsonResponse(response, 400, { error:'Select a valid advertiser enquiry.' }); return true; }
      const inquiryResult = await supabaseRequest(token, 'rest/v1/advertising_inquiries?select=id,business_name,contact_name,email&id=eq.' + encodeURIComponent(inquiryId) + '&limit=1', { timeoutMs:12000 });
      if (!inquiryResult.ok) { jsonResponse(response, 502, { error:'Advertiser enquiry could not be loaded.' }); return true; }
      const inquiry = (await inquiryResult.json())?.[0];
      if (!inquiry) { jsonResponse(response, 404, { error:'Advertiser enquiry not found.' }); return true; }
      const latestResult = await supabaseRequest(token, 'rest/v1/advertising_quotes?select=quote_version&inquiry_id=eq.' + encodeURIComponent(inquiryId) + '&order=quote_version.desc&limit=1', { timeoutMs:12000 });
      if (!latestResult.ok) { jsonResponse(response, 502, { error:'Quote version could not be determined safely.' }); return true; }
      const version = Number((await latestResult.json())?.[0]?.quote_version || 0) + 1;
      const payload = { inquiry_id:inquiryId, quote_version:version, ...validAdvertisingQuoteInput(body), status:'draft', created_by:admin.id };
      const result = await supabaseRequest(token, 'rest/v1/advertising_quotes?select=id,inquiry_id,quote_version,status,amount_paise,currency,placement,starts_at,ends_at,expires_at,terms_snapshot,creative_requirements,created_at', { method:'POST', prefer:'return=representation', body:payload, timeoutMs:12000 });
      if (!result.ok) { jsonResponse(response, result.status === 409 ? 409 : 502, { error:'Quote could not be saved. Refresh and retry; the enquiry may have changed.' }); return true; }
      const quote = (await result.json())?.[0];
      await writeAdvertisingAudit('quote_created', quote?.id, null, admin.id, { inquiry_id:inquiryId, quote_version:version });
      jsonResponse(response, 201, { item:quote, advertiser:{ businessName:inquiry.business_name, email:inquiry.email } }); return true;
    } catch (error) { jsonResponse(response, error.statusCode || 400, { error:error.message || 'Invalid advertising quote.' }); return true; }
  }
  if (request.method === 'PATCH') {
    try {
      const body = await readJson(request, 12000);
      const id = String(body?.id || '');
      if (!/^[0-9a-f-]{36}$/i.test(id)) { jsonResponse(response, 400, { error:'Invalid quote reference.' }); return true; }
      const currentResult = await supabaseRequest(token, 'rest/v1/advertising_quotes?select=id,status&id=eq.' + encodeURIComponent(id) + '&limit=1'.replace(' ', ''), { timeoutMs:12000 });
      if (!currentResult.ok) { jsonResponse(response, 502, { error:'Quote could not be loaded.' }); return true; }
      const current = (await currentResult.json())?.[0];
      if (!current) { jsonResponse(response, 404, { error:'Quote not found.' }); return true; }
      if (body.action === 'issue') {
        if (current.status !== 'draft') { jsonResponse(response, 409, { error:'Only a draft quote can be issued.' }); return true; }
        if (!hasResendConfig()) { jsonResponse(response, 503, { error:'Quote email delivery is not configured. The quote remains a draft.' }); return true; }
        const quoteResult = await supabaseRequest(token, 'rest/v1/advertising_quotes?select=*&id=eq.' + encodeURIComponent(id) + '&limit=1', { timeoutMs:12000 });
        if (!quoteResult.ok) { jsonResponse(response, 502, { error:'Quote could not be loaded for issuing.' }); return true; }
        const quote = (await quoteResult.json())?.[0];
        if (!quote) { jsonResponse(response, 404, { error:'Quote not found.' }); return true; }
        const inquiryResult = await supabaseRequest(token, 'rest/v1/advertising_inquiries?select=business_name,email&id=eq.' + encodeURIComponent(quote.inquiry_id) + '&limit=1', { timeoutMs:12000 });
        const inquiry = (await inquiryResult.json())?.[0];
        if (!quote || !inquiry?.email) { jsonResponse(response, 409, { error:'A valid advertiser email is required before issuing the quote.' }); return true; }
        const rawToken = crypto.randomBytes(32).toString('base64url');
        const digest = advertisingTokenHash(rawToken);
        const issuedAt = new Date().toISOString();
        const update = await supabaseRequest(token, 'rest/v1/advertising_quotes?id=eq.' + encodeURIComponent(id) + '&status=eq.draft&select=id,status', { method:'PATCH', prefer:'return=representation', body:{ status:'issued', acceptance_token_hash:digest, issued_at:issuedAt, updated_at:issuedAt }, timeoutMs:12000 });
        if (!update.ok || !(await update.json())?.length) { jsonResponse(response, 409, { error:'Quote changed while issuing. Refresh and retry.' }); return true; }
        const quoteUrl = 'https://ecufileservice.in/advertising-quote.html#' + rawToken;
        const htmlEscape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
        const emailBody = { from:emailFrom, to:[inquiry.email], subject:'Advertising quote from ECU File Service India', html:'<p>Hello '+htmlEscape(inquiry.business_name)+',</p><p>Your advertising quote is ready for review.</p><p><strong>Amount:</strong> ₹'+(Number(quote.amount_paise)/100).toFixed(2)+' INR<br><strong>Placement:</strong> '+htmlEscape(quote.placement)+'<br><strong>Schedule:</strong> '+htmlEscape(quote.starts_at)+' to '+htmlEscape(quote.ends_at)+'<br><strong>Quote expiry:</strong> '+htmlEscape(quote.expires_at)+'</p><p><a href="'+quoteUrl+'">Review quote and accept</a></p><p>'+htmlEscape(quote.terms_snapshot)+'</p><p>Payment does not automatically publish the advertisement; creative approval is separate.</p>' };
        let mail;
        try { mail = await requestHttps('https://api.resend.com/emails', { method:'POST', headers:{ Authorization:'Bearer '+resendApiKey, 'Content-Type':'application/json' }, body:JSON.stringify(emailBody), timeoutMs:15000 }); }
        catch { mail = null; }
        if (!mail?.ok) {
          await supabaseRequest(token, 'rest/v1/advertising_quotes?id=eq.'+encodeURIComponent(id)+'&status=eq.issued', { method:'PATCH', prefer:'return=minimal', body:{ status:'draft', acceptance_token_hash:null, issued_at:null, updated_at:new Date().toISOString() }, timeoutMs:12000 }).catch(()=>{});
          jsonResponse(response, 502, { error:'Quote email could not be delivered. The quote was returned to draft.' }); return true;
        }
        await writeAdvertisingAudit('quote_issued', id, null, admin.id, { quote_version:quote.quote_version });
        jsonResponse(response, 200, { ok:true, status:'issued' }); return true;
      }
      if (body.action === 'decline' && ['draft','issued'].includes(current.status)) {
        const result = await supabaseRequest(token, 'rest/v1/advertising_quotes?id=eq.'+encodeURIComponent(id)+'&status=in.(draft,issued)&select=id,status', { method:'PATCH', prefer:'return=representation', body:{ status:'declined', updated_at:new Date().toISOString() }, timeoutMs:12000 });
        const rows = await result.json().catch(()=>[]);
        if (!result.ok || !rows?.length) { jsonResponse(response, 409, { error:'Quote could not be declined.' }); return true; }
        await writeAdvertisingAudit('quote_declined', id, null, admin.id);
        jsonResponse(response, 200, { item:rows[0] }); return true;
      }
      jsonResponse(response, 400, { error:'Unsupported quote action.' }); return true;
    } catch (error) { jsonResponse(response, error.statusCode || 400, { error:error.message || 'Quote action failed.' }); return true; }
  }
  jsonResponse(response, 405, { error:'Method Not Allowed' }); return true;
}
async function handlePublicAdvertisingQuote(request, response) {
  if (request.method !== 'POST') { jsonResponse(response, 405, { error:'Method Not Allowed' }); return true; }
  if (!supabaseServiceRoleKey) { jsonResponse(response, 503, { error:'Advertising quotes are temporarily unavailable.' }); return true; }
  try {
    const body = await readJson(request, 4096);
    const token = String(body?.token || '');
    const quote = await findAdvertisingQuoteByToken(token);
    if (!quote || (new Date(quote.expires_at).getTime() <= Date.now() && !['payment_pending','paid'].includes(quote.status)) || ['declined','expired','cancelled','payment_failed'].includes(quote.status)) { jsonResponse(response, 404, { error:'This quote is unavailable or has expired.' }); return true; }
    const inquiryResult = await supabaseRequest(serviceToken(), 'rest/v1/advertising_inquiries?select=business_name&id=eq.'+encodeURIComponent(quote.inquiry_id)+'&limit=1', { timeoutMs:12000 });
    const inquiry = inquiryResult.ok ? (await inquiryResult.json())?.[0] : null;
    const publicQuote = { id:quote.id, version:quote.quote_version, status:quote.status, amountPaise:quote.amount_paise, currency:quote.currency, placement:quote.placement, startsAt:quote.starts_at, endsAt:quote.ends_at, expiresAt:quote.expires_at, terms:quote.terms_snapshot, creativeRequirements:quote.creative_requirements, businessName:inquiry?.business_name || 'Advertiser' };
    if (body.action === 'view') { jsonResponse(response, 200, { quote:publicQuote }); return true; }
    if (body.action !== 'accept') { jsonResponse(response, 400, { error:'Unsupported quote action.' }); return true; }
    if (quote.status === 'accepted' || quote.status === 'payment_pending' || quote.status === 'paid') { jsonResponse(response, 200, { status:quote.status }); return true; }
    if (quote.status !== 'issued') { jsonResponse(response, 409, { error:'This quote cannot be accepted in its current state.' }); return true; }
    const result = await supabaseRequest(serviceToken(), 'rest/v1/advertising_quotes?id=eq.'+encodeURIComponent(quote.id)+'&status=eq.issued&expires_at=gt.'+encodeURIComponent(new Date().toISOString())+'&select=id,status', { method:'PATCH', prefer:'return=representation', body:{ status:'accepted', accepted_at:new Date().toISOString(), updated_at:new Date().toISOString() }, timeoutMs:12000 });
    const rows = result.ok ? await result.json() : [];
    if (!rows?.length) { jsonResponse(response, 409, { error:'Quote changed or expired before acceptance. Refresh the quote.' }); return true; }
    await writeAdvertisingAudit('quote_accepted', quote.id, null, null, { quote_version:quote.quote_version });
    jsonResponse(response, 200, { status:'accepted' }); return true;
  } catch (error) { jsonResponse(response, error.statusCode || 400, { error:error.message || 'Advertising quote request failed.' }); return true; }
}
async function handleCreateAdvertisingPayment(request, response) {
  if (request.method !== 'POST') { jsonResponse(response, 405, { error:'Method Not Allowed' }); return true; }
  if (!supabaseServiceRoleKey || !hasRazorpayConfig()) { jsonResponse(response, 503, { error:'Advertising payments are temporarily unavailable.' }); return true; }
  try {
    const body = await readJson(request, 4096);
    const quote = await findAdvertisingQuoteByToken(String(body?.token || ''));
    if (!quote) { jsonResponse(response, 404, { error:'This quote is unavailable or has expired.' }); return true; }
    if (quote.status === 'paid') { jsonResponse(response, 200, { status:'paid' }); return true; }
    const quoteExpired = new Date(quote.expires_at).getTime() <= Date.now();
    if (quoteExpired && quote.status !== 'payment_pending') { jsonResponse(response, 410, { error:'This quote has expired. Contact ECU File Service India for a renewed quote.' }); return true; }
    if (!['accepted','payment_pending'].includes(quote.status)) { jsonResponse(response, 409, { error:'Accept the valid quote before starting payment.' }); return true; }
    const token = serviceToken();
    const existingResult = await supabaseRequest(token, 'rest/v1/advertising_payments?select=id,status,amount_paise,currency,provider_order_id,provider_payment_id,created_at&id=not.is.null&quote_id=eq.'+encodeURIComponent(quote.id)+'&status=in.(creating,created,authorized,captured,verified)&order=created_at.desc&limit=1', { timeoutMs:12000 });
    if (!existingResult.ok) { jsonResponse(response, 502, { error:'Payment session could not be checked.' }); return true; }
    let paymentRow = (await existingResult.json())?.[0];
    if (paymentRow?.status === 'verified') { jsonResponse(response, quote.status === 'paid' ? 200 : 409, quote.status === 'paid' ? { status:'paid' } : { error:'Payment records require reconciliation. Do not pay again; contact support.' }); return true; }
    if (paymentRow?.provider_order_id) {
      jsonResponse(response, 200, { provider:'razorpay', keyId:razorpayKeyId, providerOrderId:paymentRow.provider_order_id, amount:paymentRow.amount_paise, currency:paymentRow.currency, quoteId:quote.id }); return true;
    }
    if (paymentRow?.status === 'creating') {
      // Recover a crashed order-creation attempt. No checkout was returned to the browser,
      // so an expired reservation can be failed safely after the provider request timeout window.
      const creatingAgeMs = Date.now() - Date.parse(paymentRow.created_at || '');
      if (!Number.isFinite(creatingAgeMs) || creatingAgeMs < 2 * 60 * 1000) {
        jsonResponse(response, 409, { error:'A payment session is being prepared. Retry in a few seconds.' }); return true;
      }
      const staleAttempt = await supabaseRequest(token, 'rest/v1/advertising_payments?id=eq.'+encodeURIComponent(paymentRow.id)+'&status=eq.creating&select=id,status', {
        method:'PATCH', prefer:'return=representation',
        body:{ status:'failed', failure_code:'STALE_ORDER_CREATION', failure_message:'Order creation did not finish before the recovery window elapsed.', updated_at:new Date().toISOString() },
        timeoutMs:12000
      });
      const staleRows = staleAttempt.ok ? await staleAttempt.json().catch(()=>[]) : [];
      if (!staleRows?.length) { jsonResponse(response, 409, { error:'The payment session changed while recovery was attempted. Refresh and retry.' }); return true; }
      paymentRow = null;
    }
    if (!paymentRow && quoteExpired) { jsonResponse(response, 410, { error:'The quote expired before a payment order was ready. Contact ECU File Service India; do not pay again.' }); return true; }
    if (!paymentRow) {
      const idempotencyKey = 'adquote:'+quote.id+':'+crypto.randomUUID();
      const inserted = await supabaseRequest(token, 'rest/v1/advertising_payments?select=id,status,amount_paise,currency,provider_order_id', { method:'POST', prefer:'return=representation', body:{ quote_id:quote.id, status:'creating', amount_paise:quote.amount_paise, currency:quote.currency, idempotency_key:idempotencyKey }, timeoutMs:12000 });
      if (!inserted.ok) {
        const retry = await supabaseRequest(token, 'rest/v1/advertising_payments?select=id,status,amount_paise,currency,provider_order_id&quote_id=eq.'+encodeURIComponent(quote.id)+'&status=in.(creating,created,authorized,captured,verified)&order=created_at.desc&limit=1', { timeoutMs:12000 });
        const row = retry.ok ? (await retry.json())?.[0] : null;
        if (row?.provider_order_id) { jsonResponse(response, 200, { provider:'razorpay', keyId:razorpayKeyId, providerOrderId:row.provider_order_id, amount:row.amount_paise, currency:row.currency, quoteId:quote.id }); return true; }
        jsonResponse(response, 409, { error:'Another payment attempt is being prepared. Retry shortly.' }); return true;
      }
      paymentRow = (await inserted.json())?.[0];
    }
    if (!paymentRow?.id) { jsonResponse(response, 502, { error:'Payment session could not be reserved safely.' }); return true; }
    let order;
    try {
      order = await razorpayApi('orders', { method:'POST', body:{ amount:quote.amount_paise, currency:'INR', receipt:'adq_'+quote.id.replaceAll('-','').slice(0,24), notes:{ advertising_quote_id:quote.id, advertising_payment_id:paymentRow.id, quote_version:String(quote.quote_version) } } });
    } catch (error) {
      await supabaseRequest(token, 'rest/v1/advertising_payments?id=eq.'+encodeURIComponent(paymentRow.id)+'&status=eq.creating', { method:'PATCH', prefer:'return=minimal', body:{ status:'failed', failure_code:String(error.code||'ORDER_CREATE_FAILED').slice(0,80), failure_message:'Razorpay order creation failed; no checkout session was returned.', updated_at:new Date().toISOString() }, timeoutMs:12000 }).catch(()=>{});
      throw error;
    }
    if (!/^order_[A-Za-z0-9]+$/.test(String(order?.id || '')) || Number(order.amount)!==Number(quote.amount_paise) || order.currency!=='INR' || order?.notes?.advertising_quote_id!==quote.id || order?.notes?.advertising_payment_id!==paymentRow.id) {
      await supabaseRequest(token, 'rest/v1/advertising_payments?id=eq.'+encodeURIComponent(paymentRow.id)+'&status=eq.creating', { method:'PATCH', prefer:'return=minimal', body:{ status:'failed', failure_code:'INVALID_PROVIDER_ORDER', failure_message:'Razorpay returned an order that did not match the saved quote.', updated_at:new Date().toISOString() }, timeoutMs:12000 }).catch(()=>{});
      throw Object.assign(new Error('Razorpay returned an invalid advertising payment order.'), { statusCode:502 });
    }
    const update = await supabaseRequest(token, 'rest/v1/advertising_payments?id=eq.'+encodeURIComponent(paymentRow.id)+'&status=eq.creating&select=id', { method:'PATCH', prefer:'return=representation', body:{ status:'created', provider_order_id:order.id, updated_at:new Date().toISOString() }, timeoutMs:12000 });
    if (!update.ok || !(await update.json())?.length) throw Object.assign(new Error('Payment order could not be saved. Please retry safely.'), { statusCode:502 });
    await supabaseRequest(token, 'rest/v1/advertising_quotes?id=eq.'+encodeURIComponent(quote.id)+'&status=eq.accepted', { method:'PATCH', prefer:'return=minimal', body:{ status:'payment_pending', updated_at:new Date().toISOString() }, timeoutMs:12000 });
    await writeAdvertisingAudit('payment_order_created', quote.id, paymentRow.id, null, { provider_order_id:order.id, amount_paise:quote.amount_paise });
    jsonResponse(response, 200, { provider:'razorpay', keyId:razorpayKeyId, providerOrderId:order.id, amount:quote.amount_paise, currency:'INR', quoteId:quote.id });
  } catch (error) {
    jsonResponse(response, error.statusCode || (error.code === 'RAZORPAY_UPSTREAM' ? 502 : 400), { error:error.message || 'Advertising payment could not be created.' });
  }
  return true;
}
async function handleVerifyAdvertisingPayment(request, response) {
  if (request.method !== 'POST') { jsonResponse(response, 405, { error:'Method Not Allowed' }); return true; }
  if (!supabaseServiceRoleKey || !hasRazorpayConfig()) { jsonResponse(response, 503, { error:'Advertising payment verification is unavailable.' }); return true; }
  try {
    const body = await readJson(request, 4096);
    const token = String(body?.token || '');
    const quote = await findAdvertisingQuoteByToken(token);
    if (!quote) { jsonResponse(response, 404, { error:'Advertising quote not found.' }); return true; }
    const providerOrderId = String(body?.razorpayOrderId || body?.razorpay_order_id || '');
    const providerPaymentId = String(body?.razorpayPaymentId || body?.razorpay_payment_id || '');
    const signature = String(body?.razorpaySignature || body?.razorpay_signature || '');
    if (!/^order_[A-Za-z0-9]+$/.test(providerOrderId) || !/^pay_[A-Za-z0-9]+$/.test(providerPaymentId)) { jsonResponse(response, 400, { error:'Valid Razorpay payment references are required.' }); return true; }
    const expected = crypto.createHmac('sha256', razorpayKeySecret).update(providerOrderId+'|'+providerPaymentId).digest('hex');
    if (!safeEqualHex(signature, expected)) { jsonResponse(response, 402, { error:'Payment signature could not be verified.' }); return true; }
    const tokenService = serviceToken();
    const paymentResult = await supabaseRequest(tokenService, 'rest/v1/advertising_payments?select=id,status,amount_paise,currency,provider_order_id,provider_payment_id&quote_id=eq.'+encodeURIComponent(quote.id)+'&provider_order_id=eq.'+encodeURIComponent(providerOrderId)+'&limit=1', { timeoutMs:12000 });
    if (!paymentResult.ok) { jsonResponse(response, 502, { error:'Payment record could not be loaded.' }); return true; }
    const paymentRow = (await paymentResult.json())?.[0];
    if (!paymentRow) { jsonResponse(response, 404, { error:'This payment order does not belong to the quote.' }); return true; }
    if (paymentRow.status === 'verified' && paymentRow.provider_payment_id === providerPaymentId && quote.status === 'paid') { jsonResponse(response, 200, { status:'paid', quoteId:quote.id }); return true; }
    if (Number(paymentRow.amount_paise)!==Number(quote.amount_paise) || paymentRow.currency!=='INR') { jsonResponse(response, 402, { error:'Saved payment amount does not match the quote.' }); return true; }
    const razorOrder = await razorpayApi('orders/'+encodeURIComponent(providerOrderId));
    if (razorOrder?.id!==providerOrderId || Number(razorOrder.amount)!==Number(quote.amount_paise) || razorOrder.currency!=='INR' || razorOrder?.notes?.advertising_quote_id!==quote.id || razorOrder?.notes?.advertising_payment_id!==paymentRow.id) { jsonResponse(response, 402, { error:'Razorpay order does not match this advertising quote.' }); return true; }
    const payment = await razorpayApi('payments/'+encodeURIComponent(providerPaymentId));
    if (payment?.order_id!==providerOrderId || payment?.status!=='captured' || Number(payment.amount)!==Number(quote.amount_paise) || payment.currency!=='INR') { jsonResponse(response, 402, { error:'Razorpay has not confirmed the full quote amount as captured.' }); return true; }
    const finalized = await supabaseRequest(tokenService, 'rest/v1/rpc/efsi_finalize_advertising_payment', { method:'POST', body:{ p_quote_id:quote.id, p_payment_id:paymentRow.id, p_provider_order_id:providerOrderId, p_provider_payment_id:providerPaymentId, p_amount_paise:quote.amount_paise, p_currency:'INR' }, timeoutMs:15000 });
    if (!finalized.ok || (await finalized.json().catch(()=>false))!==true) { jsonResponse(response, 409, { error:'Payment was verified by the gateway but could not be safely finalized. Contact support; do not pay again.' }); return true; }
    jsonResponse(response, 200, { status:'paid', quoteId:quote.id });
  } catch (error) { jsonResponse(response, error.statusCode || (error.code === 'RAZORPAY_UPSTREAM' ? 502 : 400), { error:error.message || 'Advertising payment could not be verified.' }); }
  return true;
}

async function handleReconcileAdvertisingPayment(request, response) {
  if (request.method !== 'POST') { jsonResponse(response, 405, { error:'Method Not Allowed' }); return true; }
  if (!supabaseServiceRoleKey || !hasRazorpayConfig()) { jsonResponse(response, 503, { error:'Advertising payment recovery is unavailable.' }); return true; }
  try {
    const body = await readJson(request, 4096);
    const quote = await findAdvertisingQuoteByToken(String(body?.token || ''));
    if (!quote) { jsonResponse(response, 404, { error:'Advertising quote not found.' }); return true; }
    if (quote.status === 'paid') { jsonResponse(response, 200, { status:'paid', quoteId:quote.id }); return true; }
    if (!['accepted','payment_pending'].includes(quote.status)) { jsonResponse(response, 409, { error:'This quote is not awaiting payment.' }); return true; }
    const token = serviceToken();
    const rowsResponse = await supabaseRequest(token, 'rest/v1/advertising_payments?select=id,status,amount_paise,currency,provider_order_id&quote_id=eq.'+encodeURIComponent(quote.id)+'&status=in.(created,authorized,captured)&provider_order_id=not.is.null&order=created_at.desc&limit=1', { timeoutMs:12000 });
    if (!rowsResponse.ok) { jsonResponse(response, 502, { error:'Saved advertising payment could not be loaded.' }); return true; }
    const row = (await rowsResponse.json())?.[0];
    if (!row) { jsonResponse(response, 409, { error:'No saved payment order exists for this quote yet.' }); return true; }
    const order = await razorpayApi('orders/'+encodeURIComponent(row.provider_order_id));
    if (order?.id!==row.provider_order_id || Number(order.amount)!==Number(quote.amount_paise) || order.currency!=='INR' || order?.notes?.advertising_quote_id!==quote.id || order?.notes?.advertising_payment_id!==row.id) { jsonResponse(response, 402, { error:'The saved Razorpay order does not match this quote.' }); return true; }
    const result = await razorpayApi('orders/'+encodeURIComponent(row.provider_order_id)+'/payments');
    const items = Array.isArray(result?.items) ? result.items : [];
    const payment = items.find(item => item?.order_id===row.provider_order_id && item?.status==='captured' && Number(item.amount)===Number(quote.amount_paise) && item.currency==='INR');
    if (!payment || !/^pay_[A-Za-z0-9]+$/.test(String(payment.id||''))) { jsonResponse(response, 409, { error:'Razorpay has not reported a captured payment for this quote yet. Do not pay again; retry this check later.' }); return true; }
    const finalized = await supabaseRequest(token, 'rest/v1/rpc/efsi_finalize_advertising_payment', { method:'POST', body:{ p_quote_id:quote.id, p_payment_id:row.id, p_provider_order_id:row.provider_order_id, p_provider_payment_id:payment.id, p_amount_paise:quote.amount_paise, p_currency:'INR' }, timeoutMs:15000 });
    if (!finalized.ok || (await finalized.json().catch(()=>false))!==true) { jsonResponse(response, 409, { error:'Razorpay reports payment captured, but the saved record could not be finalized safely. Contact support; do not pay again.' }); return true; }
    jsonResponse(response, 200, { status:'paid', quoteId:quote.id });
  } catch (error) { jsonResponse(response, error.statusCode || (error.code === 'RAZORPAY_UPSTREAM' ? 502 : 400), { error:error.message || 'Advertising payment recovery failed.' }); }
  return true;
}


function softwareProductPayload(body, adminId, partial = false) {
  const out = {};
  if (!partial || body.title !== undefined) { out.title = cleanSiteText(body.title, 180); if (!out.title) throw Object.assign(new Error('Software title is required.'), {statusCode:400}); }
  if (!partial || body.description !== undefined) out.description = cleanSiteText(body.description, 4000);
  if (!partial || body.version !== undefined) out.version = cleanSiteText(body.version, 80);
  if (!partial || body.price_paise !== undefined) { const amount=Number(body.price_paise); if(!Number.isSafeInteger(amount)||amount<0||amount>100000000000) throw Object.assign(new Error('Enter a valid price in INR.'),{statusCode:400}); out.price_paise=amount; }
  if(!partial || body.price_visible!==undefined)out.price_visible=body.price_visible===true;
  if(!partial||body.image_url!==undefined){const value=cleanSiteText(body.image_url,1000);if(!validHttpsUrl(value))throw Object.assign(new Error('image_url must use HTTPS.'),{statusCode:400});out.image_url=value||null;}
  if(!partial||body.sort_order!==undefined){const order=Number(body.sort_order??100);if(!Number.isInteger(order)||order<0||order>100000)throw Object.assign(new Error('Enter a valid listing order.'),{statusCode:400});out.sort_order=order;}
  if(!partial||body.is_published!==undefined)out.is_published=body.is_published===true;
  if(adminId&&!partial)out.created_by=adminId;
  out.updated_at=new Date().toISOString();return out;
}
async function handlePublicSoftwareProducts(request,response){
  if(request.method!=='GET'){jsonResponse(response,405,{error:'Method Not Allowed'});return true;}
  if(!supabaseServiceRoleKey){jsonResponse(response,200,{items:[]});return true;}
  const result=await supabaseRequest(serviceToken(),'rest/v1/software_products?select=id,title,description,version,price_paise,price_visible,currency,image_url,sort_order,created_at&is_published=eq.true&order=sort_order.asc,created_at.desc&limit=1000',{timeoutMs:12000});
  if(!result.ok){console.warn('[software-products] Public query failed',{status:result.status});jsonResponse(response,502,{error:'Software listings could not be loaded.'});return true;}
  jsonResponse(response,200,{items:(await result.json()).map(item=>({...item,title:publicProductTitle(item),description:publicProductDescription(item),image_url:softwareCoverUrl(item),price_paise:item.price_visible?item.price_paise:null}))});return true;
}
async function handleAdminSoftwareProducts(request,response){
  const admin=await requireAdmin(request);if(!admin){jsonResponse(response,403,{error:'Administrator role is required.'});return true;}
  if(!supabaseServiceRoleKey){jsonResponse(response,503,{error:'Software catalogue is unavailable.'});return true;}
  const token=serviceToken();
  if(request.method==='GET'){const result=await supabaseRequest(token,'rest/v1/software_products?select=id,title,description,version,price_paise,price_visible,currency,image_url,sort_order,is_published,created_at,updated_at&order=sort_order.asc,created_at.desc&limit=1000',{timeoutMs:12000});if(!result.ok){jsonResponse(response,502,{error:'Software listings could not be loaded.'});return true;}jsonResponse(response,200,{items:(await result.json()).map(item=>({...item,image_url:softwareCoverUrl(item)}))});return true;}
  if(request.method==='DELETE'){try{const body=await readJson(request,12000),id=String(body.id||'');if(!/^[0-9a-f-]{36}$/i.test(id)){jsonResponse(response,400,{error:'Invalid software listing reference.'});return true;}
    const removed=await supabaseRequest(token,'rest/v1/software_products?id=eq.'+encodeURIComponent(id),{method:'DELETE',prefer:'return=representation',timeoutMs:12000});if(!removed.ok){const detail=await removed.text().catch(()=> '');const linked= /foreign key|constraint|referenced/i.test(detail);jsonResponse(response,linked?409:502,{error:linked?'This software has customer request history and cannot be permanently deleted. Use Hide to remove it from the public store while preserving customer records.':'Software listing could not be deleted. Please retry.'});return true;}const rows=await removed.json().catch(()=>[]);if(!rows?.length){jsonResponse(response,404,{error:'Software listing not found.'});return true;}const auditLogged=await writeCentralAdminAudit(admin,'delete','software_product',id,{});jsonResponse(response,200,{deleted:true,auditLogged});return true;
  }catch(error){jsonResponse(response,error.statusCode||400,{error:error.message||'Software listing could not be deleted.'});return true;}}
  if(request.method==='POST'||request.method==='PATCH'){try{const body=await readJson(request,12000),partial=request.method==='PATCH';let id='';if(partial){id=String(body.id||'');if(!/^[0-9a-f-]{36}$/i.test(id)){jsonResponse(response,400,{error:'Invalid software listing reference.'});return true;}}
    const payload=softwareProductPayload(body,admin.id,partial),fields='id,title,description,version,price_paise,price_visible,currency,image_url,sort_order,is_published,created_at,updated_at',endpoint=partial?'rest/v1/software_products?id=eq.'+encodeURIComponent(id)+'&select='+fields:'rest/v1/software_products?select='+fields;
    const result=await supabaseRequest(token,endpoint,{method:partial?'PATCH':'POST',prefer:'return=representation',body:payload,timeoutMs:12000});if(!result.ok){jsonResponse(response,502,{error:'Software listing could not be saved.'});return true;}
    const rows=await result.json();if(partial&&!rows?.length){jsonResponse(response,404,{error:'Software listing not found.'});return true;}const saved=rows?.[0]||null;const auditLogged=saved?await writeCentralAdminAudit(admin,partial?'update':'create','software_product',saved.id,{is_published:saved.is_published===true,fields:Object.keys(payload)}):false;jsonResponse(response,partial?200:201,{item:saved?{...saved,image_url:softwareCoverUrl(saved)}:null,auditLogged});return true;
  }catch(error){jsonResponse(response,error.statusCode||400,{error:error.message||'Invalid software listing.'});return true;}}
  jsonResponse(response,405,{error:'Method Not Allowed'});return true;
}


const CENTRAL_MODERATION_RESOURCES = {
  forum_categories: { table:'forum_categories', fields:'id,slug,title,description,sort_order,is_active,created_at', order:'sort_order.asc,id.asc' },
  forum_topics: { table:'forum_topics', fields:'id,title,body,author_display_name,created_at,is_hidden,is_locked', order:'created_at.desc,id.asc' },
  forum_replies: { table:'forum_replies', fields:'id,topic_id,body,author_display_name,created_at,is_hidden', order:'created_at.desc,id.asc' },
  forum_chat_messages: { table:'forum_chat_messages', fields:'id,author_id,body,created_at,is_hidden,hidden_at', order:'created_at.desc,id.asc' },
  workshop_reviews: { table:'workshop_reviews', fields:'id,workshop_id,reviewer_id,rating,title,body,status,created_at,updated_at', order:'created_at.desc,id.asc' },
  workshops: { table:'workshops', fields:'id,name,description,services,address,city,state,pincode,opening_hours,status,is_verified,created_at,updated_at', order:'created_at.desc,id.asc' },
  forum_reports: { table:'forum_reports', fields:'id,reporter_id,topic_id,reply_id,reason,status,created_at,resolved_by,resolved_at', order:'created_at.desc,id.asc' },
  workshop_reports: { table:'workshop_reports', fields:'id,reporter_id,workshop_id,review_id,reason,status,admin_note,created_at,resolved_by,resolved_at', order:'created_at.desc,id.asc' }
};
const CENTRAL_MODERATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function writeCentralAdminAudit(admin, action, targetType, targetId, details = {}) {
  try {
    const result = await supabaseRequest(serviceToken(), 'rest/v1/community_admin_audit', {
      method:'POST', prefer:'return=minimal',
      body:{ actor_id:admin.id, action, target_type:targetType, target_id:targetId || null, details },
      timeoutMs:12000
    });
    if (!result.ok) {
      const detail = await result.text().catch(()=>'');
      console.warn('[admin-audit] Activity could not be recorded.', { action, targetType, status:result.status, detail:detail.slice(0,300) });
      return false;
    }
    return true;
  } catch(error) {
    console.warn('[admin-audit] Activity request failed.', { action, targetType, message:error.message });
    return false;
  }
}

async function handleAdminAuditEvent(request, response) {
  if (request.method !== 'POST') { jsonResponse(response,405,{error:'Method Not Allowed'}); return true; }
  const admin = await requireAdmin(request);
  if (!admin) { jsonResponse(response,403,{error:'Administrator role is required.'}); return true; }
  try {
    const body = await readJson(request,4096);
    const requestId = String(body.requestId || '');
    const event = String(body.event || '');
    const allowed = new Set(['customer_reply_status_saved','customer_request_archived','customer_request_restored','customer_request_deleted','forum_qa_published']);
    if (!allowed.has(event)) { jsonResponse(response,400,{error:'Unsupported admin activity event.'}); return true; }
    if (event !== 'forum_qa_published' && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)) {
      jsonResponse(response,400,{error:'Invalid customer request reference.'}); return true;
    }
    const targetType = event === 'forum_qa_published' ? 'forum_content' : 'customer_request';
    const targetId = event === 'forum_qa_published' ? null : requestId;
    const auditLogged = await writeCentralAdminAudit(admin,event,targetType,targetId,event === 'forum_qa_published' ? {source:'admin_forum_qa'} : {request_id:requestId});
    jsonResponse(response,auditLogged?200:503,{auditLogged,error:auditLogged?undefined:'The action was saved, but its activity log entry could not be recorded.'});
    return true;
  } catch(error) { jsonResponse(response,error.statusCode||400,{error:error.message||'Activity could not be recorded.'}); return true; }
}

async function handleAdminCentralModeration(request, response, url) {
  const admin = await requireCommunityModerator(request);
  if (!admin) { jsonResponse(response,403,{error:'Administrator or authorized moderator role is required.'}); return true; }
  if (!supabaseServiceRoleKey) { jsonResponse(response,503,{error:'Central moderation is not configured.'}); return true; }
  const token = admin.token;
  const auditToken = serviceToken();
  if (request.method === 'GET') {
    const type = String(url.searchParams.get('type') || 'all');
    const requestedLimit = Number(url.searchParams.get('limit') || 50);
    const requestedPage = Number(url.searchParams.get('page') || 1);
    const requestedAuditPage = Number(url.searchParams.get('auditPage') || 1);
    const limit = Number.isFinite(requestedLimit) ? Math.min(100, Math.max(1, Math.floor(requestedLimit))) : 50;
    const page = Number.isInteger(requestedPage) ? Math.min(10000, Math.max(1, requestedPage)) : 1;
    const auditPage = Number.isInteger(requestedAuditPage) ? Math.min(10000, Math.max(1, requestedAuditPage)) : 1;
    const offset = (page - 1) * limit;
    const auditLimit = 50;
    const auditOffset = (auditPage - 1) * auditLimit;
    const selected = type === 'all' ? Object.keys(CENTRAL_MODERATION_RESOURCES) : [type];
    if (selected.some(key => !CENTRAL_MODERATION_RESOURCES[key])) { jsonResponse(response,400,{error:'Unknown moderation content type.'}); return true; }
    const items = [];
    const hasMoreByType = {};
    for (const key of selected) {
      const resource = CENTRAL_MODERATION_RESOURCES[key];
      const result = await supabaseRequest(token,'rest/v1/'+resource.table+'?select='+resource.fields+'&order='+resource.order+'&limit='+(limit+1)+'&offset='+offset,{timeoutMs:15000});
      if (!result.ok) { jsonResponse(response,502,{error:'Could not load '+key.replaceAll('_',' ')+'.'}); return true; }
      const rows = await result.json();
      hasMoreByType[key] = rows.length > limit;
      for (const item of rows.slice(0,limit)) items.push({ ...item, content_type:key });
    }
    items.sort((a,b)=>String(b.created_at||'').localeCompare(String(a.created_at||'')));
    const auditResult = await supabaseRequest(auditToken,'rest/v1/community_admin_audit?select=id,actor_id,action,target_type,target_id,details,created_at&order=created_at.desc,id.asc&limit='+(auditLimit+1)+'&offset='+auditOffset,{timeoutMs:12000});
    if (!auditResult.ok) { jsonResponse(response,502,{error:'Admin activity log could not be loaded.'}); return true; }
    const auditRows = await auditResult.json();
    const auditHasMore = auditRows.length > auditLimit;
    const audit = auditRows.slice(0,auditLimit);
    jsonResponse(response,200,{items,audit,limit,page,hasMoreByType,auditPage,auditHasMore});
    return true;
  }
  if (request.method !== 'POST') { jsonResponse(response,405,{error:'Method Not Allowed'}); return true; }
  try {
    const body = await readJson(request,16000);
    const type = String(body.type || '');
    const action = String(body.action || '');
    const id = String(body.id || '');
    const resource = CENTRAL_MODERATION_RESOURCES[type];
    if (!resource || !CENTRAL_MODERATION_ID.test(id)) { jsonResponse(response,400,{error:'Choose valid content and a valid item.'}); return true; }
    const supported = ['hide','restore','delete','edit','resolve','dismiss','investigate','publish','reject','lock','unlock'];
    if (!supported.includes(action)) { jsonResponse(response,400,{error:'Unsupported moderation action.'}); return true; }

    const endpoint = 'rest/v1/'+resource.table+'?id=eq.'+encodeURIComponent(id);
    let method = 'PATCH', payload = {};
    if (action === 'delete') {
      const actorRole=String(admin.user?.app_metadata?.role||'');
      const moderatorDeleteTypes=['forum_topics','forum_replies','forum_chat_messages'];
      if (actorRole !== 'admin' && !(actorRole === 'moderator' && moderatorDeleteTypes.includes(type))) {
        jsonResponse(response,403,{error:'This role cannot permanently delete this content type.'}); return true;
      }
      if (type === 'workshops') { jsonResponse(response,409,{error:'Workshop records are retained to preserve reviews and reports. Suspend the listing to remove it from public view.'}); return true; }
      if (type === 'forum_categories') { jsonResponse(response,409,{error:'Forum categories are retained to protect existing discussions. Deactivate the category instead.'}); return true; }
      if (body.confirmPermanentDelete !== true) { jsonResponse(response,400,{error:'Permanent deletion requires explicit confirmation.'}); return true; }
      method = 'DELETE';
    } else if (type === 'forum_topics' || type === 'forum_replies') {
      if (action === 'hide') payload = { is_hidden:true };
      else if (action === 'restore') payload = { is_hidden:false };
      else if (type === 'forum_topics' && action === 'lock') payload = { is_locked:true };
      else if (type === 'forum_topics' && action === 'unlock') payload = { is_locked:false };
      else if (action === 'edit') {
        if (type === 'forum_topics') {
          const title=cleanSiteText(body.title,160), text=cleanSiteText(body.body,12000);
          if (title.length<8 || !text) { jsonResponse(response,400,{error:'Enter a valid topic title and content.'}); return true; }
          payload={title,body:text};
        } else {
          const text=cleanSiteText(body.body,8000);
          if (!text) { jsonResponse(response,400,{error:'Reply content cannot be empty.'}); return true; }
          payload={body:text};
        }
      } else { jsonResponse(response,400,{error:'This action is not available for this content type.'}); return true; }
    } else if (type === 'forum_categories') {
      if (action === 'hide') payload={is_active:false};
      else if (action === 'restore' || action === 'publish') payload={is_active:true};
      else if (action === 'edit') {
        const title=cleanSiteText(body.title,100), description=cleanSiteText(body.body,500);
        if (title.length<3 || !description) { jsonResponse(response,400,{error:'Enter a category title and description.'}); return true; }
        payload={title,description};
      } else { jsonResponse(response,400,{error:'Forum categories can only be edited, deactivated or restored here.'}); return true; }
    } else if (type === 'forum_chat_messages') {
      if (action === 'hide') payload={is_hidden:true,hidden_at:new Date().toISOString(),hidden_by:admin.id};
      else if (action === 'restore') payload={is_hidden:false,hidden_at:null,hidden_by:null};
      else if (action === 'edit') {
        const text=cleanSiteText(body.body,1200);
        if (!text) { jsonResponse(response,400,{error:'Chat message content cannot be empty.'}); return true; }
        payload={body:text};
      } else { jsonResponse(response,400,{error:'Chat messages can only be edited, hidden, restored or permanently deleted.'}); return true; }
    } else if (type === 'workshops') {
      if (action === 'hide') payload={status:'suspended',updated_at:new Date().toISOString()};
      else if (action === 'reject') payload={status:'rejected',is_verified:false,updated_at:new Date().toISOString()};
      else if (action === 'restore' || action === 'publish') payload={status:'approved',updated_at:new Date().toISOString()};
      else if (action === 'edit') {
        const name=cleanSiteText(body.title,120), description=cleanSiteText(body.body,2000);
        const serviceText=cleanSiteText(body.services,3000);
        const services=serviceText?serviceText.split(/\r?\n/).map(value=>cleanSiteText(value,80)).filter(Boolean).slice(0,30):[];
        const address=cleanSiteText(body.address,300), city=cleanSiteText(body.city,100);
        const state=cleanSiteText(body.state,100), pincode=cleanSiteText(body.pincode,6);
        const openingHours=cleanSiteText(body.opening_hours,500);
        if (name.length<2 || description.length<10 || address.length<5 || city.length<2 || state.length<2) {
          jsonResponse(response,400,{error:'Enter a valid workshop name, description, address, city and state.'}); return true;
        }
        if (!/^\d{6}$/.test(pincode)) { jsonResponse(response,400,{error:'Workshop postal code must contain exactly six digits.'}); return true; }
        payload={name,description,services,address,city,state,pincode,opening_hours:openingHours,updated_at:new Date().toISOString()};
      } else { jsonResponse(response,400,{error:'Workshop listings can be edited, suspended or restored here.'}); return true; }
    } else if (type === 'workshop_reviews') {
      if (action === 'hide') payload={status:'hidden'};
      else if (action === 'restore' || action === 'publish') payload={status:'published'};
      else if (action === 'edit') {
        const title=cleanSiteText(body.title,120), text=cleanSiteText(body.body,2000);
        if (title.length<3 || text.length<10) { jsonResponse(response,400,{error:'Enter a valid review title and content.'}); return true; }
        payload={title,body:text};
      } else { jsonResponse(response,400,{error:'This action is not available for reviews.'}); return true; }
    } else {
      if (action === 'investigate' && type !== 'workshop_reports') { jsonResponse(response,400,{error:'Forum reports do not support an investigating status.'}); return true; }
      if (action === 'resolve' || action === 'dismiss' || action === 'investigate') {
        payload={status:action==='resolve'?'resolved':action==='dismiss'?'dismissed':'investigating',resolved_by:action==='investigate'?null:admin.id,resolved_at:action==='investigate'?null:new Date().toISOString()};
        if (type === 'workshop_reports' && body.admin_note !== undefined) payload.admin_note=cleanSiteText(body.admin_note,2000);
      } else { jsonResponse(response,400,{error:'Reports can only be reviewed, resolved, dismissed or deleted.'}); return true; }
    }

    const result = await supabaseRequest(token,endpoint,{method,body:method==='PATCH'?payload:undefined,prefer:'return=representation',timeoutMs:15000});
    if (!result.ok) {
      const detail=await result.text().catch(()=>'');
      jsonResponse(response,result.status===404?404:502,{error:result.status===404?'Content not found.':'Moderation action failed. Check the database policy and retry.'});
      console.warn('[central-moderation] Update failed',{type,action,status:result.status,detail:detail.slice(0,300)});
      return true;
    }
    const rows=method==='DELETE'?await result.json().catch(()=>[]):await result.json().catch(()=>[]);
    if (!rows?.length) { jsonResponse(response,404,{error:'Content not found or no change was applied.'}); return true; }
    const auditLogged = await writeCentralAdminAudit(admin,action,type,id,{content_type:type,action});
    jsonResponse(response,200,{success:true,auditLogged,action,type,id,item:rows[0]||null});
    return true;
  } catch(error) {
    jsonResponse(response,error.statusCode||502,{error:error.message||'Moderation action could not be completed.'});
    return true;
  }
}



async function handleAdminUsers(request,response){
  const admin=await requireAdmin(request);
  if(!admin){jsonResponse(response,403,{error:'Administrator role is required.'});return true;}
  if(!supabaseServiceRoleKey){jsonResponse(response,503,{error:'Account management is not configured.'});return true;}
  const token=serviceToken();
  if(request.method==='GET'){
    const pageRaw=Number(new URL(request.url,'http://localhost').searchParams.get('page')||1);
    const page=Number.isInteger(pageRaw)&&pageRaw>0?Math.min(pageRaw,1000):1;
    const result=await supabaseRequest(token,'auth/v1/admin/users?page='+page+'&per_page=100',{timeoutMs:20000});
    if(!result.ok){jsonResponse(response,502,{error:'Member accounts could not be loaded.'});return true;}
    const data=await result.json();
    const users=Array.isArray(data)?data:(Array.isArray(data.users)?data.users:[]);
    jsonResponse(response,200,{users:users.map(u=>({id:u.id,email:u.email||'',created_at:u.created_at||null,last_sign_in_at:u.last_sign_in_at||null,banned_until:u.banned_until||null,email_confirmed_at:u.email_confirmed_at||null,role:u.app_metadata?.role==='admin'?'admin':'member'})),page,perPage:100});
    return true;
  }
  try{
    const body=await readJson(request,12000);
    const id=String(body.id||'');
    if(request.method==='POST'){
      const email=String(body.email||'').trim().toLowerCase();
      if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||email.length>254){jsonResponse(response,400,{error:'Enter a valid member email address.'});return true;}
      const invited=await supabaseRequest(token,'auth/v1/invite',{method:'POST',body:{email,data:{}} ,timeoutMs:20000});
      if(!invited.ok){const detail=await invited.json().catch(()=>({}));jsonResponse(response,invited.status===422?409:502,{error:detail.msg||detail.message||detail.error_description||'Invitation could not be sent. Check whether the account already exists.'});return true;}
      const user=await invited.json().catch(()=>({}));
      const auditLogged=await writeCentralAdminAudit(admin,'invite','member',user.id||null,{member_id:user.id||null});
      jsonResponse(response,201,{invited:true,auditLogged,user:{id:user.id,email:user.email||email,created_at:user.created_at||null,banned_until:user.banned_until||null,role:'member'}});
      return true;
    }
    if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)){jsonResponse(response,400,{error:'Invalid member account ID.'});return true;}
    if(id===admin.id){jsonResponse(response,400,{error:'You cannot suspend or delete your own administrator account here.'});return true;}
    const target=await supabaseRequest(token,'auth/v1/admin/users/'+encodeURIComponent(id),{timeoutMs:15000});
    if(!target.ok){jsonResponse(response,target.status===404?404:502,{error:'Member account could not be verified.'});return true;}
    const targetUser=await target.json();
    if(request.method==='PATCH' && String(body.action||'')==='grant_admin'){
      const actorEmail=String(admin.user?.email||'').trim().toLowerCase();
      const targetEmail=String(targetUser.email||'').trim().toLowerCase();
      if(actorEmail!=='thoufiqrahman4711@gmail.com'){
        jsonResponse(response,403,{error:'Only the existing primary administrator can grant this administrator access.'});return true;
      }
      if(targetEmail!=='kovaimotors4712@gmail.com'){
        jsonResponse(response,403,{error:'Administrator promotion is restricted to the approved account.'});return true;
      }
      if(!(targetUser.email_confirmed_at||targetUser.confirmed_at)){
        jsonResponse(response,409,{error:'The target account email must be confirmed before administrator access can be granted.'});return true;
      }
      if(targetUser.app_metadata?.role==='admin'){
        jsonResponse(response,200,{updated:true,alreadyAdmin:true,user:{id:targetUser.id,email:targetEmail,role:'admin'}});return true;
      }
      const appMetadata=targetUser.app_metadata&&typeof targetUser.app_metadata==='object'?targetUser.app_metadata:{};
      const update=await supabaseRequest(token,'auth/v1/admin/users/'+encodeURIComponent(id),{method:'PUT',body:{app_metadata:{...appMetadata,role:'admin'}},timeoutMs:15000});
      if(!update.ok){jsonResponse(response,502,{error:'Administrator access could not be granted. No existing administrator account was changed.'});return true;}
      const updated=await update.json().catch(()=>({}));
      if(updated?.app_metadata?.role!=='admin'){
        jsonResponse(response,502,{error:'The role update could not be verified. Please refresh the member list before retrying.'});return true;
      }
      const auditLogged=await writeCentralAdminAudit(admin,'grant_admin','member',id,{member_id:id,role:'admin'});
      jsonResponse(response,200,{updated:true,auditLogged,user:{id:updated.id||id,email:updated.email||targetEmail,role:'admin'}});return true;
    }
    if(targetUser?.app_metadata?.role==='admin'){jsonResponse(response,403,{error:'Administrator accounts are protected from member-management actions.'});return true;}
    if(request.method==='PATCH'){
      const action=String(body.action||'');
      if(!['ban','unban'].includes(action)){jsonResponse(response,400,{error:'Choose suspend or restore access.'});return true;}
      const update=await supabaseRequest(token,'auth/v1/admin/users/'+encodeURIComponent(id),{method:'PUT',body:{ban_duration:action==='ban'?'876000h':'none'},timeoutMs:15000});
      if(!update.ok){jsonResponse(response,502,{error:'Member access could not be updated.'});return true;}
      const updated=await update.json().catch(()=>({}));
      const auditLogged=await writeCentralAdminAudit(admin,action==='ban'?'suspend':'restore','member',id,{member_id:id});
      jsonResponse(response,200,{updated:true,auditLogged,user:{id:updated.id||id,email:updated.email||targetUser.email,banned_until:updated.banned_until||null}});
      return true;
    }
    if(request.method==='DELETE'){
      const removed=await supabaseRequest(token,'auth/v1/admin/users/'+encodeURIComponent(id),{method:'DELETE',timeoutMs:15000});
      if(!removed.ok){jsonResponse(response,502,{error:'Member account could not be deleted. Related customer records may need to be retained.'});return true;}
      const auditLogged=await writeCentralAdminAudit(admin,'delete','member',id,{member_id:id});
      jsonResponse(response,200,{deleted:true,auditLogged,id});
      return true;
    }
    jsonResponse(response,405,{error:'Method Not Allowed'});return true;
  }catch(error){jsonResponse(response,error.statusCode||400,{error:error.message||'Member action failed.'});return true;}
}


const SITE_PAGE_SLUGS = ['home','about','advertise','airbag-crash-clear','announcements','car-electrical-diagnostics','contact','dtc-search','ecu-family-identification-guide','ecu-fault-code-diagnosis','ecu-file-identification-original-backup','ecu-file-services','forum','guides','hyundai-i20-ecu-identification-diagnostics','international-ecu-file-support','membership','privacy','store','terms','vehicle-ecu-wiring-diagnostic-guide','workshops'];
const SITE_PAGE_CONTENT_LIMITS = {meta_title:70,meta_description:180,hero_heading:160,hero_highlight:160,hero_intro:1000};
function sanitizeSitePageContent(value){
  const out={};
  for(const [key,limit] of Object.entries(SITE_PAGE_CONTENT_LIMITS)){
    if(typeof value?.[key]!=='string')continue;
    const text=cleanSiteText(value[key],limit);
    if(text)out[key]=text;
  }
  return out;
}
async function handlePublicSitePageContent(request,response,url){
  if(request.method!=='GET'){jsonResponse(response,405,{error:'Method Not Allowed'});return true;}
  const slug=String(url.searchParams.get('slug')||'');
  if(!SITE_PAGE_SLUGS.includes(slug)){jsonResponse(response,400,{error:'Unknown website page.'});return true;}
  if(!supabaseServiceRoleKey){jsonResponse(response,503,{error:'Website page content is unavailable.'});return true;}
  const result=await supabaseRequest(serviceToken(),'rest/v1/site_page_content?select=content&page_slug=eq.'+encodeURIComponent(slug)+'&limit=1',{timeoutMs:10000});
  if(!result.ok){jsonResponse(response,503,{error:'Website page content is not configured yet.'});return true;}
  const row=(await result.json())?.[0]||{};
  jsonResponse(response,200,{content:sanitizeSitePageContent(row.content||{})});
  return true;
}
async function handleAdminSitePageContent(request,response){
  const admin=await requireAdmin(request);
  if(!admin){jsonResponse(response,403,{error:'Administrator role is required.'});return true;}
  if(!supabaseServiceRoleKey){jsonResponse(response,503,{error:'Website page content management is unavailable.'});return true;}
  const token=serviceToken();
  if(request.method==='GET'){
    const result=await supabaseRequest(token,'rest/v1/site_page_content?select=page_slug,content,updated_at&order=page_slug.asc',{timeoutMs:12000});
    if(!result.ok){jsonResponse(response,503,{error:'Website page content is not configured yet. Apply the page content migration first.'});return true;}
    jsonResponse(response,200,{pages:(await result.json()).map(row=>({page_slug:row.page_slug,content:sanitizeSitePageContent(row.content||{}),updated_at:row.updated_at||null}))});
    return true;
  }
  if(request.method==='PATCH'){
    try{
      const body=await readJson(request,10000);
      const slug=String(body.page_slug||'');
      if(!SITE_PAGE_SLUGS.includes(slug)){jsonResponse(response,400,{error:'Choose a supported website page.'});return true;}
      if(!body.content||typeof body.content!=='object'||Array.isArray(body.content)){jsonResponse(response,400,{error:'Enter valid page text fields.'});return true;}
      const submitted=sanitizeSitePageContent(body.content);
      const existing=await supabaseRequest(token,'rest/v1/site_page_content?select=content&page_slug=eq.'+encodeURIComponent(slug)+'&limit=1',{timeoutMs:10000});
      if(!existing.ok){jsonResponse(response,503,{error:'Website page content is not configured yet. Apply the page content migration first.'});return true;}
      const current=(await existing.json())?.[0]?.content||{};
      const merged={...sanitizeSitePageContent(current)};
      for(const key of Object.keys(SITE_PAGE_CONTENT_LIMITS)){
        if(typeof body.content[key]==='string'&&!String(body.content[key]).trim())delete merged[key];
        else if(Object.prototype.hasOwnProperty.call(submitted,key))merged[key]=submitted[key];
      }
      const saved=await supabaseRequest(token,'rest/v1/site_page_content?on_conflict=page_slug&select=page_slug,content,updated_at',{
        method:'POST',prefer:'resolution=merge-duplicates,return=representation',
        body:{page_slug:slug,content:merged,updated_at:new Date().toISOString(),updated_by:admin.id},timeoutMs:12000
      });
      if(!saved.ok){jsonResponse(response,502,{error:'Website page text could not be saved.'});return true;}
      const auditLogged=await writeCentralAdminAudit(admin,'update','site_page',null,{page_slug:slug,fields:Object.keys(submitted)});
      jsonResponse(response,200,{saved:true,auditLogged,page:(await saved.json())?.[0]||{page_slug:slug,content:merged}});
      return true;
    }catch(error){jsonResponse(response,error.statusCode||400,{error:error.message||'Website page text could not be saved.'});return true;}
  }
  jsonResponse(response,405,{error:'Method Not Allowed'});return true;
}

let dtcReferenceCache = null;
let dtcReferencePromise = null;
const DTC_REFERENCE_URL = 'https://foerbsnavi.github.io/OBDex/generic.min.json';
async function loadDtcReference(force = false) {
  const now = Date.now();
  if (!force && dtcReferenceCache && dtcReferenceCache.expiresAt > now) return dtcReferenceCache.data;
  if (!dtcReferencePromise) {
    dtcReferencePromise = requestHttps(DTC_REFERENCE_URL, {
      headers: { Accept: 'application/json' },
      timeoutMs: 25000
    }).then(async upstream => {
      if (!upstream.ok) throw Object.assign(new Error('DTC reference source returned HTTP ' + upstream.status + '.'), { statusCode: 502 });
      const data = await upstream.json();
      if (!Array.isArray(data) || !data.length || !data.some(item => String(item && item.code || '').toUpperCase() === 'P2463')) {
        throw Object.assign(new Error('DTC reference source returned incomplete data.'), { statusCode: 502 });
      }
      dtcReferenceCache = { data, expiresAt: Date.now() + 6 * 60 * 60 * 1000 };
      return data;
    }).finally(() => { dtcReferencePromise = null; });
  }
  return dtcReferencePromise;
}
function escapeDtcHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
}
function renderDtcSeoPage(item, code) {
  const title = item && item.title && item.title.en || 'Generic OBD-II diagnostic trouble code';
  const description = item && item.description && item.description.en || 'General diagnostic trouble code reference.';
  const causes = Array.isArray(item && item.common_causes) ? item.common_causes.map(x => x && x.label && x.label.en).filter(Boolean).slice(0, 8) : [];
  const symptoms = Array.isArray(item && item.symptoms) ? item.symptoms.map(x => x && x.en).filter(Boolean).slice(0, 8) : [];
  const related = Array.isArray(item && item.related_codes) ? item.related_codes.slice(0, 12).filter(x => /^[PBCU][0-3][0-9A-F]{3}$/i.test(String(x))) : [];
  const esc = escapeDtcHtml;
  const list = values => values.length ? '<ul>' + values.map(value => '<li>' + esc(value) + '</li>').join('') + '</ul>' : '<p>Vehicle-specific service information is needed to identify possible causes.</p>';
  const canonical = 'https://ecufileservice.in/dtc/' + code;
  const pageTitle = code + ' Code: ' + title + ' | ECU File Service India';
  const pageDescription = (code + ': ' + description).slice(0, 300);
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>' + esc(pageTitle) + '</title><meta name="description" content="' + esc(pageDescription) + '">' +
    '<meta name="robots" content="index,follow"><link rel="canonical" href="' + canonical + '">' +
    '<script type="application/ld+json">' + JSON.stringify({'@context':'https://schema.org','@type':'TechArticle','headline':code+' – '+title,'description':pageDescription,'mainEntityOfPage':canonical,'author':{'@type':'Organization','name':'ECU File Service India'},'publisher':{'@type':'Organization','name':'ECU File Service India'}}).replace(/</g,'\\u003c') + '<\/script>' +
    '<style>body{font-family:Arial,sans-serif;line-height:1.6;color:#18231e;margin:0;background:#f5f7f3}.wrap{max-width:850px;margin:32px auto;padding:22px;background:#fff;border:1px solid #dce4dc;border-radius:12px}h1{line-height:1.25}a{color:#24543a}li{margin:6px 0}.search{display:inline-block;padding:10px 14px;background:#243b2c;color:white;border-radius:6px;text-decoration:none}</style></head><body><main class="wrap"><nav><a href="/">Home</a> / <a href="/dtc-search.html">DTC Search</a> / '+esc(code)+'</nav>' +
    '<article><h1>' + esc(code) + ' – ' + esc(title) + '</h1><p>' + esc(description) + '</p><h2>Possible causes</h2>' + list(causes) +
    '<h2>Possible symptoms</h2>' + list(symptoms) +
    '<h2>Diagnosis</h2><p>Use a compatible scan tool to confirm the code and check related codes and live data. Inspect the relevant wiring, connectors, power, ground and sensor signals using the vehicle manufacturer’s wiring diagram and service specifications. Do not replace a component based on the code alone.</p>' +
    (related.length ? '<h2>Related DTC codes</h2><ul>' + related.map(value => '<li><a href="/dtc/'+encodeURIComponent(String(value).toUpperCase())+'">'+esc(String(value).toUpperCase())+'</a></li>').join('') + '</ul>' : '') +
    '<p><a class="search" href="/dtc-search.html?q='+encodeURIComponent(code)+'">Search this code in DTC Search</a></p><p><small>Generic OBD-II reference only. Manufacturer-specific definitions, test values and repair procedures can vary by vehicle. Verify with vehicle-specific service information.</small></p></article></main></body></html>';
}

function forumTopicSlug(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'discussion';
}
function forumTopicPath(topic) {
  return '/forum/topic/' + String(topic.id) + '/' + forumTopicSlug(topic.title);
}
function renderForumTopicPage(topic, categoryTitle, replies) {
  const esc = escapeDtcHtml;
  const canonical = 'https://ecufileservice.in' + forumTopicPath(topic);
  const author = String(topic.author_display_name || 'Community member');
  const title = String(topic.title || 'Workshop discussion');
  const body = String(topic.body || '');
  const published = topic.created_at && !Number.isNaN(Date.parse(topic.created_at)) ? new Date(topic.created_at).toISOString() : '';
  const replyMarkup = replies.length
    ? replies.map(reply => '<article class="reply"><div class="meta"><strong>' + esc(reply.author_display_name || 'Community member') + '</strong><time datetime="' + esc(reply.created_at || '') + '">' + esc(reply.created_at ? new Date(reply.created_at).toISOString().slice(0, 10) : '') + '</time></div><p>' + esc(reply.body || '') + '</p></article>').join('')
    : '<p class="muted">No public replies yet. Join the free community to add a useful reply.</p>';
  const schema = {'@context':'https://schema.org','@type':'DiscussionForumPosting','headline':title,'text':body,'datePublished':published || undefined,'mainEntityOfPage':canonical,'author':{'@type':'Person','name':author},'publisher':{'@type':'Organization','name':'ECU File Service India','url':'https://ecufileservice.in/'}};
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<meta name="robots" content="index,follow"><meta name="description" content="' + esc((body || title).slice(0, 260)) + '">' +
    '<link rel="canonical" href="' + canonical + '"><meta property="og:type" content="article"><meta property="og:title" content="' + esc(title + ' | ECU File Service India Forum') + '">' +
    '<meta property="og:description" content="' + esc(body.slice(0, 220)) + '"><meta property="og:url" content="' + canonical + '">' +
    '<title>' + esc(title + ' | ECU File Service India Forum') + '</title><script type="application/ld+json">' + JSON.stringify(schema).replace(/</g, '\\u003c') + '</script>' +
    '<style>*{box-sizing:border-box}body{margin:0;background:#f4f6f1;color:#19231e;font:16px/1.75 Arial,sans-serif}.wrap{max-width:900px;margin:32px auto;padding:24px}.panel{background:#fff;border:1px solid #e2e7de;padding:clamp(20px,4vw,38px)}nav{font-size:13px;margin-bottom:22px}a{color:#4e6827}h1{font-size:clamp(28px,5vw,42px);line-height:1.18;margin:8px 0 12px}.meta{display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap;color:#687469;font-size:12px}.category{display:inline-block;background:#f1f6e4;color:#647832;padding:4px 9px;font-size:11px;text-transform:uppercase}.body{white-space:pre-wrap;overflow-wrap:anywhere;margin:26px 0;color:#344439}.reply{border-top:1px solid #e6ebe2;padding:18px 0}.reply p{white-space:pre-wrap;overflow-wrap:anywhere;margin:8px 0}.muted{color:#657268}.actions{display:flex;gap:10px;flex-wrap:wrap;margin-top:28px}.button{display:inline-block;padding:11px 16px;background:#d4ed72;color:#172119;text-decoration:none;font-weight:700;font-size:13px}.button.alt{background:#19231e;color:#fff}.footer{margin-top:22px;font-size:12px;color:#657268}@media(max-width:600px){.wrap{padding:12px;margin:12px auto}.panel{padding:18px}}</style></head><body><main class="wrap"><article class="panel"><nav><a href="/">Home</a> / <a href="/forum.html">Workshop Forum</a> / ' + esc(categoryTitle || 'Discussion') + '</nav>' +
    '<span class="category">' + esc(categoryTitle || 'Workshop discussion') + '</span><h1>' + esc(title) + '</h1><div class="meta"><strong>By ' + esc(author) + '</strong><time datetime="' + esc(published) + '">' + esc(published ? published.slice(0, 10) : '') + '</time></div>' +
    '<div class="body">' + esc(body) + '</div><h2>Community replies</h2>' + replyMarkup +
    '<div class="actions"><a class="button" href="/forum.html?topic=' + encodeURIComponent(topic.id) + '">Open this discussion ↗</a><a class="button alt" href="/forum.html#forum-account-panel">Create a free account</a></div>' +
    '<p class="footer">Public workshop discussion. Do not share VINs, registration details, customer information, passwords or private files. Confirm vehicle-specific procedures with reliable service information.</p></article></main></body></html>';
}
async function handlePublicForumTopicRequest(request, response, pathname) {
  if (request.method !== 'GET' && request.method !== 'HEAD') { response.writeHead(405, { Allow: 'GET, HEAD' }).end(); return true; }
  const match = pathname.match(/^\/forum\/topic\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})(?:\/([a-z0-9-]{1,80}))?\/?$/i);
  if (!match) { response.writeHead(404).end('Not found'); return true; }
  if (!hasSafeSupabaseConfig) { response.writeHead(503, { 'Cache-Control': 'no-store' }).end('Forum topic is temporarily unavailable.'); return true; }
  const topicId = match[1].toLowerCase();
  try {
    const topicResult = await supabaseRequest(supabaseAnonKey,
      'rest/v1/forum_topics?select=id,category_id,title,body,author_display_name,created_at,is_hidden&id=eq.' + encodeURIComponent(topicId) + '&is_hidden=eq.false&limit=1',
      { timeoutMs: 12000 });
    if (!topicResult.ok) { response.writeHead(503, { 'Cache-Control': 'no-store' }).end('Forum topic is temporarily unavailable.'); return true; }
    const rows = await topicResult.json();
    const topic = Array.isArray(rows) ? rows[0] : null;
    if (!topic || topic.is_hidden) { response.writeHead(404).end('Public topic not found.'); return true; }
    const canonicalPath = forumTopicPath(topic);
    if (pathname !== canonicalPath) { response.writeHead(301, { Location: canonicalPath, 'Cache-Control': 'public, max-age=86400' }).end(); return true; }
    const categoryQuery = topic.category_id
      ? supabaseRequest(supabaseAnonKey, 'rest/v1/forum_categories?select=id,title&id=eq.' + encodeURIComponent(topic.category_id) + '&is_active=eq.true&limit=1', { timeoutMs: 12000 })
      : Promise.resolve(null);
    const repliesQuery = supabaseRequest(supabaseAnonKey,
      'rest/v1/forum_replies?select=id,body,author_display_name,created_at&topic_id=eq.' + encodeURIComponent(topicId) + '&is_hidden=eq.false&order=created_at.asc&limit=200',
      { timeoutMs: 12000 });
    const [categoryResult, repliesResult] = await Promise.all([categoryQuery, repliesQuery]);
    if (repliesResult && !repliesResult.ok) { response.writeHead(503, { 'Cache-Control': 'no-store' }).end('Forum replies are temporarily unavailable.'); return true; }
    const categoryRows = categoryResult && categoryResult.ok ? await categoryResult.json() : [];
    const replies = repliesResult ? await repliesResult.json() : [];
    const html = renderForumTopicPage(topic, Array.isArray(categoryRows) && categoryRows[0] ? categoryRows[0].title : 'Workshop discussion', Array.isArray(replies) ? replies : []);
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=300, stale-while-revalidate=1800', 'X-Content-Type-Options': 'nosniff' });
    response.end(request.method === 'HEAD' ? undefined : html);
  } catch (error) {
    console.warn('[forum-seo] Public topic render failed.', { message: error.message });
    response.writeHead(503, { 'Cache-Control': 'no-store' }).end('Forum topic is temporarily unavailable.');
  }
  return true;
}

async function handleDtcSeoRequest(request, response, pathname) {
  if (request.method !== 'GET' && request.method !== 'HEAD') { response.writeHead(405, { Allow: 'GET, HEAD' }).end(); return true; }
  const match = pathname.match(/^\/dtc\/([PBCU][0-3][0-9A-F]{3})\/?$/i);
  if (!match) { response.writeHead(404).end('Not found'); return true; }
  const code = match[1].toUpperCase();
  try {
    const data = await loadDtcReference();
    const item = data.find(entry => String(entry && entry.code || '').toUpperCase() === code);
    if (!item) { response.writeHead(404, {'Content-Type':'text/plain; charset=utf-8'}).end('DTC code not found in the generic reference.'); return true; }
    response.writeHead(200, {'Content-Type':'text/html; charset=utf-8','Cache-Control':'public, max-age=3600, stale-while-revalidate=21600','X-Content-Type-Options':'nosniff'});
    response.end(request.method === 'HEAD' ? undefined : renderDtcSeoPage(item, code));
  } catch (error) {
    console.warn('[dtc-seo] DTC page render failed.', {code, message:error.message});
    response.writeHead(503, {'Cache-Control':'no-store'}).end('DTC reference is temporarily unavailable.');
  }
  return true;
}

async function handleDtcReference(request, response) {
  if (request.method !== 'GET' && request.method !== 'HEAD') { jsonResponse(response, 405, { error: 'Method Not Allowed' }); return true; }
  try {
    const data = await loadDtcReference();
    response.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'public, max-age=3600, stale-while-revalidate=21600',
      'X-Content-Type-Options': 'nosniff'
    });
    response.end(request.method === 'HEAD' ? undefined : JSON.stringify(data));
  } catch (error) {
    console.warn('[dtc-reference] Reference load failed.', { message: error.message });
    jsonResponse(response, 503, { error: 'DTC reference is temporarily unavailable. Please retry shortly.' });
  }
  return true;
}

async function handleApi(request, response, url) {
  if (url.pathname === '/api/webhooks/razorpay') return handleRazorpayWebhook(request, response, {
    webhookSecret: razorpayWebhookSecret,
    serviceRoleAvailable: Boolean(supabaseServiceRoleKey),
    razorpayConfigured: hasRazorpayConfig(),
    serviceToken,
    supabaseRequest,
    razorpayApi,
    paymentProof,
    createCustomerOrderNotification,
    sendTelegramAdminMessage,
    triggerNotificationWorker,
    jsonResponse
  });
  if (url.pathname === '/api/dtc-reference') return handleDtcReference(request, response);
  if (url.pathname === '/api/health') { jsonResponse(response, 200, { configured: hasSafeSupabaseConfig, paymentConfigured: paymentsConfigured(), paymentReadiness: paymentReadinessChecks() }); return true; }
  if (url.pathname === '/api/site-content') return handlePublicSiteContent(request, response);
  if (url.pathname === '/api/software-products') return handlePublicSoftwareProducts(request, response);
  if (url.pathname === '/api/admin/software-products') return handleAdminSoftwareProducts(request, response);
  if (url.pathname === '/api/site-page-content') return handlePublicSitePageContent(request, response, url);
  if (url.pathname === '/api/admin/site-page-content') return handleAdminSitePageContent(request, response);
  if (url.pathname === '/api/admin/users') return handleAdminUsers(request, response);
  if (url.pathname === '/api/admin/moderation') return handleAdminCentralModeration(request, response, url);
  if (url.pathname === '/api/admin/audit-event') return handleAdminAuditEvent(request, response);
  if (url.pathname === '/api/admin/advertising/quotes') return handleAdminAdvertisingQuotes(request, response);
  if (url.pathname === '/api/advertising/quote') return handlePublicAdvertisingQuote(request, response);
  if (url.pathname === '/api/advertising/payment/create-order') return handleCreateAdvertisingPayment(request, response);
  if (url.pathname === '/api/advertising/payment/verify') return handleVerifyAdvertisingPayment(request, response);
  if (url.pathname === '/api/advertising/payment/reconcile') return handleReconcileAdvertisingPayment(request, response);
  if (url.pathname === '/api/advertising/inquiries') return handleAdvertisingInquiry(request, response);
  if (url.pathname === '/api/site-settings') return handlePublicSiteSettings(request, response);
  if (url.pathname === '/api/admin/site-settings') return handleAdminSiteSettings(request, response);
  if (url.pathname === '/api/admin/software-requests/payment-link') return handleAdminCreateSoftwarePaymentLink(request, response);
  if (url.pathname === '/api/admin/software-requests/verify-payment') return handleAdminVerifySoftwarePayment(request, response);
  if (url.pathname === '/api/customer/software-request-notification') return handleCustomerSoftwareRequestNotification(request, response);
  if (url.pathname === '/api/customer/software-download') return handleCustomerSoftwareDownload(request, response);
  if (url.pathname === '/api/admin/site-content') return handleAdminSiteContent(request, response);
  if (url.pathname === '/api/admin/advertising/inquiries') return handleAdminAdvertisingInquiries(request, response);
  if (url.pathname === '/api/pricing') return handlePricing(request, response);
  if (url.pathname === '/api/checkout/intents') return handleCreateCheckoutIntent(request, response);
  const stageMatch = url.pathname.match(/^\/api\/checkout\/intents\/([0-9a-f-]{36})\/stage$/i);
  if (stageMatch) return handleStageCheckoutIntent(request, response, stageMatch[1]);
  if (url.pathname === '/api/payment/create-order' || url.pathname === '/api/payments/orders') return handleCreateRazorpayOrder(request, response);
  if (url.pathname === '/api/payment/verify' || url.pathname === '/api/payments/complete') return handleVerifyRazorpay(request, response);
  if (url.pathname === '/api/payment/reconcile') return handleReconcilePayment(request, response);
  if (url.pathname === '/api/payment/paypal/create-order' || url.pathname === '/api/payment/paypal/capture') { jsonResponse(response, 410, { error: 'PayPal is disabled. Use Razorpay checkout instead.' }); return true; }
  if (url.pathname === '/api/admin/orders/processed-file-notification') return handleAdminProcessedFileNotification(request, response);
  if (url.pathname === '/api/admin/orders/processed-file' && request.method === 'DELETE') return handleAdminDeleteProcessedFile(request, response);
  if (url.pathname === '/api/admin/orders/messages/manage' && ['PATCH', 'DELETE'].includes(request.method)) return handleAdminManageMessage(request, response);
  if (url.pathname === '/api/admin/orders/revision-status') return handleAdminRevisionStatus(request, response);
  if (url.pathname === '/api/admin/orders/status') return handleAdminStatus(request, response);
  if (url.pathname === '/api/admin/payment-status') return handleAdminPaymentStatus(request, response);
  if (url.pathname === '/api/admin/orders/second-stage-amount' || url.pathname === '/api/admin/orders/set-second-stage' || url.pathname === '/api/admin/orders/second-stage/create-payment-link') return handleAdminCreateSecondStagePaymentLink(request, response);
  if (url.pathname === '/api/admin/orders/second-stage/mark-paid') return handleAdminMarkSecondStagePaid(request, response);
  if (url.pathname === '/api/admin/orders/second-stage/mark-unpaid') return handleAdminMarkSecondStageUnpaid(request, response);
  if (url.pathname === '/api/orders/messages' && request.method === 'GET') return handleGetMessages(request, response, url);
  if (url.pathname === '/api/orders/messages' && request.method === 'POST') return handleSendMessage(request, response);
  if (url.pathname === '/api/admin/orders/messages' && request.method === 'GET') return handleAdminGetMessages(request, response, url);
  if (url.pathname === '/api/admin/orders/messages/reply' && request.method === 'POST') return handleAdminReply(request, response);
  if (url.pathname === '/api/admin/orders/messages/unread' && request.method === 'GET') return handleAdminUnreadMessageNotifications(request, response);

  const proxyRoute = url.pathname.match(/^\/api\/supabase\/(auth\/v1|rest\/v1|storage\/v1)(\/.*)?$/);
  if (!proxyRoute) return false;
  if (!hasSafeSupabaseConfig) { jsonResponse(response, 503, { error: 'Supabase is not configured on this server.' }); return true; }
  if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method)) { jsonResponse(response, 405, { error: 'Method Not Allowed' }); return true; }
  try {
    const body = ['GET', 'DELETE'].includes(request.method) ? undefined : await (async () => {
      const chunks = []; let size = 0;
      for await (const chunk of request) { size += chunk.length; if (size > 8 * 1024 * 1024) throw Object.assign(new Error('Supabase proxy body exceeds the 8 MB metadata limit.'), { statusCode: 413 }); chunks.push(chunk); }
      return Buffer.concat(chunks);
    })();
    const route = `${proxyRoute[1]}${proxyRoute[2] || ''}${url.search}`;
    const incomingAuthorization = request.headers.authorization || '';
    const authorization = /^Bearer\s+[A-Za-z0-9._~-]+$/i.test(incomingAuthorization) ? incomingAuthorization : isLegacyAnonJwt(supabaseAnonKey) ? `Bearer ${supabaseAnonKey}` : null;
    const upstream = await requestHttps(`${supabaseUrl}/${route.replace(/^\//, '')}`, { method: request.method, headers: { apikey: supabaseAnonKey, ...(authorization ? { Authorization: authorization } : {}), ...(request.headers['content-type'] ? { 'Content-Type': request.headers['content-type'] } : {}), ...(request.headers.accept ? { Accept: request.headers.accept } : {}), ...(request.headers.prefer ? { Prefer: request.headers.prefer } : {}), ...(request.headers['x-upsert'] ? { 'x-upsert': request.headers['x-upsert'] } : {}) }, ...(body ? { body } : {}), timeoutMs: 60000 });
    const result = Buffer.from(await upstream.arrayBuffer());
    response.writeHead(upstream.status, { 'Content-Type': upstream.headers.get('content-type') || 'application/octet-stream', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    response.end(result);
  } catch (error) { jsonResponse(response, error.statusCode || 502, { error: error.message || 'Supabase request failed.' }); }
  return true;
}

async function handlePublicSoftwareSeoRequest(request, response, pathname) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return true;
  }
  if (pathname === '/sitemap.xml') {
    let sitemap;
    try { sitemap = await fs.promises.readFile(path.join(root, 'sitemap.xml'), 'utf8'); }
    catch { response.writeHead(500).end(); return true; }
    if (supabaseServiceRoleKey && sitemap.includes('</urlset>')) {
      try {
        const result = await supabaseRequest(serviceToken(),
          'rest/v1/software_products?select=id,title,description,is_published,created_at,updated_at&is_published=eq.true&order=updated_at.desc&limit=1000',
          { timeoutMs: 12000 });
        if (result.ok) {
          const products = await result.json();
          const entries = buildSoftwareSitemapEntries(products);
          if (entries) sitemap = sitemap.replace('</urlset>', entries + '</urlset>');
        } else {
          console.warn('[software-seo] Dynamic sitemap query failed; serving static sitemap.', { status: result.status });
        }
      } catch (error) {
        console.warn('[software-seo] Dynamic sitemap unavailable; serving static sitemap.', { message: error.message });
      }
    }
    if (hasSafeSupabaseConfig && sitemap.includes('</urlset>')) {
      try {
        const forumResult = await supabaseRequest(supabaseAnonKey,
          'rest/v1/forum_topics?select=id,title,updated_at,created_at&is_hidden=eq.false&order=updated_at.desc&limit=1000',
          { timeoutMs: 12000 });
        if (forumResult.ok) {
          const forumTopics = await forumResult.json();
          const entries = (Array.isArray(forumTopics) ? forumTopics : [])
            .filter(topic => topic && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(topic.id || '')))
            .map(topic => {
              const lastmod = topic.updated_at || topic.created_at;
              const date = lastmod && !Number.isNaN(Date.parse(lastmod)) ? '<lastmod>' + new Date(lastmod).toISOString().slice(0, 10) + '</lastmod>' : '';
              return '<url><loc>https://ecufileservice.in' + forumTopicPath(topic) + '</loc>' + date + '<changefreq>weekly</changefreq><priority>0.7</priority></url>';
            }).join('');
          if (entries) sitemap = sitemap.replace('</urlset>', entries + '</urlset>');
        } else {
          console.warn('[forum-seo] Public topic sitemap query failed; serving the base sitemap.', { status: forumResult.status });
        }
      } catch (error) {
        console.warn('[forum-seo] Public topic sitemap unavailable; serving the base sitemap.', { message: error.message });
      }
    }
    response.writeHead(200, {
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
      'X-Content-Type-Options': 'nosniff'
    });
    response.end(request.method === 'HEAD' ? undefined : sitemap);
    return true;
  }
  if (!pathname.startsWith('/software/')) return false;
  const productId = productIdFromPath(pathname);
  if (!productId || !supabaseServiceRoleKey) { response.writeHead(404).end('Not found'); return true; }
  try {
    const result = await supabaseRequest(serviceToken(),
      'rest/v1/software_products?id=eq.' + encodeURIComponent(productId) +
      '&is_published=eq.true&select=id,title,description,version,price_paise,price_visible,currency,image_url,product_url,contact_url,is_published,created_at,updated_at&limit=1',
      { timeoutMs: 12000 });
    if (!result.ok) { response.writeHead(503, { 'Cache-Control': 'no-store' }).end('Software details are temporarily unavailable.'); return true; }
    const rows = await result.json();
    const product = rows?.[0];
    if (!isIndexableSoftwareProduct(product)) { response.writeHead(404).end('Not found'); return true; }
    const canonicalPath = softwareProductPath(product);
    if (pathname.replace(/\/$/, '') !== canonicalPath) {
      response.writeHead(301, { Location: canonicalPath, 'Cache-Control': 'public, max-age=86400' }).end();
      return true;
    }
    const html = renderSoftwareProductPage(product);
    response.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    });
    response.end(request.method === 'HEAD' ? undefined : html);
    return true;
  } catch (error) {
    console.warn('[software-seo] Product page request failed.', { message: error.message });
    response.writeHead(503, { 'Cache-Control': 'no-store' }).end('Software details are temporarily unavailable.');
    return true;
  }
}

function createHttpServer() {
  const server = http.createServer((request, response) => {
    // Baseline browser hardening on every response, including API and error paths.
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('X-Frame-Options', 'DENY');
    response.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    response.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=()');
    // Enable HSTS for the HTTPS site without imposing a policy on future subdomains.
    response.setHeader('Strict-Transport-Security', 'max-age=31536000');
    let requestUrl;
    try {
      requestUrl = new URL(request.url, 'http://localhost');
    } catch {
      response.writeHead(400, { 'Cache-Control': 'no-store' }).end('Bad request');
      return;
    }
    // Consolidate the duplicate homepage URL onto the canonical root URL.
    if (requestUrl.pathname === '/index.html' && (request.method === 'GET' || request.method === 'HEAD')) {
      response.writeHead(301, { Location: `/${requestUrl.search}`, 'Cache-Control': 'public, max-age=86400' }).end();
      return;
    }
    const origin = request.headers.origin;
    if (origin) {
      response.setHeader('Vary', 'Origin');
      if (isAllowedCorsOrigin(origin)) {
        response.setHeader('Access-Control-Allow-Origin', origin);
        response.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
        response.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, apikey, x-client-info, x-upsert');
      }
    }
    if (request.method === 'OPTIONS' && requestUrl.pathname.startsWith('/api/')) { response.writeHead(origin && !isAllowedCorsOrigin(origin) ? 403 : 204).end(); return; }
    if (requestUrl.pathname.startsWith('/api/')) {
      handleApi(request, response, requestUrl).then(handled => { if (!handled && !response.writableEnded) jsonResponse(response, 404, { error: 'API endpoint not found.' }); }).catch(error => { if (!response.writableEnded) jsonResponse(response, error.statusCode || 500, { error: error.message || 'API request failed.' }); });
      return;
    }
    let pathname;
    try { pathname = decodeURIComponent(requestUrl.pathname); } catch { response.writeHead(400).end('Bad request'); return; }
    if (pathname.startsWith('/forum/topic/')) {
      handlePublicForumTopicRequest(request, response, pathname).catch(error => {
        if (!response.writableEnded) response.writeHead(500).end('Request failed');
        console.warn('[forum-seo] Public topic route failed.', { message: error.message });
      });
      return;
    }
    if (pathname === '/sitemap.xml' || pathname.startsWith('/software/')) {
      handlePublicSoftwareSeoRequest(request, response, pathname).catch(error => {
        if (!response.writableEnded) response.writeHead(500).end('Request failed');
        console.warn('[software-seo] Public route failed.', { message: error.message });
      });
      return;
    }
    if (pathname.toLowerCase().startsWith('/dtc/')) {
      handleDtcSeoRequest(request, response, pathname).catch(error => {
        if (!response.writableEnded) response.writeHead(500).end('Request failed');
        console.warn('[dtc-seo] Public route failed.', { message: error.message });
      });
      return;
    }
    if (pathname === '/robots.txt') {
      const robotsBody = [
        'User-agent: Google-InspectionTool',
        'Allow: /',
        'Allow: /ecu-file-services.html',
        'Disallow: /admin',
        'Disallow: /admin.html',
        'Disallow: /api/',
        '',
        'User-agent: Googlebot',
        'Allow: /',
        'Allow: /ecu-file-services.html',
        'Disallow: /admin',
        'Disallow: /admin.html',
        'Disallow: /api/',
        '',
        'User-agent: *',
        'Allow: /',
        'Allow: /ecu-file-services.html',
        'Disallow: /admin',
        'Disallow: /admin.html',
        'Disallow: /api/',
        '',
        'Sitemap: https://ecufileservice.in/sitemap.xml',
        ''
      ].join('\n');
      response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0', 'Pragma': 'no-cache', 'Expires': '0', 'X-Content-Type-Options': 'nosniff' });
      response.end(robotsBody);
      return;
    }
    const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    if (!publicFiles.has(relative)) { response.writeHead(404).end('Not found'); return; }
    const target = path.join(root, relative);
    fs.readFile(target, (error, contents) => { if (error) { response.writeHead(error.code === 'ENOENT' ? 404 : 500, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found'); return; } const cacheControl = relative.endsWith('.html') ? 'no-store' : 'no-cache, must-revalidate'; response.writeHead(200, { 'Content-Type': mime[path.extname(target)] || 'application/octet-stream', 'Cache-Control': cacheControl, 'X-Content-Type-Options': 'nosniff' }); response.end(contents); });
  });
  return server;
}

if (require.main === module) {
  const server = createHttpServer();
  server.listen(port, '0.0.0.0', () => {
    console.log(`ECU File Service India is listening on port ${port}`);
    loadDtcReference().catch(error => console.warn('[dtc-reference] Background preload failed.', { message: error.message }));
    cleanupExpiredCheckoutIntents().catch(() => {});
    triggerCleanupWorker(2000);
    triggerNotificationWorker(1000);
  });
} else if (process.env.NODE_ENV === 'test') {
  module.exports = { createHttpServer, flushNotificationOutbox, cleanupExpiredCheckoutIntents, cleanupExpiredSoftwareRequests, setTestUpstreamRequest(handler) { if (handler !== null && typeof handler !== 'function') throw new TypeError('Test upstream must be a function or null.'); testUpstreamRequest = handler; } };
}
