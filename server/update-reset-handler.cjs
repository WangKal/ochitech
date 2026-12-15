const fs = require("fs");

const file = "..\\src\\App.tsx";
let source = fs.readFileSync(file, "utf8");

const oldText = `    setAuthMessage(data.message)
    setNewPassword('')
    setConfirmNewPassword('')
    setResetToken('')`;

const newText = `    setAuthMessage(data.message)
    setNewPassword('')
    setConfirmNewPassword('')
    setResetTokenStatus('success')`;

if (!source.includes(oldText)) {
  throw new Error("Exact reset handler not found. No changes made.");
}

source = source.replace(oldText, newText);
fs.writeFileSync(file, source);

console.log("Reset handler updated successfully.");
