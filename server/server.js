
require("dotenv").config({ path: require("path").join(__dirname, ".env") });

const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const mysql = require("mysql2/promise");
const session = require("express-session");
const MySQLSessionStore = require("./mysqlSessionStore");
const bcrypt = require("bcryptjs");
const createAuthMiddleware = require("./authMiddleware");
const { encryptJson, decryptJson } = require("./integrationCrypto");
const { getCompanyMpesaConfig, initiateStkPush, registerC2bUrls, queryStkPush } = require("./mpesaService");
const { queueEtimsInvoice, activateEtimsDevice, submitEtimsInvoice } = require("./etimsService");

const app = express();

app.set('trust proxy', 1);

const PORT = Number(process.env.PORT || 3001);

app.use(helmet());

const allowedOrigins = [
  "http://localhost:5173",
  "http://127.0.0.1:5173",
  process.env.FRONTEND_ORIGIN,
].filter(Boolean);

app.use(
  cors({
    origin(origin, callback) {
      if (!origin || allowedOrigins.includes(origin)) {
        return callback(null, true);
      }

      return callback(new Error(`${process.env.FRONTEND_ORIGIN} Origin not allowed by CORS`));
    },
    credentials: true,
  })
);

app.use(express.json());
const pool = mysql.createPool({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
    // Required for TiDB Serverless
  ssl: {
    minVersion: 'TLSv1.2'
  },
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0,
});
const {
  requireAuth,
  requireCompanyAccess,
  requirePermission,
} = createAuthMiddleware({ pool });

