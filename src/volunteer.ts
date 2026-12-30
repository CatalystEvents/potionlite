import { allowed } from "./access";
import type { Context } from "./context";
import { button, table, link, yes } from "./admin-ui";
import { parseCsv, toCsv } from "./csv";
import { show, toLocal, toUtc, validDate, zoneName } from "./time";
import { escape as h, richText } from "./views";

const zone = (c: Context) => c.tz ?? "UTC";

type Team = {
  id: number;
  name: string;
  active: number;
  email: string;
  description: string;
  signup_note: string;
};
type Position = {
  id: number;
  team_id: number;
  title: string;
  description: string;
  location: string;
  length: number;
  num_spots: number;
  shade_provided: string;
  long_standing: string;
  physical_requirements: string;
};
type Shift = {
  id: number;
  team_id: number;
  team: string;
  role: string;
  shift_type_id: number;
  starts_at: string;
  ends_at: string;
  length: number;
  num_spots: number;
  multiplier: number;
  filled: number;
  mine: number;
  conflict: number;
  location: string;
};

function field(label: string, name: string, value: unknown = "", attrs = "") {
  return `<label>${label}<input name="${name}" value="${h(value)}" ${attrs}></label>`;
}
function area(label: string, name: string, value = "") {
  return `<label>${label}<textarea name="${name}">${h(value)}</textarea></label>`;
}
function option(id: number, label: string, selected?: number) {
  return `<option value="${id}"${selected === id ? " selected" : ""}>${h(label)}</option>`;
}
function post(url: string, label: string, fields = "") {
  return `<form method="post" action="${url}">${fields}<button class="${/^(Create|Save|Add)/.test(label) ? "primary" : ""}">${label}</button></form>`;
}
function adding(label: string, body: string, open = false) {
  return `<details class="panel-details adding" id="${label.toLowerCase().replaceAll(" ", "-")}" ${open ? "open" : ""}><summary>${label}</summary>${body}</details>`;
}
function remove(url: string, label = "Delete") {
  return `<details><summary>${label}</summary>${post(url + "/delete", "Confirm deletion")}</details>`;
}
const positive = (n: number) => Number.isSafeInteger(n) && n > 0;
const missing = (c: Context) =>
  c.render("Not found", "<p>No matching volunteer record.</p>", 404);
const invalid = (c: Context, message: string) =>
  c.render(
    "Check your changes",
    `<p>${message}</p><a href="${h(c.path)}">Back</a>`,
    422,
  );

const shiftFrom = `FROM volunteer_shifts s JOIN shift_types p ON p.id=s.shift_type_id
 JOIN teams t ON t.id=p.team_id AND t.event_id=s.event_id`;
const count = `(SELECT count(*) FROM shift_signups WHERE shift_id=s.id)`;
const overlap = (
  identity: "?" | "u.id",
) => `EXISTS(SELECT 1 FROM shift_signups a JOIN volunteer_shifts b ON b.id=a.shift_id
 WHERE a.user_id=${identity} AND b.event_id=s.event_id AND b.starts_at<s.ends_at AND b.ends_at>s.starts_at)`;
const ticket = `EXISTS(SELECT 1 FROM gate_admissions WHERE user_id=? AND event_id=e.id)`;
const open = `e.active=1 AND e.volunteer_open=1 AND e.lockdown=0 AND e.deleted_at IS NULL AND EXISTS(SELECT 1 FROM (SELECT ? stamp) WHERE e.end_date>=date(stamp)
 AND coalesce(e.signups_start,'')<=stamp AND (e.signups_end IS NULL OR e.signups_end>stamp))`;

async function schedule(c: Context, team: number, admin: boolean, id = 0) {
  const { q, user, req } = c;
  const params = new URL(req.url).searchParams;
  const start = params.get("start_date") || "",
    end = params.get("end_date") || "";
  const shifts = await q<Shift>(
    `SELECT s.*,p.team_id,p.location,(unixepoch(s.ends_at)-unixepoch(s.starts_at))/60 length,
 ${count} filled, EXISTS(SELECT 1 FROM shift_signups WHERE shift_id=s.id AND user_id=?) mine,
 ${overlap("?")} AS conflict ${shiftFrom} WHERE s.event_id=? AND (?=0 OR p.team_id=?)
 AND (t.active=1 OR ?=1) AND s.starts_at BETWEEN ? AND ?
 ${!admin && !team ? "AND mine=1" : ""} ${id ? "AND s.id=?" : ""} ORDER BY s.starts_at,s.team,s.role,s.id`,
    user.id,
    user.id,
    user.event_id,
    team,
    team,
    +admin,
    (validDate(start) && toUtc(start + "T00:00", zone(c))) || "",
    (validDate(end) && toUtc(end + "T23:59", zone(c))) || "9999-12-31",
    ...(id ? [id] : []),
  );
  return {
    shifts,
    dates:
      field("Start date", "start_date", start, 'type="date"') +
      field("End date", "end_date", end, 'type="date"'),
  };
}

