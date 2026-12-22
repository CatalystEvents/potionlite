const base = process.argv[2] ?? "http://localhost:8787";
const origin = process.argv[3] ?? base;
if (!["localhost", "127.0.0.1"].includes(new URL(base).hostname))
  throw Error("Only run against a local demo");
const res = await fetch(base + "/login", {
  method: "POST",
  headers: { origin },
  body: new URLSearchParams({ token: "1".padStart(64, "0") }),
  redirect: "manual",
});
const cookie = res.headers.get("set-cookie")?.split(";")[0];
if (res.status !== 302 || !cookie)
  throw Error(
    "Sign in failed: " + res.status + " " + (await res.text()).slice(0, 250),
  );
for (const [route, expected] of [
  ["/", "You have reserved tickets"],
  ["/purchase", "Your Reserved Tickets"],
  ["/profile", "Your Purchased Tickets"],
  ["/volunteer", "Volunteer Signups"],
  ["/privacy-policy", "Privacy Policy"],
  ["/terms-of-service", "Terms Of Service"],
]) {
  const page = await fetch(base + route, {
    headers: { cookie },
    redirect: "manual",
  });
  const body = await page.text();
  if (
    !page.ok ||
    !body.includes(expected) ||
    !body.includes("tailwindcss") ||
    body.includes("{{ config")
  )
    throw Error("Failed " + route + " " + page.status);
  console.log("OK", base + route);
}
export {};
