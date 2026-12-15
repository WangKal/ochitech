const { decryptJson } = require('./integrationCrypto');


function darajaTimestamp() {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Nairobi', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date());
  const part = (type) => parts.find((entry) => entry.type === type)?.value || '00';
  return `${part('year')}${part('month')}${part('day')}${part('hour')}${part('minute')}${part('second')}`;
}

function normalizePhone(value) {
  const digits = String(value || '').replace(/\D/g, '');
  if (/^0[17]\d{8}$/.test(digits)) return `254${digits.slice(1)}`;
  if (/^[17]\d{8}$/.test(digits)) return `254${digits}`;
  if (/^254[17]\d{8}$/.test(digits)) return digits;
  throw new Error('Enter a valid Kenyan M-Pesa phone number, e.g. 0712345678.');
}

async function getCompanyMpesaConfig(pool, companyId) {
  const [rows] = await pool.execute(
    `SELECT environment, is_enabled, settings_json, secrets_encrypted
     FROM company_integrations
     WHERE company_id = ? AND integration_type = 'MPESA' LIMIT 1`,
    [companyId]
  );
  if (!rows.length || !rows[0].is_enabled) throw new Error('M-Pesa has not been enabled and configured for this company.');
  const row = rows[0];
  const settings = typeof row.settings_json === 'string' ? JSON.parse(row.settings_json) : (row.settings_json || {});
  const secrets = decryptJson(row.secrets_encrypted);
  for (const key of ['consumer_key', 'consumer_secret', 'short_code', 'passkey']) {
    if (!secrets[key]) throw new Error(`M-Pesa configuration is missing ${key.replaceAll('_', ' ')}.`);
  }
  const production = row.environment === 'PRODUCTION';
  return {
    environment: row.environment,
    baseUrl: production ? 'https://api.safaricom.co.ke' : 'https://sandbox.safaricom.co.ke',
    callbackUrl: settings.callback_url || process.env.MPESA_CALLBACK_BASE_URL,
    shortCode: String(secrets.short_code),
    passkey: secrets.passkey,
    consumerKey: secrets.consumer_key,
    consumerSecret: secrets.consumer_secret,
    transactionType: settings.transaction_type || 'CustomerPayBillOnline',
    accountReferencePrefix: settings.account_reference_prefix || 'OCHITECH',
    partyB: String(secrets.party_b || secrets.short_code),
  };
}

async function getAccessToken(config) {
  const credentials = Buffer.from(`${config.consumerKey}:${config.consumerSecret}`).toString('base64');
  const response = await fetch(`${config.baseUrl}/oauth/v1/generate?grant_type=client_credentials`, {
    headers: { Authorization: `Basic ${credentials}` },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || !body.access_token) throw new Error(body.errorMessage || 'Safaricom OAuth authentication failed.');
  return body.access_token;
}

function getCallbackBasePath(config, endpoint) {
  const callbackToken = process.env.MPESA_CALLBACK_TOKEN;
  if (!callbackToken) throw new Error('MPESA_CALLBACK_TOKEN is required to protect public Safaricom callback URLs.');
  if (!config.callbackUrl) throw new Error('Set MPESA_CALLBACK_BASE_URL to the public HTTPS callback base URL.');
  return `${config.callbackUrl.replace(/\/$/, '')}/api/integrations/mpesa/${encodeURIComponent(callbackToken)}/${endpoint}`;
}

async function registerC2bUrls(config) {
  if (!config.callbackUrl) throw new Error('Set MPESA_CALLBACK_BASE_URL to the public HTTPS callback base URL.');
  const token = await getAccessToken(config);
  const response = await fetch(`${config.baseUrl}/mpesa/c2b/v1/registerurl`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ShortCode: config.shortCode,
      ResponseType: 'Completed',
      ConfirmationURL: getCallbackBasePath(config, 'c2b-confirmation'),
      ValidationURL: getCallbackBasePath(config, 'c2b-validation'),
    }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || body.ResponseCode && String(body.ResponseCode) !== '0') throw new Error(body.errorMessage || body.ResponseDescription || 'C2B URL registration failed.');
  return body;
}

async function queryStkPush(config, checkoutRequestId) {
  const timestamp = darajaTimestamp();
  const password = Buffer.from(`${config.shortCode}${config.passkey}${timestamp}`).toString('base64');
  const token = await getAccessToken(config);
  const response = await fetch(`${config.baseUrl}/mpesa/stkpushquery/v1/query`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ BusinessShortCode: config.shortCode, Password: password, Timestamp: timestamp, CheckoutRequestID: checkoutRequestId }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || String(body.ResponseCode) !== '0') throw new Error(body.errorMessage || body.ResponseDescription || 'Unable to verify the STK Push transaction with Safaricom.');
  return body;
}

async function initiateStkPush(config, { phone, amount, accountReference, transactionDesc }) {
  if (!config.callbackUrl) throw new Error('Set MPESA_CALLBACK_BASE_URL to the public HTTPS callback base URL.');
  const msisdn = normalizePhone(phone);
  const timestamp = darajaTimestamp();
  const password = Buffer.from(`${config.shortCode}${config.passkey}${timestamp}`).toString('base64');
  const token = await getAccessToken(config);
  const response = await fetch(`${config.baseUrl}/mpesa/stkpush/v1/processrequest`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      BusinessShortCode: config.shortCode,
      Password: password,
      Timestamp: timestamp,
      TransactionType: config.transactionType,
      Amount: Math.round(Number(amount)),
      PartyA: msisdn,
      PartyB: config.partyB,
      PhoneNumber: msisdn,
      CallBackURL: getCallbackBasePath(config, 'stk-callback'),
      AccountReference: String(accountReference).slice(0, 12),
      TransactionDesc: String(transactionDesc || 'POS payment').slice(0, 13),
    }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || String(body.ResponseCode) !== '0' || !body.CheckoutRequestID) {
    throw new Error(body.errorMessage || body.ResponseDescription || 'Safaricom did not accept the STK Push request.');
  }
  return { ...body, phone: msisdn };
}

module.exports = { getCompanyMpesaConfig, initiateStkPush, registerC2bUrls, queryStkPush, normalizePhone };