function summary(s: Shift, tz: string) {
  const hours = +(s.length / 60).toFixed(2),
    credit = +((s.length * s.multiplier) / 60).toFixed(2);
  return `<strong>${h(s.role)}</strong> · ${h(s.team)}<br>${h(show(s.starts_at, tz))} – ${h(show(s.ends_at, tz))}${s.location ? "<br>Check in at " + h(s.location) : ""}
 <br>${hours} h · ${credit} credited hours (${s.multiplier}×) · ${s.filled}/${s.num_spots} signed up`;
}

async function roster(c: Context, id: number, action: string, admin: boolean) {
  const { form, user, q, now } = c;
  const add = action === "signup";
  const identity = admin ? "u.email=?" : "u.id=?";
  const who = admin ? (form.get("email") || "").trim() : user.id;
  const allowed = admin
    ? "1"
    : `t.active=1 AND ${open} AND ${ticket} AND s.starts_at>?`;
  const args = admin ? [] : [now, user.id, now];
  // Check eligibility, capacity and overlaps within the write, even after a stale page view.
  const source = `${shiftFrom} JOIN events e ON e.id=s.event_id JOIN users u ON ${identity} AND u.deleted_at IS NULL
 WHERE s.id=? AND s.event_id=? AND ${allowed}`;
  const changes = await q(
    add
      ? `INSERT OR IGNORE INTO shift_signups(shift_id,user_id) SELECT s.id,u.id ${source}
 AND ${count}<s.num_spots AND NOT ${overlap("u.id")} RETURNING shift_id`
      : `DELETE FROM shift_signups WHERE (shift_id,user_id) IN (SELECT s.id,u.id ${source}) RETURNING shift_id`,
    who,
    id,
    user.event_id,
    ...args,
  );
  if (!changes.length)
    return c.render(
      "Schedule unchanged",
      "<p>Check the volunteer, signup window, ticket, availability and overlapping shifts.</p>",
      409,
    );
  return c.redirect(admin ? "/admin/shifts/" + id : "/volunteer");
}

async function signupPage(c: Context) {
  const { path, req, q, user, now, render } = c;
  const match = path.match(/^\/volunteer(?:\/(\d+)(?:\/(signup|cancel))?)?$/);
  if (!match) return missing(c);
  const team = Number(match[1] || 0);
  if (req.method === "POST" && match[2])
    return roster(c, team, match[2], false);
  if (req.method !== "GET" || match[2]) return missing(c);
  const [state] = await q<{ enabled: number; ticket: number }>(
    `SELECT (${open}) enabled,${ticket} ticket FROM events e WHERE e.id=? AND e.deleted_at IS NULL`,
    now,
    user.id,
    user.event_id,
  );
  if (!state) return missing(c);
  const teams = await q<Team>(
    "SELECT * FROM teams WHERE event_id=? AND active=1 ORDER BY name",
    user.event_id,
  );
  const message = !state.enabled
    ? "Volunteer signups are closed."
    : !state.ticket
      ? "You need a valid admission ticket to sign up."
      : "";
  const card = (body: string) => `<section class="card">${body}</section>`;
  const intro = message ? card(message) : "";
  function row(s: Shift) {
    const disabled =
      !state.enabled || !state.ticket || s.starts_at <= now
        ? "Unavailable"
        : s.mine
          ? ""
          : s.filled >= s.num_spots
            ? "Full"
            : s.conflict
              ? "Conflict"
              : "";
    return card(
      summary(s, zone(c)) +
        (disabled
          ? `<p>${disabled}</p>`
          : post(
              `/volunteer/${s.id}/${s.mine ? "cancel" : "signup"}`,
              s.mine ? "Cancel" : "Sign Up",
            )),
    );
  }
  if (!team) {
    const { shifts } = await schedule(c, 0, false);
    return render(
      "Volunteer Signups",
      intro +
        "<h2>My shifts</h2>" +
        (shifts
          .filter((s) => s.mine)
          .map(row)
          .join("") || "<p>No shifts scheduled.</p>") +
        "<h2>Teams</h2>" +
        (teams
          .map((t) =>
            card(
              `<h3>${h(t.name)}</h3>${richText(t.description)}<a href="/volunteer/${t.id}">View Shifts</a>`,
            ),
          )
          .join("") || "<p>No teams available.</p>"),
    );
  }
  const t = teams.find((t) => t.id === team);
  if (!t) return missing(c);
  const positions = await q<Position>(
    "SELECT * FROM shift_types WHERE team_id=? ORDER BY title",
    team,
  );
  const { shifts, dates } = await schedule(c, team, false);
  return render(
    "Volunteer Signups",
    `<a href="/volunteer">All teams</a><h2>${h(t.name)}</h2>${intro}
 ${t.signup_note || t.email ? card(richText(t.signup_note) + h(t.email)) : ""}<h2>Available Positions</h2>
 ${positions.map((p) => card(`<h3>${h(p.title)}</h3>${richText(p.description)}<p>${p.location ? `Check-in location · ${h(p.location)}<br>` : ""}Shade provided · ${h(p.shade_provided || "Unknown")}<br>Long periods of standing · ${h(p.long_standing || "Unknown")}<br>${h(p.physical_requirements)}</p>`)).join("")}
 <form class="card">${dates}<button>Filter shifts</button></form>${shifts.map(row).join("") || "<p>No shifts in this range.</p>"}`,
  );
}

