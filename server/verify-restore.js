
require("dotenv").config();

const mysql = require("mysql2/promise");

const databases = [
  "ochitech_pos_dev",
  "ochitech_pos_restore_test",
];

const tables = [
  "app_users",
  "branches",
  "companies",
  "inventory",
  "payments",
  "product_audit_log",
  "products",
  "reservation_movements",
  "sale_items",
  "sales",
  "stock_movements",
];

async function main() {
  let connection;

  try {
    connection = await mysql.createConnection({
      host: process.env.DB_HOST,
      port: Number(process.env.DB_PORT || 3306),
      user: process.env.DB_USER,
      password: process.env.DB_PASSWORD || process.env.DB_PASS,
      multipleStatements: false,
    });

    console.log("\nOCHITECH POS DATA COMPARISON");
    console.log("============================");
    console.log("READ ONLY — no data will be changed.");

    let allPassed = true;

    for (const table of tables) {
      const results = [];

      for (const database of databases) {
        const [rows] = await connection.query(
          `SELECT * FROM \`${database}\`.\`${table}\` ORDER BY 1`
        );

        results.push(rows);
      }

      const [sourceRows, restoredRows] = results;

      const normalize = (rows) =>
        rows
          .map((row) =>
            Object.keys(row)
              .sort()
              .map((key) => {
                const value = row[key];

                if (value instanceof Date) {
                  return [key, value.toISOString()];
                }

                if (Buffer.isBuffer(value)) {
                  return [key, value.toString("hex")];
                }

                return [key, value === null ? null : String(value)];
              })
          )
          .map((row) => JSON.stringify(row))
          .sort();

      const sourceData = normalize(sourceRows);
      const restoredData = normalize(restoredRows);

      const same =
        JSON.stringify(sourceData) === JSON.stringify(restoredData);

      if (!same) allPassed = false;

      console.log(
        `${table}: ${same ? "PASS — records match" : "DIFFERENCES FOUND"}`
      );

      if (!same) {
        console.log(
          `  Source records: ${sourceRows.length}; restored records: ${restoredRows.length}`
        );
      }
    }

    console.log("\nFINAL RESULT:");
    console.log(
      allPassed
        ? "PASS — all 11 tables contain matching records."
        : "CHECK REQUIRED — one or more tables differ."
    );
  } catch (error) {
    console.error(
      "\nComparison failed:",
      error.code || error.message
    );
    process.exitCode = 1;
  } finally {
    if (connection) await connection.end();
  }
}

main();
