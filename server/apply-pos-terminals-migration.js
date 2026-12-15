require("dotenv").config({
  path: require("path").join(__dirname, ".env"),
});

const mysql = require("mysql2/promise");
const fs = require("fs");
const path = require("path");

async function migrate() {
  const database = process.env.DB_NAME;
  const migrationFile = path.join(
    __dirname,
    "database",
    "migrations",
    "007_create_pos_terminals.sql"
  );
  const backupFile = path.join(
    __dirname,
    "..",
    "backups",
    "ochitech_pos_dev-2026-11-15T20-57-32-380Z.sql"
  );

  if (database !== "ochitech_pos_dev") {
    throw new Error("Wrong database. Expected ochitech_pos_dev.");
  }

  if (!fs.existsSync(backupFile)) {
    throw new Error("The verified database backup was not found. Migration stopped.");
  }

  if (!fs.existsSync(migrationFile)) {
    throw new Error("Migration 007 file was not found.");
  }

  const connection = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database,
  });

  try {
    const [databaseRows] = await connection.query(
      "SELECT DATABASE() AS database_name"
    );

    if (databaseRows[0].database_name !== "ochitech_pos_dev") {
      throw new Error("Connected database verification failed.");
    }

    for (const [table, column] of [
      ["companies", "company_id"],
      ["app_users", "user_id"],
    ]) {
      const [rows] = await connection.query(
        `SHOW COLUMNS FROM \`${table}\` LIKE ?`,
        [column]
      );

      if (rows.length === 0) {
        throw new Error(`Required column ${table}.${column} is missing.`);
      }
    }

    console.log("Database verified:", database);
    console.log("Backup verified:", path.basename(backupFile));

    const [existing] = await connection.query(
      "SHOW TABLES LIKE 'pos_terminals'"
    );

    if (existing.length === 0) {
      const sql = fs.readFileSync(migrationFile, "utf8").replace(/^\uFEFF/, "").trim();
      console.log("Applying migration 007...");
      await connection.query(sql);
    } else {
      console.log("pos_terminals already exists. Checking its structure.");
    }

    const [columns] = await connection.query(
      "SHOW COLUMNS FROM pos_terminals"
    );

    const actualColumns = new Set(columns.map((column) => column.Field));
    const requiredColumns = [
      "terminal_id",
      "company_id",
      "terminal_name",
      "activated_by",
      "is_active",
      "expires_at",
      "last_used_at",
      "created_at",
      "updated_at",
    ];

    const missing = requiredColumns.filter(
      (column) => !actualColumns.has(column)
    );

    if (missing.length > 0) {
      throw new Error(
        `Terminal table verification failed. Missing: ${missing.join(", ")}`
      );
    }

    console.log("SUCCESS: pos_terminals table verified.");
    console.log("Columns verified:", requiredColumns.length);
  } finally {
    await connection.end();
  }
}

migrate().catch((error) => {
  console.error("Migration failed:", error.message);
  process.exitCode = 1;
});