function shiftForm(
  positions: Position[],
  teams: Team[],
  tz: string,
  s?: Shift,
  date = "",
) {
  const options = positions
    .map((p) =>
      option(
        p.id,
        `${teams.find((t) => t.id === p.team_id)?.name} / ${p.title} · ${p.length} min · ${p.num_spots} spots`,
        s?.shift_type_id,
      ),
    )
    .join("");
  const url = "/admin/shifts" + (s ? "/" + s.id : "");
  return post(
    url,
    s ? "Save shift" : "Create shift",
    `<label>Shift type<select name="shift_type_id" required>${options}</select></label>` +
      field(
        `Start (${h(zoneName(s?.starts_at ?? "2027-07-01 00:00:00", tz).replace(/E[SD]T/, "Eastern"))})`,
        "starts_at",
        s ? toLocal(s.starts_at, tz) : date,
        'type="datetime-local" required',
      ) +
      (s
        ? ""
        : "<p>Leave duration and spots blank to use shift type defaults.</p>") +
      field(
        "Duration (minutes)",
        "length",
        s?.length,
        'type="number" min="1"',
      ) +
      field("Spots", "num_spots", s?.num_spots, 'type="number" min="1"') +
      `<label>Hours multiplier<select name="multiplier">${[0, 1, 1.5, 2].map((n) => option(n, n + "×", s?.multiplier ?? 1)).join("")}</select></label>` +
      (s
        ? field("Reason for change (sent to volunteers)", "change_reason") +
          '<label class="check"><input type="checkbox" name="quiet"> Save without notifying volunteers</label>'
        : ""),
  );
}

async function saveShift(c: Context, positions: Position[], id: number) {
  const { q, form, user } = c;
  const p = positions.find((p) => p.id === Number(form.get("shift_type_id")));
  if (!p) return invalid(c, "Choose a shift type for this event.");
  const start = form.get("starts_at") || "";
  const from = toUtc(start, zone(c));
  const date = new Date((from ?? "").replace(" ", "T") + "Z");
  const length = Number(form.get("length") || p.length),
    spots = Number(form.get("num_spots") || p.num_spots),
    multiplier = Number(form.get("multiplier") || 1);
  if (
    !from ||
    !positive(length) ||
    !positive(spots) ||
    ![0, 1, 1.5, 2].includes(multiplier) ||
    +date + length * 60000 >= 253402300800000
  )
    return invalid(
      c,
      "Use a valid start time, positive minutes and spots, and a listed multiplier.",
    );
  const to = new Date(+date + length * 60000)
    .toISOString()
    .slice(0, 19)
    .replace("T", " ");
  const event = user.event_id;
  const values = [p.id, from, to, spots, multiplier];
  const changed = id
    ? await q(
        `UPDATE volunteer_shifts SET shift_type_id=?,starts_at=?,ends_at=?,num_spots=?,multiplier=?,
 change_reason=?,quiet=?,team=(SELECT name FROM teams WHERE id=?),role=?
 WHERE id=? AND event_id=? AND ? >= (SELECT count(*) FROM shift_signups WHERE shift_id=?)
 AND NOT EXISTS(SELECT 1 FROM shift_signups a JOIN shift_signups b ON a.user_id=b.user_id
 JOIN volunteer_shifts s ON s.id=b.shift_id WHERE a.shift_id=? AND b.shift_id<>? AND s.event_id=? AND s.starts_at<? AND s.ends_at>?)
 RETURNING id`,
        ...values,
        form.get("change_reason") || "",
        +form.has("quiet"),
        p.team_id,
        p.title,
        id,
        event,
        spots,
        id,
        id,
        id,
        event,
        to,
        from,
      )
    : await q(
        `INSERT INTO volunteer_shifts(shift_type_id,starts_at,ends_at,num_spots,multiplier,event_id,team,role)
 SELECT ?,?,?,?,?,t.event_id,t.name,p.title FROM shift_types p JOIN teams t ON t.id=p.team_id WHERE p.id=? AND t.event_id=? RETURNING id`,
        ...values,
        p.id,
        event,
      );
  if (id && form.has("quiet"))
    await q("UPDATE volunteer_shifts SET quiet=0 WHERE id=?", id);
  return changed.length
    ? c.redirect("/admin/shifts")
    : invalid(c, "Check the shift, capacity and existing volunteer schedules.");
}

