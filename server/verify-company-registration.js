require("dotenv").config();
const mysql = require("mysql2/promise");

async function verify() {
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
        c.company_id,
        c.company_code,
        c.company_name,
        c.owner_user_id,
        u.full_name,
        u.email,
        u.is_active,
        b.branch_id,
        b.branch_code,
        b.branch_name
      FROM companies c
      LEFT JOIN app_users u ON u.user_id = c.owner_user_id
      LEFT JOIN branches b ON b.company_id = c.company_id
      WHERE c.company_id IN (1, 3)
      ORDER BY c.company_id
    `);

    console.table(rows);
  } finally {
    await db.end();
  }
}

verify().catch(error => {
  console.error(error.message);
  process.exit(1);
});
