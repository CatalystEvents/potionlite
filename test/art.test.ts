import { expect, test, beforeEach, afterEach } from "bun:test";
import { Database } from "bun:sqlite";
import type { Context } from "../src/context";
import { art } from "../src/art";

const schema = (
  await Promise.all(
    Array.from(new Bun.Glob("migrations/*.sql").scanSync("."))
      .sort()
      .map((path) => Bun.file(path).text()),
  )
).join("\n");
const base = "/admin/art-projects",
  grants = "/art-grants";
let db: Database;
const config = {
  APP_URL: "https://example.org",
  ORG_NAME: "Test",
  DEFAULT_EVENT_ID: "1",
  MAIL_FROM: "info@example.org",
};
const project = {
  name: "Lights <Fire>",
  artist_name: "Artist",
  email: "artist@example.org",
  description: "<script>test</script>",
  min_funding: "12",
  max_funding: "20",
  project_status: "approved",
};
function visit(
  path: string,
  data?: Record<string, string>,
  id = 1,
  event_id = 1,
  role = "",
) {
  const req = new Request(config.APP_URL + path, {
    method: data ? "POST" : "GET",
  });
  const q: Context["q"] = async <T>(
    sql: string,
    ...args: (number | string)[]
  ) => db.query(sql).all(...args) as T[];
  return art({
    req,
    config,
    q,
    user: {
      id,
      event_id,
      role,
      email: "example@example.org",
      admin: Number(id === 1),
      gate: 0,
    },
    path: new URL(req.url).pathname,
    form: new URLSearchParams(data),
    now: "2027-01-01 00:00:00",
    render: (title, body, status) => new Response(title + body, { status }),
    redirect: (location) =>
      new Response(null, { status: 303, headers: { location } }),
  });
}
beforeEach(async () => {
  db = new Database(":memory:");
  db.exec(schema);
  db.exec(`INSERT INTO users(id,email,admin) VALUES(1,'admin@example.org',1),(2,'artist@example.org',0),(3,'voter@example.org',0);
 INSERT INTO events(id,name,start_date,end_date,voting_enabled,dollars_per_vote) VALUES(1,'Burn','2027-05-01','2027-05-04',1,2),(2,'Other','2028-05-01','2028-05-04',1,1);`);
  expect((await visit(base + "/create", project)).status).toBe(303);
});
afterEach(() => db.close());
test("approved projects are escaped and ballots enforce exact integer totals and event scope", async () => {
  await visit(base + "/create", {
    ...project,
    name: "Pending",
    project_status: "pending-review",
  });
  await visit(base + "/create", { ...project, name: "Foreign" }, 1, 2);
  const html = await (await visit(grants, undefined, 3)).text();
  expect(html).toContain("Lights &lt;Fire&gt;");
  expect(html).toContain("Requested $12 to $20");
  expect(html).not.toMatch(/<script>|Pending|Foreign/);
  for (const amount of ["11", "9", "-1", "10.0", "1e1"])
    expect((await visit(grants, { "votes[1]": amount }, 3)).status).toBe(422);
  for (const id of [2, 3, 45])
    expect(
      (await visit(grants, { "votes[1]": "5", [`votes[${id}]`]: "5" }, 3))
        .status,
    ).toBe(409);
  expect(db.query("SELECT * FROM art_ballots").all()).toHaveLength(0);
});
test("split ballots commit once, notify owner and admin, and hide funded vote controls", async () => {
  await visit(base + "/create", { ...project, name: "Waves" });
  const vote = () => visit(grants, { "votes[1]": "6", "votes[2]": "4" }, 3);
  expect(
    (await Promise.all([vote(), vote()])).map((r) => r.status).sort(),
  ).toEqual([303, 409]);
  expect(
    db.query("SELECT total_funding FROM art_funding ORDER BY id").all(),
  ).toEqual([{ total_funding: 12 }, { total_funding: 8 }]);
  expect(
    db.query("SELECT user_id FROM notifications ORDER BY user_id").all(),
  ).toEqual([{ user_id: 1 }, { user_id: 2 }]);
  expect(await (await visit(grants, undefined, 3)).text()).toContain(
    "already voted",
  );
  expect(await (await visit(grants)).text()).not.toContain("votes[1]");
  expect((await visit(grants, { "votes[1]": "10" })).status).toBe(409);
  db.exec("UPDATE events SET voting_end_date='2027-01-01 00:00:00'");
  const html = await (await visit(grants)).text();
  expect(html).toContain("Funded Art Projects");
  expect(html).not.toContain("Waves");
  expect((await visit(grants, { "votes[2]": "10" })).status).toBe(409);
});
test("management is restricted by event, role and lockdown", async () => {
  expect((await visit(base, undefined, 3)).status).toBe(403);
  expect(
    (await visit(base, undefined, 3, 1, "art-grant-reviewer")).status,
  ).toBe(200);
  expect((await visit(base + "/1/delete", {}, 1, 2)).status).toBe(404);
  db.exec("UPDATE settings SET lockdown=1");
  expect((await visit(base + "/1/delete", {})).status).toBe(403);
  expect((await visit(grants, { "votes[1]": "10" })).status).toBe(409);
  db.exec("UPDATE settings SET lockdown=0; UPDATE events SET lockdown=1");
  expect((await visit(base + "/create", project)).status).toBe(403);
  db.exec("UPDATE events SET voting_enabled=0");
  expect((await visit(grants)).headers.get("location")).toBe("/");
});
test("project edits, bulk adjustments, import, soft deletion and restoration", async () => {
  const edit = base + "/1/edit";
  expect(
    (await visit(edit, { ...project, budget_link: "javascript:alert(1)" }))
      .status,
  ).toBe(422);
  expect((await visit(edit, { ...project, min_funding: "21" })).status).toBe(
    422,
  );
  expect((await visit(edit, { ...project, name: "Renamed" })).status).toBe(303);
  expect(
    (
      await visit(base + "/bulk-adjustments", {
        committee_1: "20",
        status_1: "approved",
      })
    ).status,
  ).toBe(303);
  expect(
    (
      await visit(base + "/import", {
        rows: "Renamed\tArtist\t\tNew description\t\t10\t20\nOther\tB\t\tMore\t\t20\t30",
      })
    ).status,
  ).toBe(303);
  const html = await (await visit(grants)).text();
  expect(html).toContain("Maximum Funding Reached");
  expect(html).toContain("New description");
  expect(html).not.toContain("Other");
  expect((await visit(base + "/1/delete", {})).status).toBe(303);
  expect(await (await visit(grants)).text()).not.toContain("Renamed");
  expect(await (await visit(base + "?trash=1")).text()).toContain("Renamed");
  expect((await visit(base + "/1/restore", {})).status).toBe(303);
  expect(await (await visit(grants)).text()).toContain("Renamed");
});