/** Drop a shift on another calendar day, keeping its local start time and length. */
async function moveShift(c: Context, positions: Position[], id: number) {
  const day = c.form.get("date") ?? "";
  const [s] = await c.q<{
    shift_type_id: number;
    starts_at: string;
    ends_at: string;
    num_spots: number;
    multiplier: number;
  }>(
    "SELECT * FROM volunteer_shifts WHERE id=? AND event_id=?",
    id,
    c.user.event_id,
  );
  if (!s) return missing(c);
  if (!validDate(day)) return invalid(c, "Choose a day.");
  const utc = (v: string) => Date.parse(v.replace(" ", "T") + "Z");
  c.form.set("shift_type_id", String(s.shift_type_id));
  c.form.set("starts_at", day + "T" + toLocal(s.starts_at, zone(c)).slice(11));
  c.form.set("length", String((utc(s.ends_at) - utc(s.starts_at)) / 60000));
  c.form.set("num_spots", String(s.num_spots));
  c.form.set("multiplier", String(s.multiplier));
  const result = await saveShift(c, positions, id);
  return result.status === 302
    ? c.redirect("/admin/calendar?date=" + day)
    : result;
}

async function deleteShift(
  q: Context["q"],
  quiet: boolean,
  id: number,
  event: number,
) {
  if (quiet)
    await q(
      "UPDATE volunteer_shifts SET quiet=1 WHERE id=? AND event_id=?",
      id,
      event,
    );
  return q(
    "DELETE FROM volunteer_shifts WHERE id=? AND event_id=? RETURNING id",
    id,
    event,
  );
}

async function rosterRows(c: Context, team: number) {
  return c.q<Shift & { people: string }>(
    `SELECT s.*,${count} filled,(SELECT group_concat(coalesce(nullif(u.preferred_name,''),nullif(u.name,''),u.email)||' <'||u.email||'>',char(10))
 FROM shift_signups g JOIN users u ON u.id=g.user_id WHERE g.shift_id=s.id) people
 ${shiftFrom} WHERE p.team_id=? AND s.event_id=? ORDER BY s.starts_at,s.role,s.id`,
    team,
    c.user.event_id,
  );
}
async function teamVolunteers(c: Context, team: Team, csv: boolean) {
  const rows = await rosterRows(c, team.id),
    tz = zone(c);
  if (csv)
    return new Response(
      toCsv([
        [
          "Position",
          "Start Time",
          "End Time",
          "Spots Filled",
          "Spots Needed",
          "Volunteers",
        ],
        ...rows.map((s) => [
          s.role,
          show(s.starts_at, tz),
          show(s.ends_at, tz),
          s.filled,
          s.num_spots,
          s.people ?? "",
        ]),
      ]),
      {
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Cache-Control": "private, no-store",
          "Content-Disposition": `attachment; filename="${team.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-shifts-${c.now.slice(0, 10)}.csv"`,
          "X-Content-Type-Options": "nosniff",
        },
      },
    );
  return c.render(
    team.name + " volunteers",
    `<div class="actions"><a href="/admin/teams">Teams</a><a href="/admin/teams/${team.id}/volunteers.csv" download>Export volunteers</a></div>` +
      table(
        "Volunteers",
        ["Position", "Start", "End", "Filled", "Volunteers"],
        rows.map((s) => [
          link("/admin/shifts/" + s.id, s.role),
          h(show(s.starts_at, tz)),
          h(show(s.ends_at, tz)),
          `${s.filled}/${s.num_spots}`,
          `<span class="lines">${h(s.people)}</span>`,
        ]),
      ),
  );
}

