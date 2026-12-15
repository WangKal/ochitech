const express = require("express");
const bcrypt = require("bcryptjs");
const { rateLimit } = require("express-rate-limit");
const crypto = require("crypto");
const { sendPasswordResetEmail } = require("./emailService");
const { verifyPin, validatePin } = require("./pinService");
function createAuthRouter({ pool }) {
  const router = express.Router();

  const loginRateLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: {
      status: "error",
      message: "Too many login attempts. Please try again in 15 minutes.",
    },
  });
  const passwordResetRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: {
    status: "error",
    message: "Too many password reset requests. Please try again later.",
  },
});
  const resetTokenValidationRateLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 30,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: {
      status: "error",
      message: "Too many reset link checks. Please try again later.",
    },
  });

  const passwordChangeRateLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 5,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: {
      status: "error",
      message: "Too many password change attempts. Please try again later.",
    },
  });

  const pinLoginRateLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 20,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: {
      status: "error",
      message: "Too many PIN attempts. Please try again later.",
    },
  });
  // Verify that the shared POS terminal is active and belongs to an active company.
  async function requireActiveTerminal(req, res, next) {
    const terminalId = req.session?.terminal_id;
    const companyId = Number(req.session?.terminal_company_id);

    if (
      !terminalId ||
      req.session?.auth_method !== "terminal" ||
      !Number.isSafeInteger(companyId) ||
      companyId <= 0
    ) {
      return res.status(401).json({
        status: "error",
        message: "An active POS terminal session is required.",
      });
    }

    const sessionUser = req.session?.user;

    if (
      sessionUser &&
      (
        sessionUser.auth_method !== "employee_pin" ||
        Number(sessionUser.company_id) !== companyId
      )
    ) {
      return res.status(403).json({
        status: "error",
        message: "This user is not authorised for this terminal.",
      });
    }

    try {
      const [terminals] = await pool.execute(
        `SELECT
           t.terminal_id,
           t.company_id,
           t.terminal_name
         FROM pos_terminals t
         INNER JOIN companies c
           ON c.company_id = t.company_id
         WHERE t.terminal_id = ?
           AND t.company_id = ?
           AND t.is_active = 1
           AND t.expires_at > UTC_TIMESTAMP()
           AND c.is_active = 1
         LIMIT 1`,
        [terminalId, companyId]
      );

      if (terminals.length === 0) {
        return res.status(403).json({
          status: "error",
          message: "This POS terminal has expired or been deactivated.",
        });
      }

      await pool.execute(
        `UPDATE pos_terminals
         SET last_used_at = UTC_TIMESTAMP()
         WHERE terminal_id = ?`,
        [terminalId]
      );

      req.terminal = terminals[0];
      next();
    } catch (error) {
      console.error("Terminal verification failed:", error.message);

      return res.status(500).json({
        status: "error",
        message: "Unable to verify the POS terminal.",
      });
    }
  }
  function validEmail(email) {
    return (
      typeof email === "string" &&
      email.length <= 190 &&
      /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
    );
  }
