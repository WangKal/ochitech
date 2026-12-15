require("dotenv").config({
  path: require("path").join(__dirname, ".env"),
});

const mysql = require("mysql2/promise");

async function inspect() {
  const connection = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
  });

  try {
    const [rows] = await connection.query(
      "SHOW CREATE TABLE employee_pins"
    );

    console.log(rows[0]["Create Table"]);
  } finally {
    await connection.end();
  }
}

inspect().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});