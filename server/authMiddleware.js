
function createAuthMiddleware({ pool }) {
  async function requireAuth(req, res, next) {
    const user = req.session?.user;

    if (!user) {
      return res.status(401).json({
        status: "error",
        message: "Please log in.",
      });
    }

    const userId = Number(user.user_id);
    const companyId = Number(user.company_id);

    if (
      !Number.isSafeInteger(userId) ||
      userId <= 0 ||
      !Number.isSafeInteger(companyId) ||
      companyId <= 0
    ) {
      return res.status(401).json({
        status: "error",
        message: "Invalid session. Please log in again.",
      });
    }

    try {
      const [rows] = await pool.execute(
        `SELECT
           u.user_id,
           u.is_active,
           c.is_active AS company_is_active,
           CASE
             WHEN c.owner_user_id = u.user_id THEN 1
             ELSE 0
           END AS is_company_owner,
           cr.is_active AS role_is_active
         FROM app_users u
         INNER JOIN companies c
           ON c.company_id = u.company_id
         LEFT JOIN company_roles cr
           ON cr.role_id = u.company_role_id
          AND cr.company_id = u.company_id
         WHERE u.user_id = ?
           AND u.company_id = ?
         LIMIT 1`,
        [userId, companyId]
      );

      const account = rows[0];

      const isValid =
        account &&
        Number(account.is_active) === 1 &&
        Number(account.company_is_active) === 1 &&
        (
          Number(account.is_company_owner) === 1 ||
          Number(account.role_is_active) === 1
        );

      if (!isValid) {
        return req.session.destroy((error) => {
          if (error) {
            console.error("Session destruction failed:", error.message);
          }

          res.clearCookie("ochitech.sid");

          return res.status(403).json({
            status: "error",
            message: "Your account or access is no longer active.",
          });
        });
      }

      // Refresh the ownership status from the database.
      req.session.user.is_active = true;
      req.session.user.is_company_owner =
        Number(account.is_company_owner) === 1;

      return next();
    } catch (error) {
      console.error("Authentication verification failed:", error.message);

      return res.status(500).json({
        status: "error",
        message: "Unable to verify your account.",
      });
    }
  }
  function requireCompanyAccess(req, res, next) {
    const user = req.session?.user;
    const requestedCompanyId = Number(req.params.companyId);

    if (!user) {
      return res.status(401).json({
        status: "error",
        message: "Please log in.",
      });
    }

    if (
      !Number.isInteger(requestedCompanyId) ||
      requestedCompanyId <= 0
    ) {
      return res.status(400).json({
        status: "error",
        message: "Invalid company ID.",
      });
    }

    if (Number(user.company_id) !== requestedCompanyId) {
      return res.status(403).json({
        status: "error",
        message: "You are not authorized to access this company.",
      });
    }

    return next();
  }

  function requirePermission(permissionCode) {
    return async function (req, res, next) {
      const user = req.session?.user;
      const companyId = Number(req.params.companyId);

      if (!user) {
        return res.status(401).json({
          status: "error",
          message: "Please log in.",
        });
      }

      if (
        !Number.isSafeInteger(companyId) ||
        companyId <= 0 ||
        Number(user.company_id) !== companyId
      ) {
        return res.status(403).json({
          status: "error",
          message: "You are not authorized to access this company.",
        });
      }

      try {

const [rows] = await pool.execute(
  `SELECT 1
   FROM companies c
   INNER JOIN app_users u
     ON u.user_id = ?
    AND u.company_id = c.company_id
    AND u.is_active = 1
   WHERE c.company_id = ?
     AND c.is_active = 1
     AND (
       c.owner_user_id = u.user_id
       OR EXISTS (
         SELECT 1
         FROM company_roles cr
         INNER JOIN company_role_permissions crp
           ON crp.role_id = cr.role_id
         INNER JOIN permission_catalogue pc
           ON pc.permission_id = crp.permission_id
         WHERE cr.role_id = u.company_role_id
           AND cr.company_id = c.company_id
           AND cr.is_active = 1
           AND pc.permission_code = ?
           AND pc.is_active = 1
       )
     )
   LIMIT 1`,
  [user.user_id, companyId, permissionCode]
);

        if (rows.length === 0) {
          return res.status(403).json({
            status: "error",
            message: "You do not have permission to perform this action.",
          });
        }

        return next();
      } catch (error) {
        console.error("Permission check failed:", error.message);

        return res.status(500).json({
          status: "error",
          message: "Unable to verify permissions.",
        });
      }
    };
  }

  return {
    requireAuth,
    requireCompanyAccess,
    requirePermission,
  };
}

module.exports = createAuthMiddleware;
