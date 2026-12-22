import { beforeEach, afterEach, test, expect } from "bun:test";
import { Database } from "bun:sqlite";
import { volunteer } from "../src/volunteer";
import type { Query } from "../src/db";

const migrations = await Promise.all(
  Array.from(new Bun.Glob("migrations/*.sql").scanSync("."))
    .sort()
    .map((f) => Bun.file(f).text()),
);
let db: Database;
beforeEach(() => {
  db = new Database(":memory:");
  db.exec("PRAGMA foreign_keys=ON");
  for (const sql of migrations) db.exec(sql);
  db.exec(`INSERT INTO users(id,email) VALUES (1,'a@test.org'),(2,'b@test.org'),(3,'c@test.org');
 INSERT INTO events(id,name,start_date,end_date,active,volunteer_open) VALUES
 (1,'Main','2027-08-10','2027-08-17',1,1),(2,'Other','2027-08-10','2027-08-17',1,1);
 INSERT INTO ticket_types(id,event_id,name,price) VALUES (1,1,'Admission',1);
 INSERT INTO purchased_tickets(ticket_type_id,user_id) VALUES(1,1),(1,2);
 INSERT INTO volunteer_shifts(id,event_id,team,role,starts_at,ends_at) VALUES
 (1,1,'Gate','Welcome','2027-08-10 10:00:00','2027-08-10 11:00:00'),
 (2,1,'Gate','Welcome','2027-08-10 10:30:00','2027-08-10 11:30:00'),
 (3,1,'Gate','Welcome','2027-08-10 11:00:00','2027-08-10 12:00:00'),
 (4,2,'Private','Other','2027-08-10 10:00:00','2027-08-10 11:00:00');`);
});
afterEach(() => db.close());
const q: Query = async <T>(sql: string, ...args: (number | string)[]) =>
  db.query(sql).all(...args) as T[];
