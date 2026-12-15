const fs = require("fs");

const file = "authRoutes.js";
const source = fs.readFileSync(file, "utf8");

const original = '  const pinLoginRateLimiter = rateLimit({';

if (!source.includes(original)) {
  throw new Error("Expected insertion point not found. No changes made.");
}

if (source.includes("const resetTokenValidationRateLimiter")) {
  throw new Error("Separate reset limiters already exist. No changes made.");
}

const replacement = `  const resetTokenValidationRateLimiter = rateLimit({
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

` + original;

let updated = source.replace(original, replacement);

const validationRoute = 'router.post("/validate-reset-token", passwordResetRateLimiter,';
const changeRoute = 'router.post("/reset-password", passwordResetRateLimiter,';

if (!updated.includes(validationRoute) || !updated.includes(changeRoute)) {
  throw new Error("Expected reset routes not found. No changes made.");
}

updated = updated
  .replace(validationRoute, 'router.post("/validate-reset-token", resetTokenValidationRateLimiter,')
  .replace(changeRoute, 'router.post("/reset-password", passwordChangeRateLimiter,');

fs.writeFileSync(file, updated);
console.log("Separate password-reset rate limiters installed.");