// Request a password reset.
router.post(
  "/forgot-password",
  passwordResetRateLimiter,
  async (req, res) => {
    const companyCode =
      typeof req.body.company_code === "string"
        ? req.body.company_code.trim()
        : "";

    const email =
      typeof req.body.email === "string"
        ? req.body.email.trim().toLowerCase()
        : "";

    const genericMessage =
      "If an active account matches those details, a password reset link will be sent.";

    if (!companyCode || !validEmail(email)) {
      return res.json({
        status: "ok",
        message: genericMessage,
      });
    }

    try {
      const [rows] = await pool.execute(
        `SELECT u.user_id, u.email
         FROM app_users u
         INNER JOIN companies c ON c.company_id = u.company_id
         WHERE c.company_code = ?
           AND c.is_active = 1
           AND u.email = ?
           AND u.is_active = 1
         LIMIT 1`,
        [companyCode, email]
      );

      const user = rows[0];

      if (user) {
        const frontendOrigin = process.env.FRONTEND_ORIGIN;

        if (!frontendOrigin) {
          throw new Error("FRONTEND_ORIGIN is not configured.");
        }

        const rawToken = crypto.randomBytes(32).toString("hex");
        const tokenHash = crypto
          .createHash("sha256")
          .update(rawToken)
          .digest("hex");

        const resetUrl = new URL("/reset-password", frontendOrigin);
        resetUrl.searchParams.set("token", rawToken);

        const [insertResult] = await pool.execute(
          `INSERT INTO password_reset_tokens
             (user_id, token_hash, expires_at)
           VALUES (?, ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL 15 MINUTE))`,
          [user.user_id, tokenHash]
        );

        try {
          await sendPasswordResetEmail(user.email, resetUrl.toString());
        } catch (emailError) {
          await pool.execute(
            `DELETE FROM password_reset_tokens
             WHERE reset_id = ? AND used_at IS NULL`,
            [insertResult.insertId]
          );
          throw emailError;
        }

        await pool.execute(
          `UPDATE password_reset_tokens
           SET used_at = UTC_TIMESTAMP()
           WHERE user_id = ?
             AND reset_id <> ?
             AND used_at IS NULL`,
          [user.user_id, insertResult.insertId]
        );
      }

      return res.json({
        status: "ok",
        message: genericMessage,
      });
    } catch (error) {
      console.error("Password reset request failed:", error.message);

      return res.status(500).json({
        status: "error",
        message: "Unable to process your request right now.",
      });
    }
  }
);

// Validate a password reset token before showing the reset form.
router.post("/validate-reset-token", resetTokenValidationRateLimiter, async (req, res) => {
  const token =
    typeof req.body.token === "string" ? req.body.token.trim() : "";

  if (!/^[a-f0-9]{64}$/i.test(token)) {
    return res.status(400).json({
      status: "error",
      message: "This reset link is invalid, expired, or already used.",
    });
  }

  const tokenHash = crypto
    .createHash("sha256")
    .update(token)
    .digest("hex");

  try {
    const [tokens] = await pool.execute(
      `SELECT pr.reset_id
       FROM password_reset_tokens pr
       INNER JOIN app_users u ON u.user_id = pr.user_id
       INNER JOIN companies c ON c.company_id = u.company_id
       WHERE pr.token_hash = ?
         AND pr.used_at IS NULL
         AND pr.expires_at > UTC_TIMESTAMP()
         AND u.is_active = 1
         AND c.is_active = 1
       LIMIT 1`,
      [tokenHash]
    );

    if (!tokens.length) {
      return res.status(400).json({
        status: "error",
        message: "This reset link is invalid, expired, or already used.",
      });
    }

    return res.json({
      status: "ok",
      message: "Reset link is valid.",
    });
  } catch (error) {
    console.error("Reset token validation failed:", error.message);

    return res.status(500).json({
      status: "error",
      message: "Unable to validate this reset link right now.",
    });
  }
});

