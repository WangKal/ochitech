
USE ochitech_pos;

CREATE TABLE IF NOT EXISTS companies (
    company_id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    company_code VARCHAR(30) NOT NULL UNIQUE,
    company_name VARCHAR(150) NOT NULL,
    tax_number VARCHAR(50) NULL,
    currency_code CHAR(3) NOT NULL DEFAULT 'KES',
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS branches (
    branch_id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    company_id INT UNSIGNED NOT NULL,
    branch_code VARCHAR(30) NOT NULL,
    branch_name VARCHAR(150) NOT NULL,
    address VARCHAR(255) NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

    UNIQUE KEY uq_branch_code (company_id, branch_code),

    CONSTRAINT fk_branches_company
        FOREIGN KEY (company_id)
        REFERENCES companies(company_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS app_users (
    user_id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    company_id INT UNSIGNED NOT NULL,
    full_name VARCHAR(150) NOT NULL,
    email VARCHAR(190) NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    role ENUM('OWNER', 'ADMIN', 'MANAGER', 'CASHIER')
        NOT NULL DEFAULT 'CASHIER',
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

    UNIQUE KEY uq_user_email (company_id, email),

    CONSTRAINT fk_users_company
        FOREIGN KEY (company_id)
        REFERENCES companies(company_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS products (
    product_id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    company_id INT UNSIGNED NOT NULL,
    sku VARCHAR(80) NOT NULL,
    product_name VARCHAR(180) NOT NULL,
    category VARCHAR(100) NULL,
    brand VARCHAR(100) NULL,
    unit_name VARCHAR(30) NOT NULL DEFAULT 'piece',
    cost_price DECIMAL(12,2) NOT NULL DEFAULT 0.00,
    selling_price DECIMAL(12,2) NOT NULL DEFAULT 0.00,
    tax_rate DECIMAL(5,2) NOT NULL DEFAULT 16.00,
    etims_item_code VARCHAR(20) NULL,
    etims_classification_code VARCHAR(10) NULL,
    etims_package_unit_code VARCHAR(5) NULL,
    etims_quantity_unit_code VARCHAR(5) NULL,
    etims_tax_type_code CHAR(1) NULL,
    etims_package_quantity DECIMAL(12,2) NOT NULL DEFAULT 1.00,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
        ON UPDATE CURRENT_TIMESTAMP,

    UNIQUE KEY uq_product_sku (company_id, sku),
    KEY idx_products_name (company_id, product_name),
    KEY idx_products_etims_item_code (company_id, etims_item_code),

    CONSTRAINT fk_products_company
        FOREIGN KEY (company_id)
        REFERENCES companies(company_id),

    CONSTRAINT chk_product_prices
        CHECK (cost_price >= 0 AND selling_price >= 0)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS inventory (
    inventory_id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    product_id BIGINT UNSIGNED NOT NULL,
    branch_id INT UNSIGNED NOT NULL,
    quantity_on_hand DECIMAL(12,3) NOT NULL DEFAULT 0.000,
    reorder_level DECIMAL(12,3) NOT NULL DEFAULT 0.000,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
        ON UPDATE CURRENT_TIMESTAMP,

    UNIQUE KEY uq_inventory_product_branch (product_id, branch_id),

    CONSTRAINT fk_inventory_product
        FOREIGN KEY (product_id)
        REFERENCES products(product_id),

    CONSTRAINT fk_inventory_branch
        FOREIGN KEY (branch_id)
        REFERENCES branches(branch_id),

    CONSTRAINT chk_inventory_quantity
        CHECK (quantity_on_hand >= 0 AND reorder_level >= 0)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS stock_movements (
    movement_id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    product_id BIGINT UNSIGNED NOT NULL,
    branch_id INT UNSIGNED NOT NULL,
    movement_type ENUM(
        'OPENING',
        'PURCHASE',
        'SALE',
        'SALE_RETURN',
        'PURCHASE_RETURN',
        'ADJUSTMENT',
        'TRANSFER_IN',
        'TRANSFER_OUT'
    ) NOT NULL,
    quantity_change DECIMAL(12,3) NOT NULL,
    reference_type VARCHAR(40) NULL,
    reference_id BIGINT UNSIGNED NULL,
    notes VARCHAR(255) NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

    KEY idx_movements_product_branch_date
        (product_id, branch_id, created_at),

    CONSTRAINT fk_movements_product
        FOREIGN KEY (product_id)
        REFERENCES products(product_id),

    CONSTRAINT fk_movements_branch
        FOREIGN KEY (branch_id)
        REFERENCES branches(branch_id),

    CONSTRAINT chk_movement_nonzero
        CHECK (quantity_change <> 0)
) ENGINE=InnoDB;


-- =====================================================
-- OCHITECH POS: SALES TABLES
-- =====================================================

CREATE TABLE IF NOT EXISTS sales (
    sale_id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    company_id INT UNSIGNED NOT NULL,
    branch_id INT UNSIGNED NOT NULL,
    sale_number VARCHAR(50) NOT NULL,
    cashier_user_id INT UNSIGNED NULL,
    customer_name VARCHAR(150) NULL,
    sale_date TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    subtotal DECIMAL(12,2) NOT NULL DEFAULT 0.00,
    discount_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
    tax_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
    total_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
    sale_status ENUM('DRAFT', 'COMPLETED', 'VOIDED')
        NOT NULL DEFAULT 'DRAFT',
    notes VARCHAR(255) NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

    UNIQUE KEY uq_sale_number (company_id, sale_number),
    KEY idx_sales_branch_date (branch_id, sale_date),

    CONSTRAINT fk_sales_company
        FOREIGN KEY (company_id)
        REFERENCES companies(company_id),

    CONSTRAINT fk_sales_branch
        FOREIGN KEY (branch_id)
        REFERENCES branches(branch_id),

    CONSTRAINT fk_sales_cashier
        FOREIGN KEY (cashier_user_id)
        REFERENCES app_users(user_id),

    CONSTRAINT chk_sales_amounts
        CHECK (
            subtotal >= 0
            AND discount_amount >= 0
            AND tax_amount >= 0
            AND total_amount >= 0
        )
) ENGINE=InnoDB;


CREATE TABLE IF NOT EXISTS sale_items (
    sale_item_id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    sale_id BIGINT UNSIGNED NOT NULL,
    product_id BIGINT UNSIGNED NOT NULL,
    quantity DECIMAL(12,3) NOT NULL,
    unit_price DECIMAL(12,2) NOT NULL,
    discount_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
    tax_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
    line_total DECIMAL(12,2) NOT NULL,

    KEY idx_sale_items_sale (sale_id),
    KEY idx_sale_items_product (product_id),

    CONSTRAINT fk_sale_items_sale
        FOREIGN KEY (sale_id)
        REFERENCES sales(sale_id),

    CONSTRAINT fk_sale_items_product
        FOREIGN KEY (product_id)
        REFERENCES products(product_id),

    CONSTRAINT chk_sale_item_values
        CHECK (
            quantity > 0
            AND unit_price >= 0
            AND discount_amount >= 0
            AND tax_amount >= 0
            AND line_total >= 0
        )
) ENGINE=InnoDB;


CREATE TABLE IF NOT EXISTS payments (
    payment_id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    sale_id BIGINT UNSIGNED NOT NULL,
    payment_method ENUM('CASH', 'CARD', 'MPESA', 'BANK_TRANSFER')
        NOT NULL,
    amount DECIMAL(12,2) NOT NULL,
    payment_reference VARCHAR(100) NULL,
    payment_status ENUM('PENDING', 'COMPLETED', 'FAILED', 'REFUNDED')
        NOT NULL DEFAULT 'PENDING',
    paid_at TIMESTAMP NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

    KEY idx_payments_sale (sale_id),

    CONSTRAINT fk_payments_sale
        FOREIGN KEY (sale_id)
        REFERENCES sales(sale_id),

    CONSTRAINT chk_payment_amount
        CHECK (amount > 0)
) ENGINE=InnoDB;

-- =====================================================
-- TENANT-SCOPED MPESA + KRA ETIMS INTEGRATION TABLES
-- Kept in sync with migration 008_create_payment_and_etims_integrations.sql
-- =====================================================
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
  CONSTRAINT fk_company_integrations_company FOREIGN KEY (company_id) REFERENCES companies(company_id) ON DELETE CASCADE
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
  control_unit_id VARCHAR(30) NULL,
  control_unit_receipt_number VARCHAR(30) NULL,
  control_unit_datetime VARCHAR(20) NULL,
  invoice_date DATE NULL,
  invoice_time TIME NULL,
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