function clock(value: string) {
  const m = /^(\d{1,2}):(\d\d)\s*([ap]m)?$/i.exec(value.trim());
  if (!m) return null;
  let hour = Number(m[1]);
  if (Number(m[2]) > 59 || (m[3] ? hour < 1 || hour > 12 : hour > 23))
    return null;
  if (m[3]) hour = (hour % 12) + (m[3].toLowerCase() === "pm" ? 12 : 0);
  return hour * 60 + Number(m[2]);
}
// Columns follow the original importer. Every row is checked before anything is written.
async function importShifts(c: Context, team: Team) {
  const title = "Import Shifts · " + team.name;
  if (c.req.method !== "POST")
    return c.render(
      title,
      `<p>Choose a CSV file or paste rows from a spreadsheet. The first row must name the columns <code>shift_type</code>, <code>date</code> (YYYY-MM-DD), <code>start_time</code>, <code>end_time</code> and <code>num_spots</code>. <code>description</code>, <code>location</code> and <code>multiplier</code> are optional. New shift types are created automatically. Times use the event’s timezone.</p>` +
        post(
          `/admin/teams/${team.id}/import`,
          "Import",
          '<label>CSV file<input type="file" accept=".csv,text/csv,.tsv,text/plain" data-fill="rows"></label>' +
            area("Rows", "rows"),
        ),
    );
  let rows: Record<string, string>[];
  try {
    rows = parseCsv(c.form.get("rows") ?? "");
  } catch {
    return invalid(c, "The file has an unclosed quote.");
  }
  const problems: string[] = [];
  const shifts = rows.map((r, i) => {
    const name = r.shift_type || r.task || r.name || "",
      from = clock(r.start_time ?? ""),
      to = clock(r.end_time ?? ""),
      spots = Number(
        r.num_spots ||
          r.quantity ||
          r.spots ||
          r.number_of_spots ||
          r.number_of_people,
      ),
      multiplier = Number(r.multiplier || 1);
    const start =
      from === null || !validDate(r.date ?? "")
        ? null
        : toUtc(
            `${r.date}T${String(Math.floor(from / 60)).padStart(2, "0")}:${String(from % 60).padStart(2, "0")}`,
            zone(c),
          );
    const row = `Row ${i + 2}: `;
    if (!name || name.length > 255) problems.push(row + "missing shift type");
    if (!start || to === null) problems.push(row + "invalid date or time");
    if (!positive(spots)) problems.push(row + "invalid number of spots");
    if (!(multiplier >= 0 && multiplier <= 2))
      problems.push(row + "multiplier must be 0 to 2");
    const length = Math.max(1, ((to ?? 0) - (from ?? 0) + 1440) % 1440);
    return {
      name,
      start,
      length,
      spots,
      multiplier,
      description: r.description ?? "",
      location: r.location ?? "",
    };
  });
  if (!shifts.length) problems.push("No rows found.");
  if (shifts.length > 1000)
    problems.push("Import at most 1,000 shifts at a time.");
  if (problems.length)
    return c.render(
      title,
      `<p class="alert" role="alert">Nothing was imported.</p><ul>${problems
        .slice(0, 30)
        .map((p) => `<li>${h(p)}</li>`)
        .join("")}</ul>`,
      422,
    );
  const json = JSON.stringify(shifts);
  await c.q(
    `INSERT OR IGNORE INTO shift_types(team_id,title,description,location,length,num_spots)
 SELECT ?,value->>'$.name',value->>'$.description',value->>'$.location',value->>'$.length',value->>'$.spots' FROM json_each(?)`,
    team.id,
    json,
  );
  const created = await c.q(
    `INSERT INTO volunteer_shifts(shift_type_id,event_id,team,role,starts_at,ends_at,num_spots,multiplier)
 SELECT p.id,t.event_id,t.name,p.title,value->>'$.start',datetime(value->>'$.start','+'||(value->>'$.length')||' minutes'),value->>'$.spots',value->>'$.multiplier'
 FROM json_each(?) JOIN teams t ON t.id=? JOIN shift_types p ON p.team_id=t.id AND p.title=value->>'$.name' RETURNING id`,
    json,
    team.id,
  );
  c.changes = { imported: created.length };
  return c.redirect(`/admin/teams/${team.id}/volunteers?saved=1`);
}