function visit(url: string, data?: Record<string, string>, id = 1, admin = 1) {
  const config = {
    APP_URL: "https://test.org",
    ORG_NAME: "Test",
    DEFAULT_EVENT_ID: "1",
    MAIL_FROM: "a@test.org",
  };
  const req = new Request(config.APP_URL + url, {
    method: data ? "POST" : "GET",
  });
  return volunteer({
    req,
    q,
    user: { id, admin, email: "a@test.org", event_id: 1, gate: 0 },
    config,
    path: new URL(req.url).pathname,
    now: "2027-08-01 00:00:00",
    form: new URLSearchParams(data),
    render: (title, body, status) => new Response(title + body, { status }),
    redirect: (path) =>
      new Response(null, { status: 303, headers: { location: path } }),
  });
}
test("attendee signups enforce capacity, conflicts and adjacency", async () => {
  expect(await (await visit("/volunteer")).text()).not.toContain("Private");
  expect((await visit("/volunteer/1/signup", {}, 1, 0)).status).toBe(303);
  expect((await visit("/volunteer/1/signup", {}, 2)).status).toBe(409);
  expect((await visit("/volunteer/2/signup", {})).status).toBe(409);
  const page = await (await visit("/volunteer/1")).text();
  expect(page).toContain("Conflict");
  expect(page).toContain("Cancel");
  expect((await visit("/volunteer/3/signup", {})).status).toBe(303);
  expect((await visit("/volunteer/1/cancel", {})).status).toBe(303);
  expect((await visit("/volunteer/1/signup", {}, 2)).status).toBe(303);
  expect(
    await (await visit("/volunteer/1?end_date=2027-08-09")).text(),
  ).not.toContain("signed up");
});
test("eligibility is rechecked on direct requests", async () => {
  expect((await visit("/volunteer/1/signup", {}, 3)).status).toBe(409);
  expect((await visit("/volunteer/4/signup", {})).status).toBe(409);
  for (const sql of [
    "UPDATE events SET volunteer_open=0",
    "UPDATE events SET lockdown=1",
    "UPDATE teams SET active=0",
    "UPDATE ticket_types SET addon=1",
    "UPDATE purchased_tickets SET deleted_at='2027-07-01'",
    "INSERT INTO ticket_transfers(id,completed) VALUES(1,0); INSERT INTO ticket_transfer_items VALUES(1,'purchasedTicket',1)",
  ]) {
    db.exec("SAVEPOINT eligibility;" + sql);
    expect((await visit("/volunteer/1/signup", {})).status).toBe(409);
    db.exec("ROLLBACK TO eligibility; RELEASE eligibility");
  }
});
test("admin catalog, calendar, schedule defaults, roster and notifications", async () => {
  expect(
    (await visit("/admin/teams", { name: "Workshop", active: "1" })).status,
  ).toBe(303);
  const type = {
    title: "Lead",
    team_id: "3",
    length: "90",
    num_spots: "2",
    physical_requirements: "<script>",
  };
  expect((await visit("/admin/shift-types", type)).status).toBe(303);
  const shift = {
    starts_at: "2027-08-11T12:30",
    shift_type_id: "3",
    multiplier: "1.5",
  };
  expect((await visit("/admin/calendar", shift)).status).toBe(303);
  const calendar = await (await visit("/admin/calendar?team_id=3")).text();
  expect(calendar).toContain("Aug 11, 2027 2:00 PM UTC");
  expect(calendar).toContain("2.25 credited hours");
  expect(calendar).not.toContain("Welcome");
  expect(await (await visit("/volunteer/3")).text()).toContain(
    "&lt;script&gt;",
  );
  expect(
    (await visit("/admin/shifts/5/signup", { email: "c@test.org" })).status,
  ).toBe(303);
  expect(await (await visit("/admin/shifts/5")).text()).toContain("c@test.org");
  expect(
    (
      await visit("/admin/shifts/5", {
        ...shift,
        length: "120",
        change_reason: "Extended",
      })
    ).status,
  ).toBe(303);
  expect(
    await q("SELECT user_id FROM notifications WHERE body LIKE '%Extended%'"),
  ).toEqual([{ user_id: 3 }]);
  expect(
    (await visit("/admin/teams/3", { name: "Art", active: "1" })).status,
  ).toBe(303);
  expect(
    (await visit("/admin/shift-types/3", { ...type, title: "Helper" })).status,
  ).toBe(303);
  expect(await q("SELECT team,role FROM volunteer_shifts WHERE id=5")).toEqual([
    { team: "Art", role: "Helper" },
  ]);
  expect((await visit("/admin/teams/3/delete", {})).status).toBe(422);
  for (const item of ["shifts/5", "shift-types/3", "teams/3"])
    expect((await visit("/admin/" + item + "/delete", {})).status).toBe(303);
  expect(
    await q("SELECT user_id FROM notifications WHERE title='Shift cancelled'"),
  ).toEqual([{ user_id: 3 }]);
  expect(await q("SELECT * FROM shift_signups")).toEqual([]);
});
test("reject unauthorized changes, foreign records, invalid dates and conflicting moves", async () => {
  expect((await visit("/admin/teams", {}, 1, 0)).status).toBe(403);
  expect((await visit("/admin/teams/2", { name: "Test" })).status).toBe(404);
  expect((await visit("/admin/shifts/4/delete", {})).status).toBe(422);
  expect(
    (
      await visit("/admin/shifts", {
        shift_type_id: "1",
        starts_at: "2027-02-30T10:00",
      })
    ).status,
  ).toBe(422);
  for (const id of [1, 3]) await visit("/volunteer/" + id + "/signup", {});
  expect(
    (
      await visit("/admin/shifts/3", {
        shift_type_id: "1",
        starts_at: "2027-08-10T10:59",
      })
    ).status,
  ).toBe(422);
  expect(await q("SELECT * FROM notifications")).toEqual([]);
});
