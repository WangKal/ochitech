ALTER TABLE reservation_movements
ADD COLUMN performed_by_user_id INT UNSIGNED NULL
AFTER branch_id,
ADD INDEX idx_reservation_performed_by_user
    (performed_by_user_id),
ADD CONSTRAINT fk_reservation_performed_by_user
    FOREIGN KEY (performed_by_user_id)
    REFERENCES app_users(user_id);