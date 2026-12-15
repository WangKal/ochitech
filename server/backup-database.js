
require("dotenv").config({ path: require("path").join(__dirname, ".env") });

const mysql = require("mysql2/promise");
const fs = require("fs");
const path = require("path");
function sqlValue(value) {
  if (value === null || value === undefined) return "NULL";
  if (Buffer.isBuffer(value)) return `X'${value.toString("hex")}'`;
  if (value instanceof Date) {
    return mysql.escape(value.toISOString().slice(0, 19).replace("T", " "));
  }
  if (typeof value === "number") return String(value);
  if (typeof value === "boolean") return value ? "1" : "0";
  if (typeof value === "object") {
    return mysql.escape(JSON.stringify(value));
  }
  return mysql.escape(String(value));
}
async function main() {
  const database = process.env.DB_NAME;

  if (database !== "ochitech_pos_dev") {
    throw new Error(`Expected ochitech_pos_dev; found ${database || "no database configured"}. No backup created.`);
  }

  const connection = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database,
    dateStrings: true,
  });

  try {
    const [tables] = await connection.query("SHOW FULL TABLES WHERE Table_type = 'BASE TABLE'");
    const tableNames = tables
  .map(row => Object.values(row)[0])
  .filter(table => table !== "user_sessions");
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const backupDir = path.join(__dirname, "..", "backups");
    fs.mkdirSync(backupDir, { recursive: true });

    const output = [];
    output.push("-- OCHITECH POS development database backup");
    output.push(`-- Database: ${database}`);
    output.push(`-- Created: ${new Date().toISOString()}`);
    output.push("SET FOREIGN_KEY_CHECKS=0;");
    output.push(`CREATE DATABASE IF NOT EXISTS \`${database}\`;`);
    output.push(`USE \`${database}\`;`);

    for (const table of tableNames) {
      const safeTable = String(table).replace(/`/g, "``");
      const [createRows] = await connection.query(`SHOW CREATE TABLE \`${safeTable}\``);
      output.push(`\n-- Structure: ${table}`);
      output.push(`DROP TABLE IF EXISTS \`${safeTable}\`;`);
      output.push(createRows[0]["Create Table"] + ";");

      const [rows] = await connection.query(`SELECT * FROM \`${safeTable}\``);
      if (rows.length) {
        const columns = Object.keys(rows[0])
          .map(column => `\`${column.replace(/`/g, "``")}\``)
          .join(", ");

        output.push(`\n-- Data: ${table} (${rows.length} rows)`);
        for (const row of rows) {
          const values = Object.values(row).map(sqlValue).join(", ");
          output.push(`INSERT INTO \`${safeTable}\` (${columns}) VALUES (${values});`);
        }
      }
      console.log(`Backed up ${table}: ${rows.length} rows`);
    }

    output.push("SET FOREIGN_KEY_CHECKS=1;");

    const file = path.join(backupDir, `ochitech_pos_dev-${stamp}.sql`);
    fs.writeFileSync(file, output.join("\n") + "\n", { flag: "wx" });

    console.log("\nBackup file created:", file);
    console.log("Tables included:", tableNames.length);
    console.log("File size (bytes):", fs.statSync(file).size);
  } finally {
    await connection.end();
  }
}

main().catch(error => {
  console.error("Backup failed:", error.message);
  process.exitCode = 1;
});
