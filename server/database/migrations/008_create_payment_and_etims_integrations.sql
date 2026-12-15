-- Ochitech POS: tenant-scoped M-Pesa and KRA eTIMS integration foundation.
-- Apply once to the existing ochitech_pos database.

CREATE TABLE IF NOT EXISTS company_integrations (
  integration_id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  company_id INT UNSIGNED NOT NULL,
  integration_type ENUM('MPESA','ETIMS') NOT NULL,
  environment ENUM('SANDBOX','PRODUCTION') NOT NULL DEFAULT 'SANDBOX',
  is_enabled TINYINT(1) NOT NULL DEFAULT 0,
  settings_json JSON NULL,
  secrets_encrypted LONGTEXT NULL,
  connection_status ENUM('NOT_CONFIGURED','CONFIGURED','CONNECTED','ERROR') NOT NULL DEFAULT 'NOT_CONFIGURED',
  last_error TEXT NULL,
  last_tested_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_company_integration (company_id, integration_type),
  CONSTRAINT fk_company_integrations_company FOREIGN KEY (company_id)
    REFERENCES companies(company_id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS mpesa_transactions (
  mpesa_transaction_id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  company_id INT UNSIGNED NOT NULL,
  sale_id BIGINT UNSIGNED NULL,
  payment_id BIGINT UNSIGNED NULL,
  channel ENUM('STK_PUSH','C2B') NOT NULL,
  environment ENUM('SANDBOX','PRODUCTION') NOT NULL,
  merchant_request_id VARCHAR(100) NULL,
  checkout_request_id VARCHAR(100) NULL,
  mpesa_receipt_number VARCHAR(40) NULL,
  account_reference VARCHAR(100) NULL,
  phone_number VARCHAR(20) NULL,
  amount DECIMAL(12,2) NOT NULL,
  transaction_status ENUM('INITIATED','PENDING','COMPLETED','FAILED','UNMATCHED') NOT NULL DEFAULT 'INITIATED',
  result_code VARCHAR(20) NULL,
  result_description VARCHAR(255) NULL,
  raw_callback JSON NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_mpesa_checkout_request (checkout_request_id),
  UNIQUE KEY uq_mpesa_receipt (mpesa_receipt_number),
  KEY idx_mpesa_company_status (company_id, transaction_status),
  KEY idx_mpesa_sale (sale_id),
  CONSTRAINT fk_mpesa_transactions_company FOREIGN KEY (company_id) REFERENCES companies(company_id),
  CONSTRAINT fk_mpesa_transactions_sale FOREIGN KEY (sale_id) REFERENCES sales(sale_id),
  CONSTRAINT fk_mpesa_transactions_payment FOREIGN KEY (payment_id) REFERENCES payments(payment_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS etims_invoice_records (
  etims_invoice_id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  company_id INT UNSIGNED NOT NULL,
  sale_id BIGINT UNSIGNED NOT NULL,
  environment ENUM('SANDBOX','PRODUCTION') NOT NULL DEFAULT 'SANDBOX',
  submission_status ENUM('QUEUED','SUBMITTED','FAILED','REJECTED') NOT NULL DEFAULT 'QUEUED',
  internal_invoice_number VARCHAR(80) NOT NULL,
  kra_invoice_number VARCHAR(100) NULL,
  control_unit_invoice_number VARCHAR(100) NULL,
  receipt_signature VARCHAR(255) NULL,
  qr_code_data TEXT NULL,
  response_payload JSON NULL,
  last_error TEXT NULL,
  attempts INT UNSIGNED NOT NULL DEFAULT 0,
  submitted_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_etims_sale (sale_id),
  KEY idx_etims_company_status (company_id, submission_status),
  CONSTRAINT fk_etims_records_company FOREIGN KEY (company_id) REFERENCES companies(company_id),
  CONSTRAINT fk_etims_records_sale FOREIGN KEY (sale_id) REFERENCES sales(sale_id)
) ENGINE=InnoDB;
