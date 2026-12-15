
const bcrypt = require("bcryptjs");

function getPinPepper() {
  const pepper = process.env.EMPLOYEE_PIN_PEPPER;

  if (!pepper || pepper.length < 32) {
    throw new Error("Employee PIN security is not configured.");
  }

  return pepper;
}

function validatePin(pin) {
  return typeof pin === "string" && /^\d{4}$/.test(pin);
}

async function hashPin(pin) {
  if (!validatePin(pin)) {
    throw new Error("PIN must contain exactly four digits.");
  }

  const pepper = getPinPepper();
  const pinWithPepper = `${pin}${pepper}`;

  return bcrypt.hash(pinWithPepper, 12);
}

async function verifyPin(pin, pinHash) {
  if (!validatePin(pin)) {
    return false;
  }

  if (typeof pinHash !== "string" || !pinHash) {
    return false;
  }

  const pepper = getPinPepper();
  const pinWithPepper = `${pin}${pepper}`;

  return bcrypt.compare(pinWithPepper, pinHash);
}

module.exports = {
  validatePin,
  hashPin,
  verifyPin,
};
