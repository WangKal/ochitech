require("dotenv").config();
const mysql = require("mysql2/promise");

async function inspectUsers() {
  let db;

  try {
    db = await mysql.createConnection({
      host: process.env.DB_HOST,
      port: Number(process.env.DB_PORT || 3306),
      user: process.env.DB_USER,
      password: process.env.DB_PASSWORD,
      database: process.env.DB_NAME,
    });

    console.log("Connected to:", process.env.DB_NAME);

    const [columns] = await db.query(
      "SHOW COLUMNS FROM app_users"
    );

    console.log("\nUser table columns:");
    console.table(
      columns.map(({ Field, Type, Key }) => ({
        Field,
        Type,
        Key,
      }))
    );

    const [roles] = await db.query(
      "SELECT role, COUNT(*) AS users FROM app_users GROUP BY role"
    );

    console.log("\nExisting roles:");
    console.table(roles);
  } catch (error) {
    console.error("Inspection failed:", error.message);
  } finally {
    if (db) await db.end();
  }
}

inspectUsers();