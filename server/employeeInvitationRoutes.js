const express = require("express");
const crypto = require("crypto");
const { rateLimit } = require("express-rate-limit");
const bcrypt = require("bcryptjs");
const { hashPin, validatePin } = require("./pinService");

function createEmployeeInvitationRouter({ pool }) {
  const router = express.Router();
  const invitationAcceptanceRateLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: {
      status: "error",
      message: "Too many invitation attempts. Please try again in 15 minutes.",
    },
  });
  router.post("/validate", invitationAcceptanceRateLimiter, async (req, res) => {
    const { token } = req.body || {};

    if (
      typeof token !== "string" ||
      !/^[a-f0-9]{64}$/i.test(token)
    ) {
      return res.status(400).json({
        status: "error",
        message: "Invalid invitation link.",
      });
    }

    try {
      const tokenHash = crypto
        .createHash("sha256")
        .update(token)
        .digest("hex");

      const [rows] = await pool.execute(
        `SELECT
           ei.full_name,
           ei.email,
           ei.expires_at,
           c.company_name,
           cr.role_name
         FROM employee_invitations ei
         INNER JOIN companies c
           ON c.company_id = ei.company_id
         INNER JOIN company_roles cr
           ON cr.role_id = ei.company_role_id
         WHERE ei.token_hash = ?
           AND ei.accepted_at IS NULL
           AND ei.revoked_at IS NULL
           AND ei.expires_at > UTC_TIMESTAMP()
           AND c.is_active = 1
           AND cr.is_active = 1
         LIMIT 1`,
        [tokenHash]
      );

      if (rows.length === 0) {
        return res.status(400).json({
          status: "error",
          message:
            "This invitation is invalid, expired, revoked, or already accepted.",
        });
      }

      return res.json({
        status: "ok",
        invitation: {
          full_name: rows[0].full_name,
          email: rows[0].email,
          company_name: rows[0].company_name,
          role_name: rows[0].role_name,
        },
      });
    } catch (error) {
      console.error(
        "Invitation validation failed:",
        error.message
      );

      return res.status(500).json({
        status: "error",
        message: "Unable to validate invitation.",
      });
    }
  });
  router.post("/accept", invitationAcceptanceRateLimiter, async (req, res) => {
    const { token, password, pin } = req.body || {};

    if (
      typeof token !== "string" ||
      !/^[a-f0-9]{64}$/i.test(token)
    ) {
      return res.status(400).json({
        status: "error",
        message: "Invalid invitation link.",
      });
    }

    if (
      typeof password !== "string" ||
      password.length < 12 ||
      password.length > 128
    ) {
      return res.status(400).json({
        status: "error",
        message: "Password must contain between 12 and 128 characters.",
      });
    }

    if (!validatePin(pin)) {
      return res.status(400).json({
        status: "error",
        message: "PIN must contain exactly four digits.",
      });
    }
    let connection;
    let transactionStarted = false;

    try {
      // Hash credentials before opening the database transaction.
      const passwordHash = await bcrypt.hash(password, 12);
      const pinHash = await hashPin(pin);

      connection = await pool.getConnection();
      await connection.beginTransaction();
      transactionStarted = true;

      // Lock the invitation to prevent simultaneous acceptance.
      const tokenHash = crypto
        .createHash("sha256")
        .update(token)
        .digest("hex");

      const [invitations] = await connection.execute(
        `SELECT
           ei.invitation_id,
           ei.company_id,
           ei.invited_by_user_id,
           ei.full_name,
           ei.email,
           ei.company_role_id
         FROM employee_invitations ei
         INNER JOIN companies c
           ON c.company_id = ei.company_id
         INNER JOIN company_roles cr
           ON cr.role_id = ei.company_role_id
         WHERE ei.token_hash = ?
           AND ei.accepted_at IS NULL
           AND ei.revoked_at IS NULL
           AND ei.expires_at > UTC_TIMESTAMP()
           AND c.is_active = 1
           AND cr.is_active = 1
           AND cr.company_id = ei.company_id
         LIMIT 1
         FOR UPDATE`,
        [tokenHash]
      );

      if (invitations.length === 0) {
        const error = new Error(
          "This invitation is invalid, expired, revoked, or already accepted."
        );
        error.statusCode = 400;
        throw error;
      }

      const invitation = invitations[0];
      // Prevent duplicate employee accounts within the company.
      const [existingUsers] = await connection.execute(
        `SELECT user_id
         FROM app_users
         WHERE company_id = ?
           AND email = ?
         LIMIT 1
         FOR UPDATE`,
        [invitation.company_id, invitation.email]
      );

      if (existingUsers.length > 0) {
        const error = new Error(
          "An account already exists for this email address. Contact the company owner."
        );
        error.statusCode = 409;
        throw error;
      }

      // Retrieve the branches assigned to this invitation.
      const [branches] = await connection.execute(
        `SELECT eib.branch_id
         FROM employee_invitation_branches eib
         INNER JOIN branches b
           ON b.branch_id = eib.branch_id
          AND b.company_id = ?
          AND b.is_active = 1
         WHERE eib.invitation_id = ?
         ORDER BY eib.branch_id`,
        [invitation.company_id, invitation.invitation_id]
      );

      if (branches.length === 0) {
        const error = new Error(
          "No valid active branches are assigned to this invitation."
        );
        error.statusCode = 409;
        throw error;
      }

      // Verify that every invited branch is still valid.
      const [branchCount] = await connection.execute(
        `SELECT COUNT(*) AS total
         FROM employee_invitation_branches
         WHERE invitation_id = ?`,
        [invitation.invitation_id]
      );

      if (branches.length !== Number(branchCount[0].total)) {
        const error = new Error(
          "One or more assigned branches are no longer active or valid."
        );
        error.statusCode = 409;
        throw error;
      }
         // Create the employee account.
      const [userResult] = await connection.execute(
        `INSERT INTO app_users
         (
           company_id,
           full_name,
           email,
           password_hash,
           company_role_id,
           is_active
         )
         VALUES (?, ?, ?, ?, ?, 1)`,
        [
          invitation.company_id,
          invitation.full_name,
          invitation.email,
          passwordHash,
          invitation.company_role_id
        ]
      );
      const employeeUserId = userResult.insertId;

      // Store the employee's hashed PIN.
      await connection.execute(
        `INSERT INTO employee_pins
         (user_id, pin_hash)
         VALUES (?, ?)`,
        [employeeUserId, pinHash]
      );

      // Assign the invitation's branches to the employee.
      for (const branch of branches) {
        await connection.execute(
          `INSERT INTO employee_branch_assignments
           (user_id, branch_id, assigned_by_user_id)
           VALUES (?, ?, ?)`,
          [
            employeeUserId,
            branch.branch_id,
            invitation.invited_by_user_id
          ]
        );
      }
            // Mark the invitation as accepted.
      const [acceptResult] = await connection.execute(
        `UPDATE employee_invitations
         SET accepted_at = UTC_TIMESTAMP()
         WHERE invitation_id = ?
           AND accepted_at IS NULL
           AND revoked_at IS NULL
           AND expires_at > UTC_TIMESTAMP()`,
        [invitation.invitation_id]
      );

      if (acceptResult.affectedRows !== 1) {
        const error = new Error(
          "The invitation could not be accepted. Please try again."
        );
        error.statusCode = 409;
        throw error;
      }

      await connection.commit();
      transactionStarted = false;

      return res.json({
        status: "ok",
        message: "Your employee account has been activated. You can now log in.",
      });

    } catch (error) {
      if (connection && transactionStarted) {
        try {
          await connection.rollback();
        } catch (rollbackError) {
          console.error(
            "Employee invitation rollback failed:",
            rollbackError.message
          );
        }
        transactionStarted = false;
      }

      console.error("Employee invitation acceptance failed:", error.message);

      return res.status(error.statusCode || 500).json({
        status: "error",
        message: error.statusCode
          ? error.message
          : "Unable to activate your account. Please try again.",
      });

    } finally {
      if (connection) {
        connection.release();
      }
    }
  });
  return router;
}

module.exports = createEmployeeInvitationRouter;
