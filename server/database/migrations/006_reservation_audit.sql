
USE ochitech_pos;

CREATE TABLE IF NOT EXISTS reservation_movements (
    reservation_movement_id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    sale_id BIGINT UNSIGNED NOT NULL,
    product_id BIGINT UNSIGNED NOT NULL,
    branch_id INT UNSIGNED NOT NULL,
    movement_type ENUM(
        'RESERVE',
        'RELEASE',
        'COLLECT',
        'CANCEL'
    ) NOT NULL,
    quantity DECIMAL(12,3) NOT NULL,
    notes VARCHAR(255) NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

    KEY idx_reservation_sale (sale_id),
    KEY idx_reservation_product_branch (product_id, branch_id, created_at),

    CONSTRAINT fk_reservation_sale
        FOREIGN KEY (sale_id) REFERENCES sales(sale_id),
    CONSTRAINT fk_reservation_product
        FOREIGN KEY (product_id) REFERENCES products(product_id),
    CONSTRAINT fk_reservation_branch
        FOREIGN KEY (branch_id) REFERENCES branches(branch_id),
    CONSTRAINT chk_reservation_quantity
        CHECK (quantity > 0)
) ENGINE=InnoDB;
