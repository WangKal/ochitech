require("dotenv").config();
const mysql = require("mysql2/promise");

async function check() {
  const db = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
  });

  try {
    const [rows] = await db.execute(`
      SELECT
        pr.reset_id,
        pr.user_id,
        pr.expires_at,
        pr.used_at,
        (pr.expires_at > UTC_TIMESTAMP()) AS not_expired,
        (pr.used_at IS NULL) AS not_used
      FROM password_reset_tokens pr
      WHERE pr.user_id = 4
      ORDER BY pr.created_at DESC
    `);

    console.table(rows);
  } finally {
    await db.end();
  }
}

check().catch(error => {
  console.error(error.message);
  process.exit(1);
});
