// Print SQL that creates or promotes an account. The password is written to stderr.
import { parseArgs } from "node:util";
import { passwordHash } from "../src/auth";
import { roles } from "../src/access";

const {
  values: { admin = false, gate = false, role = "", name = "" },
  positionals: [email = ""],
} = parseArgs({
  args: Bun.argv.slice(2),
  allowPositionals: true,
  options: {
    admin: { type: "boolean" },
    gate: { type: "boolean" },
    role: { type: "string" },
    name: { type: "string" },
  },
});
if (!/^[^\s@']+@[^\s@']+\.[^\s@']+$/.test(email) || !name)
  throw Error(
    'Usage: bun scripts/user.ts person@example.org --name "Legal Name" [--admin] [--gate] [--role box-office,accountant]',
  );
if (role && !role.split(",").every((r) => Object.hasOwn(roles, r)))
  throw Error("Roles: " + Object.keys(roles).join(", "));
const password = Buffer.from(
  crypto.getRandomValues(new Uint8Array(18)),
).toString("base64url");
const quote = (s: string) => "'" + s.replaceAll("'", "''") + "'";
console.log(
  `INSERT INTO users(email,name,password_hash,email_verified_at,created_at,admin,gate,role)
VALUES(${quote(email.toLowerCase())},${quote(name)},${quote(await passwordHash(password))},datetime('now'),datetime('now'),${+admin},${+gate},${quote(role)})
ON CONFLICT(email) DO UPDATE SET password_hash=excluded.password_hash,email_verified_at=excluded.email_verified_at,admin=excluded.admin,gate=excluded.gate,role=excluded.role;`,
);
console.error(password);