// Reset a password using a valid one-time token.
router.post("/reset-password", passwordChangeRateLimiter, async (req, res) => {
  const token =
    typeof req.body.token === "string" ? req.body.token.trim() : "";

  const newPassword = req.body.new_password;

  if (
    !/^[a-f0-9]{64}$/i.test(token) ||
    typeof newPassword !== "string" ||
    newPassword.length < 12 ||
    newPassword.length > 128
  ) {
    return res.status(400).json({
      status: "error",
      message: "Invalid reset request or password.",
    });
  }

  const tokenHash = crypto
    .createHash("sha256")
    .update(token)
    .digest("hex");

  const connection = await pool.getConnection();
  let transactionStarted = false;

  try {
    const passwordHash = await bcrypt.hash(newPassword, 12);

    await connection.beginTransaction();
    transactionStarted = true;

    const [tokens] = await connection.execute(
      `SELECT
         pr.reset_id,
         pr.user_id
       FROM password_reset_tokens pr
       INNER JOIN app_users u ON u.user_id = pr.user_id
       INNER JOIN companies c ON c.company_id = u.company_id
       WHERE pr.token_hash = ?
         AND pr.used_at IS NULL
         AND pr.expires_at > UTC_TIMESTAMP()
         AND u.is_active = 1
         AND c.is_active = 1
       LIMIT 1
       FOR UPDATE`,
      [tokenHash]
    );

    if (!tokens.length) {
      await connection.rollback();
      transactionStarted = false;

      return res.status(400).json({
        status: "error",
        message: "This reset link is invalid, expired, or already used.",
      });
    }

    const reset = tokens[0];

    await connection.execute(
      `UPDATE app_users
       SET password_hash = ?
       WHERE user_id = ?`,
      [passwordHash, reset.user_id]
    );

    await connection.execute(
      `UPDATE password_reset_tokens
       SET used_at = UTC_TIMESTAMP()
       WHERE reset_id = ?`,
      [reset.reset_id]
    );

    await connection.execute(
      `UPDATE password_reset_tokens
       SET used_at = UTC_TIMESTAMP()
       WHERE user_id = ?
         AND used_at IS NULL`,
      [reset.user_id]
    );

    await connection.execute(
      `DELETE FROM user_sessions
       WHERE JSON_UNQUOTE(
         JSON_EXTRACT(session_data, '$.user.user_id')
       ) = ?`,
      [String(reset.user_id)]
    );

    await connection.commit();
    transactionStarted = false;

    return res.json({
      status: "ok",
      message: "Your password has been changed successfully. Please log in again.",
    });
  } catch (error) {
    if (transactionStarted) {
      await connection.rollback();
    }

    console.error("Password reset failed:", error.message);

    return res.status(500).json({
      status: "error",
      message: "Unable to reset your password right now.",
    });
  } finally {
    connection.release();
  }
});
  // Activate a shared POS terminal using the company owner's credentials.
  router.post("/terminal/activate", async (req, res) => {
    const owner = req.session?.user;

    if (
      !owner ||
      owner.auth_method !== "password" ||
      owner.is_company_owner !== true
    ) {
      return res.status(403).json({
        status: "error",
        message: "Company owner authentication is required.",
      });
    }

    const companyId = Number(owner.company_id);
    const ownerId = Number(owner.user_id);
    const suppliedName = req.body?.terminal_name;
    const terminalName =
      typeof suppliedName === "string" && suppliedName.trim()
        ? suppliedName.trim()
        : "Main POS Terminal";

    if (
      !Number.isSafeInteger(companyId) ||
      companyId <= 0 ||
      !Number.isSafeInteger(ownerId) ||
      ownerId <= 0 ||
      terminalName.length > 100
    ) {
      return res.status(400).json({
        status: "error",
        message: "Invalid terminal activation details.",
      });
    }

    let terminalId = null;
    let sessionRegenerated = false;

    try {
      const [owners] = await pool.execute(
        `SELECT c.company_id
         FROM companies c
         INNER JOIN app_users u
           ON u.user_id = c.owner_user_id
          AND u.company_id = c.company_id
         WHERE c.company_id = ?
           AND c.owner_user_id = ?
           AND c.is_active = 1
           AND u.is_active = 1
         LIMIT 1`,
        [companyId, ownerId]
      );

      if (owners.length === 0) {
        return res.status(403).json({
          status: "error",
          message: "Active company owner verification failed.",
        });
      }

      const [result] = await pool.execute(
        `INSERT INTO pos_terminals
           (company_id, terminal_name, activated_by, is_active, expires_at)
         VALUES (?, ?, ?, 1, DATE_ADD(UTC_TIMESTAMP(), INTERVAL 8 HOUR))`,
        [companyId, terminalName, ownerId]
      );

      terminalId = String(result.insertId);

      await new Promise((resolve, reject) => {
        req.session.regenerate((error) =>
          error ? reject(error) : resolve()
        );
      });

      sessionRegenerated = true;

      req.session.terminal_id = terminalId;
      req.session.terminal_company_id = companyId;
      req.session.auth_method = "terminal";
      req.session.cookie.maxAge = 8 * 60 * 60 * 1000;

      await new Promise((resolve, reject) => {
        req.session.save((error) =>
          error ? reject(error) : resolve()
        );
      });

      return res.json({
        status: "ok",
        message: "POS terminal activated.",
        terminal_active: true,
        terminal: {
          terminal_id: terminalId,
          company_id: companyId,
          terminal_name: terminalName,
        },
      });
    } catch (error) {
      if (terminalId !== null) {
        await pool.execute(
          `UPDATE pos_terminals
           SET is_active = 0
           WHERE terminal_id = ?`,
          [terminalId]
        ).catch(() => {});
      }

      if (sessionRegenerated && req.session) {
        await new Promise((resolve) => {
          req.session.destroy(() => resolve());
        });

        res.clearCookie("ochitech.sid");
      }

      console.error("Terminal activation failed:", error.message);

      return res.status(500).json({
        status: "error",
        message: "Unable to activate the POS terminal.",
      });
    }
  });
  // List eligible employees for shared-terminal PIN sign-in.
  // List eligible employees for an active shared terminal.
  router.get(
    "/pin/employees",
    requireActiveTerminal,
    async (req, res) => {
      const companyId = Number(req.terminal.company_id);

      try {
        const [employees] = await pool.execute(
          `SELECT
             u.user_id,
             u.full_name,
             cr.role_name AS company_role_name
           FROM app_users u
           INNER JOIN employee_pins ep
             ON ep.user_id = u.user_id
           INNER JOIN company_roles cr
             ON cr.role_id = u.company_role_id
            AND cr.company_id = u.company_id
            AND cr.is_active = 1
           INNER JOIN companies c
             ON c.company_id = u.company_id
           WHERE u.company_id = ?
             AND u.user_id <> c.owner_user_id
             AND u.is_active = 1
           ORDER BY u.full_name ASC`,
          [companyId]
        );

        return res.json({
          status: "ok",
          employees,
        });
      } catch (error) {
        console.error(
          "Failed to load PIN employees:",
          error.message
        );

        return res.status(500).json({
          status: "error",
          message: "Unable to load employees.",
        });
      }
    }
  );
    // Authenticate an employee using their individual PIN.
  router.post(
    "/pin/login",
    requireActiveTerminal,
    pinLoginRateLimiter,
    async (req, res) => {
      const terminalId = req.terminal.terminal_id;
      const companyId = Number(req.terminal.company_id);
      const employeeId = Number(req.body?.employee_id);
      const pin = req.body?.pin;

      if (
        !terminalId ||
        !Number.isSafeInteger(companyId) ||
        companyId <= 0
      ) {
        return res.status(400).json({
          status: "error",
          message: "Invalid terminal session.",
        });
      }


      if (
        !Number.isSafeInteger(employeeId) ||
        employeeId <= 0 ||
        !validatePin(pin)
      ) {
        return res.status(400).json({
          status: "error",
          message: "Enter a valid employee account and four-digit PIN.",
        });
      }
let connection;
let transactionStarted = false;
let employeeSessionRegenerated = false;
      try {
        connection = await pool.getConnection();
        await connection.beginTransaction();
        transactionStarted = true;

        // Reverify and lock the active terminal inside the transaction.
        const [terminals] = await connection.execute(
          `SELECT t.terminal_id
           FROM pos_terminals t
           INNER JOIN companies c
             ON c.company_id = t.company_id
           WHERE t.terminal_id = ?
             AND t.company_id = ?
             AND t.is_active = 1
             AND t.expires_at > UTC_TIMESTAMP()
             AND c.is_active = 1
           LIMIT 1
           FOR UPDATE`,
          [terminalId, companyId]
        );

        if (terminals.length === 0) {
          await connection.rollback();
          transactionStarted = false;

          return res.status(403).json({
            status: "error",
            message: "This POS terminal is expired or inactive.",
          });
        }
        // Lock the employee PIN record to prevent concurrent attempts
        // from interfering with the failed-attempt counter.
        const [employees] = await connection.execute(
          `SELECT
             u.user_id,
             u.company_id,
             u.full_name,
             u.email,
             u.company_role_id,
             u.is_active,
             cr.role_name AS company_role_name,
             cr.is_active AS role_is_active,
             c.company_code,
             c.company_name,
             ep.pin_hash,
             ep.failed_attempts,
             ep.locked_until,
             (
               ep.locked_until IS NOT NULL
               AND ep.locked_until > UTC_TIMESTAMP()
             ) AS is_locked
           FROM app_users u
           INNER JOIN companies c
             ON c.company_id = u.company_id
           INNER JOIN employee_pins ep
             ON ep.user_id = u.user_id
           INNER JOIN company_roles cr
             ON cr.role_id = u.company_role_id
            AND cr.company_id = u.company_id
           WHERE u.user_id = ?
             AND u.company_id = ?
             AND u.user_id <> c.owner_user_id
           LIMIT 1
           FOR UPDATE`,
          [employeeId, companyId]
        );

        if (employees.length === 0) {
          await connection.rollback();
          transactionStarted = false;

          return res.status(401).json({
            status: "error",
            message: "Employee account or PIN is invalid.",
          });
        }

        const employee = employees[0];

        if (
          Number(employee.is_active) !== 1 ||
          Number(employee.role_is_active) !== 1
        ) {
          await connection.rollback();
          transactionStarted = false;

          return res.status(403).json({
            status: "error",
            message: "This employee account is inactive.",
          });
        }

        if (Number(employee.is_locked) === 1) {
          await connection.rollback();
          transactionStarted = false;

          return res.status(423).json({
            status: "error",
            message: "Too many incorrect PIN attempts. Try again later.",
          });
        }

        // Clear an expired lockout before checking the new attempt.
        if (
          employee.locked_until &&
          Number(employee.is_locked) === 0
        ) {
          await connection.execute(
            `UPDATE employee_pins
             SET failed_attempts = 0,
                 locked_until = NULL
             WHERE user_id = ?`,
            [employeeId]
          );

          employee.failed_attempts = 0;
        }

        const pinMatches = await verifyPin(
          pin,
          employee.pin_hash
        );

        if (!pinMatches) {
          await connection.execute(
            `UPDATE employee_pins
             SET
               locked_until = CASE
                 WHEN failed_attempts + 1 >= 4
                 THEN DATE_ADD(UTC_TIMESTAMP(), INTERVAL 15 MINUTE)
                 ELSE NULL
               END,
               failed_attempts = LEAST(failed_attempts + 1, 4)
             WHERE user_id = ?`,
            [employeeId]
          );

          await connection.commit();
          transactionStarted = false;

          return res.status(401).json({
            status: "error",
            message: "Employee account or PIN is invalid.",
          });
        }

        // Successful authentication resets the lockout counter.
        await connection.execute(
          `UPDATE employee_pins
           SET failed_attempts = 0,
               locked_until = NULL
           WHERE user_id = ?`,
          [employeeId]
        );

        // Destroy the owner's previous session and establish
        // a completely separate employee session.
        await new Promise((resolve, reject) => {
          req.session.regenerate((error) =>
            error ? reject(error) : resolve()
          );
        });
        employeeSessionRegenerated = true;

        // Restore terminal identity after session regeneration.
        req.session.terminal_id = terminalId;
        req.session.terminal_company_id = companyId;
        req.session.auth_method = "terminal";
        req.session.cookie.maxAge = 8 * 60 * 60 * 1000;
        req.session.user = {
          user_id: employee.user_id,
          company_id: employee.company_id,
          full_name: employee.full_name,
          email: employee.email,
          company_role_id: employee.company_role_id,
          company_role_name: employee.company_role_name,
          is_company_owner: false,
          is_active: true,
          company_code: employee.company_code,
          company_name: employee.company_name,
          auth_method: "employee_pin",
        };

        await new Promise((resolve, reject) => {
          req.session.save((error) =>
            error ? reject(error) : resolve()
          );
        });
        await connection.commit();
        transactionStarted = false;
        return res.json({
          status: "ok",
          message: "Employee PIN login successful.",
          user: req.session.user,
        });
              } catch (error) {
        if (connection && transactionStarted) {
          await connection.rollback().catch(() => {});
          transactionStarted = false;
        }

        // Remove the new employee session if the transition failed.
        if (employeeSessionRegenerated && req.session) {
          await new Promise((resolve) => {
            req.session.destroy(() => resolve());
          });

          res.clearCookie("ochitech.sid");
        }

        console.error(
          "Employee PIN login failed:",
          error.message
        );

        return res.status(500).json({
          status: "error",
          message: "Unable to complete employee PIN login.",
        });
      } finally {
        if (connection) {
          connection.release();
        }
      }
    }
  );
  // Switch employees while keeping the shared POS terminal active.
  router.post(
    "/pin/switch-user",
    requireActiveTerminal,
    async (req, res) => {
      const employee = req.session?.user;

      if (
        !employee ||
        employee.auth_method !== "employee_pin" ||
        Number(employee.company_id) !== Number(req.terminal.company_id)
      ) {
        return res.status(403).json({
          status: "error",
          message: "An authenticated employee session is required.",
        });
      }

      const terminalId = req.session.terminal_id;
      const companyId = Number(req.terminal.company_id);

      try {
        await new Promise((resolve, reject) => {
          req.session.regenerate((error) =>
            error ? reject(error) : resolve()
          );
        });

        req.session.terminal_id = terminalId;
        req.session.terminal_company_id = companyId;
        req.session.auth_method = "terminal";
        req.session.cookie.maxAge = 8 * 60 * 60 * 1000;

        await new Promise((resolve, reject) => {
          req.session.save((error) =>
            error ? reject(error) : resolve()
          );
        });

        return res.json({
          status: "ok",
          message: "Employee signed out. Terminal remains active.",
          terminal_active: true,
        });
      } catch (error) {
        console.error("Employee switch failed:", error.message);

        if (req.session) {
          await new Promise((resolve) => {
            req.session.destroy(() => resolve());
          });
          res.clearCookie("ochitech.sid");
        }

        return res.status(500).json({
          status: "error",
          message: "Unable to switch employees.",
        });
      }
    }
  );
  // Return the current authenticated user.
  router.get("/me", (req, res) => {
    // Restore and verify an active shared terminal session.
    if (req.session?.terminal_id) {
      return requireActiveTerminal(req, res, () => {
        return res.json({
          status: "ok",
          terminal_active: true,
          terminal: req.terminal,
          user: req.session.user || null,
        });
      });
    }

    // Restore a normal owner or password-based session.
    if (!req.session?.user) {
      return res.status(401).json({
        status: "error",
        message: "Please log in.",
      });
    }

    return res.json({
      status: "ok",
      user: req.session.user,
    });
  });
  // Initial owner setup is disabled after installation.
  router.post("/setup-owner", (req, res) => {
    return res.status(410).json({
      status: "error",
      message: "Owner setup is permanently closed.",
    });
  });

    // Log in using company code, email, and password.
  router.post("/login", loginRateLimiter, async (req, res) => {
    const companyCode =
      typeof req.body.company_code === "string"
        ? req.body.company_code.trim()
        : "";

    const email =
      typeof req.body.email === "string"
        ? req.body.email.trim().toLowerCase()
        : "";

    const password = req.body.password;

    if (
      !companyCode ||
      !validEmail(email) ||
      typeof password !== "string" ||
      password.length === 0 ||
      password.length > 128
    ) {
      return res.status(400).json({
        status: "error",
        message: "Enter your company code, email, and password.",
      });
    }

    try {
      const [rows] = await pool.execute(
        `SELECT
           u.user_id,
           u.company_id,
           u.full_name,
           u.email,
           u.password_hash,
           u.is_active,
           u.company_role_id,
           cr.role_name AS company_role_name,
           c.owner_user_id,
           c.company_code,
           c.company_name
         FROM app_users u
         INNER JOIN companies c ON c.company_id = u.company_id
         LEFT JOIN company_roles cr
           ON cr.role_id = u.company_role_id
          AND cr.company_id = u.company_id
         WHERE c.company_code = ?
           AND u.email = ?
           AND c.is_active = 1
         LIMIT 1`,
        [companyCode, email]
      );

      const user = rows[0];

      // Always compare a password to reduce account-enumeration timing differences.
      const dummyPasswordHash = "$2b$10$juZqZRXDJFMMwow6oHFRZOJ.Ko3qP7kouIRr3nrWXvkNcLmsKc/V6";
      const passwordHash = user?.password_hash || dummyPasswordHash;
      const passwordMatches = await bcrypt.compare(password, passwordHash);
      if (!user || !user.is_active || !passwordMatches) {
        return res.status(401).json({
          status: "error",
          message: "Invalid company code, email, or password.",
        });
      }

      await new Promise((resolve, reject) => {
        req.session.regenerate((error) =>
          error ? reject(error) : resolve()
        );
      });
req.session.user = {
  user_id: user.user_id,
  company_id: user.company_id,
  full_name: user.full_name,
  email: user.email,
  company_role_id: user.company_role_id,
  company_role_name:
    Number(user.owner_user_id) === Number(user.user_id)
      ? "Owner"
      : user.company_role_name || "Unassigned",
  is_company_owner:
    Number(user.owner_user_id) === Number(user.user_id),
  auth_method: "password",
      
  is_active: Boolean(user.is_active),
  company_code: user.company_code,
  company_name: user.company_name,
};

      await new Promise((resolve, reject) => {
        req.session.save((error) =>
          error ? reject(error) : resolve()
        );
      });

      return res.json({
        status: "ok",
        message: "Login successful.",
        user: req.session.user,
      });
    } catch (error) {
      console.error("Login failed:", error.message);

      return res.status(500).json({
        status: "error",
        message: "Unable to complete login.",
      });
    }
  });

  // Deactivate shared terminals and destroy the session on full logout.
  router.post("/logout", async (req, res) => {
    if (!req.session) {
      return res.json({
        status: "ok",
        message: "Logged out.",
      });
    }

    try {
      const terminalId = req.session.terminal_id;

      if (terminalId) {
        await pool.execute(
          `UPDATE pos_terminals
           SET is_active = 0
           WHERE terminal_id = ?
             AND is_active = 1`,
          [terminalId]
        );
      }

      await new Promise((resolve, reject) => {
        req.session.destroy((error) =>
          error ? reject(error) : resolve()
        );
      });

      res.clearCookie("ochitech.sid", {
        httpOnly: true,
        secure: process.env.NODE_ENV === "production",
        sameSite: "lax",
      });

      return res.json({
        status: "ok",
        message: "Logged out.",
      });
    } catch (error) {
      console.error("Logout failed:", error.message);

      return res.status(500).json({
        status: "error",
        message: "Unable to complete logout.",
      });
    }
  });
  return router;
}

module.exports = createAuthRouter;













