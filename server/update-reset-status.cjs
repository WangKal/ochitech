const fs = require("fs");

const file = "..\\src\\App.tsx";
let source = fs.readFileSync(file, "utf8");

const oldText = `  'checking' | 'valid' | 'invalid' | 'error'
>('checking')`;

const newText = `  'checking' | 'valid' | 'invalid' | 'error' | 'success'
>('checking')`;

if (!source.includes(oldText)) {
  throw new Error("Status declaration not found. No changes made.");
}

source = source.replace(oldText, newText);
fs.writeFileSync(file, source);

console.log("Reset success status added.");
