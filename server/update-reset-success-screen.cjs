const fs = require("fs");

const file = "..\\src\\App.tsx";
let source = fs.readFileSync(file, "utf8");

const heading = `      <h2>Reset your password</h2>`;

const successScreen = `      <h2>Reset your password</h2>

      {resetTokenStatus === 'success' && (
        <>
          <h3>Password reset successful</h3>
          <p role="status">
            {authMessage || 'Your password has been changed successfully. Please sign in using your new password.'}
          </p>
          <button
            type="button"
            onClick={() => {
              setAuthMode('login')
              setAuthMessage('')
              setResetToken('')
              setNewPassword('')
              setConfirmNewPassword('')
            }}
          >
            Continue to sign in
          </button>
        </>
      )}`;

const oldBackButton = `      <button
        type="button"
        onClick={() => {
          setAuthMode('login')
          setAuthMessage('')
          setNewPassword('')
          setConfirmNewPassword('')
        }}
      >
        Back to sign in
      </button>`;

const newBackButton = `      {resetTokenStatus !== 'success' && (
        <button
          type="button"
          onClick={() => {
            setAuthMode('login')
            setAuthMessage('')
            setResetToken('')
            setNewPassword('')
            setConfirmNewPassword('')
          }}
        >
          Back to sign in
        </button>
      )}`;

if (!source.includes(heading)) {
  throw new Error("Reset screen heading not found. No changes made.");
}

if (!source.includes(oldBackButton)) {
  throw new Error("Existing back button not found. No changes made.");
}

source = source.replace(heading, successScreen);
source = source.replace(oldBackButton, newBackButton);

fs.writeFileSync(file, source);
console.log("Password reset success screen added.");
