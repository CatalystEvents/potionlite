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
    /["_]undefined\b/.test(body) ||
    body.includes("{{ config")
  )
    throw Error("Failed " + route + " " + page.status);
  console.log("OK", base + route);
}
// Hold a ticket, then release it unless the fixture started with a cart.
const post = (route: string, body: Record<string, string>) =>
  fetch(base + route, {
    method: "POST",
    headers: { cookie, origin },
    body: new URLSearchParams(body),
    redirect: "manual",
  });
const text = async (route: string) =>
  (await fetch(base + route, { headers: { cookie } })).text();
const cart = async () =>
  (await text("/cart")).match(/name="cart_id" value="(\d+)"/)?.[1];
const ticket = (await text("/purchase")).match(/name="(ticket_\d+)"/)?.[1];
if (!ticket) throw Error("No general sale tickets offered");
if (!(await cart())) {
  const held = await post("/purchase", { [ticket]: "1" });
  const id = await cart();
  if (held.headers.get("location") !== "/cart" || !id)
    throw Error("Could not hold a ticket: " + held.status);
  await post("/purchase/cancel", { cart_id: id });
  if (await cart()) throw Error("Could not release the ticket");
}
console.log("OK", "ticket purchase");
export {};
