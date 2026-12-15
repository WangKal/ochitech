
USE ochitech_pos;

ALTER TABLE sales
    ADD COLUMN customer_phone VARCHAR(30) NULL;

ALTER TABLE sales
    ADD COLUMN collection_status
        ENUM('NOT_COLLECTED', 'RESERVED', 'COLLECTED')
        NOT NULL DEFAULT 'NOT_COLLECTED';

ALTER TABLE inventory
    ADD COLUMN reserved_quantity DECIMAL(12,3)
        NOT NULL DEFAULT 0.000;