export async function volunteer(c: Context): Promise<Response> {
  const { path, req, user, q, render, redirect, form } = c;
  if (path === "/volunteer" || path.startsWith("/volunteer/"))
    return signupPage(c);

  const match = path.match(
    /^\/admin\/(teams|shift-types|shifts|calendar)(?:\/(\d+)(?:\/(delete|signup|cancel|move|volunteers|volunteers\.csv|import))?)?$/,
  );
  if (!match) return missing(c);
  const [, section, record, action] = match,
    id = Number(record || 0),
    event = user.event_id;
  if (!allowed(user, section, req.method === "POST"))
    return render("Forbidden", "", 403);
  const writable = allowed(user, section, true);
  const base = "/admin/" + section;
  if ((record && !positive(id)) || (section === "calendar" && record))
    return missing(c);
  const teams = await q<Team>(
    "SELECT * FROM teams WHERE event_id=? ORDER BY name",
    event,
  );
  const positions = await q<Position>(
    "SELECT p.* FROM shift_types p JOIN teams t ON t.id=p.team_id WHERE t.event_id=? ORDER BY t.name,p.title",
    event,
  );
  const team = teams.find((t) => t.id === id),
    position = positions.find((p) => p.id === id);
  if (
    id &&
    ((section === "teams" && !team) || (section === "shift-types" && !position))
  )
    return missing(c);
  if (action && ["volunteers", "volunteers.csv", "import"].includes(action)) {
    if (!team) return missing(c);
    if (action === "import")
      return writable ? importShifts(c, team) : render("Forbidden", "", 403);
    return req.method === "GET"
      ? teamVolunteers(c, team, action !== "volunteers")
      : missing(c);
  }
  if (req.method === "POST") {
    if (action === "delete") {
      const deleted =
        section === "teams"
          ? await q(
              "DELETE FROM teams WHERE id=? AND event_id=? AND NOT EXISTS(SELECT 1 FROM shift_types WHERE team_id=?) RETURNING id",
              id,
              event,
              id,
            )
          : section === "shift-types"
            ? await q(
                "DELETE FROM shift_types WHERE id=? AND team_id IN (SELECT id FROM teams WHERE event_id=?) AND NOT EXISTS(SELECT 1 FROM volunteer_shifts WHERE shift_type_id=?) RETURNING id",
                id,
                event,
                id,
              )
            : await deleteShift(q, form.get("action") === "quiet", id, event);
      return deleted.length
        ? redirect(base)
        : invalid(c, "Remove dependent shifts or shift types first.");
    }
    if (action === "move")
      return section === "shifts" ? moveShift(c, positions, id) : missing(c);
    if (action)
      return section === "shifts" ? roster(c, id, action, true) : missing(c);
    if (section === "shifts" || section === "calendar")
      return saveShift(c, positions, id);
    const read = (name: string) => form.get(name)?.trim() || "";
    const description = read("description");
    if (section === "teams") {
      const name = read("name"),
        email = read("email");
      if (!name || (email && !/^[^@\s]+@[^@\s]+$/.test(email)))
        return invalid(
          c,
          "Enter a team name and a valid contact email if provided.",
        );
      const args = [
        name,
        description,
        email,
        read("signup_note"),
        +form.has("active"),
      ];
      const changed = id
        ? await q(
            "UPDATE OR IGNORE teams SET name=?,description=?,email=?,signup_note=?,active=? WHERE id=? AND event_id=? RETURNING id",
            ...args,
            id,
            event,
          )
        : await q(
            "INSERT OR IGNORE INTO teams(name,description,email,signup_note,active,event_id) VALUES(?,?,?,?,?,?) RETURNING id",
            ...args,
            event,
          );
      return changed.length
        ? redirect(base)
        : invalid(c, "Use a unique team name.");
    }
    const teamId = Number(read("team_id")),
      length = Number(read("length")),
      spots = Number(read("num_spots")),
      title = read("title");
    if (
      !title ||
      !teams.some((t) => t.id === teamId) ||
      !positive(length) ||
      !positive(spots)
    )
      return invalid(
        c,
        "Choose a team, name the position, and enter positive minutes and spots.",
      );
    const values = [
      teamId,
      title,
      description,
      length,
      spots,
      read("shade_provided"),
      read("long_standing"),
      read("physical_requirements"),
      read("location"),
    ];
    const changed = id
      ? await q(
          "UPDATE OR IGNORE shift_types SET team_id=?,title=?,description=?,length=?,num_spots=?,shade_provided=?,long_standing=?,physical_requirements=?,location=? WHERE id=? RETURNING id",
          ...values,
          id,
        )
      : await q(
          "INSERT OR IGNORE INTO shift_types(team_id,title,description,length,num_spots,shade_provided,long_standing,physical_requirements,location) VALUES(?,?,?,?,?,?,?,?,?) RETURNING id",
          ...values,
        );
    return changed.length
      ? redirect(base)
      : invalid(c, "Use a unique position name within this team.");
  }
  if (req.method !== "GET" || action) return missing(c);
  const page = (title: string, html: string) =>
    render(
      title,
      `<div class="management">${id ? `<a href="${base}">Back to list</a>` : ""}${html}</div>`,
    );
  const teamOptions = (selected?: number) =>
    teams.map((t) => option(t.id, t.name, selected)).join("");
  if (section === "teams") {
    const teamTable = table(
      "Teams",
      ["Name", "Email", "Active", "Shift types", ""],
      teams.map((t) => [
        link(`${base}/${t.id}`, t.name),
        h(t.email),
        yes(t.active),
        String(positions.filter((p) => p.team_id === t.id).length),
        [
          link("/admin/calendar?team_id=" + t.id, "Calendar"),
          link(`${base}/${t.id}/volunteers`, "Volunteers"),
          writable ? link(`${base}/${t.id}/import`, "Import shifts") : "",
        ]
          .filter(Boolean)
          .join(" · "),
      ]),
    );
    if (!writable)
      return page(
        "Teams",
        team
          ? `<h2>${h(team.name)}</h2>${richText(team.description)}<p>${h(team.email)}</p>`
          : teamTable,
      );
    const editor = post(
      path,
      team ? "Save team" : "Create team",
      field("Team name", "name", team?.name, "required") +
        area("Description", "description", team?.description) +
        field("Contact email", "email", team?.email, 'type="email"') +
        area("Signup note", "signup_note", team?.signup_note) +
        `<label class="check"><input type="checkbox" name="active" ${!team || team.active ? "checked" : ""}><span>Active</span></label>`,
    );
    return page(
      team ? "Edit " + team.name : "Teams",
      team
        ? editor + remove(path)
        : adding("New team", editor, !teams.length) + teamTable,
    );
  }
  if (section === "shift-types") {
    const p = position;
    if (!teams.length)
      return page(
        "Shift Types",
        '<a href="/admin/teams">Create a team first</a>',
      );
    const editor = post(
      path,
      p ? "Save shift type" : "Create shift type",
      `<label>Team<select name="team_id">${teamOptions(p?.team_id)}</select></label>` +
        field("Position", "title", p?.title, "required") +
        area("Description", "description", p?.description) +
        field("Check-in location", "location", p?.location) +
        field(
          "Default duration (minutes)",
          "length",
          p?.length ?? 60,
          'type="number" min="1" required',
        ) +
        field(
          "Default spots",
          "num_spots",
          p?.num_spots ?? 1,
          'type="number" min="1" required',
        ) +
        field("Shade provided", "shade_provided", p?.shade_provided) +
        field("Long periods of standing", "long_standing", p?.long_standing) +
        area(
          "Physical requirements",
          "physical_requirements",
          p?.physical_requirements,
        ),
    );
    return page(
      p ? "Edit " + p.title : "Shift Types",
      p
        ? editor + remove(path)
        : adding("New shift type", editor, !positions.length) +
            table(
              "Shift types",
              ["Position", "Team", "Location", "Duration", "Spots"],
              positions.map((p) => [
                link(`${base}/${p.id}`, p.title),
                h(teams.find((t) => t.id === p.team_id)?.name),
                h(p.location),
                p.length + " min",
                String(p.num_spots),
              ]),
            ),
    );
  }
  const params = new URL(req.url).searchParams,
    filter = id ? 0 : Number(params.get("team_id") || 0);
  if (filter !== 0 && !teams.some((t) => t.id === filter)) return missing(c);
  const { shifts, dates } = await schedule(c, filter, true, id);
  if (id) {
    const s = shifts.find((s) => s.id === id);
    if (!s) return missing(c);
    const users = await q<{ name: string; email: string }>(
      "SELECT name,email FROM users JOIN shift_signups ON user_id=users.id WHERE shift_id=? ORDER BY email",
      id,
    );
    if (!writable)
      return page(
        "Shift",
        summary(s, zone(c)) +
          "<h2>Volunteers</h2>" +
          users.map((u) => `<p>${h(u.name)} ${h(u.email)}</p>`).join(""),
      );
    return page(
      "Edit shift",
      summary(s, zone(c)) +
        shiftForm(positions, teams, zone(c), s) +
        "<h2>Volunteers</h2>" +
        users
          .map((u) =>
            post(
              path + "/cancel",
              "Remove",
              h(u.name) +
                " " +
                h(u.email) +
                `<input type="hidden" name="email" value="${h(u.email)}">`,
            ),
          )
          .join("") +
        post(
          path + "/signup",
          "Add Volunteer",
          field("Volunteer email", "email", "", 'type="email" required'),
        ) +
        remove(path, "Delete shift and notify volunteers") +
        button(
          path + "/delete",
          "quiet",
          "Delete quietly",
          "Delete this shift without notifying volunteers?",
        ),
    );
  }
  const calendar = section === "calendar";
  const available = positions.filter((p) => !filter || p.team_id === filter);
  let html = `<form class="filters"><label>Team<select name="team_id"><option value="0">All teams</option>${teamOptions(filter)}</select></label>${dates}<button>Filter</button></form>`;
  if (calendar) {
    const anchor =
      params.get("date") ||
      params.get("start_date") ||
      toLocal(shifts[0]?.starts_at, zone(c)).slice(0, 10) ||
      (
        await q<{ start_date: string }>(
          "SELECT start_date FROM events WHERE id=?",
          event,
        )
      )[0]?.start_date ||
      c.now.slice(0, 10);
    html += monthGrid(shifts, anchor, filter, writable, zone(c));
  }
  if (writable)
    html += available.length
      ? adding(
          "New shift",
          shiftForm(
            available,
            teams,
            zone(c),
            undefined,
            params.get("date") ? params.get("date") + "T09:00" : "",
          ),
          params.has("new"),
        )
      : '<a href="/admin/shift-types">Create a shift type first</a>';
  html += table(
    "Shifts",
    ["Shift", "Team", "Starts", "Ends", "Location", "Hours", "Signed up"],
    shifts.map((s) => [
      link("/admin/shifts/" + s.id, s.role),
      h(s.team),
      `<time>${h(show(s.starts_at, zone(c)))}</time>`,
      `<time>${h(show(s.ends_at, zone(c)))}</time>`,
      h(s.location),
      `${+(s.length / 60).toFixed(2)} h<br><small>${+((s.length * s.multiplier) / 60).toFixed(2)} credited hours</small>`,
      `${s.filled}/${s.num_spots}`,
    ]),
    "No shifts scheduled.",
  );
  return page(calendar ? "Shift Calendar" : "Shifts", html);
}

