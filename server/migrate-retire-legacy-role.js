
require("dotenv").config({
  path: require("path").join(__dirname, ".env"),
});

const mysql = require("mysql2/promise");

async function migrate() {
  const connection = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
  });

  try {
    const [databaseRows] = await connection.query(
      "SELECT DATABASE() AS database_name"
    );

    const databaseName = databaseRows[0].database_name;

    if (databaseName !== "ochitech_pos_dev") {
      throw new Error(`Wrong database: ${databaseName}`);
    }

    const [legacyColumns] = await connection.query(
      "SHOW COLUMNS FROM app_users LIKE 'role'"
    );

    const [newRoleColumns] = await connection.query(
      "SHOW COLUMNS FROM app_users LIKE 'company_role_id'"
    );

    if (legacyColumns.length === 0) {
      console.log("Legacy role column is already retired.");
      return;
    }

    if (newRoleColumns.length === 0) {
      throw new Error("company_role_id is missing. Migration stopped.");
    }

    console.log("Database verified:", databaseName);
    console.log("Removing legacy app_users.role column...");

    await connection.query(
      "ALTER TABLE app_users DROP COLUMN role"
    );

    const [remainingLegacy] = await connection.query(
      "SHOW COLUMNS FROM app_users LIKE 'role'"
    );

    const [remainingNewRole] = await connection.query(
      "SHOW COLUMNS FROM app_users LIKE 'company_role_id'"
    );

    if (remainingLegacy.length !== 0) {
      throw new Error("Legacy role column still exists.");
    }

    if (remainingNewRole.length === 0) {
      throw new Error("company_role_id verification failed.");
    }

    console.log("SUCCESS: Legacy role column retired.");
    console.log("SUCCESS: company_role_id remains intact.");
  } finally {
    await connection.end();
  }
}

migrate().catch((error) => {
  console.error("Migration failed:", error.message);
  process.exitCode = 1;
});
