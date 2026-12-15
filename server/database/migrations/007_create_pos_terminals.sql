CREATE TABLE IF NOT EXISTS pos_terminals (
    terminal_id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    company_id INT UNSIGNED NOT NULL,
    terminal_name VARCHAR(100) NOT NULL,
    activated_by INT UNSIGNED NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    expires_at DATETIME NOT NULL,
    last_used_at DATETIME NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
        ON UPDATE CURRENT_TIMESTAMP,

    KEY idx_pos_terminals_company (company_id),
    KEY idx_pos_terminals_expiry (expires_at),
    KEY idx_pos_terminals_active (company_id, is_active),

    CONSTRAINT fk_pos_terminals_company
        FOREIGN KEY (company_id)
        REFERENCES companies(company_id)
        ON DELETE CASCADE,

    CONSTRAINT fk_pos_terminals_activated_by
        FOREIGN KEY (activated_by)
        REFERENCES app_users(user_id)
) ENGINE=InnoDB;
