-- KRA eTIMS item master mapping and fiscal receipt metadata.
ALTER TABLE products
  ADD COLUMN etims_item_code VARCHAR(20) NULL,
  ADD COLUMN etims_classification_code VARCHAR(10) NULL,
  ADD COLUMN etims_package_unit_code VARCHAR(5) NULL,
  ADD COLUMN etims_quantity_unit_code VARCHAR(5) NULL,
  ADD COLUMN etims_tax_type_code CHAR(1) NULL,
  ADD COLUMN etims_package_quantity DECIMAL(12,2) NOT NULL DEFAULT 1.00;

ALTER TABLE etims_invoice_records
  ADD COLUMN control_unit_id VARCHAR(30) NULL,
  ADD COLUMN control_unit_receipt_number VARCHAR(30) NULL,
  ADD COLUMN control_unit_datetime VARCHAR(20) NULL,
  ADD COLUMN invoice_date DATE NULL,
  ADD COLUMN invoice_time TIME NULL;

CREATE INDEX idx_products_etims_item_code ON products(company_id, etims_item_code);
