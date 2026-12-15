const fs = require("fs");

const file = "authRoutes.js";
let source = fs.readFileSync(file, "utf8");

const startMarker = "      if (user) {";
const returnMarker = "      return res.json({";

const start = source.indexOf(startMarker);
const returnPosition = source.indexOf(returnMarker, start);

if (start === -1 || returnPosition === -1) {
  throw new Error("Password-reset section not found. No changes made.");
}

const closingBrace = source.lastIndexOf("\n      }", returnPosition);

if (closingBrace === -1) {
  throw new Error("Could not find the closing section. No changes made.");
}

const replacement = `      if (user) {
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
          \`INSERT INTO password_reset_tokens
             (user_id, token_hash, expires_at)
           VALUES (?, ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL 15 MINUTE))\`,
          [user.user_id, tokenHash]
        );

        try {
          await sendPasswordResetEmail(user.email, resetUrl.toString());
        } catch (emailError) {
          await pool.execute(
            \`DELETE FROM password_reset_tokens
             WHERE reset_id = ? AND used_at IS NULL\`,
            [insertResult.insertId]
          );
          throw emailError;
        }

        await pool.execute(
          \`UPDATE password_reset_tokens
           SET used_at = UTC_TIMESTAMP()
           WHERE user_id = ?
             AND reset_id <> ?
             AND used_at IS NULL\`,
          [user.user_id, insertResult.insertId]
        );
      }`;

source = source.slice(0, start) + replacement + source.slice(closingBrace + 9);

fs.writeFileSync(file, source);
console.log("Password-reset email ordering updated.");
