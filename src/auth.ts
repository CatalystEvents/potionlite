import { pbkdf2 } from "@noble/hashes/pbkdf2.js";
import { sha256, sha512 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import type { Attendee, Query } from "./db";
import { escape, layout, login, type Config } from "./views";

const random = (length: number) =>
  bytesToHex(crypto.getRandomValues(new Uint8Array(length)));
const digest = (text: string) => bytesToHex(sha256(utf8ToBytes(text)));
const tokenPattern = /^[a-f0-9]{64}$/;
const iterations = 100_000; // workerd's Web Crypto limit
const prefix = `pbkdf2-sha512$${iterations}$`;

async function derive(password: string, salt: string) {
  const bytes = utf8ToBytes(password);
  const seed = hexToBytes(salt);
  if (!crypto.subtle?.deriveBits)
    return pbkdf2(sha512, bytes, seed, { c: iterations, dkLen: 32 });
  const key = await crypto.subtle.importKey("raw", bytes, "PBKDF2", false, [
    "deriveBits",
  ]);
  return new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "PBKDF2", hash: "SHA-512", salt: seed, iterations },
      key,
      256,
    ),
  );
}

const validPassword = (value: string) =>
  value.length <= 256 && [...value].length >= 12;
export async function passwordHash(password: string): Promise<string> {
  if (!validPassword(password))
    throw new Error("Use a password of 12 to 256 characters.");
  const salt = random(16);
  return prefix + salt + "$" + bytesToHex(await derive(password, salt));
}

async function matches(password: string, stored: string | null) {
  const [salt, hash] = stored?.startsWith(prefix)
    ? stored.slice(prefix.length).split("$")
    : [];
  const valid =
    !!salt && /^[a-f0-9]{32}$/.test(salt) && !!hash && tokenPattern.test(hash);
  // Perform the same derivation for unknown accounts.
  const actual = await derive(password, valid ? salt : "0".repeat(32));
  const expected = hexToBytes(valid ? hash : "0".repeat(64));
  let difference = 0;
  for (let i = 0; i < actual.length; i++) difference |= actual[i] ^ expected[i];
  return valid && difference === 0;
}

export async function sendMail(
  config: Config,
  to: string,
  subject: string,
  text: string,
): Promise<void> {
  if (!config.RESEND_API_KEY || !config.MAIL_FROM)
    throw new Error("Mail is unavailable");
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + config.RESEND_API_KEY,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ from: config.MAIL_FROM, to: [to], subject, text }),
    redirect: "manual",
  });
  if (!response.ok) throw new Error("Mail delivery failed");
}

const headers = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "private, no-store",
  "Content-Security-Policy":
    "default-src 'none'; img-src 'self'; script-src 'self'; font-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};
const redirect = (location: string, cookie?: string) =>
  new Response(null, {
    status: 302,
    headers: {
      ...headers,
      Location: location,
      ...(cookie ? { "Set-Cookie": cookie } : {}),
    },
  });
const emailInput =
  '<div><label for="email">Email address</label><input type="email" id="email" name="email" autocomplete="email" maxlength="254" required></div>';
const currentInput =
  '<div><label for="current_password">Current password</label><input type="password" id="current_password" name="current_password" autocomplete="current-password" maxlength="256" required></div>';
const newInput =
  '<div><label for="password">New password (12 to 256 characters)</label><input type="password" id="password" name="password" autocomplete="new-password" minlength="12" maxlength="256" required></div>';
const active = `deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM bans b WHERE b.user_id=users.id AND b.lifted_at IS NULL AND (b.expired_at IS NULL OR b.expired_at>?))`;
type Account = { id: number; password_hash: string | null };

