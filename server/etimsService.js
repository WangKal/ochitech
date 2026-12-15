/** KRA eTIMS OSCU adapter based on KRA OSCU v2.0 and TIS v2.0 specifications. */
const { decryptJson } = require('./integrationCrypto');

function getEtimsEnvironment(environment) {
  // KRA OSCU specification v2.0 publishes these paired endpoints.
  return environment === 'PRODUCTION'
    ? 'https://etims-api.kra.go.ke/etims-api'
    : 'https://etims-api-sbx.kra.go.ke/etims-api';
}

async function getCompanyEtimsConfig(pool, companyId) {
  const [rows] = await pool.execute(
    `SELECT environment, is_enabled, settings_json, secrets_encrypted, connection_status
     FROM company_integrations
     WHERE company_id = ? AND integration_type = 'ETIMS' LIMIT 1`, [companyId]
  );
  if (!rows.length) return null;
  const row = rows[0];
  const settings = typeof row.settings_json === 'string' ? JSON.parse(row.settings_json) : (row.settings_json || {});
  const secrets = decryptJson(row.secrets_encrypted);
  return {
    environment: row.environment,
    enabled: Boolean(row.is_enabled),
    connectionStatus: row.connection_status,
    baseUrl: getEtimsEnvironment(row.environment),
    pin: settings.kra_pin || '',
    branchId: settings.branch_id || '00',
    deviceSerialNumber: settings.device_serial_number || '',
    taxpayerName: settings.taxpayer_name || '',
    cmcKey: secrets.cmc_key || '',
    scuId: secrets.scu_id || '',
    mrcNo: secrets.mrc_no || '',
    integrationTokenConfigured: Boolean(secrets.integration_token),
    settings,
    secrets,
  };
}

