
const express = require("express");
const { rateLimit } = require("express-rate-limit");
const crypto = require("crypto");
const {
  sendEmployeeInvitationEmail,
} = require("./emailService");


function createEmployeeRouter({ pool }) {
  const router = express.Router({ mergeParams: true });
const invitationRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: {
    status: "error",
    message: "Too many invitation requests. Please try again in 15 minutes.",
  },
});
  function validateInvitationInput(req, res, next) {
    const { full_name, email, company_role_id, branch_ids } =
      req.body || {};

    if (
      typeof full_name !== "string" ||
      full_name.trim().length < 2 ||
      full_name.trim().length > 150
    ) {
      return res.status(400).json({
        status: "error",
        message: "Enter a valid employee full name.",
      });
    }

    if (
      typeof email !== "string" ||
      email.trim().length > 190 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())
    ) {
      return res.status(400).json({
        status: "error",
        message: "Enter a valid employee email address.",
      });
    }

    if (
      !Number.isSafeInteger(Number(company_role_id)) ||
      Number(company_role_id) <= 0
    ) {
      return res.status(400).json({
        status: "error",
        message: "Select a valid company job role.",
      });
    }

    if (
      !Array.isArray(branch_ids) ||
      branch_ids.length === 0 ||
      branch_ids.length > 50 ||
      branch_ids.some(
        (id) => !Number.isSafeInteger(id) || id <= 0
      ) ||
      new Set(branch_ids).size !== branch_ids.length
    ) {
      return res.status(400).json({
        status: "error",
        message: "Select valid branch assignments.",
      });
    }

    req.invitationInput = {
      fullName: full_name.trim(),
      email: email.trim().toLowerCase(),
      companyRoleId: Number(company_role_id),
      branchIds: branch_ids,
    };

    return next();
  }
  async function validateCompanyRoleAndBranches(
  connection,
  companyId,
  companyRoleId,
  branchIds
) {
    const [roleRows] = await connection.execute(
      `SELECT role_id
       FROM company_roles
       WHERE role_id = ?
         AND company_id = ?
         AND is_active = 1
       LIMIT 1`,
      [companyRoleId, companyId]
    );

    if (roleRows.length !== 1) {
      return {
        valid: false,
        message: "The selected job role is invalid or inactive.",
      };
    }

    const placeholders = branchIds.map(() => "?").join(", ");

    const [branchRows] = await connection.execute(
      `SELECT branch_id
       FROM branches
       WHERE company_id = ?
         AND is_active = 1
         AND branch_id IN (${placeholders})`,
      [companyId, ...branchIds]
    );

    if (branchRows.length !== branchIds.length) {
      return {
        valid: false,
        message: "One or more selected branches are invalid or inactive.",
      };
    }

    return { valid: true };
  }

  async function checkExistingEmployeeAndInvitation(
    connection,
    companyId,
    email
  ) {
    const [employeeRows] = await connection.execute(
      `SELECT user_id
       FROM app_users
       WHERE company_id = ?
         AND email = ?
       LIMIT 1`,
      [companyId, email]
    );

    if (employeeRows.length > 0) {
      return {
        valid: false,
        reason: "EMPLOYEE_EXISTS",
        message: "An employee account already exists for this email.",
      };
    }

    const [invitationRows] = await connection.execute(
      `SELECT invitation_id
       FROM employee_invitations
       WHERE company_id = ?
         AND email = ?
         AND accepted_at IS NULL
         AND revoked_at IS NULL
         AND expires_at > UTC_TIMESTAMP()
       LIMIT 1`,
      [companyId, email]
    );

    if (invitationRows.length > 0) {
      return {
        valid: false,
        reason: "INVITATION_PENDING",
        message: "An active invitation already exists for this email.",
      };
    }

    return { valid: true };
  }

  function generateInvitationToken() {
    const rawToken = crypto.randomBytes(32).toString("hex");

    const tokenHash = crypto
      .createHash("sha256")
      .update(rawToken)
      .digest("hex");

    return { rawToken, tokenHash };
  }

  async function lockCompanyForInvitation(
    connection,
    companyId,
    userId
  ) {
    const [rows] = await connection.execute(
    `SELECT company_id, owner_user_id, company_name
     FROM companies
     WHERE company_id = ?
       AND is_active = 1
     FOR UPDATE`,
    [companyId]
  );

  if (
    rows.length !== 1 ||
    Number(rows[0].owner_user_id) !== userId
  ) {
    return {
      valid: false,
      message: "Company ownership could not be verified.",
    };
  }

  return {
    valid: true,
    companyName: rows[0].company_name,
  };
}


  async function requireCompanyOwner(req, res, next) {
    const companyId = Number(req.params.companyId);
    const userId = Number(req.session?.user?.user_id);

    if (
      !Number.isSafeInteger(companyId) ||
      companyId <= 0 ||
      !Number.isSafeInteger(userId) ||
      userId <= 0
    ) {
      return res.status(400).json({
        status: "error",
        message: "Invalid company or user information.",
      });
    }

    try {
      const [rows] = await pool.execute(
        `SELECT owner_user_id
         FROM companies
         WHERE company_id = ?
           AND is_active = 1
         LIMIT 1`,
        [companyId]
      );

      if (
        rows.length === 0 ||
        Number(rows[0].owner_user_id) !== userId
      ) {
        return res.status(403).json({
          status: "error",
          message: "Only the registered company owner can perform this action.",
        });
      }

      return next();
    } catch (error) {
      console.error("Company owner verification failed:", error.message);

      return res.status(500).json({
        status: "error",
        message: "Unable to verify company ownership.",
      });
    }
  }
  
  router.post(
    "/invitations",
    requireCompanyOwner,
     invitationRateLimiter,
     validateInvitationInput,
     async (req, res) => {
      const companyId = Number(req.params.companyId);
      const userId = Number(req.session.user.user_id);

      const {
        fullName,
        email,
        companyRoleId,
        branchIds,
      } = req.invitationInput;

      let connection;

      let transactionStarted = false;
      let invitationId;
      let rawToken;
      let companyName;
try {
  connection = await pool.getConnection();

  await connection.beginTransaction();
  transactionStarted = true;
        const company = await lockCompanyForInvitation(
          connection,
          companyId,
          userId
        );

        if (!company.valid) {
          await connection.rollback();
          transactionStarted = false;

          return res.status(403).json({
            status: "error",
            message: company.message,
          });
        }

        companyName = company.companyName;

        const roleBranchCheck =
          await validateCompanyRoleAndBranches(
            connection,
            companyId,
            companyRoleId,
            branchIds
          );

        if (!roleBranchCheck.valid) {
          await connection.rollback();
          transactionStarted = false;

          return res.status(400).json({
            status: "error",
            message: roleBranchCheck.message,
          });
        }

        const duplicateCheck =
          await checkExistingEmployeeAndInvitation(
            connection,
            companyId,
            email
          );

        if (!duplicateCheck.valid) {
          await connection.rollback();
          transactionStarted = false;

          return res.status(409).json({
            status: "error",
            message: duplicateCheck.message,
          });
        }

        const generated = generateInvitationToken();
        rawToken = generated.rawToken;

        const [insertResult] = await connection.execute(
          `INSERT INTO employee_invitations (
             company_id,
             invited_by_user_id,
             full_name,
             email,
             company_role_id,
             token_hash,
             expires_at
           )
           VALUES (?, ?, ?, ?, ?, ?,
             DATE_ADD(UTC_TIMESTAMP(), INTERVAL 24 HOUR))`,
          [
            companyId,
            userId,
            fullName,
            email,
            companyRoleId,
            generated.tokenHash,
          ]
        );

        invitationId = insertResult.insertId;

        for (const branchId of branchIds) {
          await connection.execute(
            `INSERT INTO employee_invitation_branches (
               invitation_id,
               branch_id
             )
             VALUES (?, ?)`,
            [invitationId, branchId]
          );
        }

        await connection.commit();
        transactionStarted = false;
       } catch (error) {
        if (transactionStarted && connection) {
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

          console.error(
          "Employee invitation creation failed:",
          error.message
         );

         return res.status(500).json({
          status: "error",
          message: "Unable to create employee invitation.",
         });
         } finally {
         if (connection) {
         connection.release();
         }
          }
         try {
         if (!process.env.FRONTEND_ORIGIN) {
          throw new Error("FRONTEND_ORIGIN is not configured.");
         }

        const invitationUrl = new URL(
          "/accept-invitation",
          process.env.FRONTEND_ORIGIN
        );

        invitationUrl.searchParams.set("token", rawToken);

        await sendEmployeeInvitationEmail(
          email,
          fullName,
          companyName,
          invitationUrl.toString()
        );
      } catch (error) {
        console.error(
          "Employee invitation email failed:",
          error.message
        );

        try {
          await pool.execute(
            `UPDATE employee_invitations
             SET revoked_at = UTC_TIMESTAMP()
             WHERE invitation_id = ?
               AND accepted_at IS NULL
               AND revoked_at IS NULL`,
            [invitationId]
          );
        } catch (revokeError) {
          console.error(
            "Failed to revoke undelivered invitation:",
            revokeError.message
          );
        }

        return res.status(502).json({
          status: "error",
          message:
            "Invitation could not be delivered. Please try again.",
        });
      }

      return res.status(201).json({
        status: "ok",
        message: "Employee invitation sent successfully.",
      });
    }
  );

  // Get the active central permission catalogue.
  // Only the registered company owner can view it for role management.
  router.get("/permissions", requireCompanyOwner, async (req, res) => {
    const companyId = Number(req.params.companyId);

    try {
      const [permissions] = await pool.execute(
        `SELECT
           permission_id,
           permission_code,
           permission_name,
           module
         FROM permission_catalogue
         WHERE is_active = 1
         ORDER BY module ASC, permission_name ASC`
      );

      return res.json({
        status: "ok",
        permissions,
      });
    } catch (error) {
      console.error(
        "Failed to load permission catalogue:",
        error.message
      );

      return res.status(500).json({
        status: "error",
        message: "Unable to load permission catalogue.",
      });
    }
  });

  
  // Create a company-specific job role.
  // Only the registered company owner can create roles.
  router.post("/roles", requireCompanyOwner, async (req, res) => {
    const companyId = Number(req.params.companyId);
    const userId = Number(req.session?.user?.user_id);

    const roleName =
      typeof req.body.roleName === "string"
        ? req.body.roleName.trim()
        : "";

    const description =
      typeof req.body.description === "string"
        ? req.body.description.trim()
        : "";

    const permissionIds = req.body.permissionIds;

    if (!roleName || roleName.length > 100) {
      return res.status(400).json({
        status: "error",
        message: "Role name is required and must not exceed 100 characters.",
      });
    }

    if (description.length > 255) {
      return res.status(400).json({
        status: "error",
        message: "Description must not exceed 255 characters.",
      });
    }

    if (
      !Array.isArray(permissionIds) ||
      !permissionIds.every(
        id => Number.isSafeInteger(id) && id > 0
      ) ||
      new Set(permissionIds).size !== permissionIds.length
    ) {
      return res.status(400).json({
        status: "error",
        message: "Invalid permission selection.",
      });
    }

    let connection;
    let transactionStarted = false;

    try {
      connection = await pool.getConnection();

      await connection.beginTransaction();
      transactionStarted = true;

      // Confirm every selected permission exists and is active.
      if (permissionIds.length > 0) {
        const placeholders = permissionIds.map(() => "?").join(", ");

        const [permissions] = await connection.execute(
          `SELECT permission_id
           FROM permission_catalogue
           WHERE is_active = 1
             AND permission_id IN (${placeholders})`,
          permissionIds
        );

        if (permissions.length !== permissionIds.length) {
          await connection.rollback();
          transactionStarted = false;

          return res.status(400).json({
            status: "error",
            message: "One or more selected permissions are invalid or inactive.",
          });
        }
      }

      // Create the company role.
      const [roleResult] = await connection.execute(
        `INSERT INTO company_roles (
           company_id,
           role_name,
           description,
           is_active
         )
         VALUES (?, ?, ?, 1)`,
        [companyId, roleName, description || null]
      );

      const roleId = roleResult.insertId;

      // Assign the selected central permissions to the new role.
      for (const permissionId of permissionIds) {
        await connection.execute(
          `INSERT INTO company_role_permissions (
             role_id,
             permission_id,
             assigned_by_user_id
           )
           VALUES (?, ?, ?)`,
          [roleId, permissionId, userId]
        );
      }

      await connection.commit();
      transactionStarted = false;

      return res.status(201).json({
        status: "ok",
        message: "Role created successfully.",
        role: {
          roleId,
          roleName,
          description,
          permissionIds,
        },
      });
    } catch (error) {
      if (transactionStarted && connection) {
        try {
          await connection.rollback();
        } catch (rollbackError) {
          console.error(
            "Role creation rollback failed:",
            rollbackError.message
          );
        }
      }

      if (error.code === "ER_DUP_ENTRY") {
        return res.status(409).json({
          status: "error",
          message: "A role with this name already exists in this company.",
        });
      }

      console.error("Role creation failed:", error.message);

      return res.status(500).json({
        status: "error",
        message: "Unable to create company role.",
      });
    } finally {
      if (connection) {
        connection.release();
      }
    }
  });
  // Get all active and inactive roles belonging to this company.
  // Only the registered company owner can view all roles.
  router.get("/roles/all", requireCompanyOwner, async (req, res) => {
    const companyId = Number(req.params.companyId);

    try {
      const [roles] = await pool.execute(
        `SELECT role_id, role_name, description, is_active
         FROM company_roles
         WHERE company_id = ?
         ORDER BY role_name ASC`,
        [companyId]
      );

      return res.json({
        status: "ok",
        roles,
      });
    } catch (error) {
      console.error("Failed to load all company roles:", error.message);

      return res.status(500).json({
        status: "error",
        message: "Unable to load all company roles.",
      });
    }
  });
  // Get active roles belonging to this company
  router.get("/roles", requireCompanyOwner, async (req, res) => {
    const companyId = Number(req.params.companyId);

    try {
      const [roles] = await pool.execute(
        `SELECT role_id, role_name, description
         FROM company_roles
         WHERE company_id = ?
           AND is_active = 1
         ORDER BY role_name ASC`,
        [companyId]
      );

      return res.json({
        status: "ok",
        roles,
      });
    } catch (error) {
      console.error("Failed to load company roles:", error.message);

      return res.status(500).json({
        status: "error",
        message: "Unable to load company roles.",
      });
    }
  });

  // Get permissions assigned to a specific company role.
  // Only the registered company owner can view role permissions.
  router.get(
    "/roles/:roleId/permissions",
    requireCompanyOwner,
    async (req, res) => {
      const companyId = Number(req.params.companyId);
      const roleId = Number(req.params.roleId);

      if (!Number.isSafeInteger(roleId) || roleId <= 0) {
        return res.status(400).json({
          status: "error",
          message: "Invalid role ID.",
        });
      }

      try {
        // Confirm that the role belongs to this company.
        const [roles] = await pool.execute(
          `SELECT role_id, role_name, description
           FROM company_roles
           WHERE role_id = ?
             AND company_id = ?
           LIMIT 1`,
          [roleId, companyId]
        );

        if (roles.length === 0) {
          return res.status(404).json({
            status: "error",
            message: "Company role not found.",
          });
        }

        const [permissions] = await pool.execute(
          `SELECT
             pc.permission_id,
             pc.permission_code,
             pc.permission_name,
             pc.module
           FROM company_role_permissions crp
           INNER JOIN permission_catalogue pc
             ON pc.permission_id = crp.permission_id
           WHERE crp.role_id = ?
             AND pc.is_active = 1
           ORDER BY pc.module ASC, pc.permission_name ASC`,
          [roleId]
        );

        return res.json({
          status: "ok",
          role: roles[0],
          permissions,
        });
      } catch (error) {
        console.error(
          "Failed to load role permissions:",
          error.message
        );

        return res.status(500).json({
          status: "error",
          message: "Unable to load role permissions.",
        });
      }
    }
  );


  // Update a company-specific job role.
  // Only the registered company owner can update roles.
  router.put(
    "/roles/:roleId",
    requireCompanyOwner,
    async (req, res) => {
      const companyId = Number(req.params.companyId);
      const roleId = Number(req.params.roleId);
      const roleName =
        typeof req.body.roleName === "string"
          ? req.body.roleName.trim()
          : "";
      const description =
        typeof req.body.description === "string"
          ? req.body.description.trim()
          : "";
      const permissionIds = req.body.permissionIds;
      const userId = Number(req.session?.user?.user_id);

      if (!Number.isSafeInteger(roleId) || roleId <= 0) {
        return res.status(400).json({
          status: "error",
          message: "Invalid role ID.",
        });
      }

      if (!roleName || roleName.length > 100) {
        return res.status(400).json({
          status: "error",
          message: "Role name is required and must not exceed 100 characters.",
        });
      }

      if (description.length > 255) {
        return res.status(400).json({
          status: "error",
          message: "Description must not exceed 255 characters.",
        });
      }

      if (
        !Array.isArray(permissionIds) ||
        !permissionIds.every(
          id => Number.isSafeInteger(id) && id > 0
        ) ||
        new Set(permissionIds).size !== permissionIds.length
      ) {
        return res.status(400).json({
          status: "error",
          message: "Invalid permission selection.",
        });
      }

      let connection;
      let transactionStarted = false;

      try {
        connection = await pool.getConnection();

        await connection.beginTransaction();
        transactionStarted = true;

        // Lock and verify the role belongs to this company.
        const [roles] = await connection.execute(
          `SELECT role_id
           FROM company_roles
           WHERE role_id = ?
             AND company_id = ?
             AND is_active = 1
           FOR UPDATE`,
          [roleId, companyId]
        );

        if (roles.length === 0) {
          await connection.rollback();
          transactionStarted = false;

          return res.status(404).json({
            status: "error",
            message: "Active company role not found.",
          });
        }

        // Validate all selected central permissions.
        if (permissionIds.length > 0) {
          const placeholders = permissionIds.map(() => "?").join(", ");

          const [permissions] = await connection.execute(
            `SELECT permission_id
             FROM permission_catalogue
             WHERE is_active = 1
               AND permission_id IN (${placeholders})`,
            permissionIds
          );

          if (permissions.length !== permissionIds.length) {
            await connection.rollback();
            transactionStarted = false;

            return res.status(400).json({
              status: "error",
              message: "One or more selected permissions are invalid or inactive.",
            });
          }
        }

        // Update the job title and description.
        await connection.execute(
          `UPDATE company_roles
           SET role_name = ?,
               description = ?
           WHERE role_id = ?
             AND company_id = ?`,
          [roleName, description || null, roleId, companyId]
        );

        // Replace the previous permission assignments.
        await connection.execute(
          `DELETE FROM company_role_permissions
           WHERE role_id = ?`,
          [roleId]
        );

        // Save the newly selected permissions.
        for (const permissionId of permissionIds) {
          await connection.execute(
            `INSERT INTO company_role_permissions (
               role_id,
               permission_id,
               assigned_by_user_id
             )
             VALUES (?, ?, ?)`,
            [roleId, permissionId, userId]
          );
        }

        await connection.commit();
        transactionStarted = false;

        return res.json({
          status: "ok",
          message: "Company role updated successfully.",
          role: {
            roleId,
            roleName,
            description,
            permissionIds,
          },
        });
      } catch (error) {
        if (transactionStarted && connection) {
          try {
            await connection.rollback();
          } catch (rollbackError) {
            console.error(
              "Role update rollback failed:",
              rollbackError.message
            );
          }
        }

        if (error.code === "ER_DUP_ENTRY") {
          return res.status(409).json({
            status: "error",
            message: "A role with this name already exists in this company.",
          });
        }

        console.error("Role update failed:", error.message);

        return res.status(500).json({
          status: "error",
          message: "Unable to update company role.",
        });
      } finally {
        if (connection) {
          connection.release();
        }
      }
    }
  );


  // Deactivate a company role safely.
  // Only the registered company owner can deactivate roles.
  router.patch(
    "/roles/:roleId/deactivate",
    requireCompanyOwner,
    async (req, res) => {
      const companyId = Number(req.params.companyId);
      const roleId = Number(req.params.roleId);

      if (!Number.isSafeInteger(roleId) || roleId <= 0) {
        return res.status(400).json({
          status: "error",
          message: "Invalid role ID.",
        });
      }

      let connection;
      let transactionStarted = false;

      try {
        connection = await pool.getConnection();

        await connection.beginTransaction();
        transactionStarted = true;

        // Lock the role and confirm company ownership.
        const [roles] = await connection.execute(
          `SELECT role_id, role_name, is_active
           FROM company_roles
           WHERE role_id = ?
             AND company_id = ?
           FOR UPDATE`,
          [roleId, companyId]
        );

        if (roles.length === 0) {
          await connection.rollback();
          transactionStarted = false;

          return res.status(404).json({
            status: "error",
            message: "Company role not found.",
          });
        }

        if (Number(roles[0].is_active) !== 1) {
          await connection.rollback();
          transactionStarted = false;

          return res.status(409).json({
            status: "error",
            message: "This role is already inactive.",
          });
        }

        // Check employees currently assigned to this role.
        const [employees] = await connection.execute(
          `SELECT COUNT(*) AS employee_count
           FROM app_users
           WHERE company_id = ?
             AND company_role_id = ?`,
          [companyId, roleId]
        );

        if (Number(employees[0].employee_count) > 0) {
          await connection.rollback();
          transactionStarted = false;

          return res.status(409).json({
            status: "error",
            message: "Employees are assigned to this role. Reassign them before deactivation.",
          });
        }

        // Check invitations that are still valid and awaiting acceptance.
        const [invitations] = await connection.execute(
          `SELECT COUNT(*) AS invitation_count
           FROM employee_invitations
           WHERE company_id = ?
             AND company_role_id = ?
             AND accepted_at IS NULL
             AND revoked_at IS NULL
             AND expires_at > UTC_TIMESTAMP()`,
          [companyId, roleId]
        );

        if (Number(invitations[0].invitation_count) > 0) {
          await connection.rollback();
          transactionStarted = false;

          return res.status(409).json({
            status: "error",
            message: "Pending invitations use this role. Revoke or resolve them before deactivation.",
          });
        }

        // Deactivate without deleting the role or its permissions.
        await connection.execute(
          `UPDATE company_roles
           SET is_active = 0
           WHERE role_id = ?
             AND company_id = ?`,
          [roleId, companyId]
        );

        await connection.commit();
        transactionStarted = false;

        return res.json({
          status: "ok",
          message: "Company role deactivated successfully.",
          role: {
            roleId,
            roleName: roles[0].role_name,
            isActive: false,
          },
        });
      } catch (error) {
        if (transactionStarted && connection) {
          try {
            await connection.rollback();
          } catch (rollbackError) {
            console.error(
              "Role deactivation rollback failed:",
              rollbackError.message
            );
          }
        }

        console.error("Role deactivation failed:", error.message);

        return res.status(500).json({
          status: "error",
          message: "Unable to deactivate company role.",
        });
      } finally {
        if (connection) {
          connection.release();
        }
      }
    }
  );


  // Reactivate a previously deactivated company role.
  // Only the registered company owner can reactivate roles.
  router.patch(
    "/roles/:roleId/reactivate",
    requireCompanyOwner,
    async (req, res) => {
      const companyId = Number(req.params.companyId);
      const roleId = Number(req.params.roleId);

      if (!Number.isSafeInteger(roleId) || roleId <= 0) {
        return res.status(400).json({
          status: "error",
          message: "Invalid role ID.",
        });
      }

      try {
        const [roles] = await pool.execute(
          `SELECT role_id, role_name, is_active
           FROM company_roles
           WHERE role_id = ?
             AND company_id = ?
           LIMIT 1`,
          [roleId, companyId]
        );

        if (roles.length === 0) {
          return res.status(404).json({
            status: "error",
            message: "Company role not found.",
          });
        }

        if (Number(roles[0].is_active) === 1) {
          return res.status(409).json({
            status: "error",
            message: "This role is already active.",
          });
        }

        await pool.execute(
          `UPDATE company_roles
           SET is_active = 1
           WHERE role_id = ?
             AND company_id = ?`,
          [roleId, companyId]
        );

        return res.json({
          status: "ok",
          message: "Company role reactivated successfully.",
          role: {
            roleId,
            roleName: roles[0].role_name,
            isActive: true,
          },
        });
      } catch (error) {
        console.error("Role reactivation failed:", error.message);

        return res.status(500).json({
          status: "error",
          message: "Unable to reactivate company role.",
        });
      }
    }
  );


    // Get active branches belonging to this company
  router.get("/branches", requireCompanyOwner, async (req, res) => {
    const companyId = Number(req.params.companyId);

    try {
      const [branches] = await pool.execute(
        `SELECT branch_id, branch_name
         FROM branches
         WHERE company_id = ?
           AND is_active = 1
         ORDER BY branch_name ASC`,
        [companyId]
      );

      return res.json({
        status: "ok",
        branches,
      });
    } catch (error) {
      console.error("Failed to load company branches:", error.message);

      return res.status(500).json({
        status: "error",
        message: "Unable to load company branches.",
      });
    }
  });
  return router;
}


module.exports = createEmployeeRouter;
