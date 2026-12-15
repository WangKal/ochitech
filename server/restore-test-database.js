
require("dotenv").config();

const fs = require("fs");
const mysql = require("mysql2/promise");

const backupPath =
  "C:/Users/tobias.ochieng_evide/ochitech-pos/backups/ochitech_pos_restore_test-2026-10-27.sql";

async function main() {
  let connection;

  try {
    let sql = fs.readFileSync(backupPath, "utf8");

    if (!sql.includes("USE `ochitech_pos_restore_test`;")) {
      throw new Error("Backup does not target the restore-test database.");
    }

    if (
      sql.includes("USE `ochitech_pos_dev`;") ||
      /DROP\s+DATABASE/i.test(sql)
    ) {
      throw new Error("Unsafe database command found in backup.");
    }

    // Remove database selection/creation commands.
    sql = sql
      .replace(
        /^CREATE DATABASE IF NOT EXISTS `ochitech_pos_restore_test`;\s*$/m,
        ""
      )
      .replace(/^USE `ochitech_pos_restore_test`;\s*$/m, "");

    connection = await mysql.createConnection({
      host: process.env.DB_HOST,
      port: Number(process.env.DB_PORT || 3306),
      user: process.env.DB_USER,
      password:
        process.env.DB_PASSWORD || process.env.DB_PASS,
      database: "ochitech_pos_restore_test",
      multipleStatements: true,
    });

    console.log("Connected to isolated restore-test database.");
    await connection.query(sql);

    const [tables] = await connection.query("SHOW TABLES");

    console.log("\nRESTORE COMPLETED");
    console.log("Tables restored:", tables.length);

    for (const row of tables) {
      const name = Object.values(row)[0];
      const safeName = name.replace(/`/g, "``");
      const [result] = await connection.query(
        `SELECT COUNT(*) AS total FROM \`${safeName}\``
      );

      console.log(`${name}: ${result[0].total} rows`);
    }
  } catch (error) {
    console.error(
      "\nRESTORE FAILED:",
      error.code || error.message
    );
    process.exitCode = 1;
  } finally {
    if (connection) await connection.end();
  }
}

main();
