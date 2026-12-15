ALTER TABLE payments
ADD COLUMN received_by_user_id INT UNSIGNED NULL
AFTER sale_id,
ADD INDEX idx_payments_received_by_user (received_by_user_id),
ADD CONSTRAINT fk_payments_received_by_user
    FOREIGN KEY (received_by_user_id)
    REFERENCES app_users(user_id);