export async function auth(
  req: Request,
  config: Config,
  q: Query,
  now: string,
  form: URLSearchParams,
  user?: Attendee,
): Promise<Response | null> {
  const url = new URL(req.url),
    path = url.pathname,
    post = req.method === "POST";
  const titles: Record<string, string> = {
    "/register": "Create account",
    "/forgot-password": "Forgot password",
    "/reset-password": "Reset password",
    "/verify": "Verify email",
    "/email": "Change email",
    "/password": "Change password",
    "/login": "Sign in",
  };
  const title = titles[path];
  if (!title || (path === "/login" && !post)) return null;
  if (!post && !["GET", "HEAD"].includes(req.method))
    return new Response(null, {
      status: 405,
      headers: { Allow: "GET, HEAD, POST" },
    });
  const page = (body: string, status = 200) =>
    new Response(
      req.method === "HEAD"
        ? null
        : layout(
            config,
            title,
            `<main class="auth"><section class="card"><h1>${title}</h1>${body}<p><a href="/">Back to Potion</a></p></section></main>`,
          ),
      { status, headers },
    );
  const fields = (inputs: string, label = title) =>
    page(
      `<form action="${path}" method="post">${inputs}<button class="primary">${label}</button></form>`,
    );
  const after = (seconds: number) =>
    new Date(Date.parse(now.replace(" ", "T") + "Z") + 1000 * seconds)
      .toISOString()
      .slice(0, 19)
      .replace("T", " ");
  async function allowed(scope: string, key: string, limit: number) {
    const rows = await q(
      `INSERT INTO auth_attempts VALUES (?,1,?)
   ON CONFLICT(bucket) DO UPDATE SET attempts=CASE WHEN expires_at<=? THEN 1 ELSE attempts+1 END,
   expires_at=CASE WHEN expires_at<=? THEN excluded.expires_at ELSE expires_at END
   WHERE expires_at<=? OR attempts<? RETURNING attempts`,
      scope + digest(key),
      after(900),
      now,
      now,
      now,
      limit,
    );
    return rows.length > 0;
  }
  const email = (form.get("email") ?? "").trim().toLowerCase();
  const password = form.get("password") ?? "";
  const tooMany = () =>
    page("<p>Too many attempts. Try again in 15 minutes.</p>", 429);
  const invalidPassword = () =>
    page("<p>Use a password of 12 to 256 characters.</p>", 400);
  const invalidLink = () =>
    page(
      "<p>This link is invalid or has expired. Request a new link.</p>",
      400,
    );
  if (post && crypto.getRandomValues(new Uint8Array(1))[0] < 4) {
    await q("DELETE FROM auth_attempts WHERE expires_at<=?", now);
    await q("DELETE FROM auth_links WHERE expires_at<=?", now);
  }
  if (path === "/login") {
    const supplied = form.get("token") ?? "";
    const [account] = await q<Account>(
      "SELECT id,password_hash FROM users WHERE email=?",
      email,
    );
    if (!account?.password_hash && tokenPattern.test(supplied)) {
      // The legacy login also accepts a token without an email address.
      const [owner] = await q<Account>(
        "SELECT users.id,password_hash FROM sessions JOIN users ON users.id=sessions.user_id WHERE token_hash=?",
        digest(supplied),
      );
      if (!owner?.password_hash) return null;
    }
    const failure = () =>
      new Response(login(config, true), { status: 401, headers });
    if (!email || email.length > 254 || !validPassword(supplied))
      return failure();
    if (!(await allowed("login", email, 10))) return tooMany();
    if (!(await matches(supplied, account?.password_hash)) || !account)
      return failure();
    const token = random(32),
      remember = form.has("remember");
    const result = await q(
      `INSERT INTO sessions(token_hash,user_id,expires_at)
    SELECT ?,id,? FROM users WHERE id=? AND password_hash=? AND ${active} RETURNING user_id`,
      digest(token),
      after(remember ? 604800 : 43200),
      account.id,
      account.password_hash!,
      now,
    );
    if (!result.length) return failure();
    await q(
      "DELETE FROM auth_attempts WHERE bucket=?",
      "login" + digest(email),
    );
    return redirect(
      "/",
      `potion_session=${token}; Path=/; HttpOnly; SameSite=Lax${config.APP_URL.startsWith("https:") ? "; Secure" : ""}${remember ? "; Max-Age=604800" : ""}`,
    );
  }
  if ((path === "/email" || path === "/password") && !user)
    return redirect("/login");
  if (path !== "/password" && (!config.RESEND_API_KEY || !config.MAIL_FROM))
    return page(
      "<p>Email service is unavailable. Contact the organizer.</p>",
      503,
    );

  if (path === "/verify" || path === "/reset-password") {
    const token = (post ? form : url.searchParams).get("token") ?? "";
    if (!tokenPattern.test(token)) return invalidLink();
    const hash = digest(token);
    const [link] = await q<{ purpose: string; email: string }>(
      "SELECT purpose,email FROM auth_links WHERE token_hash=? AND expires_at>?",
      hash,
      now,
    );
    if (!link || (link.purpose === "reset") !== (path === "/reset-password"))
      return invalidLink();
    const change = link.purpose === "email";
    if (!post)
      return fields(
        `<p>${escape(link.email)}</p><input type="hidden" name="token" value="${token}">${change ? "" : newInput}`,
        change
          ? "Confirm email change"
          : link.purpose === "register"
            ? "Verify and create account"
            : title,
      );
    if (!change && !validPassword(password)) return invalidPassword();
    const value = change ? link.email : await passwordHash(password);
    const result =
      link.purpose === "register"
        ? await q(
            `INSERT INTO users(email,password_hash,email_verified_at,created_at)
     SELECT email,?,?,? FROM auth_links WHERE token_hash=? AND expires_at>? AND purpose='register'
     ON CONFLICT(email) DO NOTHING RETURNING id`,
            value,
            now,
            now,
            hash,
            now,
          )
        : await q(
            `UPDATE OR IGNORE users SET ${change ? "email" : "password_hash"}=?,email_verified_at=?
     WHERE id=(SELECT user_id FROM auth_links WHERE token_hash=? AND expires_at>? AND purpose=?) AND ${active} RETURNING id`,
            value,
            now,
            hash,
            now,
            link.purpose,
            now,
          );
    if (!result.length) return invalidLink();
    await q(
      "DELETE FROM auth_attempts WHERE bucket=?",
      "login" + digest(link.email),
    );
    return redirect("/login");
  }
  if (!post) {
    if (path === "/password") return fields(currentInput + newInput);
    return fields(
      emailInput + (path === "/email" ? currentInput : ""),
      path === "/forgot-password"
        ? "Send reset link"
        : "Send verification link",
    );
  }
  if (
    path !== "/password" &&
    (email.length > 254 ||
      !/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(
        email,
      ))
  )
    return page("<p>Enter a valid email address.</p>", 400);
  let account: Account | undefined;
  if (path === "/password" || path === "/email") {
    if (!(await allowed("change", String(user!.user_id), 10))) return tooMany();
    [account] = await q<Account>(
      `SELECT id,password_hash FROM users WHERE id=? AND ${active}`,
      user!.user_id,
      now,
    );
    const current = form.get("current_password") ?? "";
    if (
      !account?.password_hash ||
      !validPassword(current) ||
      !(await matches(current, account.password_hash))
    )
      return page("<p>Check your current password.</p>", 403);
    if (path === "/password") {
      if (!validPassword(password)) return invalidPassword();
      const result = await q(
        `UPDATE users SET password_hash=? WHERE id=? AND password_hash=? AND ${active} RETURNING id`,
        await passwordHash(password),
        account.id,
        account.password_hash,
        now,
      );
      return result.length
        ? redirect("/login")
        : page("<p>Sign in again.</p>", 403);
    }
  }
  const sent = () =>
    page(
      "<p>If this address is eligible, check your inbox for a link. It expires in 30 minutes.</p>",
    );
  if (!(await allowed("mail", email, 3))) return sent();
  const token = random(32),
    hash = digest(token),
    expiry = after(1800);
  const reset = path === "/forgot-password";
  const rows = reset
    ? await q(
        `INSERT INTO auth_links SELECT ?,'reset',email,id,? FROM users WHERE email=? AND ${active} RETURNING purpose`,
        hash,
        expiry,
        email,
        now,
      )
    : account
      ? await q(
          `INSERT INTO auth_links SELECT ?,'email',?,id,? FROM users WHERE id=? AND password_hash=? AND ${active}
    AND NOT EXISTS(SELECT 1 FROM users WHERE email=?) RETURNING purpose`,
          hash,
          email,
          expiry,
          account.id,
          account.password_hash!,
          now,
          email,
        )
      : await q(
          `INSERT INTO auth_links SELECT ?,'register',?,NULL,? WHERE NOT EXISTS(SELECT 1 FROM users WHERE email=?) RETURNING purpose`,
          hash,
          email,
          expiry,
          email,
        );
  if (rows.length) {
    const link = new URL(reset ? "/reset-password" : "/verify", config.APP_URL);
    link.searchParams.set("token", token);
    try {
      await sendMail(
        config,
        email,
        title,
        `${title} for ${config.ORG_NAME} within 30 minutes:\n\n${link.href}\n\nIf you did not request this, ignore this message.`,
      );
    } catch {
      await q("DELETE FROM auth_links WHERE token_hash=?", hash);
      console.error("Potion could not deliver an account email");
    }
  }
  return sent();
}
