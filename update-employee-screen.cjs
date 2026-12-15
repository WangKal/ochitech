const fs = require("fs");
const file = "src/App.tsx";
const source = fs.readFileSync(file, "utf8");

const startMarker = "if (authMode === 'employee-pin') {";
const endMarker = "if (!authenticatedUser) {";

const start = source.indexOf(startMarker);
const end = source.indexOf(endMarker, start);

if (start === -1 || end === -1 || end <= start) {
  console.error("STOPPED: Could not safely locate the employee sign-in section. No changes made.");
  process.exit(1);
}

const replacement = `if (authMode === 'employee-pin') {
  return (
    <div className="employee-pin-page">
      <div className="employee-brand">
        <h1>OCHITECH POS</h1>
        <p>EMPLOYEE ACCESS</p>
      </div>

      <main className="employee-pin-content">
        <h2>Who is signing in?</h2>

        {pinEmployeesLoading && (
          <p>Loading employees...</p>
        )}

        {!pinEmployeesLoading && pinEmployees.length === 0 && (
          <p>No employees with active PIN accounts were found.</p>
        )}

        {!pinEmployeesLoading && pinEmployees.length > 0 && (
          <div className="employee-profile-grid">
            {pinEmployees.map((employee) => (
              <button
                key={employee.user_id}
                type="button"
                className={
                  selectedPinEmployee === String(employee.user_id)
                    ? 'employee-profile-card selected'
                    : 'employee-profile-card'
                }
                aria-pressed={
                  selectedPinEmployee === String(employee.user_id)
                }
                onClick={() => {
                  setSelectedPinEmployee(String(employee.user_id))
                  setEmployeePin('')
                  setPinLoginError('')
                }}
              >
                <span className="employee-profile-avatar">
                  {employee.full_name
                    .trim()
                    .split(/\\s+/)
                    .slice(0, 2)
                    .map((part) => part.charAt(0).toUpperCase())
                    .join('')}
                </span>
                <span className="employee-profile-name">
                  {employee.full_name}
                </span>
                <span className="employee-profile-role">
                  {employee.company_role_name}
                </span>
              </button>
            ))}
          </div>
        )}

        {selectedPinEmployee && (
          <section className="employee-pin-panel">
            <p>
              Enter PIN for{' '}
              <strong>
                {pinEmployees.find(
                  (employee) =>
                    String(employee.user_id) === selectedPinEmployee
                )?.full_name}
              </strong>
            </p>

            <div className="employee-pin-indicators" aria-label="PIN entry progress">
              {[0, 1, 2, 3].map((index) => (
                <span
                  key={index}
                  className={
                    index < employeePin.length
                      ? 'employee-pin-indicator filled'
                      : 'employee-pin-indicator'
                  }
                />
              ))}
            </div>

            <div className="employee-keypad">
              {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => (
                <button
                  key={digit}
                  type="button"
                  disabled={employeePin.length >= 4 || pinLoginLoading}
                  onClick={() => {
                    setEmployeePin((current) => (current + digit).slice(0, 4))
                    setPinLoginError('')
                  }}
                >
                  {digit}
                </button>
              ))}

              <button
                type="button"
                disabled={pinLoginLoading}
                onClick={() => {
                  setEmployeePin('')
                  setPinLoginError('')
                }}
              >
                Clear
              </button>

              <button
                type="button"
                disabled={employeePin.length >= 4 || pinLoginLoading}
                onClick={() => {
                  setEmployeePin((current) => (current + '0').slice(0, 4))
                  setPinLoginError('')
                }}
              >
                0
              </button>

              <button
                type="button"
                aria-label="Delete last PIN digit"
                disabled={!employeePin || pinLoginLoading}
                onClick={() => {
                  setEmployeePin((current) => current.slice(0, -1))
                  setPinLoginError('')
                }}
              >
                ⌫
              </button>
            </div>

            <button
              type="button"
              className="employee-pin-submit"
              onClick={() => void handleEmployeePinLogin()}
              disabled={employeePin.length !== 4 || pinLoginLoading}
            >
              {pinLoginLoading ? 'Signing in...' : 'Sign in'}
            </button>
          </section>
        )}

        {pinLoginError && (
          <p role="alert" className="employee-pin-error">
            {pinLoginError}
          </p>
        )}

        <button
          type="button"
          className="employee-owner-access"
          onClick={() => {
            setAuthMode('login')
            setSelectedPinEmployee('')
            setEmployeePin('')
            setPinLoginError('')
          }}
        >
          Back to owner dashboard
        </button>
      </main>
    </div>
  )
}
`;

const updated = source.slice(0, start) + replacement + source.slice(end);
fs.writeFileSync(file, updated, "utf8");
console.log("SUCCESS: Employee sign-in screen updated. Existing PIN handlers were left unchanged.");