async function kraPost(config, path, payload) {
  const response = await fetch(`${config.baseUrl}/${path.replace(/^\//, '')}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(20000),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.resultMsg || body.message || `KRA eTIMS request failed with HTTP ${response.status}.`);
  if (body.resultCd && String(body.resultCd) !== '000') throw new Error(body.resultMsg || `KRA eTIMS rejected the request (code ${body.resultCd}).`);
  return body;
}

async function activateEtimsDevice(pool, companyId) {
  const config = await getCompanyEtimsConfig(pool, companyId);
  if (!config || !config.enabled) throw new Error('Enable eTIMS and save the taxpayer configuration first.');
  if (!config.pin || !config.deviceSerialNumber) throw new Error('KRA PIN and OSCU device serial number are required.');
  const response = await kraPost(config, 'selectInitOsdcInfo', {
    tin: config.pin,
    bhfld: config.branchId,
    dvcSrlNo: config.deviceSerialNumber,
  });
  const info = response.data?.info || response.data || {};
  if (!info.cmcKey || !info.sdicId) throw new Error('KRA did not return the OSCU communication key and control-unit ID. Check the KRA approval and device details.');
  const secrets = {
    ...config.secrets,
    cmc_key: info.cmcKey,
    scu_id: info.sdicId,
    mrc_no: info.mrcNo || '',
  };
  const settings = {
    ...config.settings,
    taxpayer_name: info.taxprNm || config.settings.taxpayer_name || '',
    branch_name: info.bhfNm || '',
    device_id: info.dvcId || '',
  };
  const { encryptJson } = require('./integrationCrypto');
  await pool.execute(
    `UPDATE company_integrations SET settings_json = ?, secrets_encrypted = ?,
       connection_status = 'CONNECTED', last_error = NULL, last_tested_at = NOW()
     WHERE company_id = ? AND integration_type = 'ETIMS'`,
    [JSON.stringify(settings), encryptJson(secrets), companyId]
  );
  return { taxpayer_name: settings.taxpayer_name, branch_name: settings.branch_name, control_unit_id: info.sdicId, device_id: settings.device_id, environment: config.environment };
}

function kraDateTime(date) {
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function formatQrPart(value) {
  return String(value || '').replace(/(.{4})(?=.)/g, '$1-');
}

async function queueEtimsInvoice(connection, { companyId, saleId, saleNumber, environment }) {
  await connection.query(
    `INSERT INTO etims_invoice_records
       (company_id, sale_id, environment, submission_status, internal_invoice_number)
     VALUES (?, ?, ?, 'QUEUED', ?)
     ON DUPLICATE KEY UPDATE sale_id = VALUES(sale_id)`,
    [companyId, saleId, environment || 'SANDBOX', saleNumber]
  );
}

async function submitEtimsInvoice(pool, companyId, saleId) {
  const config = await getCompanyEtimsConfig(pool, companyId);
  if (!config || !config.enabled) throw new Error('eTIMS is not enabled for this company.');
  if (!config.cmcKey || !config.scuId) throw new Error("Activate the company's OSCU device before submitting invoices.");

  const [sales] = await pool.execute(
    `SELECT s.sale_id, s.sale_number, s.sale_date, s.total_amount, s.tax_amount,
            s.customer_name, s.customer_phone, s.cashier_user_id,
            c.company_name, c.address, c.tax_number,
            u.full_name AS cashier_name,
            (SELECT p.payment_method FROM payments p WHERE p.sale_id = s.sale_id
             AND p.payment_status = 'COMPLETED' ORDER BY p.payment_id DESC LIMIT 1) AS payment_method
     FROM sales s INNER JOIN companies c ON c.company_id = s.company_id
     LEFT JOIN app_users u ON u.user_id = s.cashier_user_id
     WHERE s.sale_id = ? AND s.company_id = ? AND s.sale_status = 'COMPLETED' LIMIT 1`,
    [saleId, companyId]
  );
  if (!sales.length) throw new Error('Only a completed sale belonging to this company can be sent to eTIMS.');
  const sale = sales[0];
  const [items] = await pool.execute(
    `SELECT si.quantity, si.unit_price, si.tax_amount, si.line_total,
            p.product_name, p.sku, p.tax_rate, p.etims_item_code,
            p.etims_classification_code, p.etims_package_unit_code,
            p.etims_quantity_unit_code, p.etims_tax_type_code,
            p.etims_package_quantity
     FROM sale_items si INNER JOIN products p ON p.product_id = si.product_id
     WHERE si.sale_id = ? ORDER BY si.sale_item_id`, [saleId]
  );
  if (!items.length) throw new Error('The sale has no invoice lines.');
  const missing = items.filter((item) => !item.etims_item_code || !item.etims_package_unit_code || !item.etims_quantity_unit_code || !item.etims_tax_type_code);
  if (missing.length) throw new Error(`Map every sold product to its KRA eTIMS item, package unit, quantity unit and tax type before submitting. Missing: ${missing.map((item) => item.product_name).join(', ')}`);

  const taxGroups = { A: { taxable: 0, tax: 0, rate: 0 }, B: { taxable: 0, tax: 0, rate: 0 }, C: { taxable: 0, tax: 0, rate: 0 }, D: { taxable: 0, tax: 0, rate: 0 }, E: { taxable: 0, tax: 0, rate: 0 } };
  const itemList = items.map((item, index) => {
    const taxCode = String(item.etims_tax_type_code).toUpperCase();
    if (!taxGroups[taxCode]) throw new Error(`Invalid eTIMS tax type ${taxCode} for ${item.product_name}. Use A, B, C, D or E as configured for the taxpayer.`);
    const gross = Number(item.line_total);
    const tax = Number(item.tax_amount);
    const taxable = Number((gross - tax).toFixed(2));
    const rate = Number(item.tax_rate);
    const group = taxGroups[taxCode];
    if (group.rate && group.rate !== rate) throw new Error(`Products mapped to tax type ${taxCode} have different tax rates. Review the eTIMS product mappings.`);
    group.rate = rate;
    group.taxable += taxable;
    group.tax += tax;
    return {
      itemSeq: index + 1,
      itemClsCd: item.etims_classification_code || null,
      itemCd: item.etims_item_code,
      itemNm: String(item.product_name).slice(0, 200),
      bcd: null,
      pkgUnitCd: item.etims_package_unit_code,
      pkg: Number(item.etims_package_quantity || 1),
      qtyUnitCd: item.etims_quantity_unit_code,
      qty: Number(item.quantity),
      prc: Number(item.unit_price),
      splyAmt: gross,
      dcRt: 0,
      dcAmt: 0,
      isrccCd: null,
      isrccNm: null,
      isrcRt: null,
      isrcAmt: null,
      taxTyCd: taxCode,
      taxblAmt: taxable,
      taxAmt: tax,
      totAmt: gross,
    };
  });

  const now = new Date();
  const stamp = kraDateTime(now);
  const taxPayload = {};
  for (const code of ['A', 'B', 'C', 'D', 'E']) {
    taxPayload[`taxblAmt${code}`] = Number(taxGroups[code].taxable.toFixed(2));
    taxPayload[`taxRt${code}`] = Number(taxGroups[code].rate.toFixed(2));
    taxPayload[`taxAmt${code}`] = Number(taxGroups[code].tax.toFixed(2));
  }
  const paymentCode = ({ CASH: '01', CARD: '05', MPESA: '06', BANK_TRANSFER: '07' })[sale.payment_method] || '07';
  const cashierId = String(sale.cashier_user_id || 'OCHITECH').slice(0, 20);
  const cashierName = String(sale.cashier_name || 'Ochitech POS').slice(0, 60);
  const payload = {
    tin: config.pin,
    bhfId: config.branchId,
    cmcKey: config.cmcKey,
    trdInvcNo: String(sale.sale_number).slice(0, 50),
    invcNo: Number(sale.sale_id),
    orgInvcNo: 0,
    custTin: null,
    custNm: sale.customer_name ? String(sale.customer_name).slice(0, 60) : null,
    rcptTyCd: 'S',
    pmtTyCd: paymentCode,
    salesSttsCd: '02',
    cfmDt: stamp,
    salesDt: `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`,
    stockRlsDt: stamp,
    cnclReqDt: null,
    cnclDt: null,
    rfdDt: null,
    rfdRsnCd: null,
    totItemCnt: items.length,
    ...taxPayload,
    totTaxblAmt: Number(Object.values(taxGroups).reduce((sum, group) => sum + group.taxable, 0).toFixed(2)),
    totTaxAmt: Number(Object.values(taxGroups).reduce((sum, group) => sum + group.tax, 0).toFixed(2)),
    totAmt: Number(sale.total_amount),
    prchrAcptcYn: 'N',
    remark: null,
    regrId: cashierId,
    regrNm: cashierName,
    modrId: cashierId,
    modrNm: cashierName,
    receipt: {
      custTin: null,
      custMblNo: sale.customer_phone || null,
      rcptPbctDt: stamp,
      trdeNm: String(sale.company_name).slice(0, 20),
      adrs: sale.address || null,
      topMsg: null,
      btmMsg: null,
      prchrAcptcYn: 'N',
    },
    itemList,
  };

  await pool.execute(
    `INSERT INTO etims_invoice_records (company_id, sale_id, environment, submission_status, internal_invoice_number, attempts)
     VALUES (?, ?, ?, 'QUEUED', ?, 0)
     ON DUPLICATE KEY UPDATE submission_status = 'QUEUED', last_error = NULL`,
    [companyId, saleId, config.environment, sale.sale_number]
  );
  await pool.execute(`UPDATE etims_invoice_records SET attempts = attempts + 1 WHERE company_id = ? AND sale_id = ?`, [companyId, saleId]);

  try {
    const response = await kraPost(config, 'saveTrnsSalesOsdc', payload);
    const data = response.data || {};
    if (!data.curRcptNo || !data.intrlData || !data.rcptSign) throw new Error('KRA accepted the request but did not return all required fiscal receipt identifiers.');
    const cuDate = String(data.sdcDateTime || stamp);
    const date = cuDate.slice(0, 8);
    const time = cuDate.slice(8, 14);
    const invoiceDate = `${date.slice(0,4)}-${date.slice(4,6)}-${date.slice(6,8)}`;
    const qrPayload = `${date.slice(6,8)}${date.slice(4,6)}${date.slice(0,4)}#${time}#${config.scuId}#${data.curRcptNo}#${data.intrlData}#${data.rcptSign}`;
    const fiscalNumber = `${config.scuId}/${data.curRcptNo}`;
    await pool.execute(
      `UPDATE etims_invoice_records SET submission_status = 'SUBMITTED',
       kra_invoice_number = ?, control_unit_invoice_number = ?, receipt_signature = ?,
       qr_code_data = ?, control_unit_id = ?, control_unit_receipt_number = ?,
       control_unit_datetime = ?, invoice_date = ?, invoice_time = ?,
       response_payload = ?, last_error = NULL, submitted_at = NOW()
       WHERE company_id = ? AND sale_id = ?`,
      [fiscalNumber, fiscalNumber, formatQrPart(data.rcptSign), qrPayload, config.scuId, String(data.curRcptNo), cuDate, invoiceDate, `${time.slice(0,2)}:${time.slice(2,4)}:${time.slice(4,6)}`, JSON.stringify(response), companyId, saleId]
    );
    return { status: 'SUBMITTED', fiscal_invoice_number: fiscalNumber, control_unit_id: config.scuId, receipt_number: String(data.curRcptNo), qr_code_data: qrPayload, receipt_signature: formatQrPart(data.rcptSign) };
  } catch (error) {
    await pool.execute(
      `UPDATE etims_invoice_records SET submission_status = 'FAILED', last_error = ? WHERE company_id = ? AND sale_id = ?`,
      [String(error.message).slice(0, 4000), companyId, saleId]
    );
    throw error;
  }
}

module.exports = { getCompanyEtimsConfig, queueEtimsInvoice, getEtimsEnvironment, activateEtimsDevice, submitEtimsInvoice, formatQrPart };