function monthGrid(
  shifts: Shift[],
  anchor: string,
  team: number,
  writable: boolean,
  tz: string,
) {
  if (!/^\d{4}-\d\d-\d\d$/.test(anchor)) return "";
  const month = new Date(anchor.slice(0, 7) + "-01T00:00:00Z");
  if (!Number.isFinite(+month)) return "";
  const prefix = "/admin/calendar?team_id=" + team + "&amp;date=";
  function adjacent(delta: number) {
    const date = new Date(+month);
    date.setUTCMonth(month.getUTCMonth() + delta);
    return prefix + date.toISOString().slice(0, 10);
  }
  const monthNames =
    "January February March April May June July August September October November December".split(
      " ",
    );
  const weekdays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  let html = `<div class="month"><h2>${monthNames[month.getUTCMonth()]} ${month.getUTCFullYear()}</h2><a href="${adjacent(-1)}">Previous month</a><a href="${adjacent(1)}">Next month</a></div>
 <div class="table-wrap calendar"><table><thead><tr>${weekdays.map((d) => `<th scope="col">${d}</th>`).join("")}</tr></thead><tbody>`;
  const date = new Date(+month);
  date.setUTCDate(1 - ((date.getUTCDay() + 6) % 7));
  const byDate = new Map<string, Shift[]>();
  for (const shift of shifts) {
    const key = toLocal(shift.starts_at, tz).slice(0, 10);
    const list = byDate.get(key) || [];
    list.push(shift);
    byDate.set(key, list);
  }
  do {
    html += "<tr>";
    for (let i = 0; i < 7; i++) {
      const key = date.toISOString().slice(0, 10);
      const day = date.getUTCDate();
      html +=
        writable && date.getUTCMonth() === month.getUTCMonth()
          ? `<td data-day="${key}">`
          : "<td>";
      if (date.getUTCMonth() === month.getUTCMonth()) {
        html += writable
          ? `<a aria-label="Add shift on ${key}" class="day" href="${prefix}${key}&amp;new=1#new-shift">${day} <span>+</span></a>`
          : `<span class="day">${day}</span>`;
        for (const s of byDate.get(key) || [])
          html += `<a class="shift" ${writable ? `draggable="true" data-shift="${s.id}"` : ""} href="/admin/shifts/${s.id}">${h(toLocal(s.starts_at, tz).slice(11))} ${h(s.role)} <small>${s.filled}/${s.num_spots}</small></a>`;
      }
      html += "</td>";
      date.setUTCDate(day + 1);
    }
    html += "</tr>";
  } while (date.getUTCMonth() === month.getUTCMonth());
  html += "</tbody></table></div>";
  if (writable)
    html +=
      '<p class="muted">Drag a shift to another day to move it, or open it to change its time and length.</p><form method="post" id="move-shift" hidden><input name="date"><input type="checkbox" name="quiet"></form>';
  return html;
}
