const nodemailer = require("nodemailer");

const transporter = nodemailer.createTransport({
  host: process.env.SMTP_HOST,
  port: Number(process.env.SMTP_PORT || 587),
  secure: false,
  auth: {
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS,
  },
});

async function sendPasswordResetEmail(email, resetUrl) {
  return transporter.sendMail({
    from: `"OCHITECH POS" <${process.env.SMTP_USER}>`,
    to: email,
    subject: "Reset your OCHITECH POS password",
    text: `You requested a password reset.

Use this link to reset your password:
${resetUrl}

This link expires in 15 minutes.

If you did not request this reset, you can ignore this email.`,
    html: `
      <h2>OCHITECH POS Password Reset</h2>
      <p>You requested a password reset.</p>
      <p>
        <a href="${resetUrl}">Reset your password</a>
      </p>
      <p>This link expires in 15 minutes.</p>
      <p>If you did not request this reset, ignore this email.</p>
    `,
  });
}

async function sendEmployeeInvitationEmail(email, fullName, companyName, invitationUrl) {
  return transporter.sendMail({
    from: `"OCHITECH POS" <${process.env.SMTP_USER}>`,
    to: email,
    subject: `Invitation to join ${companyName} on OCHITECH POS`,
    text: `Hello ${fullName},

You have been invited to join ${companyName} on OCHITECH POS.

Use the link below to activate your employee account:

${invitationUrl}

This invitation expires after 24 hours and can only be used once.

If you were not expecting this invitation, you can ignore this email.`,
    html: `
      <h2>OCHITECH POS Employee Invitation</h2>
      <p>Hello ${fullName},</p>
      <p>You have been invited to join <strong>${companyName}</strong> on OCHITECH POS.</p>
      <p>
        <a href="${invitationUrl}">Accept invitation</a>
      </p>
      <p>This invitation expires after 24 hours and can only be used once.</p>
      <p>If you were not expecting this invitation, you can ignore this email.</p>
    `,
  });
}

module.exports = {
  sendPasswordResetEmail,
  sendEmployeeInvitationEmail,
};