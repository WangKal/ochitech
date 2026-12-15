# React + TypeScript + Vite

This template provides a minimal setup to get React working in Vite with HMR and some Oxlint rules.

Currently, two official plugins are available:

- [@vitejs/plugin-react](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react) uses [Oxc](https://oxc.rs)
- [@vitejs/plugin-react-swc](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react-swc) uses [SWC](https://swc.rs/)

## React Compiler

The React Compiler is not enabled on this template because of its impact on dev & build performances. To add it, see [this documentation](https://react.dev/learn/react-compiler/installation).

## Expanding the Oxlint configuration

If you are developing a production application, we recommend enabling type-aware lint rules by installing `oxlint-tsgolint` and editing `.oxlintrc.json`:

```json
{
  "$schema": "./node_modules/oxlint/configuration_schema.json",
  "plugins": ["react", "typescript", "oxc"],
  "options": {
    "typeAware": true
  },
  "rules": {
    "react/rules-of-hooks": "error",
    "react/only-export-components": ["warn", { "allowConstantExport": true }]
  }
}
```

See the [Oxlint rules documentation](https://oxc.rs/docs/guide/usage/linter/rules) for the full list of rules and categories.

## M-Pesa and KRA eTIMS integrations (initial implementation)

This release adds tenant-scoped integration storage and the first M-Pesa payment workflow. Each company has its own credentials, environment and transaction records. Integration secrets are encrypted at rest with AES-256-GCM.

### Database

For an existing database, apply migrations `008_create_payment_and_etims_integrations.sql` and `009_add_etims_product_mapping_and_receipt_fields.sql` in order. For a fresh database, use `server/database/schema.sql` (it already includes both sets of tables and columns; do not then re-run migrations 008/009).

### Required server environment variables

Add these to `server/.env` (do not commit the file):

```env
# Generate once with: openssl rand -hex 32
INTEGRATION_ENCRYPTION_KEY=YOUR_64_CHARACTER_HEX_KEY

# Public HTTPS origin where Safaricom can reach the callback endpoints
MPESA_CALLBACK_BASE_URL=https://your-public-api-domain.example
# Generate a separate long random value, e.g. openssl rand -hex 32
MPESA_CALLBACK_TOKEN=YOUR_RANDOM_CALLBACK_TOKEN
```

Keep `INTEGRATION_ENCRYPTION_KEY` stable and backed up securely. Changing or losing it makes previously stored company credentials unreadable. Never send it to the browser.

### M-Pesa endpoints

- `PUT /api/companies/:companyId/integrations/mpesa` — company owner/admin saves that company's Daraja consumer key, consumer secret, shortcode, passkey, environment and PayBill/Till transaction type.
- `POST /api/companies/:companyId/integrations/mpesa/register-c2b` — registers the company's C2B validation and confirmation callback URLs with Safaricom.
- `POST /api/companies/:companyId/bills/:saleId/payments/mpesa/stk-push` — starts STK Push for an existing draft bill.
- `GET /api/companies/:companyId/payments/mpesa/:transactionId` — returns the transaction state for cashier polling.
- Public Safaricom callbacks use the secret callback path: `/api/integrations/mpesa/:callbackToken/stk-callback`, `/api/integrations/mpesa/:callbackToken/c2b-validation`, `/api/integrations/mpesa/:callbackToken/c2b-confirmation`.
- `GET /api/companies/:companyId/payments/mpesa/unmatched` lists C2B receipts that could not be linked automatically (especially Till/Buy Goods payments without a bill reference).
- `POST /api/companies/:companyId/payments/mpesa/:transactionId/allocate` allocates an unmatched C2B receipt to a draft bill after exact amount matching.

For C2B PayBill reconciliation, the customer should use the POS bill number as the account/reference number. Till/Buy Goods configuration uses `CustomerBuyGoodsOnline`; PayBill uses `CustomerPayBillOnline`. Safaricom must be able to reach the callback URL over HTTPS. Sandbox and production credentials/shortcodes are separate.

M-Pesa STK amounts are whole Kenyan shillings. A bill with fractional shillings is rejected for STK Push rather than silently changing the amount. A bill is only completed and stock deducted after a successful callback; sending the prompt alone never completes the sale.

### eTIMS status and next activation step

- `PUT /api/companies/:companyId/integrations/etims` stores the company's KRA PIN, eTIMS branch ID, OSCU device serial number and environment. Optional integration token is encrypted at rest.
- `POST /api/companies/:companyId/integrations/etims/activate` calls the KRA OSCU device initialization endpoint and securely stores the returned communication key and SCU ID.
- `PUT /api/companies/:companyId/products/:productId/etims-mapping` stores the KRA item code, classification, package unit, quantity unit and tax type for each product. These codes must match the taxpayer's KRA eTIMS item master and code lists.
- Completed sales are automatically queued and submitted to KRA when eTIMS is enabled and the OSCU device is activated. The manual retry endpoint is `POST /api/companies/:companyId/integrations/etims/invoices/:saleId/submit`.
- `GET /api/companies/:companyId/integrations/etims/invoices` lists submission status, CU invoice number, receipt signature and QR payload.

The OSCU adapter follows the published KRA OSCU v2.0 request flow (`selectInitOsdcInfo` and `saveTrnsSalesOsdc`) and the TIS v2.0 tax receipt fields. The returned CU ID, receipt counter, internal data and receipt signature are stored. The QR payload is constructed from the KRA TIS specification's `invoice_date#time#cu_number#cu_receipt_number#internal_data#receipt_signature` format; the application does not invent fiscal identifiers. The QR payload is stored exactly for the receipt renderer; the printable QR image and complete fiscal receipt layout still need to be connected to the POS receipt/print flow. Product tax and unit mappings must be completed before the sale can be transmitted.

The environment switch selects the official KRA sandbox or production URL without changing the adapter code. However, production must remain disabled until the taxpayer has KRA OSCU approval, the registered device is activated in the relevant environment, sandbox tests pass and any required integrator certification/vetting is complete. The KRA OSCU v2.0 document is dated April 2023, so we must confirm the current version and current sandbox onboarding requirements with KRA before production rollout. See the KRA system-to-system integration page and OSCU specification before enabling production:
https://www.kra.go.ke/business/etims-electronic-tax-invoice-management-system/learn-about-etims/etims-system-to-system-integration

The public callback endpoints are protected by the `MPESA_CALLBACK_TOKEN` path segment. Keep it secret and do not expose it in frontend code. STK success callbacks are additionally checked against Safaricom's STK Query API before the sale is completed. C2B callback matching is tenant-scoped by the configured shortcode and exact POS bill number/amount, with receipt-number deduplication. Reconcile any unmatched or disputed payments against the M-Pesa statement before manually treating them as paid.
