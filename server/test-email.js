require("dotenv").config({ path: require("path").join(__dirname, ".env") });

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

async function sendTestEmail() {
  const recipient = process.env.TEST_EMAIL;

  if (!recipient) {
    throw new Error("TEST_EMAIL is missing.");
  }

  const result = await transporter.sendMail({
    from: `"OCHITECH POS" <${process.env.SMTP_USER}>`,
    to: recipient,
    subject: "OCHITECH POS Email Delivery Test",
    text: "Success! OCHITECH POS has successfully sent this test email.",
  });

  console.log("EMAIL SENT SUCCESSFULLY.");
  console.log("Message ID:", result.messageId);
}

sendTestEmail().catch((error) => {
  console.error("EMAIL DELIVERY FAILED:", error.message);
});
