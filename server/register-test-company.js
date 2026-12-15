const dotenv = require("dotenv");
const mysql = require("mysql2/promise");
const bcrypt = require("bcryptjs");
const crypto = require("crypto");

dotenv.config();

const company = {
  code: "JMSG-PUB",
  name: "JM GAMBOGI STAGE PUB",
  address: "P.O. Box 50318",
  country: "Kenya",
  currency: "KES",
};

const owner = {
  name: "JACKLINE IMALI",
  email: "jmimali1996@gmail.com",
};

const branch = {
  code: "GAMBOGI-01",
  name: "Gambogi Stage Branch",
};

async function registerCompany() {
  const apply = process.argv.includes("--apply");
  let connection;

  try {
    connection = await mysql.createConnection({
      host: process.env.DB_HOST,
      port: Number(process.env.DB_PORT || 3306),
      user: process.env.DB_USER,
      password: process.env.DB_PASSWORD,
      database: process.env.DB_NAME,
    });

    await connection.beginTransaction();

    const [existingCompanies] = await connection.execute(
      `SELECT company_id FROM companies
       WHERE company_code = ? OR company_name = ?
       FOR UPDATE`,
      [company.code, company.name]
    );

    const [existingOwners] = await connection.execute(
      `SELECT user_id FROM app_users
       WHERE LOWER(email) = LOWER(?)
       FOR UPDATE`,
      [owner.email]
    );

    if (existingCompanies.length || existingOwners.length) {
      throw new Error(
        "Registration stopped: company or owner email already exists."
      );
    }

    const temporaryPassword = crypto.randomBytes(48).toString("hex");
    const passwordHash = await bcrypt.hash(temporaryPassword, 12);

    const [companyResult] = await connection.execute(
      `INSERT INTO companies (
         owner_user_id,
         company_code,
         company_name,
         currency_code,
         address,
         country
       )
       VALUES (NULL, ?, ?, ?, ?, ?)`,
      [
        company.code,
        company.name,
        company.currency,
        company.address,
        company.country,
      ]
    );

    const companyId = companyResult.insertId;

    const [ownerResult] = await connection.execute(
      `INSERT INTO app_users (
         company_id,
         full_name,
         email,
         password_hash,
         company_role_id,
         is_active
       )
       VALUES (?, ?, ?, ?, NULL, 1)`,
      [
        companyId,
        owner.name,
        owner.email,
        passwordHash,
      ]
    );

    const ownerId = ownerResult.insertId;

    await connection.execute(
      `UPDATE companies
       SET owner_user_id = ?
       WHERE company_id = ?`,
      [ownerId, companyId]
    );

    const [branchResult] = await connection.execute(
      `INSERT INTO branches (
         company_id,
         branch_code,
         branch_name,
         address,
         is_active
       )
       VALUES (?, ?, ?, NULL, 1)`,
      [
        companyId,
        branch.code,
        branch.name,
      ]
    );

    if (apply) {
      await connection.commit();
    } else {
      await connection.rollback();
    }

    console.log(apply ? "REGISTRATION COMMITTED" : "DRY RUN PASSED — ROLLED BACK");
    console.log({
      companyId,
      ownerId,
      branchId: branchResult.insertId,
      companyCode: company.code,
      ownerEmail: owner.email,
      branchCode: branch.code,
    });
  } catch (error) {
    if (connection) {
      await connection.rollback();
    }

    console.error("REGISTRATION FAILED:", error.message);
    process.exitCode = 1;
  } finally {
    if (connection) {
      await connection.end();
    }
  }
}

registerCompany();