// Finalize a draft only after a verified M-Pesa confirmation. Stock deduction,
// payment completion and sale completion are committed atomically.
async function finalizeMpesaSale({ companyId, saleId, amount, receipt, rawCallback, channel, environment, phone, paymentId, mpesaTransactionId }) {
  const connection = await pool.getConnection();
  let started = false;
  try {
    await connection.beginTransaction();
    started = true;
    const [sales] = await connection.query(
      `SELECT sale_id, company_id, branch_id, sale_number, total_amount, sale_status
       FROM sales WHERE sale_id = ? AND company_id = ? FOR UPDATE`,
      [saleId, companyId]
    );
    if (!sales.length) throw Object.assign(new Error('Matching bill was not found.'), { statusCode: 404 });
    const sale = sales[0];
    if (Number(sale.total_amount) !== Number(amount)) throw Object.assign(new Error('M-Pesa amount does not match the bill total.'), { statusCode: 409 });
    if (sale.sale_status === 'COMPLETED') {
      await connection.commit(); started = false;
      return { alreadyCompleted: true, saleNumber: sale.sale_number };
    }
    if (sale.sale_status !== 'DRAFT') throw Object.assign(new Error('Only a draft bill can receive this M-Pesa payment.'), { statusCode: 409 });

    const [items] = await connection.query(
      `SELECT si.product_id, si.quantity, p.product_name
       FROM sale_items si INNER JOIN products p ON p.product_id = si.product_id AND p.company_id = ?
       WHERE si.sale_id = ? ORDER BY si.product_id`, [companyId, saleId]
    );
    if (!items.length) throw new Error('The bill has no valid items.');
    for (const item of items) {
      const [stock] = await connection.query(
        `SELECT inventory_id, quantity_on_hand, reserved_quantity FROM inventory
         WHERE product_id = ? AND branch_id = ? FOR UPDATE`, [item.product_id, sale.branch_id]
      );
      if (stock.length !== 1 || Number(stock[0].quantity_on_hand) - Number(stock[0].reserved_quantity || 0) < Number(item.quantity)) {
        throw Object.assign(new Error(`Insufficient stock to complete ${item.product_name}.`), { statusCode: 409 });
      }
      const [updated] = await connection.query(
        `UPDATE inventory SET quantity_on_hand = quantity_on_hand - ?
         WHERE inventory_id = ? AND quantity_on_hand >= ?`, [item.quantity, stock[0].inventory_id, item.quantity]
      );
      if (updated.affectedRows !== 1) throw Object.assign(new Error(`Stock changed while completing ${item.product_name}.`), { statusCode: 409 });
      await connection.query(
        `INSERT INTO stock_movements (product_id, branch_id, movement_type, quantity_change, reference_type, reference_id, notes)
         VALUES (?, ?, 'SALE', ?, 'SALE', ?, ?)`,
        [item.product_id, sale.branch_id, -Number(item.quantity), saleId, `M-Pesa sale ${sale.sale_number}`]
      );
    }

    let resolvedPaymentId = paymentId;
    if (!resolvedPaymentId) {
      const [paymentRows] = await connection.query(
        `SELECT payment_id FROM payments WHERE sale_id = ? AND payment_method = 'MPESA' ORDER BY payment_id DESC LIMIT 1 FOR UPDATE`, [saleId]
      );
      resolvedPaymentId = paymentRows[0]?.payment_id || null;
    }
    if (resolvedPaymentId) {
      await connection.query(
        `UPDATE payments SET amount = ?, payment_reference = ?, payment_status = 'COMPLETED', paid_at = NOW()
         WHERE payment_id = ?`, [amount, receipt, resolvedPaymentId]
      );
    } else {
      const [payment] = await connection.query(
        `INSERT INTO payments (sale_id, payment_method, amount, payment_reference, payment_status, paid_at)
         VALUES (?, 'MPESA', ?, ?, 'COMPLETED', NOW())`, [saleId, amount, receipt]
      );
      resolvedPaymentId = payment.insertId;
    }
    await connection.query(
      `UPDATE sales SET sale_status = 'COMPLETED', collection_status = 'COLLECTED'
       WHERE sale_id = ? AND company_id = ? AND sale_status = 'DRAFT'`, [saleId, companyId]
    );
    await connection.query(
      `UPDATE mpesa_transactions SET payment_id = ?, transaction_status = 'COMPLETED',
       mpesa_receipt_number = COALESCE(?, mpesa_receipt_number), raw_callback = ?
       WHERE company_id = ? AND sale_id = ? AND transaction_status IN ('INITIATED','PENDING')
         AND (? IS NULL OR mpesa_transaction_id = ?)`,
      [resolvedPaymentId, receipt || null, JSON.stringify(rawCallback || {}), companyId, saleId, mpesaTransactionId || null, mpesaTransactionId || null]
    );
    const [etims] = await connection.query(
      `SELECT environment, is_enabled FROM company_integrations
       WHERE company_id = ? AND integration_type = 'ETIMS' LIMIT 1`, [companyId]
    );
    if (etims.length && etims[0].is_enabled) {
      await queueEtimsInvoice(connection, { companyId, saleId, saleNumber: sale.sale_number, environment: etims[0].environment });
    }
    await connection.commit(); started = false;
    if (etims.length && etims[0].is_enabled) {
      setImmediate(() => submitEtimsInvoice(pool, companyId, saleId).catch((error) => console.error('eTIMS invoice submission failed:', error.message)));
    }
    return { alreadyCompleted: false, saleNumber: sale.sale_number };
  } catch (error) {
    if (started) await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

// Public Safaricom callbacks. They are correlated to stored, company-scoped
// requests and never trust a callback to choose its own tenant or sale.
app.post('/api/integrations/mpesa/:callbackToken/stk-callback', async (req, res) => {
  if (!process.env.MPESA_CALLBACK_TOKEN || req.params.callbackToken !== process.env.MPESA_CALLBACK_TOKEN) return res.sendStatus(404);
  try {
    const callback = req.body?.Body?.stkCallback;
    if (!callback?.CheckoutRequestID) return res.json({ ResultCode: 0, ResultDesc: 'Accepted' });
    const [rows] = await pool.execute(
      `SELECT * FROM mpesa_transactions WHERE checkout_request_id = ? LIMIT 1`, [callback.CheckoutRequestID]
    );
    if (!rows.length) return res.json({ ResultCode: 0, ResultDesc: 'Accepted' });
    const tx = rows[0];
    if (Number(callback.ResultCode) !== 0) {
      await pool.execute(
        `UPDATE mpesa_transactions SET transaction_status = 'FAILED', result_code = ?, result_description = ?, raw_callback = ?
         WHERE mpesa_transaction_id = ? AND transaction_status <> 'COMPLETED'`,
        [String(callback.ResultCode), String(callback.ResultDesc || 'Payment failed').slice(0,255), JSON.stringify(req.body), tx.mpesa_transaction_id]
      );
      if (tx.payment_id) await pool.execute(`UPDATE payments SET payment_status = 'FAILED' WHERE payment_id = ? AND payment_status = 'PENDING'`, [tx.payment_id]);
      return res.json({ ResultCode: 0, ResultDesc: 'Accepted' });
    }
    const items = callback.CallbackMetadata?.Item || [];
    const value = (name) => items.find((item) => item.Name === name)?.Value;
    const amount = Number(value('Amount'));
    const receipt = String(value('MpesaReceiptNumber') || '');
    if (!Number.isFinite(amount) || !receipt || Math.round(amount) !== Math.round(Number(tx.amount))) {
      await pool.execute(`UPDATE mpesa_transactions SET transaction_status = 'UNMATCHED', raw_callback = ? WHERE mpesa_transaction_id = ?`, [JSON.stringify(req.body), tx.mpesa_transaction_id]);
      return res.json({ ResultCode: 0, ResultDesc: 'Accepted' });
    }
    const mpesaConfig = await getCompanyMpesaConfig(pool, Number(tx.company_id));
    const verified = await queryStkPush(mpesaConfig, callback.CheckoutRequestID);
    if (String(verified.ResultCode) !== '0') {
      await pool.execute(`UPDATE mpesa_transactions SET transaction_status = 'UNMATCHED', result_code = ?, result_description = ?, raw_callback = ? WHERE mpesa_transaction_id = ?`, [String(verified.ResultCode || ''), String(verified.ResultDesc || 'Safaricom transaction status did not confirm success').slice(0, 255), JSON.stringify(req.body), tx.mpesa_transaction_id]);
      return res.json({ ResultCode: 0, ResultDesc: 'Accepted for reconciliation' });
    }
    await finalizeMpesaSale({ companyId: tx.company_id, saleId: tx.sale_id, amount, receipt, rawCallback: req.body, channel: 'STK_PUSH', environment: tx.environment, phone: value('PhoneNumber'), paymentId: tx.payment_id, mpesaTransactionId: tx.mpesa_transaction_id });
    return res.json({ ResultCode: 0, ResultDesc: 'Accepted' });
  } catch (error) {
    console.error('M-Pesa STK callback processing failed:', error.message);
    return res.json({ ResultCode: 0, ResultDesc: 'Accepted for reconciliation' });
  }
});

app.post('/api/integrations/mpesa/:callbackToken/c2b-validation', async (req, res) => {
  if (!process.env.MPESA_CALLBACK_TOKEN || req.params.callbackToken !== process.env.MPESA_CALLBACK_TOKEN) return res.sendStatus(404);
  try {
    const shortCode = String(req.body?.BusinessShortCode || '');
    const reference = String(req.body?.BillRefNumber || '').trim();
    const amount = Number(req.body?.TransAmount);
    const [configs] = await pool.execute(
      `SELECT company_id, secrets_encrypted FROM company_integrations
       WHERE integration_type = 'MPESA' AND is_enabled = 1`
    );
    let companyId = null;
    for (const config of configs) {
      try {
        const secret = decryptJson(config.secrets_encrypted);
        if (String(secret.short_code) === shortCode) { companyId = Number(config.company_id); break; }
      } catch (_) { /* continue checking the other tenant configurations */ }
    }
    if (!companyId || !Number.isFinite(amount) || amount <= 0) return res.json({ ResultCode: 1, ResultDesc: 'Invalid payment details.' });
    // Till/Buy Goods C2B transactions may arrive without an invoice reference.
    // Accept them for receipt capture and send them to the unmatched-payment queue.
    if (!reference) return res.json({ ResultCode: 0, ResultDesc: 'Accepted for reconciliation' });
    const [sales] = await pool.execute(
      `SELECT sale_id, total_amount, sale_status FROM sales
       WHERE company_id = ? AND sale_number = ? LIMIT 1`, [companyId, reference]
    );
    if (!sales.length || sales[0].sale_status !== 'DRAFT' || Number(sales[0].total_amount) !== amount) {
      return res.json({ ResultCode: 1, ResultDesc: 'Bill not found or amount does not match.' });
    }
    return res.json({ ResultCode: 0, ResultDesc: 'Accepted' });
  } catch (error) {
    console.error('M-Pesa C2B validation failed:', error.message);
    return res.json({ ResultCode: 1, ResultDesc: 'Validation unavailable.' });
  }
});

app.post('/api/integrations/mpesa/:callbackToken/c2b-confirmation', async (req, res) => {
  if (!process.env.MPESA_CALLBACK_TOKEN || req.params.callbackToken !== process.env.MPESA_CALLBACK_TOKEN) return res.sendStatus(404);
  try {
    const body = req.body || {};
    const shortCode = String(body.BusinessShortCode || '');
    const reference = String(body.BillRefNumber || '').trim();
    const receipt = String(body.TransID || '').trim();
    const amount = Number(body.TransAmount);
    if (!shortCode || !receipt || !Number.isFinite(amount) || amount <= 0) return res.json({ ResultCode: 0, ResultDesc: 'Accepted for reconciliation' });
    const [configs] = await pool.execute(
      `SELECT ci.company_id, ci.environment, ci.secrets_encrypted
       FROM company_integrations ci WHERE ci.integration_type = 'MPESA' AND ci.is_enabled = 1`
    );
    let match = null;
    for (const config of configs) {
      try { const secret = decryptJson(config.secrets_encrypted); if (String(secret.short_code) === shortCode) { match = { ...config, shortCode }; break; } } catch (_) { /* ignore unreadable tenant credentials */ }
    }
    if (!match) return res.json({ ResultCode: 0, ResultDesc: 'Accepted for reconciliation' });
    let sale = null;
    if (reference) {
      const [sales] = await pool.execute(
        `SELECT sale_id, total_amount, sale_status FROM sales
         WHERE company_id = ? AND sale_number = ? LIMIT 1`, [match.company_id, reference]
      );
      if (sales.length && Number(sales[0].total_amount) === amount && sales[0].sale_status === 'DRAFT') sale = sales[0];
    }
    const [inserted] = await pool.execute(
      `INSERT INTO mpesa_transactions (company_id, sale_id, channel, environment, mpesa_receipt_number, account_reference, phone_number, amount, transaction_status, raw_callback)
       VALUES (?, ?, 'C2B', ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE raw_callback = VALUES(raw_callback)`,
      [match.company_id, sale?.sale_id || null, match.environment, receipt, reference || null, body.MSISDN ? String(body.MSISDN) : null, amount, sale ? 'PENDING' : 'UNMATCHED', JSON.stringify(body)]
    );
    if (sale) {
      const [txRows] = await pool.execute(`SELECT mpesa_transaction_id, payment_id FROM mpesa_transactions WHERE mpesa_receipt_number = ? LIMIT 1`, [receipt]);
      await finalizeMpesaSale({ companyId: match.company_id, saleId: sale.sale_id, amount, receipt, rawCallback: body, channel: 'C2B', environment: match.environment, phone: body.MSISDN, paymentId: txRows[0]?.payment_id, mpesaTransactionId: txRows[0]?.mpesa_transaction_id });
    }
    return res.json({ ResultCode: 0, ResultDesc: sale ? 'Accepted' : 'Accepted for reconciliation' });
  } catch (error) {
    console.error('M-Pesa C2B confirmation processing failed:', error.message);
    return res.json({ ResultCode: 0, ResultDesc: 'Accepted for reconciliation' });
  }
});

if (!process.env.SESSION_SECRET) {
  throw new Error("SESSION_SECRET is required");
}

app.use(
  session({
    name: "ochitech.sid",
    secret: process.env.SESSION_SECRET,
    store: new MySQLSessionStore(pool),
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      maxAge: 8 * 60 * 60 * 1000,
    },
  })
);

const createAuthRouter = require("./authRoutes");
const createEmployeeInvitationRouter = require("./employeeInvitationRoutes");
const createEmployeeRouter = require("./employeeRoutes");

app.use("/api/auth", createAuthRouter({ pool }));
app.use(
  "/api/employee-invitations",
  createEmployeeInvitationRouter({ pool })
);
// Database health check
app.get("/api/health", async (req, res) => {
  try {
    const [rows] = await pool.query(
      "SELECT DATABASE() AS databaseName, VERSION() AS mysqlVersion"
    );

    res.json({
      status: "ok",
      message: "Ochitech POS API is connected to MySQL",
      database: rows[0].databaseName,
      mysqlVersion: rows[0].mysqlVersion,
    });
  } catch (error) {
    console.error("Database connection failed:", error.message);

    res.status(500).json({
      status: "error",
      message: "Database connection failed. Check server configuration.",
    });
  }
});

/**
 * Return only the company assigned to the authenticated user.
 */
app.get("/api/companies", requireAuth, async (req, res) => {
  try {
    const [rows] = await pool.execute(
      `SELECT
         company_id,
         company_code,
         company_name,
         currency_code,
         tax_number,
         logo_url,
         address,
         phone,
         email,
         country,
         time_zone,
         vat_rate
       FROM companies
       WHERE is_active = 1
         AND company_id = ?
       LIMIT 1`,
      [req.session.user.company_id]
    );

    return res.json({
      status: "ok",
      count: rows.length,
      companies: rows,
    });
  } catch (error) {
    console.error("Failed to fetch authorized company:", error.message);

    return res.status(500).json({
      status: "error",
      message: "Unable to retrieve company details.",
    });
  }
});
// Protect all company-specific business API routes.
app.use(
  "/api/companies/:companyId",
  requireAuth,
  requireCompanyAccess
);

function requireCompanyOwner(req, res, next) {
  const role = String(req.session?.user?.role || '').toUpperCase();
  if (req.session?.user?.is_company_owner || ['OWNER', 'ADMIN'].includes(role)) return next();
  return res.status(403).json({ status: 'error', message: 'Only a company owner or administrator can manage integrations.' });
}

app.get('/api/companies/:companyId/integrations', async (req, res) => {
  try {
    const [rows] = await pool.execute(
      `SELECT integration_type, environment, is_enabled, connection_status, last_error, last_tested_at, settings_json
       FROM company_integrations WHERE company_id = ?`, [Number(req.params.companyId)]
    );
    const result = { mpesa: null, etims: null };
    for (const row of rows) {
      const settings = typeof row.settings_json === 'string' ? JSON.parse(row.settings_json) : (row.settings_json || {});
      result[row.integration_type.toLowerCase()] = {
        environment: row.environment, enabled: Boolean(row.is_enabled),
        connection_status: row.connection_status, last_error: row.last_error,
        last_tested_at: row.last_tested_at,
        configured_fields: row.integration_type === 'MPESA'
          ? { short_code: Boolean(settings.short_code_configured), callback_url: Boolean(process.env.MPESA_CALLBACK_BASE_URL), callback_token: Boolean(process.env.MPESA_CALLBACK_TOKEN) }
          : { kra_pin: Boolean(settings.kra_pin), branch_id: Boolean(settings.branch_id), device_serial_number: Boolean(settings.device_serial_number) },
      };
    }
    return res.json({ status: 'ok', integrations: result });
  } catch (error) {
    console.error('Integration settings read failed:', error.message);
    return res.status(500).json({ status: 'error', message: 'Unable to read integration settings.' });
  }
});

app.put('/api/companies/:companyId/integrations/mpesa', requireCompanyOwner, async (req, res) => {
  try {
    const companyId = Number(req.params.companyId);
    const { environment = 'SANDBOX', enabled = false, consumer_key, consumer_secret, short_code, passkey, party_b, transaction_type } = req.body || {};
    if (!['SANDBOX', 'PRODUCTION'].includes(environment)) return res.status(400).json({ status: 'error', message: 'Environment must be SANDBOX or PRODUCTION.' });
    const [existing] = await pool.execute(`SELECT secrets_encrypted FROM company_integrations WHERE company_id = ? AND integration_type = 'MPESA' LIMIT 1`, [companyId]);
    const previous = existing.length ? decryptJson(existing[0].secrets_encrypted) : {};
    const secrets = {
      consumer_key: consumer_key || previous.consumer_key,
      consumer_secret: consumer_secret || previous.consumer_secret,
      short_code: short_code || previous.short_code,
      passkey: passkey || previous.passkey,
      party_b: party_b || previous.party_b || short_code || previous.short_code,
    };
    if (enabled && Object.values(secrets).some((value) => !value)) return res.status(400).json({ status: 'error', message: 'Consumer key, consumer secret, shortcode and passkey are required before enabling M-Pesa.' });
    const settings = { transaction_type: transaction_type || 'CustomerPayBillOnline', short_code_configured: Boolean(secrets.short_code) };
    await pool.execute(
      `INSERT INTO company_integrations (company_id, integration_type, environment, is_enabled, settings_json, secrets_encrypted, connection_status)
       VALUES (?, 'MPESA', ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE environment = VALUES(environment), is_enabled = VALUES(is_enabled), settings_json = VALUES(settings_json), secrets_encrypted = VALUES(secrets_encrypted), connection_status = VALUES(connection_status), last_error = NULL`,
      [companyId, environment, enabled ? 1 : 0, JSON.stringify(settings), encryptJson(secrets), enabled ? 'CONFIGURED' : 'NOT_CONFIGURED']
    );
    return res.json({ status: 'ok', message: 'M-Pesa settings saved securely. Secrets are never returned by the API.' });
  } catch (error) {
    console.error('M-Pesa settings save failed:', error.message);
    return res.status(500).json({ status: 'error', message: error.message.includes('INTEGRATION_ENCRYPTION_KEY') ? error.message : 'Unable to save M-Pesa settings.' });
  }
});

app.post('/api/companies/:companyId/integrations/mpesa/register-c2b', requireCompanyOwner, async (req, res) => {
  try {
    const config = await getCompanyMpesaConfig(pool, Number(req.params.companyId));
    const result = await registerC2bUrls(config);
    await pool.execute(`UPDATE company_integrations SET last_tested_at = NOW(), connection_status = 'CONNECTED', last_error = NULL WHERE company_id = ? AND integration_type = 'MPESA'`, [Number(req.params.companyId)]);
    return res.json({ status: 'ok', message: 'Safaricom accepted the C2B callback URL registration.', result });
  } catch (error) {
    await pool.execute(`UPDATE company_integrations SET connection_status = 'ERROR', last_error = ? WHERE company_id = ? AND integration_type = 'MPESA'`, [String(error.message).slice(0, 2000), Number(req.params.companyId)]).catch(() => {});
    return res.status(400).json({ status: 'error', message: error.message });
  }
});

app.put('/api/companies/:companyId/integrations/etims', requireCompanyOwner, async (req, res) => {
  try {
    const companyId = Number(req.params.companyId);
    const { environment = 'SANDBOX', enabled = false, kra_pin, branch_id = '00', device_serial_number, integration_token } = req.body || {};
    if (!['SANDBOX', 'PRODUCTION'].includes(environment)) return res.status(400).json({ status: 'error', message: 'Environment must be SANDBOX or PRODUCTION.' });
    const [existing] = await pool.execute(`SELECT settings_json, secrets_encrypted FROM company_integrations WHERE company_id = ? AND integration_type = 'ETIMS' LIMIT 1`, [companyId]);
    const oldSettings = existing.length ? (typeof existing[0].settings_json === 'string' ? JSON.parse(existing[0].settings_json) : existing[0].settings_json || {}) : {};
    const oldSecrets = existing.length ? decryptJson(existing[0].secrets_encrypted) : {};
    const settings = { kra_pin: kra_pin || oldSettings.kra_pin || '', branch_id: branch_id || oldSettings.branch_id || '00', device_serial_number: device_serial_number || oldSettings.device_serial_number || '' };
    const secrets = { integration_token: integration_token || oldSecrets.integration_token || '' };
    if (enabled && (!settings.kra_pin || !settings.device_serial_number)) return res.status(400).json({ status: 'error', message: 'KRA PIN and OSCU device serial number are required before enabling eTIMS.' });
    await pool.execute(
      `INSERT INTO company_integrations (company_id, integration_type, environment, is_enabled, settings_json, secrets_encrypted, connection_status)
       VALUES (?, 'ETIMS', ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE environment = VALUES(environment), is_enabled = VALUES(is_enabled), settings_json = VALUES(settings_json), secrets_encrypted = VALUES(secrets_encrypted), connection_status = VALUES(connection_status), last_error = NULL`,
      [companyId, environment, enabled ? 1 : 0, JSON.stringify(settings), encryptJson(secrets), enabled ? 'CONFIGURED' : 'NOT_CONFIGURED']
    );
    return res.json({ status: 'ok', message: 'eTIMS taxpayer configuration saved securely. Device activation and OSCU certification are still required before invoice transmission.' });
  } catch (error) {
    console.error('eTIMS settings save failed:', error.message);
    return res.status(500).json({ status: 'error', message: error.message.includes('INTEGRATION_ENCRYPTION_KEY') ? error.message : 'Unable to save eTIMS settings.' });
  }
});

app.post('/api/companies/:companyId/integrations/etims/activate', requireCompanyOwner, async (req, res) => {
  try {
    const result = await activateEtimsDevice(pool, Number(req.params.companyId));
    return res.json({ status: 'ok', message: 'KRA OSCU device activation succeeded.', device: result });
  } catch (error) {
    await pool.execute(`UPDATE company_integrations SET connection_status = 'ERROR', last_error = ? WHERE company_id = ? AND integration_type = 'ETIMS'`, [String(error.message).slice(0, 2000), Number(req.params.companyId)]).catch(() => {});
    return res.status(400).json({ status: 'error', message: error.message });
  }
});

app.put('/api/companies/:companyId/products/:productId/etims-mapping', requireCompanyOwner, async (req, res) => {
  const companyId = Number(req.params.companyId);
  const productId = Number(req.params.productId);
  const {
    etims_item_code, etims_classification_code, etims_package_unit_code,
    etims_quantity_unit_code, etims_tax_type_code, etims_package_quantity = 1,
  } = req.body || {};
  if (!Number.isSafeInteger(productId) || productId <= 0) return res.status(400).json({ status: 'error', message: 'Invalid product ID.' });
  if (!etims_item_code || !etims_package_unit_code || !etims_quantity_unit_code || !['A','B','C','D','E'].includes(String(etims_tax_type_code || '').toUpperCase())) {
    return res.status(400).json({ status: 'error', message: 'KRA item code, package unit, quantity unit and tax type (A-E) are required.' });
  }
  const packageQuantity = Number(etims_package_quantity);
  if (!Number.isFinite(packageQuantity) || packageQuantity <= 0) return res.status(400).json({ status: 'error', message: 'Package quantity must be greater than zero.' });
  try {
    const [result] = await pool.execute(
      `UPDATE products SET etims_item_code = ?, etims_classification_code = ?,
       etims_package_unit_code = ?, etims_quantity_unit_code = ?, etims_tax_type_code = ?,
       etims_package_quantity = ? WHERE product_id = ? AND company_id = ?`,
      [String(etims_item_code).trim(), etims_classification_code || null, String(etims_package_unit_code).trim(), String(etims_quantity_unit_code).trim(), String(etims_tax_type_code).toUpperCase(), packageQuantity, productId, companyId]
    );
    if (!result.affectedRows) return res.status(404).json({ status: 'error', message: 'Product not found for this company.' });
    return res.json({ status: 'ok', message: 'KRA eTIMS product mapping saved.' });
  } catch (error) {
    console.error('eTIMS product mapping save failed:', error.message);
    return res.status(500).json({ status: 'error', message: 'Unable to save the eTIMS product mapping.' });
  }
});

app.post('/api/companies/:companyId/integrations/etims/invoices/:saleId/submit', requireCompanyOwner, async (req, res) => {
  try {
    const result = await submitEtimsInvoice(pool, Number(req.params.companyId), Number(req.params.saleId));
    return res.json({ status: 'ok', invoice: result });
  } catch (error) {
    return res.status(400).json({ status: 'error', message: error.message });
  }
});

app.get('/api/companies/:companyId/integrations/etims/invoices', async (req, res) => {
  try {
    const [rows] = await pool.execute(
      `SELECT etims_invoice_id, sale_id, environment, submission_status, internal_invoice_number,
              kra_invoice_number, control_unit_invoice_number, qr_code_data, control_unit_id, control_unit_receipt_number, control_unit_datetime, invoice_date, invoice_time, last_error, attempts, submitted_at
       FROM etims_invoice_records WHERE company_id = ? ORDER BY created_at DESC LIMIT 100`, [Number(req.params.companyId)]
    );
    return res.json({ status: 'ok', invoices: rows });
  } catch (error) {
    return res.status(500).json({ status: 'error', message: 'Unable to retrieve eTIMS invoice records.' });
  }
});

app.get('/api/companies/:companyId/payments/mpesa/unmatched', requirePermission('payments.receive'), async (req, res) => {
  try {
    const [rows] = await pool.execute(
      `SELECT mpesa_transaction_id, mpesa_receipt_number, account_reference, phone_number,
              amount, environment, created_at, raw_callback
       FROM mpesa_transactions WHERE company_id = ? AND channel = 'C2B'
         AND transaction_status = 'UNMATCHED' AND sale_id IS NULL
       ORDER BY created_at DESC LIMIT 100`, [Number(req.params.companyId)]
    );
    return res.json({ status: 'ok', transactions: rows });
  } catch (error) {
    return res.status(500).json({ status: 'error', message: 'Unable to retrieve unmatched M-Pesa payments.' });
  }
});

app.post('/api/companies/:companyId/payments/mpesa/:transactionId/allocate', requirePermission('payments.receive'), async (req, res) => {
  const companyId = Number(req.params.companyId);
  const transactionId = Number(req.params.transactionId);
  const saleId = Number(req.body?.sale_id);
  if (!Number.isSafeInteger(transactionId) || transactionId <= 0 || !Number.isSafeInteger(saleId) || saleId <= 0) return res.status(400).json({ status: 'error', message: 'Valid M-Pesa transaction and sale IDs are required.' });
  try {
    const [rows] = await pool.execute(
      `SELECT * FROM mpesa_transactions WHERE mpesa_transaction_id = ? AND company_id = ?
       AND channel = 'C2B' AND transaction_status = 'UNMATCHED' AND sale_id IS NULL LIMIT 1`, [transactionId, companyId]
    );
    if (!rows.length) return res.status(404).json({ status: 'error', message: 'Unmatched C2B payment not found.' });
    const tx = rows[0];
    const [sales] = await pool.execute(`SELECT sale_id, total_amount, sale_status FROM sales WHERE sale_id = ? AND company_id = ? LIMIT 1`, [saleId, companyId]);
    if (!sales.length || sales[0].sale_status !== 'DRAFT') return res.status(409).json({ status: 'error', message: 'Select a draft bill belonging to this company.' });
    if (Number(sales[0].total_amount) !== Number(tx.amount)) return res.status(409).json({ status: 'error', message: 'Payment amount does not match the selected bill.' });
    await pool.execute(`UPDATE mpesa_transactions SET sale_id = ?, transaction_status = 'PENDING' WHERE mpesa_transaction_id = ? AND sale_id IS NULL AND transaction_status = 'UNMATCHED'`, [saleId, transactionId]);
    const result = await finalizeMpesaSale({ companyId, saleId, amount: tx.amount, receipt: tx.mpesa_receipt_number, rawCallback: tx.raw_callback, channel: 'C2B', environment: tx.environment, phone: tx.phone_number, mpesaTransactionId: transactionId });
    return res.json({ status: 'ok', message: 'C2B payment allocated and sale completed.', sale_id: saleId, sale_number: result.saleNumber });
  } catch (error) {
    await pool.execute(`UPDATE mpesa_transactions SET sale_id = NULL, transaction_status = 'UNMATCHED' WHERE mpesa_transaction_id = ? AND company_id = ? AND transaction_status = 'PENDING'`, [transactionId, companyId]).catch(() => {});
    console.error('C2B payment allocation failed:', error.message);
    return res.status(error.statusCode || 500).json({ status: 'error', message: error.statusCode ? error.message : 'Unable to allocate the C2B payment.' });
  }
});

app.post('/api/companies/:companyId/bills/:saleId/payments/mpesa/stk-push', requirePermission('sales.create'), requirePermission('payments.receive'), async (req, res) => {
  const companyId = Number(req.params.companyId);
  const saleId = Number(req.params.saleId);
  const phone = String(req.body?.phone || '');
  const connection = await pool.getConnection();
  try {
    const config = await getCompanyMpesaConfig(pool, companyId);
    await connection.beginTransaction();
    const [sales] = await connection.query(`SELECT sale_id, sale_number, total_amount, sale_status FROM sales WHERE sale_id = ? AND company_id = ? FOR UPDATE`, [saleId, companyId]);
    if (!sales.length || sales[0].sale_status !== 'DRAFT') { await connection.rollback(); return res.status(409).json({ status: 'error', message: 'Only an existing draft bill can start an M-Pesa payment.' }); }
    const sale = sales[0];
    if (!Number.isInteger(Number(sale.total_amount))) { await connection.rollback(); return res.status(400).json({ status: 'error', message: 'M-Pesa STK Push accepts whole-shilling amounts. Adjust the bill total before sending the prompt.' }); }
    const [existing] = await connection.query(`SELECT mpesa_transaction_id FROM mpesa_transactions WHERE sale_id = ? AND transaction_status IN ('INITIATED','PENDING') LIMIT 1`, [saleId]);
    if (existing.length) { await connection.rollback(); return res.status(409).json({ status: 'error', message: 'An M-Pesa payment request is already pending for this bill.' }); }
    const [payment] = await connection.query(`INSERT INTO payments (sale_id, payment_method, amount, payment_status) VALUES (?, 'MPESA', ?, 'PENDING')`, [saleId, sale.total_amount]);
    const [transaction] = await connection.query(
      `INSERT INTO mpesa_transactions (company_id, sale_id, payment_id, channel, environment, account_reference, phone_number, amount, transaction_status)
       VALUES (?, ?, ?, 'STK_PUSH', ?, ?, ?, ?, 'INITIATED')`,
      [companyId, saleId, payment.insertId, config.environment, sale.sale_number, phone, sale.total_amount]
    );
    await connection.commit();
    const result = await initiateStkPush(config, { phone, amount: sale.total_amount, accountReference: sale.sale_number, transactionDesc: `Sale ${sale.sale_number}` });
    await pool.execute(
      `UPDATE mpesa_transactions SET merchant_request_id = ?, checkout_request_id = ?, transaction_status = 'PENDING', phone_number = ?, result_description = ? WHERE mpesa_transaction_id = ?`,
      [result.MerchantRequestID || null, result.CheckoutRequestID, result.phone, result.CustomerMessage || result.ResponseDescription || 'STK Push sent', transaction.insertId]
    );
    return res.status(202).json({ status: 'pending', message: 'M-Pesa prompt sent. Ask the customer to enter their M-Pesa PIN. The bill will complete only after Safaricom confirms payment.', sale_id: saleId, transaction_id: transaction.insertId, checkout_request_id: result.CheckoutRequestID });
  } catch (error) {
    await connection.rollback().catch(() => {});
    console.error('M-Pesa STK initiation failed:', error.message);
    await pool.execute(`UPDATE mpesa_transactions SET transaction_status = 'FAILED', result_description = ? WHERE sale_id = ? AND transaction_status = 'INITIATED'`, [String(error.message).slice(0, 255), saleId]).catch(() => {});
    await pool.execute(`UPDATE payments SET payment_status = 'FAILED' WHERE sale_id = ? AND payment_method = 'MPESA' AND payment_status = 'PENDING'`, [saleId]).catch(() => {});
    return res.status(400).json({ status: 'error', message: error.message || 'Unable to start M-Pesa payment.' });
  } finally { connection.release(); }
});

app.get('/api/companies/:companyId/payments/mpesa/:transactionId', async (req, res) => {
  try {
    const [rows] = await pool.execute(
      `SELECT mt.mpesa_transaction_id, mt.sale_id, mt.transaction_status, mt.result_description,
              mt.mpesa_receipt_number, mt.amount, s.sale_number, s.sale_status
       FROM mpesa_transactions mt INNER JOIN sales s ON s.sale_id = mt.sale_id
       WHERE mt.mpesa_transaction_id = ? AND mt.company_id = ? LIMIT 1`,
      [Number(req.params.transactionId), Number(req.params.companyId)]
    );
    if (!rows.length) return res.status(404).json({ status: 'error', message: 'M-Pesa transaction not found.' });
    return res.json({ status: 'ok', transaction: rows[0] });
  } catch (error) { return res.status(500).json({ status: 'error', message: 'Unable to check M-Pesa payment status.' }); }
});
app.use(
  "/api/companies/:companyId/employees",
  createEmployeeRouter({ pool })
);
// Today's sales summary for a company and branch
app.get("/api/companies/:companyId/sales-summary", async (req, res) => {
  const companyId = Number(req.params.companyId);
  const branchId = Number(req.query.branch_id);

  if (!Number.isSafeInteger(companyId) || companyId <= 0 ||
      !Number.isSafeInteger(branchId) || branchId <= 0) {
    return res.status(400).json({
      status: "error",
      message: "Valid company and branch IDs are required.",
    });
  }

  try {
    const [rows] = await pool.execute(
      `SELECT
        (SELECT COUNT(*) FROM sales
         WHERE company_id = ? AND branch_id = ?
           AND sale_status = 'COMPLETED'
           AND sale_date >= CURDATE()
           AND sale_date < CURDATE() + INTERVAL 1 DAY
        ) AS completed_sales_count,

        (SELECT COALESCE(SUM(total_amount), 0) FROM sales
         WHERE company_id = ? AND branch_id = ?
           AND sale_status = 'COMPLETED'
           AND sale_date >= CURDATE()
           AND sale_date < CURDATE() + INTERVAL 1 DAY
        ) AS completed_sales_value,

        (SELECT COALESCE(SUM(p.amount), 0)
         FROM payments p
         INNER JOIN sales s ON s.sale_id = p.sale_id
         WHERE s.company_id = ? AND s.branch_id = ?
           AND p.payment_status = 'COMPLETED'
           AND p.paid_at >= CURDATE()
           AND p.paid_at < CURDATE() + INTERVAL 1 DAY
        ) AS payments_received,

        (SELECT COUNT(*) FROM sales
         WHERE company_id = ? AND branch_id = ?
           AND sale_status = 'DRAFT'
           AND sale_date >= CURDATE()
           AND sale_date < CURDATE() + INTERVAL 1 DAY
        ) AS draft_count,

        (SELECT COALESCE(SUM(total_amount), 0) FROM sales
         WHERE company_id = ? AND branch_id = ?
           AND sale_status = 'DRAFT'
           AND sale_date >= CURDATE()
           AND sale_date < CURDATE() + INTERVAL 1 DAY
        ) AS draft_value,

        CURDATE() AS report_date`,
      [
        companyId, branchId,
        companyId, branchId,
        companyId, branchId,
        companyId, branchId,
        companyId, branchId
      ]
    );

    const summary = rows[0];

    res.json({
      status: "ok",
      company_id: companyId,
      branch_id: branchId,
      date: summary.report_date,
      completed_sales_count: Number(summary.completed_sales_count),
      completed_sales_value: Number(summary.completed_sales_value),
      payments_received: Number(summary.payments_received),
      draft_count: Number(summary.draft_count),
      draft_value: Number(summary.draft_value),
    });
  } catch (error) {
    console.error("Failed to fetch sales summary:", error.message);
    res.status(500).json({
      status: "error",
      message: "Unable to retrieve today's sales summary.",
    });
  }
});
app.get("/api/companies/:companyId/products", requirePermission("products.view"), async (req, res) => {
  const companyId = Number(req.params.companyId);

  if (!Number.isSafeInteger(companyId) || companyId <= 0) {
    return res.status(400).json({
      status: "error",
      message: "A valid company ID is required.",
    });
  }

  try {
    const [branches] = await pool.query(
      `SELECT branch_id, branch_code, branch_name
       FROM branches
       WHERE company_id = ? AND is_active = 1
       ORDER BY branch_id
       LIMIT 1`,
      [companyId]
    );

    if (branches.length === 0) {
      return res.status(404).json({
        status: "error",
        message: "No active branch is registered for this company.",
      });
    }

    const branch = branches[0];

    const [products] = await pool.query(
      `SELECT
         p.product_id,
         p.company_id,
         p.sku,
         p.product_name,
         p.category,
         p.brand,
         p.unit_name,
         p.cost_price,
         p.selling_price,
         p.tax_rate,
         COALESCE(i.quantity_on_hand, 0) AS quantity_on_hand,
         COALESCE(i.reorder_level, 0) AS reorder_level
       FROM products p
       LEFT JOIN inventory i
         ON i.product_id = p.product_id
        AND i.branch_id = ?
       WHERE p.company_id = ?
         AND p.is_active = 1
       ORDER BY p.product_name`,
      [branch.branch_id, companyId]
    );

    res.json({
      status: "ok",
      company_id: companyId,
      branch: {
        branch_id: branch.branch_id,
        branch_code: branch.branch_code,
        branch_name: branch.branch_name,
      },
      count: products.length,
      products,
    });
  } catch (error) {
    console.error("Failed to fetch products:", error.message);

    res.status(500).json({
      status: "error",
      message: "Unable to retrieve products.",
    });
  }
});

app.post("/api/companies/:companyId/products", requirePermission("products.create"), async (req, res) => {
  const companyId = Number(req.params.companyId);

  const {
    branch_id,
    sku,
    product_name,
    category,
    brand,
    unit_name,
    cost_price,
    selling_price,
    tax_rate,
    opening_stock,
    reorder_level,
  } = req.body;

  const branchId = Number(branch_id);
  const costPrice = Number(cost_price);
  const sellingPrice = Number(selling_price);
  const taxRate = Number(tax_rate);
  const openingStock = Number(opening_stock);
  const reorderLevel = Number(reorder_level);

  if (!Number.isSafeInteger(companyId) || companyId <= 0) {
    return res.status(400).json({
      status: "error",
      message: "A valid company ID is required.",
    });
  }
  if (!String(sku || "").trim() || !String(product_name || "").trim()) {
    return res.status(400).json({
      status: "error",
      message: "SKU and product name are required.",
    });
  }

  if (
    !Number.isFinite(costPrice) ||
    !Number.isFinite(sellingPrice) ||
    !Number.isFinite(taxRate) ||
    !Number.isFinite(openingStock) ||
    !Number.isFinite(reorderLevel) ||
    costPrice < 0 ||
    sellingPrice < 0 ||
    taxRate < 0 ||
    taxRate > 100 ||
    openingStock < 0 ||
    reorderLevel < 0
  ) {
    return res.status(400).json({
      status: "error",
      message: "Prices, tax, opening stock, and reorder level must be valid non-negative numbers. Tax cannot exceed 100%.",
    });
  }

  if (
    !Number.isFinite(openingStock * 1000) ||
    !Number.isFinite(reorderLevel * 1000) ||
    !Number.isInteger(openingStock * 1000) ||
    !Number.isInteger(reorderLevel * 1000)
  ) {
    return res.status(400).json({
      status: "error",
      message: "Stock quantities can have at most three decimal places.",
    });
  }

  const connection = await pool.getConnection();
  let transactionStarted = false;

  try {
    await connection.beginTransaction();
    transactionStarted = true;

    const [branches] = await connection.query(
      `SELECT branch_id
       FROM branches
       WHERE branch_id = ?
         AND company_id = ?
         AND is_active = 1
       FOR UPDATE`,
      [branchId, companyId]
    );

    if (branches.length === 0) {
      await connection.rollback();
      transactionStarted = false;

      return res.status(400).json({
        status: "error",
        message: "The selected active branch does not belong to this company.",
      });
    }

    const [productResult] = await connection.query(
      `INSERT INTO products (
        company_id,
        sku,
        product_name,
        category,
        brand,
        unit_name,
        cost_price,
        selling_price,
        tax_rate,
        is_active
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
      [
        companyId,
        String(sku).trim(),
        String(product_name).trim(),
        String(category || "").trim() || null,
        String(brand || "").trim() || null,
        String(unit_name || "piece").trim() || "piece",
        costPrice,
        sellingPrice,
        taxRate,
      ]
    );

    const productId = productResult.insertId;

    await connection.query(
      `INSERT INTO inventory (
        product_id,
        branch_id,
        quantity_on_hand,
        reorder_level
      ) VALUES (?, ?, ?, ?)`,
      [productId, branchId, openingStock, reorderLevel]
    );

    if (openingStock > 0) {
      await connection.query(
        `INSERT INTO stock_movements (
          product_id,
          branch_id,
          movement_type,
          quantity_change,
          reference_type,
          reference_id,
          notes
        ) VALUES (?, ?, 'OPENING', ?, 'PRODUCT_REGISTRATION', NULL, ?)`,
        [
          productId,
          branchId,
          openingStock,
          "Opening stock recorded during product registration",
        ]
      );
    }

    await connection.commit();
    transactionStarted = false;

    return res.status(201).json({
      status: "ok",
      message: "Product registered successfully.",
      product_id: productId,
      company_id: companyId,
      branch_id: branchId,
      opening_stock: openingStock,
    });
  } catch (error) {
    if (transactionStarted) {
      await connection.rollback();
    }

    if (error.code === "ER_DUP_ENTRY") {
      return res.status(409).json({
        status: "error",
        message: "This SKU is already registered for this company.",
      });
    }

    console.error("Product registration failed:", error.message);

    return res.status(500).json({
      status: "error",
      message: "Unable to register product. No partial registration was saved.",
    });
  } finally {
    connection.release();
  }
});

app.put("/api/companies/:companyId/products/:productId", requirePermission("products.update"), async (req, res) => {
  const companyId = Number(req.params.companyId);
  const productId = Number(req.params.productId);

  const {
    sku,
    product_name,
    category,
    brand,
    unit_name,
    cost_price,
    selling_price,
    tax_rate,
  } = req.body || {};

  if (
    !Number.isSafeInteger(companyId) || companyId <= 0 ||
    !Number.isSafeInteger(productId) || productId <= 0
  ) {
    return res.status(400).json({
      status: "error",
      message: "A valid company ID and product ID are required.",
    });
  }

  if (
    typeof sku !== "string" || !sku.trim() ||
    typeof product_name !== "string" || !product_name.trim()
  ) {
    return res.status(400).json({
      status: "error",
      message: "SKU and product name are required.",
    });
  }

  const costPrice = Number(cost_price);
  const sellingPrice = Number(selling_price);
  const taxRate = Number(tax_rate);

  if (
    cost_price === undefined ||
    selling_price === undefined ||
    tax_rate === undefined ||
    !Number.isFinite(costPrice) ||
    !Number.isFinite(sellingPrice) ||
    !Number.isFinite(taxRate) ||
    costPrice < 0 ||
    sellingPrice < 0 ||
    taxRate < 0 ||
    taxRate > 100
  ) {
    return res.status(400).json({
      status: "error",
      message: "Enter valid non-negative prices and a tax rate from 0 to 100.",
    });
  }

  const connection = await pool.getConnection();
  let transactionStarted = false;

  try {
    await connection.beginTransaction();
    transactionStarted = true;

    const [products] = await connection.query(
      `SELECT product_id, company_id, sku, product_name,
              category, brand, unit_name, cost_price,
              selling_price, tax_rate
       FROM products
       WHERE product_id = ? AND company_id = ?
       FOR UPDATE`,
      [productId, companyId]
    );

    if (products.length === 0) {
      const error = new Error("Product not found for this company.");
      error.statusCode = 404;
      throw error;
    }
    const branchId = Number(req.body?.branch_id);
    const reorderLevel = Number(req.body?.reorder_level);

    if (!Number.isSafeInteger(branchId) || branchId <= 0) {
      const error = new Error("A valid branch ID is required.");
      error.statusCode = 400;
      throw error;
    }

    if (
      req.body?.reorder_level === undefined ||
      req.body?.reorder_level === null ||
      req.body?.reorder_level === "" ||
      !Number.isFinite(reorderLevel) ||
      reorderLevel < 0 ||
      !Number.isInteger(reorderLevel * 1000)
    ) {
      const error = new Error(
        "Reorder level must be a valid non-negative number with at most three decimal places."
      );
      error.statusCode = 400;
      throw error;
    }

    const [branches] = await connection.query(
      `SELECT branch_id
       FROM branches
       WHERE branch_id = ?
         AND company_id = ?
         AND is_active = 1
       FOR UPDATE`,
      [branchId, companyId]
    );

    if (branches.length === 0) {
      const error = new Error(
        "The selected active branch does not belong to this company."
      );
      error.statusCode = 400;
      throw error;
    }
    const oldProduct = {
      ...products[0],
    };

    // A zero cost is treated as unknown.
    // Do not allow a new selling price below a known cost.
    if (costPrice > 0 && sellingPrice < costPrice) {
      const error = new Error(
        "Selling price cannot be below the entered buying cost."
      );
      error.statusCode = 400;
      throw error;
    }

    const [duplicates] = await connection.query(
      `SELECT product_id
       FROM products
       WHERE company_id = ?
         AND sku = ?
         AND product_id <> ?
       LIMIT 1`,
      [companyId, sku.trim(), productId]
    );

    if (duplicates.length > 0) {
      const error = new Error("This SKU is already used by another product.");
      error.statusCode = 409;
      throw error;
    }

    const newProduct = {
      sku: sku.trim(),
      product_name: product_name.trim(),
      category: String(category || "").trim() || null,
      brand: String(brand || "").trim() || null,
      unit_name: String(unit_name || "piece").trim() || "piece",
      cost_price: costPrice,
      selling_price: sellingPrice,
      tax_rate: taxRate,
    };

    // If the buying cost is unknown, do not allow a price reduction.
    if (
      Number(oldProduct.cost_price) <= 0 &&
      sellingPrice < Number(oldProduct.selling_price)
    ) {
      const error = new Error(
        "Buying cost is unknown. Enter a valid buying cost before reducing the selling price."
      );
      error.statusCode = 400;
      throw error;
    }

    const [inventoryRows] = await connection.query(
      `SELECT inventory_id, reorder_level
       FROM inventory
       WHERE product_id = ? AND branch_id = ?
       FOR UPDATE`,
      [productId, branchId]
    );

    if (inventoryRows.length === 0) {
      const error = new Error(
        "No inventory record exists for this product at the selected branch."
      );
      error.statusCode = 404;
      throw error;
    }

    const oldReorderLevel = Number(inventoryRows[0].reorder_level) || 0;
    await connection.query(
      `UPDATE products
       SET sku = ?,
           product_name = ?,
           category = ?,
           brand = ?,
           unit_name = ?,
           cost_price = ?,
           selling_price = ?,
           tax_rate = ?
       WHERE product_id = ? AND company_id = ?`,
      [
        newProduct.sku,
        newProduct.product_name,
        newProduct.category,
        newProduct.brand,
        newProduct.unit_name,
        newProduct.cost_price,
        newProduct.selling_price,
        newProduct.tax_rate,
        productId,
        companyId,
      ]
    );


    await connection.query(
      `UPDATE inventory
       SET reorder_level = ?
       WHERE product_id = ? AND branch_id = ?`,
      [reorderLevel, productId, branchId]
    );

    newProduct.reorder_level = reorderLevel;

    await connection.query(
      `INSERT INTO product_audit_log
       (company_id, product_id, action_type, old_values, new_values, notes)
       VALUES (?, ?, 'PRODUCT_UPDATED', ?, ?, ?)`,
      [
        companyId,
        productId,
        JSON.stringify({ ...oldProduct, reorder_level: oldReorderLevel }),
        JSON.stringify(newProduct),
        "Product details and reorder level updated; stock quantity unchanged.",
      ]
    );

    await connection.commit();
    transactionStarted = false;

    return res.json({
      status: "ok",
      message: "Product details and reorder level updated successfully. Stock quantity was not changed.",
      product_id: productId,
      company_id: companyId,
    });
  } catch (error) {
    if (transactionStarted) {
      await connection.rollback();
    }

    if (error.code === "ER_DUP_ENTRY") {
      return res.status(409).json({
        status: "error",
        message: "This SKU is already used by another product.",
      });
    }

    if (error.statusCode) {
      return res.status(error.statusCode).json({
        status: "error",
        message: error.message,
      });
    }

    console.error("Product update failed:", error.message);

    return res.status(500).json({
      status: "error",
      message: "Unable to update product. Changes were rolled back.",
    });
  } finally {
    connection.release();
  }
});

const registeredRoutes =
  app.router?.stack || app._router?.stack || [];

console.log(
  "Registered product routes:",
  registeredRoutes
    .filter((layer) => layer.route)
    .map((layer) => ({
      path: layer.route.path,
      methods: layer.route.methods,
    }))
    .filter((route) => String(route.path).includes("products"))
);

// ============================================================
// COMPLETE POS SALE
// Saves sale, items, payment, inventory and stock movements
// in one MySQL transaction.
// Selling prices are VAT-inclusive.
// ============================================================

app.post("/api/companies/:companyId/sales", requirePermission("sales.create"), requirePermission("payments.receive"), async (req, res) => {
  const companyId = Number(req.params.companyId);
  const { branch_id, items, payment_method } = req.body;

  if (!Number.isSafeInteger(companyId) || companyId <= 0) {
    return res.status(400).json({
      status: "error",
      message: "A valid company ID is required.",
    });
  }

  if (!Number.isSafeInteger(Number(branch_id)) || Number(branch_id) <= 0) {
    return res.status(400).json({
      status: "error",
      message: "A valid branch ID is required.",
    });
  }

  const branchId = Number(branch_id);
  const allowedMethods = {
    Cash: "CASH",
    Card: "CARD",
  };

  const dbPaymentMethod = allowedMethods[payment_method];

  if (!dbPaymentMethod) {
    return res.status(400).json({
      status: "error",
      message: "Choose Cash or Card. M-Pesa must be started from a saved draft bill using STK Push.",
    });
  }

  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({
      status: "error",
      message: "Add at least one product to the sale.",
    });
  }

  // Validate and combine duplicate product lines.
  const quantities = new Map();

  for (const item of items) {
    const productId = Number(item.product_id);
    const quantity = Number(item.quantity);

    if (
      !Number.isSafeInteger(productId) ||
      productId <= 0 ||
      !Number.isFinite(quantity) ||
      quantity <= 0 ||
      quantity > 999999999
    ) {
      return res.status(400).json({
        status: "error",
        message: "Every item must have a valid product and quantity.",
      });
    }

    const combined = (quantities.get(productId) || 0) + quantity;

    if (!Number.isFinite(combined) || combined > 999999999) {
      return res.status(400).json({
        status: "error",
        message: "The requested quantity is too large.",
      });
    }

    quantities.set(productId, combined);
  }

  const connection = await pool.getConnection();
  let transactionStarted = false;

  try {
    await connection.beginTransaction();
    transactionStarted = true;

    // Verify that the company and branch are active and related.
    const [branches] = await connection.query(
      `SELECT b.branch_id
       FROM branches b
       INNER JOIN companies c
         ON c.company_id = b.company_id
       WHERE b.branch_id = ?
         AND b.company_id = ?
         AND b.is_active = 1
       LIMIT 1
       FOR UPDATE`,
      [branchId, companyId]
    );

    if (branches.length === 0) {
      await connection.rollback();
      transactionStarted = false;

      return res.status(400).json({
        status: "error",
        message: "The selected branch does not belong to this company or is inactive.",
      });
    }

    let subtotalCents = 0;
    let taxCents = 0;
    const saleLines = [];

    // Lock product and inventory rows before checking stock.
    for (const [productId, quantity] of quantities) {
      const [products] = await connection.query(
        `SELECT
           p.product_id,
           p.product_name,
           p.selling_price,
           p.tax_rate,
           i.quantity_on_hand
         FROM products p
         INNER JOIN inventory i
           ON i.product_id = p.product_id
          AND i.branch_id = ?
         WHERE p.product_id = ?
           AND p.company_id = ?
           AND p.is_active = 1
         FOR UPDATE`,
        [branchId, productId, companyId]
      );

      if (products.length === 0) {
        throw Object.assign(
          new Error("A selected product is unavailable at this branch."),
          { statusCode: 400 }
        );
      }

      const product = products[0];
      const available = Number(product.quantity_on_hand);
      const price = Number(product.selling_price);
      const taxRate = Number(product.tax_rate);

      if (
        !Number.isFinite(available) ||
        !Number.isFinite(price) ||
        price < 0 ||
        !Number.isFinite(taxRate) ||
        taxRate < 0 ||
        taxRate > 100
      ) {
        throw Object.assign(
          new Error("A product has invalid stock, price or tax settings."),
          { statusCode: 400 }
        );
      }

      if (available < quantity) {
        throw Object.assign(
          new Error(
            `Insufficient stock for ${product.product_name}. Available: ${available}.`
          ),
          { statusCode: 409 }
        );
      }

      // Use cents to reduce floating-point rounding errors.
      const unitPriceCents = Math.round(price * 100);
      const lineGrossCents = Math.round(unitPriceCents * quantity);

      // VAT-inclusive pricing: extract VAT from the gross line total.
      const lineTaxCents =
        taxRate === 0
          ? 0
          : Math.round(lineGrossCents * taxRate / (100 + taxRate));

      subtotalCents += lineGrossCents;
      taxCents += lineTaxCents;

      saleLines.push({
        productId,
        productName: product.product_name,
        quantity,
        unitPrice: price,
        taxAmount: lineTaxCents / 100,
        lineTotal: lineGrossCents / 100,
      });
    }

    const saleNumber =
      `POS-${Date.now()}-${Math.floor(Math.random() * 1000000)
        .toString()
        .padStart(6, "0")}`;

    const [saleResult] = await connection.query(
      `INSERT INTO sales (
         company_id,
         branch_id,
         sale_number,
         subtotal,
         discount_amount,
         tax_amount,
         total_amount,
         sale_status,
         notes
       ) VALUES (?, ?, ?, ?, 0, ?, ?, 'COMPLETED', ?)`,
      [
        companyId,
        branchId,
        saleNumber,
        subtotalCents / 100,
        taxCents / 100,
        subtotalCents / 100,
        dbPaymentMethod === "MPESA"
          ? "M-Pesa selected; external payment confirmation not verified."
          : "Walk-in POS sale",
      ]
    );

    const saleId = saleResult.insertId;

    for (const line of saleLines) {
      await connection.query(
        `INSERT INTO sale_items (
           sale_id,
           product_id,
           quantity,
           unit_price,
           discount_amount,
           tax_amount,
           line_total
         ) VALUES (?, ?, ?, ?, 0, ?, ?)`,
        [
          saleId,
          line.productId,
          line.quantity,
          line.unitPrice,
          line.taxAmount,
          line.lineTotal,
        ]
      );

      const [stockUpdate] = await connection.query(
        `UPDATE inventory
         SET quantity_on_hand = quantity_on_hand - ?
         WHERE product_id = ?
           AND branch_id = ?
           AND quantity_on_hand >= ?`,
        [
          line.quantity,
          line.productId,
          branchId,
          line.quantity,
        ]
      );

      if (stockUpdate.affectedRows !== 1) {
        throw Object.assign(
          new Error(`Stock changed while selling ${line.productName}. Please retry.`),
          { statusCode: 409 }
        );
      }

      await connection.query(
        `INSERT INTO stock_movements (
           product_id,
           branch_id,
           movement_type,
           quantity_change,
           reference_type,
           reference_id,
           notes
         ) VALUES (?, ?, 'SALE', ?, 'SALE', ?, ?)`,
        [
          line.productId,
          branchId,
          -line.quantity,
          saleId,
          `Sale ${saleNumber}`,
        ]
      );
    }

    // This legacy direct-sale endpoint handles cash/card only. M-Pesa uses
    // the saved-draft STK Push flow so payment is verified before stock moves.
    const paymentStatus = "COMPLETED";

    await connection.query(
      `INSERT INTO payments (
         sale_id,
         payment_method,
         amount,
         payment_status,
         paid_at
       ) VALUES (?, ?, ?, ?, ?)`,
      [
        saleId,
        dbPaymentMethod,
        subtotalCents / 100,
        paymentStatus,
        paymentStatus === "COMPLETED" ? new Date() : null,
      ]
    );

    const [etimsConfig] = await connection.query(`SELECT environment, is_enabled FROM company_integrations WHERE company_id = ? AND integration_type = 'ETIMS' LIMIT 1`, [companyId]);
    if (etimsConfig.length && etimsConfig[0].is_enabled && paymentStatus === 'COMPLETED') {
      await queueEtimsInvoice(connection, { companyId, saleId, saleNumber, environment: etimsConfig[0].environment });
    }

    await connection.commit();
    transactionStarted = false;
    if (etimsConfig.length && etimsConfig[0].is_enabled && paymentStatus === 'COMPLETED') {
      setImmediate(() => submitEtimsInvoice(pool, companyId, saleId).catch((error) => console.error('eTIMS invoice submission failed:', error.message)));
    }

    return res.status(201).json({
      status: "ok",
      message:
        paymentStatus === "PENDING"
          ? "Sale saved; M-Pesa payment is awaiting confirmation."
          : "Sale completed successfully.",
      sale_id: saleId,
      sale_number: saleNumber,
      company_id: companyId,
      branch_id: branchId,
      subtotal: subtotalCents / 100,
      tax_amount: taxCents / 100,
      total_amount: subtotalCents / 100,
      payment_method: dbPaymentMethod,
      payment_status: paymentStatus,
      items: saleLines.map((line) => ({
        product_id: line.productId,
        quantity: line.quantity,
        unit_price: line.unitPrice,
        tax_amount: line.taxAmount,
        line_total: line.lineTotal,
      })),
    });
  } catch (error) {
    if (transactionStarted) {
      await connection.rollback();
    }

    if (error.code === "ER_DUP_ENTRY") {
      return res.status(409).json({
        status: "error",
        message: "A duplicate sale number was generated. Please retry.",
      });
    }

    if (error.statusCode) {
      return res.status(error.statusCode).json({
        status: "error",
        message: error.message,
      });
    }

    console.error("POS checkout failed:", error.message);

    return res.status(500).json({
      status: "error",
      message: "Checkout failed. The sale transaction was rolled back.",
    });
  } finally {
    connection.release();
  }
});
// ============================================================
// PREPARE BILL
// Saves a draft sale and its items.
// Does NOT deduct stock or create stock movements.
// ============================================================

app.post("/api/companies/:companyId/bills", requirePermission("sales.create"), async (req, res) => {
  const companyId = Number(req.params.companyId);
  const {
  branch_id,
  items,
  customer_name,
  customer_phone
} = req.body || {};

  if (!Number.isSafeInteger(companyId) || companyId <= 0) {
    return res.status(400).json({
      status: "error",
      message: "A valid company ID is required.",
    });
  }

  const branchId = Number(branch_id);

  if (!Number.isSafeInteger(branchId) || branchId <= 0) {
    return res.status(400).json({
      status: "error",
      message: "A valid branch ID is required.",
    });
  }
const customerName =
  typeof customer_name === "string" ? customer_name.trim() : null;

const customerPhone =
  typeof customer_phone === "string" ? customer_phone.trim() : null;

if (
  (customer_name != null && typeof customer_name !== "string") ||
  (customer_phone != null && typeof customer_phone !== "string") ||
  (customerName && customerName.length > 150) ||
  (customerPhone && customerPhone.length > 30)
) {
  return res.status(400).json({
    status: "error",
    message: "Customer name or phone number is invalid or too long.",
  });
}
  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({
      status: "error",
      message: "Add at least one product to the bill.",
    });
  }

  const quantities = new Map();

  for (const item of items) {
    const productId = Number(item.product_id);
    const quantity = Number(item.quantity);

    if (
      !Number.isSafeInteger(productId) ||
      productId <= 0 ||
      !Number.isFinite(quantity) ||
      quantity <= 0 ||
      quantity > 999999999
    ) {
      return res.status(400).json({
        status: "error",
        message: "Every item must have a valid product and quantity.",
      });
    }

    const combined = (quantities.get(productId) || 0) + quantity;

    if (!Number.isFinite(combined) || combined > 999999999) {
      return res.status(400).json({
        status: "error",
        message: "The requested quantity is too large.",
      });
    }

    quantities.set(productId, combined);
  }

  let connection;

  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();

    const [branches] = await connection.query(
      `SELECT branch_id
       FROM branches
       WHERE branch_id = ?
         AND company_id = ?
         AND is_active = 1`,
      [branchId, companyId]
    );

    if (branches.length === 0) {
      throw Object.assign(
        new Error("The selected branch is invalid or inactive."),
        { statusCode: 400 }
      );
    }

    let grossCents = 0;
    let taxCents = 0;
    const lines = [];

    for (const [productId, quantity] of quantities) {
      const [products] = await connection.query(
        `SELECT product_id, product_name, selling_price, tax_rate
         FROM products
         WHERE product_id = ?
           AND company_id = ?
           AND is_active = 1`,
        [productId, companyId]
      );

      if (products.length === 0) {
        throw Object.assign(
          new Error(`Product ${productId} is unavailable.`),
          { statusCode: 400 }
        );
      }

      const product = products[0];
      const price = Number(product.selling_price);
      const taxRate = Number(product.tax_rate);

      if (
        !Number.isFinite(price) ||
        price < 0 ||
        !Number.isFinite(taxRate) ||
        taxRate < 0 ||
        taxRate > 100
      ) {
        throw Object.assign(
          new Error(`Invalid price or tax settings for ${product.product_name}.`),
          { statusCode: 400 }
        );
      }

      const unitPriceCents = Math.round(price * 100);
      const lineGrossCents = Math.round(unitPriceCents * quantity);
      const lineTaxCents =
        taxRate === 0
          ? 0
          : Math.round(
              (lineGrossCents * taxRate) / (100 + taxRate)
            );

      grossCents += lineGrossCents;
      taxCents += lineTaxCents;

      lines.push({
        productId,
        quantity,
        unitPrice: unitPriceCents / 100,
        taxAmount: lineTaxCents / 100,
        lineTotal: lineGrossCents / 100,
      });
    }

    const saleNumber =
      `BILL-${Date.now()}-${Math.floor(Math.random() * 1000000)
        .toString()
        .padStart(6, "0")}`;

    const netCents = grossCents - taxCents;

    const [saleResult] = await connection.query(
      `INSERT INTO sales (
   company_id,
   branch_id,
   sale_number,
   customer_name,
   customer_phone,
   subtotal,
   discount_amount,
   tax_amount,
   total_amount,
   sale_status,
   notes
 ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, 'DRAFT', ?)`,
  [
  companyId,
  branchId,
  saleNumber,
  customerName || null,
customerPhone || null,
  netCents / 100,
  taxCents / 100,
  grossCents / 100,
  "Prepared bill; payment pending.",
]
    );

    const saleId = saleResult.insertId;

    for (const line of lines) {
      await connection.query(
        `INSERT INTO sale_items (
           sale_id,
           product_id,
           quantity,
           unit_price,
           discount_amount,
           tax_amount,
           line_total
         ) VALUES (?, ?, ?, ?, 0, ?, ?)`,
        [
          saleId,
          line.productId,
          line.quantity,
          line.unitPrice,
          line.taxAmount,
          line.lineTotal,
        ]
      );
    }

    await connection.commit();

    return res.status(201).json({
      status: "ok",
      message: "Bill prepared. Stock has not been deducted.",
      sale_id: saleId,
      sale_number: saleNumber,
      sale_status: "DRAFT",
      subtotal: netCents / 100,
      tax_amount: taxCents / 100,
      total_amount: grossCents / 100,
      items: lines,
    });
  } catch (error) {
    if (connection) {
      await connection.rollback();
    }

    if (error.statusCode) {
      return res.status(error.statusCode).json({
        status: "error",
        message: error.message,
      });
    }

    console.error("Prepare bill failed:", error.message);

    return res.status(500).json({
      status: "error",
      message: "Unable to prepare bill. No partial bill was saved.",
    });
  } finally {
    if (connection) {
      connection.release();
    }
  }
});

app.post(
  "/api/companies/:companyId/bills/:saleId/confirm-sale", requirePermission("sales.create"),
  async (req, res) => {
    const companyId = Number(req.params.companyId);
    const saleId = Number(req.params.saleId);

    const customerName = String(req.body.customer_name || "").trim();
    const customerPhone = String(req.body.customer_phone || "").trim();
    const isCreditSale = req.body.is_credit_sale === true;

    if (
      !Number.isSafeInteger(companyId) || companyId <= 0 ||
      !Number.isSafeInteger(saleId) || saleId <= 0
    ) {
      return res.status(400).json({
        error: "Invalid company or bill ID."
      });
    }

    if (
      isCreditSale &&
      (!customerName || !customerPhone)
    ) {
      return res.status(400).json({
        error: "Customer name and phone are required for a credit sale."
      });
    }

    let connection;
    let transactionStarted = false;

    try {
      connection = await pool.getConnection();
      await connection.beginTransaction();
      transactionStarted = true;

      const [sales] = await connection.query(
        `SELECT sale_id, company_id, branch_id, sale_number,
                total_amount, sale_status
         FROM sales
         WHERE sale_id = ? AND company_id = ?
         FOR UPDATE`,
        [saleId, companyId]
      );

      if (sales.length === 0) {
        const error = new Error("Bill not found.");
        error.statusCode = 404;
        throw error;
      }

      const sale = sales[0];

      const [branches] = await connection.query(
        `SELECT branch_id
         FROM branches
         WHERE branch_id = ?
           AND company_id = ?
           AND is_active = 1
         LIMIT 1`,
        [sale.branch_id, companyId]
      );

      if (branches.length === 0) {
        const error = new Error(
          "The bill's branch is invalid or inactive."
        );
        error.statusCode = 400;
        throw error;
      }

      if (sale.sale_status === "COMPLETED") {
        await connection.commit();
        transactionStarted = false;

        return res.json({
          message: "Sale was already confirmed. Stock was not deducted again.",
          sale_id: saleId,
          sale_number: sale.sale_number,
          sale_status: "COMPLETED",
          already_completed: true
        });
      }

      if (sale.sale_status !== "DRAFT") {
        const error = new Error(
          "Only draft bills can be confirmed."
        );
        error.statusCode = 409;
        throw error;
      }

      const [items] = await connection.query(
        `SELECT si.product_id, si.quantity, p.product_name
         FROM sale_items si
         INNER JOIN products p
           ON p.product_id = si.product_id
          AND p.company_id = ?
          AND p.is_active = 1
         WHERE si.sale_id = ?
         ORDER BY si.product_id`,
        [companyId, saleId]
      );

      const [countRows] = await connection.query(
        `SELECT COUNT(*) AS item_count
         FROM sale_items
         WHERE sale_id = ?`,
        [saleId]
      );

      if (
        items.length === 0 ||
        items.length !== Number(countRows[0].item_count)
      ) {
        const error = new Error(
          "The bill contains no items or has invalid products."
        );
        error.statusCode = 400;
        throw error;
      }

      const checkedItems = [];

      for (const item of items) {
        const quantity = Number(item.quantity);

        if (!Number.isFinite(quantity) || quantity <= 0) {
          const error = new Error(
            "The bill contains an invalid quantity."
          );
          error.statusCode = 400;
          throw error;
        }

        const [stockRows] = await connection.query(
          `SELECT inventory_id, quantity_on_hand, reserved_quantity
           FROM inventory
           WHERE product_id = ? AND branch_id = ?
           FOR UPDATE`,
          [item.product_id, sale.branch_id]
        );

        if (stockRows.length !== 1) {
          const error = new Error(
            `Inventory record missing for ${item.product_name}.`
          );
          error.statusCode = 400;
          throw error;
        }

        const stock = Number(stockRows[0].quantity_on_hand);
        const reserved = Number(stockRows[0].reserved_quantity);
        const available = stock - reserved;

        if (available < quantity) {
          const error = new Error(
            `Insufficient available stock for ${item.product_name}. ` +
            `Available: ${available}, required: ${quantity}.`
          );
          error.statusCode = 400;
          throw error;
        }

        checkedItems.push({
          ...item,
          quantity,
          inventory_id: stockRows[0].inventory_id
        });
      }

      const totalAmount = Number(sale.total_amount);

      if (!Number.isFinite(totalAmount) || totalAmount <= 0) {
        const error = new Error("The bill total is invalid.");
        error.statusCode = 400;
        throw error;
      }

      for (const item of checkedItems) {
        const [updateResult] = await connection.query(
          `UPDATE inventory
           SET quantity_on_hand = quantity_on_hand - ?
           WHERE inventory_id = ?
             AND quantity_on_hand - reserved_quantity >= ?`,
          [
            item.quantity,
            item.inventory_id,
            item.quantity
          ]
        );

        if (updateResult.affectedRows !== 1) {
          const error = new Error(
            `Stock changed while confirming ${item.product_name}. Retry safely.`
          );
          error.statusCode = 409;
          throw error;
        }

        await connection.query(
          `INSERT INTO stock_movements
           (product_id, branch_id, movement_type, quantity_change,
            reference_type, reference_id, notes)
           VALUES (?, ?, 'SALE', ?, 'SALE', ?, ?)`,
          [
            item.product_id,
            sale.branch_id,
            -item.quantity,
            saleId,
            `Sale ${sale.sale_number}`
          ]
        );
      }

      const collectionStatus =
        req.body.collection_status === "NOT_COLLECTED"
          ? "NOT_COLLECTED"
          : "COLLECTED";

      await connection.query(
        `UPDATE sales
         SET sale_status = 'COMPLETED',
             collection_status = ?,
             customer_name = ?,
             customer_phone = ?
         WHERE sale_id = ?
           AND company_id = ?
           AND sale_status = 'DRAFT'`,
        [
          collectionStatus,
          customerName || null,
          customerPhone || null,
          saleId,
          companyId
        ]
      );

      await connection.commit();
      transactionStarted = false;

      return res.json({
        message: "Sale confirmed. Stock deducted. No payment recorded.",
        sale_id: saleId,
        sale_number: sale.sale_number,
        total_amount: totalAmount,
        sale_status: "COMPLETED",
        collection_status: collectionStatus,
        payment_recorded: false
      });

    } catch (error) {
      if (connection && transactionStarted) {
        await connection.rollback();
        transactionStarted = false;
      }

      console.error("Confirm sale error:", error);

      return res.status(error.statusCode || 500).json({
        error: error.statusCode
          ? error.message
          : "Unable to confirm sale. The transaction was rolled back."
      });
    } finally {
      if (connection) {
        connection.release();
      }
    }
  }
);

app.post(
  "/api/companies/:companyId/sales/:saleId/payments", requirePermission("payments.receive"),
  async (req, res) => {
    const companyId = Number(req.params.companyId);
    const saleId = Number(req.params.saleId);
    const amount = Number(req.body.amount);
    const method = String(req.body.payment_method || "").toUpperCase();
    const reference = String(req.body.payment_reference || "").trim();

    if (
      !Number.isSafeInteger(companyId) || companyId <= 0 ||
      !Number.isSafeInteger(saleId) || saleId <= 0
    ) {
      return res.status(400).json({ error: "Invalid company or sale ID." });
    }

    if (!Number.isFinite(amount) || amount <= 0) {
      return res.status(400).json({
        error: "Payment amount must be greater than zero."
      });
    }

    if (!["CASH", "CARD", "BANK_TRANSFER"].includes(method)) {
      return res.status(400).json({
        error: "Use Cash, Card, or Bank Transfer. M-Pesa is not enabled yet."
      });
    }

    let connection;
    let transactionStarted = false;

    try {
      connection = await pool.getConnection();
      await connection.beginTransaction();
      transactionStarted = true;

      const [sales] = await connection.query(
        `SELECT sale_id, sale_number, total_amount, sale_status
         FROM sales
         WHERE sale_id = ? AND company_id = ?
         FOR UPDATE`,
        [saleId, companyId]
      );

      if (sales.length === 0) {
        const error = new Error("Sale not found.");
        error.statusCode = 404;
        throw error;
      }

      const sale = sales[0];
if (
  sale.sale_status !== "DRAFT" &&
  sale.sale_status !== "COMPLETED"
) {
  const error = new Error(
    "Payments can only be recorded against draft or completed sales."
  );
  error.statusCode = 409;
  throw error;
}
const requested = Math.round(amount * 100);
      // Check whether this payment request was already recorded.
      if (reference) {
        const [duplicates] = await connection.query(
          `SELECT payment_id, amount, payment_status
           FROM payments
           WHERE sale_id = ? AND payment_reference = ?
           LIMIT 1`,
          [saleId, reference]
        );

        if (duplicates.length > 0) {
          const existing = duplicates[0];

          if (
            existing.payment_status === "COMPLETED" &&
            Math.round(Number(existing.amount) * 100) === requested
          ) {
            await connection.commit();
            transactionStarted = false;

            return res.json({
              message: "This payment request was already recorded.",
              sale_id: saleId,
              payment_id: existing.payment_id,
              already_recorded: true
            });
          }

          const error = new Error(
            "This payment reference already exists. Review the existing payment."
          );
          error.statusCode = 409;
          throw error;
        }
      }

      const [paymentTotals] = await connection.query(
        `SELECT COALESCE(SUM(amount), 0) AS amount_paid
         FROM payments
         WHERE sale_id = ?
           AND payment_status = 'COMPLETED'`,
        [saleId]
      );

      const total = Math.round(Number(sale.total_amount) * 100);
      const paid = Math.round(Number(paymentTotals[0].amount_paid) * 100);
      
      const outstanding = total - paid;

      if (outstanding <= 0) {
        const error = new Error("This sale is already fully paid.");
        error.statusCode = 409;
        throw error;
      }

      if (requested > outstanding) {
        const error = new Error(
          `Payment exceeds the outstanding balance of ${(outstanding / 100).toFixed(2)}.`
        );
        error.statusCode = 400;
        throw error;
      }
      const receivedByUserId = req.session.user.user_id;

      const [result] = await connection.query(
        `INSERT INTO payments
         (sale_id, received_by_user_id, payment_method, amount,
          payment_reference, payment_status, paid_at)
         VALUES (?, ?, ?, ?, ?, 'COMPLETED', NOW())`,
        [
          saleId,
          receivedByUserId,
          method,
          requested / 100,
          reference || null
        ]
      );
      const newPaid = paid + requested;
      const newOutstanding = total - newPaid;

      await connection.commit();
      transactionStarted = false;

      return res.status(201).json({
        message: "Payment recorded successfully.",
        sale_id: saleId,
        sale_number: sale.sale_number,
        payment_id: result.insertId,
        payment_method: method,
        amount_received: requested / 100,
        total_paid: newPaid / 100,
        outstanding_balance: newOutstanding / 100,
        payment_status: newOutstanding === 0 ? "PAID" : "PARTIAL"
      });
    } catch (error) {
      if (connection && transactionStarted) {
        await connection.rollback();
        transactionStarted = false;
      }

      console.error("Record payment error:", error);

      return res.status(error.statusCode || 500).json({
        error: error.statusCode
          ? error.message
          : "Unable to record payment. The transaction was rolled back."
      });
    } finally {
      if (connection) connection.release();
    }
  }
);


app.post(
  "/api/companies/:companyId/bills/:saleId/reserve", requirePermission("sales.create"),
  async (req, res) => {
    const companyId = Number(req.params.companyId);
    const saleId = Number(req.params.saleId);

    let connection;
    let transactionStarted = false;

    try {
      if (
        !Number.isSafeInteger(companyId) || companyId <= 0 ||
        !Number.isSafeInteger(saleId) || saleId <= 0
      ) {
        return res.status(400).json({
          error: "Invalid company or bill ID."
        });
      }

      connection = await pool.getConnection();
      await connection.beginTransaction();
      transactionStarted = true;

      const [sales] = await connection.query(
        `SELECT sale_id, company_id, branch_id, sale_number,
                total_amount, sale_status, collection_status
         FROM sales
         WHERE sale_id = ? AND company_id = ?
         FOR UPDATE`,
        [saleId, companyId]
      );

      if (sales.length === 0) {
        const error = new Error("Bill not found.");
        error.statusCode = 404;
        throw error;
      }

      const sale = sales[0];

      if (sale.sale_status !== "DRAFT") {
        const error = new Error("Only draft bills can be reserved.");
        error.statusCode = 409;
        throw error;
      }

      const [paymentRows] = await connection.query(
        `SELECT COALESCE(SUM(amount), 0) AS amount_paid
         FROM payments
         WHERE sale_id = ?
           AND payment_status = 'COMPLETED'`,
        [saleId]
      );

      const [companyRows] = await connection.query(
        `SELECT minimum_reservation_deposit_percent
         FROM companies
         WHERE company_id = ?
           AND is_active = 1
         FOR UPDATE`,
        [companyId]
      );

      if (companyRows.length === 0) {
        const error = new Error("Company not found or inactive.");
        error.statusCode = 400;
        throw error;
      }

      const totalCents = Math.round(Number(sale.total_amount) * 100);
      const paidCents = Math.round(Number(paymentRows[0].amount_paid) * 100);
      const minimumPercent = Number(
        companyRows[0].minimum_reservation_deposit_percent
      );

      if (
        !Number.isFinite(totalCents) ||
        totalCents <= 0 ||
        !Number.isFinite(paidCents) ||
        paidCents <= 0 ||
        !Number.isFinite(minimumPercent) ||
        minimumPercent < 0 ||
        minimumPercent > 100
      ) {
        const error = new Error(
          "A valid bill and positive recorded payment are required for reservation."
        );
        error.statusCode = 409;
        throw error;
      }

      const requiredDepositCents = Math.ceil(
        totalCents * minimumPercent / 100
      );

      if (paidCents < requiredDepositCents) {
        const error = new Error(
          `Insufficient deposit. This company requires at least ${minimumPercent}% of the bill.`
        );
        error.statusCode = 409;
        throw error;
      }

      const [branches] = await connection.query(
        `SELECT branch_id
         FROM branches
         WHERE branch_id = ?
           AND company_id = ?
           AND is_active = 1`,
        [sale.branch_id, companyId]
      );

      if (branches.length === 0) {
        const error = new Error("The bill's branch is invalid or inactive.");
        error.statusCode = 400;
        throw error;
      }

      const [items] = await connection.query(
        `SELECT si.product_id, si.quantity, p.product_name
         FROM sale_items si
         INNER JOIN products p
           ON p.product_id = si.product_id
          AND p.company_id = ?
          AND p.is_active = 1
         WHERE si.sale_id = ?
         ORDER BY si.product_id`,
        [companyId, saleId]
      );

      const [countRows] = await connection.query(
        `SELECT COUNT(*) AS item_count
         FROM sale_items
         WHERE sale_id = ?`,
        [saleId]
      );

      if (
        items.length === 0 ||
        items.length !== Number(countRows[0].item_count)
      ) {
        const error = new Error("The bill contains no items or invalid products.");
        error.statusCode = 400;
        throw error;
      }

      const checkedItems = [];

      for (const item of items) {
        const quantity = Number(item.quantity);

        if (!Number.isFinite(quantity) || quantity <= 0) {
          const error = new Error("The bill contains an invalid quantity.");
          error.statusCode = 400;
          throw error;
        }

        const [stockRows] = await connection.query(
          `SELECT inventory_id, quantity_on_hand, reserved_quantity
           FROM inventory
           WHERE product_id = ? AND branch_id = ?
           FOR UPDATE`,
          [item.product_id, sale.branch_id]
        );

        if (stockRows.length !== 1) {
          const error = new Error(
            `Inventory record missing for ${item.product_name}.`
          );
          error.statusCode = 400;
          throw error;
        }

        const stock = Number(stockRows[0].quantity_on_hand);
        const reserved = Number(stockRows[0].reserved_quantity);

        if (stock - reserved < quantity) {
          const error = new Error(
            `Insufficient available stock for ${item.product_name}.`
          );
          error.statusCode = 409;
          throw error;
        }

        checkedItems.push({
          ...item,
          quantity,
          inventory_id: stockRows[0].inventory_id
        });
      }

      for (const item of checkedItems) {
        const [updateResult] = await connection.query(
          `UPDATE inventory
           SET reserved_quantity = reserved_quantity + ?
           WHERE inventory_id = ?
             AND quantity_on_hand - reserved_quantity >= ?`,
          [item.quantity, item.inventory_id, item.quantity]
        );

        if (updateResult.affectedRows !== 1) {
          const error = new Error(
            `Stock changed while reserving ${item.product_name}. Retry safely.`
          );
          error.statusCode = 409;
          throw error;
        }
const performedByUserId = req.session.user.user_id;

await connection.query(
  `INSERT INTO reservation_movements
   (sale_id, product_id, branch_id, performed_by_user_id,
    movement_type, quantity, notes)
   VALUES (?, ?, ?, ?, 'RESERVE', ?, ?)`,
  [
    saleId,
    item.product_id,
    sale.branch_id,
    performedByUserId,
    item.quantity,
    `Reserved for sale ${sale.sale_number}`
  ]
);
      }
      const [saleUpdate] = await connection.query(
        `UPDATE sales
         SET sale_status = 'COMPLETED',
             collection_status = 'RESERVED'
         WHERE sale_id = ?
           AND company_id = ?
           AND sale_status = 'DRAFT'`,
        [saleId, companyId]
      );

      if (saleUpdate.affectedRows !== 1) {
        const error = new Error("Sale status could not be updated.");
        error.statusCode = 409;
        throw error;
      }

      await connection.commit();
      transactionStarted = false;

      return res.json({
        message: "Sale reserved successfully. Physical stock has not been deducted.",
        sale_id: saleId,
        sale_number: sale.sale_number,
        sale_status: "COMPLETED",
        collection_status: "RESERVED",
        payment_recorded: true
      });
    } catch (error) {
      if (connection && transactionStarted) {
        await connection.rollback();
        transactionStarted = false;
      }

      console.error("Reserve sale error:", error);

      return res.status(error.statusCode || 500).json({
        error: error.statusCode
          ? error.message
          : "Unable to reserve sale. The transaction was rolled back."
      });
    } finally {
      if (connection) {
        connection.release();
      }
    }
  }
);


app.post(
  "/api/companies/:companyId/bills/:saleId/collect-reserved", requirePermission("sales.update"),
  async (req, res) => {
    const companyId = Number(req.params.companyId);
    const saleId = Number(req.params.saleId);

    let connection;
    let transactionStarted = false;

    try {
      if (
        !Number.isSafeInteger(companyId) || companyId <= 0 ||
        !Number.isSafeInteger(saleId) || saleId <= 0
      ) {
        return res.status(400).json({
          error: "Invalid company or bill ID."
        });
      }

      connection = await pool.getConnection();
      await connection.beginTransaction();
      transactionStarted = true;

      const [sales] = await connection.query(
        `SELECT sale_id, company_id, branch_id, sale_number,
                sale_status, collection_status
         FROM sales
         WHERE sale_id = ? AND company_id = ?
         FOR UPDATE`,
        [saleId, companyId]
      );

      if (sales.length === 0) {
        const error = new Error("Sale not found.");
        error.statusCode = 404;
        throw error;
      }

      const sale = sales[0];

      if (
        sale.sale_status !== "COMPLETED" ||
        sale.collection_status !== "RESERVED"
      ) {
        const error = new Error(
          "Only completed sales with RESERVED goods can be collected."
        );
        error.statusCode = 409;
        throw error;
      }

      const [items] = await connection.query(
        `SELECT si.product_id, si.quantity, p.product_name
         FROM sale_items si
         INNER JOIN products p
           ON p.product_id = si.product_id
          AND p.company_id = ?
         WHERE si.sale_id = ?
         ORDER BY si.product_id`,
        [companyId, saleId]
      );

      const [countRows] = await connection.query(
        `SELECT COUNT(*) AS item_count
         FROM sale_items
         WHERE sale_id = ?`,
        [saleId]
      );

      if (
        items.length === 0 ||
        items.length !== Number(countRows[0].item_count)
      ) {
        const error = new Error(
          "The sale contains no items or invalid products."
        );
        error.statusCode = 400;
        throw error;
      }

      const checkedItems = [];

      for (const item of items) {
        const quantity = Number(item.quantity);

        if (!Number.isFinite(quantity) || quantity <= 0) {
          const error = new Error("The sale contains an invalid quantity.");
          error.statusCode = 400;
          throw error;
        }

        const [stockRows] = await connection.query(
          `SELECT inventory_id, quantity_on_hand, reserved_quantity
           FROM inventory
           WHERE product_id = ? AND branch_id = ?
           FOR UPDATE`,
          [item.product_id, sale.branch_id]
        );

        if (stockRows.length !== 1) {
          const error = new Error(
            `Inventory record missing for ${item.product_name}.`
          );
          error.statusCode = 400;
          throw error;
        }

        if (
          Number(stockRows[0].quantity_on_hand) < quantity ||
          Number(stockRows[0].reserved_quantity) < quantity
        ) {
          const error = new Error(
            `Reserved stock is inconsistent for ${item.product_name}.`
          );
          error.statusCode = 409;
          throw error;
        }

        checkedItems.push({
          ...item,
          quantity,
          inventory_id: stockRows[0].inventory_id
        });
      }

      for (const item of checkedItems) {
        const [updateResult] = await connection.query(
          `UPDATE inventory
           SET quantity_on_hand = quantity_on_hand - ?,
               reserved_quantity = reserved_quantity - ?
           WHERE inventory_id = ?
             AND quantity_on_hand >= ?
             AND reserved_quantity >= ?`,
          [
            item.quantity,
            item.quantity,
            item.inventory_id,
            item.quantity,
            item.quantity
          ]
        );

        if (updateResult.affectedRows !== 1) {
          const error = new Error(
            `Stock changed while collecting ${item.product_name}.`
          );
          error.statusCode = 409;
          throw error;
        }

        await connection.query(
          `INSERT INTO stock_movements
           (product_id, branch_id, movement_type, quantity_change,
            reference_type, reference_id, notes)
           VALUES (?, ?, 'SALE', ?, 'SALE', ?, ?)`,
          [
            item.product_id,
            sale.branch_id,
            -item.quantity,
            saleId,
            `Collection of reserved sale ${sale.sale_number}`
          ]
        );

        const performedByUserId = req.session.user.user_id;

        await connection.query(
          `INSERT INTO reservation_movements
           (sale_id, product_id, branch_id, performed_by_user_id,
            movement_type, quantity, notes)
           VALUES (?, ?, ?, ?, 'COLLECT', ?, ?)`,
          [
            saleId,
            item.product_id,
            sale.branch_id,
            performedByUserId,
            item.quantity,
            `Collected reserved sale ${sale.sale_number}`
          ]
        );
      }

      const [saleUpdate] = await connection.query(
        `UPDATE sales
         SET collection_status = 'COLLECTED'
         WHERE sale_id = ?
           AND company_id = ?
           AND sale_status = 'COMPLETED'
           AND collection_status = 'RESERVED'`,
        [saleId, companyId]
      );

      if (saleUpdate.affectedRows !== 1) {
        const error = new Error(
          "Collection status could not be updated."
        );
        error.statusCode = 409;
        throw error;
      }

      await connection.commit();
      transactionStarted = false;

      return res.json({
        message: "Reserved goods collected successfully.",
        sale_id: saleId,
        sale_number: sale.sale_number,
        sale_status: "COMPLETED",
        collection_status: "COLLECTED",
        stock_deducted: true
      });
    } catch (error) {
      if (connection && transactionStarted) {
        await connection.rollback();
        transactionStarted = false;
      }

      console.error("Collect reserved sale error:", error);

      return res.status(error.statusCode || 500).json({
        error: error.statusCode
          ? error.message
          : "Unable to collect reserved goods. The transaction was rolled back."
      });
    } finally {
      if (connection) {
        connection.release();
      }
    }
  }
);

 // ============================================================
 // UPDATE EXISTING DRAFT BILL
 // Replaces draft items and recalculates totals.
 // Does NOT deduct stock or create stock movements.
 // ============================================================


app.post("/api/companies/:companyId/bills/:saleId/checkout", requirePermission("sales.create"), requirePermission("payments.receive"), async (req, res) => {
  const companyId = Number(req.params.companyId);
  const saleId = Number(req.params.saleId);
  const method = String(req.body.payment_method || "").toUpperCase();

  if (
    !Number.isInteger(companyId) ||
    companyId <= 0 ||
    !Number.isInteger(saleId) ||
    saleId <= 0
  ) {
    return res.status(400).json({ error: "Invalid company or bill ID." });
  }

  if (!["CASH", "CARD"].includes(method)) {
    return res.status(400).json({
      error: "Only Cash and Card checkout are enabled. M-Pesa is not enabled yet."
    });
  }

  let connection;
  let transactionStarted = false;

  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();
    transactionStarted = true;

    const [sales] = await connection.query(
      `SELECT sale_id, company_id, branch_id, sale_number,
              total_amount, sale_status
       FROM sales
       WHERE sale_id = ? AND company_id = ?
       FOR UPDATE`,
      [saleId, companyId]
    );

    if (sales.length === 0) {
      await connection.rollback();
      transactionStarted = false;
      return res.status(404).json({ error: "Bill not found." });
    }

    const sale = sales[0];
const [branches] = await connection.query(
  `SELECT branch_id
   FROM branches
   WHERE branch_id = ?
     AND company_id = ?
     AND is_active = 1
   LIMIT 1
   FOR UPDATE`,
  [sale.branch_id, companyId]
);

if (branches.length === 0) {
  await connection.rollback();
  transactionStarted = false;

  return res.status(400).json({
    error: "The bill's branch does not belong to this company or is inactive."
  });
}
    if (sale.sale_status === "COMPLETED") {
      await connection.commit();
      transactionStarted = false;
      return res.json({
        message: "This bill was already completed. Stock was not deducted again.",
        sale_id: saleId,
        sale_status: "COMPLETED",
        already_completed: true
      });
    }

    if (sale.sale_status !== "DRAFT") {
      await connection.rollback();
      transactionStarted = false;
      return res.status(409).json({
        error: "Only draft bills can be checked out."
      });
    }

    const [existingPayments] = await connection.query(
      "SELECT payment_id FROM payments WHERE sale_id = ? LIMIT 1",
      [saleId]
    );

    if (existingPayments.length > 0) {
      await connection.rollback();
      transactionStarted = false;
      return res.status(409).json({
        error: "This bill already has a payment record. Please review it before retrying."
      });
    }

    const [items] = await connection.query(
  `SELECT si.product_id, si.quantity, p.product_name
   FROM sale_items si
   INNER JOIN products p
     ON p.product_id = si.product_id
    AND p.company_id = ?
    AND p.is_active = 1
   WHERE si.sale_id = ?
   ORDER BY si.product_id`,
  [companyId, saleId]
);

const [itemCountRows] = await connection.query(
  `SELECT COUNT(*) AS item_count
   FROM sale_items
   WHERE sale_id = ?`,
  [saleId]
);

if (items.length !== Number(itemCountRows[0].item_count)) {
  throw new Error(
    "One or more bill items are invalid, inactive, or belong to another company."
  );
}

    if (items.length === 0) {
      await connection.rollback();
      transactionStarted = false;
      return res.status(400).json({ error: "This bill has no valid items." });
    }

    const checkedItems = [];

    for (const item of items) {
      const quantity = Number(item.quantity);

      if (!Number.isFinite(quantity) || quantity <= 0) {
        throw new Error("Invalid item quantity on this bill.");
      }

      const [stockRows] = await connection.query(
        `SELECT inventory_id, quantity_on_hand, reserved_quantity
         FROM inventory
         WHERE product_id = ? AND branch_id = ?
         FOR UPDATE`,
        [item.product_id, sale.branch_id]
      );

      if (stockRows.length !== 1) {
        throw new Error(
          `Inventory record missing or duplicated for ${item.product_name}.`
        );
      }

      const available = Number(stockRows[0].quantity_on_hand) -
        Number(stockRows[0].reserved_quantity);

      if (available < quantity) {
        throw new Error(
          `Insufficient available stock for ${item.product_name}. Available: ${available}, required: ${quantity}.`
        );
      }

      checkedItems.push({
        ...item,
        quantity,
        inventory_id: stockRows[0].inventory_id
      });
    }

    const totalAmount = Number(sale.total_amount);

    if (!Number.isFinite(totalAmount) || totalAmount <= 0) {
      throw new Error("The bill total is invalid.");
    }

    for (const item of checkedItems) {
      const [updateResult] = await connection.query(
        `UPDATE inventory
         SET quantity_on_hand = quantity_on_hand - ?
         WHERE inventory_id = ? AND quantity_on_hand >= ?`,
        [item.quantity, item.inventory_id, item.quantity]
      );

      if (updateResult.affectedRows !== 1) {
        throw new Error(
          `Stock changed while checking out ${item.product_name}. Please retry.`
        );
      }

      await connection.query(
        `INSERT INTO stock_movements
         (product_id, branch_id, movement_type, quantity_change,
          reference_type, reference_id, notes)
         VALUES (?, ?, 'SALE', ?, 'SALE', ?, ?)`,
        [
          item.product_id,
          sale.branch_id,
          -item.quantity,
          saleId,
          `Sale ${sale.sale_number}`
        ]
      );
    }

    const receivedByUserId = req.session.user.user_id;

    await connection.query(
      `INSERT INTO payments
       (sale_id, received_by_user_id, payment_method, amount,
        payment_reference, payment_status, paid_at)
       VALUES (?, ?, ?, ?, NULL, 'COMPLETED', NOW())`,
      [saleId, receivedByUserId, method, totalAmount]
    );

   
const [saleUpdate] = await connection.query(
  `UPDATE sales
   SET sale_status = 'COMPLETED',
       collection_status = 'COLLECTED'
   WHERE sale_id = ? AND company_id = ? AND sale_status = 'DRAFT'`,
  [saleId, companyId]
);

if (saleUpdate.affectedRows !== 1) {
  throw new Error(
    "Sale status could not be updated. Checkout has been cancelled."
  );
}

    const [etimsConfig] = await connection.query(`SELECT environment, is_enabled FROM company_integrations WHERE company_id = ? AND integration_type = 'ETIMS' LIMIT 1`, [companyId]);
    if (etimsConfig.length && etimsConfig[0].is_enabled) {
      await queueEtimsInvoice(connection, { companyId, saleId, saleNumber: sale.sale_number, environment: etimsConfig[0].environment });
    }

    await connection.commit();
    transactionStarted = false;
    if (etimsConfig.length && etimsConfig[0].is_enabled) {
      setImmediate(() => submitEtimsInvoice(pool, companyId, saleId).catch((error) => console.error('eTIMS invoice submission failed:', error.message)));
    }

    return res.json({
      message: "Checkout completed successfully.",
      sale_id: saleId,
      sale_number: sale.sale_number,
      total_amount: totalAmount,
      payment_method: method,
      sale_status: "COMPLETED"
    });
  } catch (error) {
    if (connection && transactionStarted) {
      await connection.rollback();
    }

    console.error("Bill checkout error:", error);

    const clientErrorMessages = [
  "Invalid item quantity on this bill.",
  "The bill total is invalid.",
  "One or more bill items are invalid, inactive, or belong to another company."
];

const isClientError =
  clientErrorMessages.includes(error.message) ||
  error.message.startsWith("Insufficient stock for ") ||
  error.message.startsWith("Insufficient available stock for ") ||
  error.message.startsWith("Inventory record missing or duplicated for ") ||
  error.message.startsWith("Stock changed while checking out ");

return res.status(isClientError ? 400 : 500).json({
  error: isClientError
    ? error.message
    : "Checkout failed due to an internal error. Please verify the bill before retrying."
});
  } finally {
    if (connection) {
      connection.release();
    }
  }
});

 app.put("/api/companies/:companyId/bills/:saleId", requirePermission("sales.update"), async (req, res) => {
  const companyId = Number(req.params.companyId);
  const saleId = Number(req.params.saleId);
  const {
  branch_id,
  items,
  customer_name,
  customer_phone
} = req.body || {};

  if (
    !Number.isSafeInteger(companyId) || companyId <= 0 ||
    !Number.isSafeInteger(saleId) || saleId <= 0
  ) {
    return res.status(400).json({
      status: "error",
      message: "Invalid company or bill ID.",
    });
  }

  const branchId = Number(branch_id);

  if (!Number.isSafeInteger(branchId) || branchId <= 0) {
    return res.status(400).json({
      status: "error",
      message: "A valid branch ID is required.",
    });
  }

const customerName =
  typeof customer_name === "string" ? customer_name.trim() : null;

const customerPhone =
  typeof customer_phone === "string" ? customer_phone.trim() : null;

if (
  (customer_name != null && typeof customer_name !== "string") ||
  (customer_phone != null && typeof customer_phone !== "string") ||
  (customerName && customerName.length > 150) ||
  (customerPhone && customerPhone.length > 30)
) {
  return res.status(400).json({
    status: "error",
    message: "Customer name or phone number is invalid or too long.",
  });
}

  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({
      status: "error",
      message: "Add at least one product to the bill.",
    });
  }

  const quantities = new Map();

  for (const item of items) {
    const productId = Number(item.product_id);
    const quantity = Number(item.quantity);

    if (
      !Number.isSafeInteger(productId) || productId <= 0 ||
      !Number.isFinite(quantity) || quantity <= 0 ||
      quantity > 999999999
    ) {
      return res.status(400).json({
        status: "error",
        message: "Every item must have a valid product and quantity.",
      });
    }

    const combined = (quantities.get(productId) || 0) + quantity;

    if (!Number.isFinite(combined) || combined > 999999999) {
      return res.status(400).json({
        status: "error",
        message: "The requested quantity is too large.",
      });
    }

    quantities.set(productId, combined);
  }

  let connection;

  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();

    const [sales] = await connection.query(
      `SELECT sale_id, sale_number
       FROM sales
       WHERE sale_id = ? AND company_id = ?
         AND sale_status = 'DRAFT'
       FOR UPDATE`,
      [saleId, companyId]
    );

    if (sales.length === 0) {
      throw Object.assign(
        new Error("Draft not found, or it is no longer editable."),
        { statusCode: 404 }
      );
    }

    const [branches] = await connection.query(
      `SELECT branch_id
       FROM branches
       WHERE branch_id = ? AND company_id = ?
         AND is_active = 1`,
      [branchId, companyId]
    );

    if (branches.length === 0) {
      throw Object.assign(
        new Error("The selected branch is invalid or inactive."),
        { statusCode: 400 }
      );
    }

    let grossCents = 0;
    let taxCents = 0;
    const lines = [];

    for (const [productId, quantity] of quantities) {
      const [products] = await connection.query(
        `SELECT product_id, product_name, selling_price, tax_rate
         FROM products
         WHERE product_id = ? AND company_id = ?
           AND is_active = 1`,
        [productId, companyId]
      );

      if (products.length === 0) {
        throw Object.assign(
          new Error(`Product ${productId} is unavailable.`),
          { statusCode: 400 }
        );
      }

      const product = products[0];
      const price = Number(product.selling_price);
      const taxRate = Number(product.tax_rate);

      if (
        !Number.isFinite(price) || price < 0 ||
        !Number.isFinite(taxRate) || taxRate < 0 || taxRate > 100
      ) {
        throw Object.assign(
          new Error(`Invalid price or tax settings for ${product.product_name}.`),
          { statusCode: 400 }
        );
      }

      const unitPriceCents = Math.round(price * 100);
      const lineGrossCents = Math.round(unitPriceCents * quantity);
      const lineTaxCents = taxRate === 0
        ? 0
        : Math.round(
            (lineGrossCents * taxRate) / (100 + taxRate)
          );

      grossCents += lineGrossCents;
      taxCents += lineTaxCents;

      lines.push({
        productId,
        quantity,
        unitPrice: unitPriceCents / 100,
        taxAmount: lineTaxCents / 100,
        lineTotal: lineGrossCents / 100,
      });
    }

    const netCents = grossCents - taxCents;

    await connection.query(
      `DELETE FROM sale_items WHERE sale_id = ?`,
      [saleId]
    );

    for (const line of lines) {
      await connection.query(
        `INSERT INTO sale_items (
           sale_id, product_id, quantity, unit_price,
           discount_amount, tax_amount, line_total
         ) VALUES (?, ?, ?, ?, 0, ?, ?)`,
        [
          saleId,
          line.productId,
          line.quantity,
          line.unitPrice,
          line.taxAmount,
          line.lineTotal,
        ]
      );
    }

    await connection.query(
      `UPDATE sales
 SET branch_id = ?, customer_name = ?, customer_phone = ?,
     subtotal = ?, discount_amount = 0,
     tax_amount = ?, total_amount = ?,
     notes = 'Updated draft bill; payment pending.'
 WHERE sale_id = ? AND company_id = ?
   AND sale_status = 'DRAFT'`,
         [
  branchId,
  customerName || null,
  customerPhone || null,
  netCents / 100,
  taxCents / 100,
  grossCents / 100,
  saleId,
  companyId,
]
    );

    await connection.commit();

    return res.json({
      status: "success",
      message: "Draft bill updated. Stock has not been deducted.",
      sale_id: saleId,
      sale_number: sales[0].sale_number,
      sale_status: "DRAFT",
      subtotal: netCents / 100,
      tax_amount: taxCents / 100,
      total_amount: grossCents / 100,
      items: lines,
    });
  } catch (error) {
    if (connection) {
      await connection.rollback();
    }

    if (error.statusCode) {
      return res.status(error.statusCode).json({
        status: "error",
        message: error.message,
      });
    }

    console.error("Update draft bill failed:", error.message);

    return res.status(500).json({
      status: "error",
      message: "Unable to update draft bill. Changes were rolled back.",
    });
  } finally {
    if (connection) {
      connection.release();
    }
  }
});

// ============================================================
// GET DRAFT BILLS
// Returns saved bills for a company.
// ============================================================
app.get("/api/companies/:companyId/bills", async (req, res) => {
  const companyId = Number(req.params.companyId);

  if (!Number.isSafeInteger(companyId) || companyId <= 0) {
    return res.status(400).json({
      status: "error",
      message: "A valid company ID is required.",
    });
  }

  try {
    const [rows] = await pool.execute(
      `SELECT
         sale_id,
         sale_number,
         sale_date,
         sale_status,
         subtotal,
         tax_amount,
         total_amount
       FROM sales
       WHERE company_id = ?
         AND sale_status = 'DRAFT'
       ORDER BY sale_id DESC`,
      [companyId]
    );

    return res.json({
      status: "success",
      bills: rows,
    });
      } catch (error) {
    console.error("Error loading draft bills:", error);

    return res.status(500).json({
      status: "error",
      message: "Unable to load draft bills.",
    });
  }
});
  app.get("/api/companies/:companyId/bills/:saleId", async (req, res) => {
  const companyId = Number(req.params.companyId);
  const saleId = Number(req.params.saleId);

  if (
    !Number.isSafeInteger(companyId) ||
    companyId <= 0 ||
    !Number.isSafeInteger(saleId) ||
    saleId <= 0
  ) {
    return res.status(400).json({
      status: "error",
      message: "Invalid company or bill ID.",
    });
  }

  try {
    const [bills] = await pool.execute(
`SELECT sale_id, sale_number, sale_date, sale_status,
        customer_name, customer_phone,
        subtotal, tax_amount, total_amount
 FROM sales
 WHERE company_id = ? AND sale_id = ? AND sale_status = 'DRAFT'
 LIMIT 1`,

      [companyId, saleId]
    );

    if (bills.length === 0) {
      return res.status(404).json({
        status: "error",
        message: "Draft bill not found.",
      });
    }

    const [items] = await pool.execute(
      `SELECT
         si.sale_item_id,
         si.product_id,
         p.product_name,
         p.sku,
         si.quantity,
         si.unit_price,
         si.discount_amount,
         si.tax_amount,
         si.line_total
       FROM sale_items si
       INNER JOIN products p ON p.product_id = si.product_id
       WHERE si.sale_id = ?
       ORDER BY si.sale_item_id`,
      [saleId]
    );

    return res.json({
      status: "success",
      bill: bills[0],
      items,
    });
  } catch (error) {
    console.error("Error opening draft bill:", error);

    return res.status(500).json({
      status: "error",
      message: "Could not open draft bill.",
    });
  }
});
app.listen(PORT, "0.0.0.0", () => {
  console.log(`Ochitech POS API running on port ${PORT}`);
});






