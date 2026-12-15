require("dotenv").config({
  path: require("path").join(__dirname, ".env")
});

const mysql = require("mysql2/promise");

async function verify() {
  const db = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME
  });

  try {
    const [rows] = await db.query(`
      SELECT COLUMN_NAME, REFERENCED_TABLE_NAME,
             REFERENCED_COLUMN_NAME, CONSTRAINT_NAME
      FROM information_schema.KEY_COLUMN_USAGE
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME = 'pos_terminals'
        AND REFERENCED_TABLE_NAME IS NOT NULL
      ORDER BY COLUMN_NAME
    `);

    console.table(rows);
  } finally {
    await db.end();
  }
}

verify().catch(error => {
  console.error("Verification failed:", error.message);
  process.exitCode = 1;
});
