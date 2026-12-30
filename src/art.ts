import { allowed } from "./access";
import type { Context } from "./context";
import { escape as h, richText } from "./views";

const base = "/admin/art-projects";
const statuses = {
  "pending-review": "Pending Review",
  "pending-artist": "Pending Artist Response",
  approved: "Approved",
  denied: "Denied",
};
type Event = {
  id: number;
  name: string;
  voting_enabled: number;
  votes_per_user: number;
  voting_end_date: string | null;
  locked: number;
  voted: number;
  content: string | null;
};
type Project = {
  id: number;
  name: string;
  artist_name: string;
  email: string | null;
  description: string;
  short_description: string | null;
  budget_link: string | null;
  image_link: string | null;
  min_funding: number;
  max_funding: number;
  committee_funding: number;
  total_votes: number;
  total_funding: number;
  project_status: keyof typeof statuses;
  deleted_at: string | null;
};
function error(ctx: Context, message: string, status = 422) {
  return ctx.render("Art Grants", `<p class="alert">${h(message)}</p>`, status);
}
const unsigned = (value: string) =>
  /^\d+$/.test(value) && Number.isSafeInteger(Number(value));
function funding(p: Project) {
  return p.total_funding >= p.max_funding
    ? "Maximum Funding Reached"
    : p.total_funding >= p.min_funding
      ? "Minimum Funding Reached"
      : "Minimum Funding Not Reached";
}
function webLink(url: string) {
  try {
    return ["http:", "https:"].includes(new URL(url).protocol);
  } catch {
    return false;
  }
}
function link(url: string | null, label: string) {
  return url && webLink(url)
    ? `<a href="${h(url)}" rel="noreferrer">${label}</a>`
    : "";
}

async function submit(ctx: Context, e: Event) {
  const votes: Record<string, number> = {};
  let total = 0;
  for (const [key, value] of ctx.form) {
    if (key === "token") continue;
    const id = /^votes\[([1-9]\d*)\]$/.exec(key)?.[1];
    if (!id || !unsigned(id) || !unsigned(value) || id in votes)
      return error(ctx, "Invalid vote allocation.");
    votes[id] = Number(value);
    total += votes[id];
  }
  if (total !== e.votes_per_user)
    return error(
      ctx,
      `Allocate exactly ${e.votes_per_user} votes before submitting.`,
    );
  const allocation = JSON.stringify(
    Object.fromEntries(Object.entries(votes).filter(([, n]) => n > 0)),
  );
  // Recheck eligibility inside the write, including funding from concurrent ballots.
  const saved = await ctx.q(
    `INSERT INTO art_ballots(event_id,user_id,allocations,created_at)
 SELECT e.id,?,?,? FROM events e WHERE e.id=? AND e.deleted_at IS NULL
 AND e.voting_enabled=1 AND e.lockdown=0 AND (SELECT lockdown FROM settings WHERE id=1)=0
 AND (nullif(e.voting_end_date,'') IS NULL OR e.voting_end_date>?) AND e.votes_per_user=?
 AND NOT EXISTS (SELECT 1 FROM json_each(?) j LEFT JOIN art_funding f
 ON f.id=CAST(j.key AS INTEGER) AND f.event_id=e.id AND f.deleted_at IS NULL
 AND f.project_status='approved' AND f.total_funding<f.min_funding WHERE f.id IS NULL)
 ON CONFLICT(event_id,user_id) DO NOTHING RETURNING event_id`,
    ctx.user.id,
    allocation,
    ctx.now,
    e.id,
    ctx.now,
    total,
    allocation,
  );
  return saved.length
    ? ctx.redirect("/art-grants")
    : error(
        ctx,
        "Voting or project availability changed. Reload your ballot.",
        409,
      );
}

async function grants(ctx: Context, e: Event) {
  if (!e.voting_enabled) return ctx.redirect("/");
  const open = !e.locked && (!e.voting_end_date || ctx.now < e.voting_end_date);
  if (ctx.req.method === "POST") {
    if (!open || e.voted)
      return error(
        ctx,
        e.voted ? "You've already voted." : "Voting is closed.",
        409,
      );
    return submit(ctx, e);
  }
  const projects = await ctx.q<Project>(
    `SELECT * FROM art_funding WHERE event_id=? AND deleted_at IS NULL
 AND project_status='approved' AND (? OR total_funding>=min_funding) ORDER BY name COLLATE NOCASE`,
    e.id,
    Number(open),
  );
  const canVote = open && !e.voted;
  const intro = !open
    ? "Voting has ended. These projects reached their funding goals."
    : e.voted
      ? "You've already voted. You can still explore the projects."
      : `Allocate all ${e.votes_per_user} votes. You can only submit once.`;
  const cards = projects
    .map(
      (p) => `<section class="card"><h2>${h(p.name)}</h2>
 <p>By ${h(p.artist_name)} · ${funding(p)}</p>
 <p>${h(p.short_description || p.description.slice(0, 300))}</p>
 <p>Requested $${p.min_funding} to $${p.max_funding}</p>
 <details><summary>Project Details</summary><p>${h(p.description)}</p>${link(p.image_link, "View artwork")}</details>
 ${canVote && p.total_funding < p.min_funding ? `<label>Votes for ${h(p.name)} <input type="number" name="votes[${p.id}]" min="0" max="${e.votes_per_user}" value="0" required></label>` : ""}</section>`,
    )
    .join("");
  const button =
    canVote && projects.some((p) => p.total_funding < p.min_funding)
      ? '<button class="primary">Submit Votes</button>'
      : "";
  return ctx.render(
    e.name + (open ? " Art Grant Voting" : " Funded Art Projects"),
    `${canVote ? richText(e.content) : ""}<p>${intro}</p><form method="post" class="card">${cards || "<p>No projects to display.</p>"}${button}</form>`,
  );
}

function statusSelect(name: string, value = "pending-review") {
  return `<select name="${name}">${Object.entries(statuses)
    .map(
      ([key, label]) =>
        `<option value="${key}"${value === key ? " selected" : ""}>${label}</option>`,
    )
    .join("")}</select>`;
}
function editor(p?: Project) {
  const input = (
    key: keyof Project,
    label: string,
    type = "text",
    required = true,
  ) =>
    `<label>${label}<input type="${type}" name="${key}" value="${h(p?.[key] ?? (key === "committee_funding" ? 0 : ""))}" ${required ? "required" : ""} ${type === "number" ? 'min="0" step="1"' : 'maxlength="255"'}></label>`;
  return `<form method="post">
 ${input("name", "Project Name")}${input("artist_name", "Artist Name")}${input("email", "Artist Email", "email", false)}
 <label>Description<textarea name="description" required>${h(p?.description)}</textarea></label>
 <label>Short Description<textarea name="short_description">${h(p?.short_description)}</textarea></label>
 ${input("image_link", "Artwork URL", "url", false)}${input("budget_link", "Budget URL", "url", false)}
 ${input("min_funding", "Minimum Funding ($)", "number")}${input("max_funding", "Maximum Funding ($)", "number")}
 ${input("committee_funding", "Committee Funding ($)", "number")}
 <label>Status ${statusSelect("project_status", p?.project_status)}</label><button class="primary">Save Project</button></form>`;
}

const columns = [
  "name",
  "artist_name",
  "email",
  "description",
  "short_description",
  "min_funding",
  "max_funding",
  "budget_link",
  "image_link",
] as const;
function parse(form: URLSearchParams) {
  const get = (key: string) => form.get(key)?.trim() ?? "";
  const row = Object.fromEntries(columns.map((k) => [k, get(k)]));
  const status = get("project_status") || "pending-review";
  const committee = get("committee_funding") || "0";
  if (
    !row.name ||
    !row.artist_name ||
    !row.description ||
    !Object.hasOwn(statuses, status) ||
    [
      row.name,
      row.artist_name,
      row.email,
      row.budget_link,
      row.image_link,
    ].some((v) => v.length > 255) ||
    [row.budget_link, row.image_link].some((v) => v && !webLink(v)) ||
    ![row.min_funding, row.max_funding, committee].every(unsigned) ||
    Number(row.min_funding) > Number(row.max_funding)
  )
    return null;
  return {
    ...row,
    project_status: status,
    committee_funding: Number(committee),
  };
}
async function save(ctx: Context, e: Event, id?: number) {
  const importing = ctx.path === base + "/import";
  const forms = importing
    ? (ctx.form.get("rows") || "")
        .trimEnd()
        .split(/\r?\n/)
        .map((line) => {
          const cells = line.split("\t");
          return new URLSearchParams(
            columns.map((k, i) => [k, cells[i] ?? ""]),
          );
        })
    : [ctx.form];
  const rows = forms.map(parse);
  if (rows.some((r) => !r))
    return error(
      ctx,
      "Check project and artist names, description, links and whole-dollar funding range.",
    );
  const json = JSON.stringify(rows);
  const [missing] = await ctx.q(
    `SELECT 1 FROM json_each(?) j LEFT JOIN users u ON u.email=json_extract(j.value,'$.email') AND u.deleted_at IS NULL
 WHERE json_extract(j.value,'$.email')<>'' AND u.id IS NULL LIMIT 1`,
    json,
  );
  if (missing)
    return error(ctx, "Artist email must match an existing account.");
  const fields = [
    "name",
    "artist_name",
    "description",
    "short_description",
    "min_funding",
    "max_funding",
    "budget_link",
    "image_link",
    "project_status",
    "committee_funding",
  ];
  const data = `SELECT u.id,${fields.map((k) => `json_extract(j.value,'$.${k}')`).join(",")},?
 FROM json_each(?) j LEFT JOIN users u ON u.email=json_extract(j.value,'$.email') AND u.deleted_at IS NULL`;
  const names = ["user_id", ...fields, "updated_at"];
  const saved = id
    ? await ctx.q(
        `UPDATE OR IGNORE art_projects SET (${names})=(${data}) WHERE event_id=? AND id=? AND deleted_at IS NULL RETURNING id`,
        ctx.now,
        json,
        e.id,
        id,
      )
    : await ctx.q(
        `INSERT INTO art_projects(event_id,created_at,${names})
 SELECT ?,?,* FROM (${data}) WHERE true ON CONFLICT(event_id,name) WHERE deleted_at IS NULL
 ${
   importing
     ? "DO UPDATE SET " +
       names
         .filter((k) => !["committee_funding", "project_status"].includes(k))
         .map((k) => k + "=excluded." + k)
         .join(",")
     : "DO NOTHING"
 } RETURNING id`,
        e.id,
        ctx.now,
        ctx.now,
        json,
      );
  return saved.length
    ? ctx.redirect(base)
    : error(ctx, "A project with this name already exists.", 409);
}

async function adjust(ctx: Context, e: Event) {
  if (ctx.form.get("action") === "delete") {
    const ids = ctx.form.getAll("delete").map(Number);
    if (!ids.length || !ids.every((n) => Number.isSafeInteger(n) && n > 0))
      return error(ctx, "Select at least one project.");
    await ctx.q(
      "UPDATE art_projects SET deleted_at=?,updated_at=? WHERE event_id=? AND deleted_at IS NULL AND id IN (SELECT value FROM json_each(?))",
      ctx.now,
      ctx.now,
      e.id,
      JSON.stringify(ids),
    );
    return ctx.redirect(base);
  }
  const changes = [];
  for (const [key, value] of ctx.form) {
    const match = /^committee_(\d+)$/.exec(key);
    if (!match) continue;
    const id = Number(match[1]);
    const status = ctx.form.get("status_" + id);
    if (!unsigned(value) || !status || !Object.hasOwn(statuses, status))
      return error(ctx, "Invalid funding or status.");
    changes.push({ id, amount: Number(value), status });
  }
  if (!changes.length) return error(ctx, "No adjustments supplied.");
  await ctx.q(
    `UPDATE art_projects AS p SET committee_funding=json_extract(j.value,'$.amount'),
 project_status=json_extract(j.value,'$.status'), updated_at=?
 FROM json_each(?) j WHERE p.id=json_extract(j.value,'$.id') AND p.event_id=? AND p.deleted_at IS NULL`,
    ctx.now,
    JSON.stringify(changes),
    e.id,
  );
  return ctx.redirect(base);
}

function listing(projects: Project[], locked: boolean, trash: boolean) {
  const edit = !locked && !trash;
  const rows = projects
    .map(
      (
        p,
      ) => `<tr><td data-label="Project">${edit ? `<input type="checkbox" name="delete" value="${p.id}" aria-label="Select ${h(p.name)}"> ` : ""}<a href="${base}/${p.id}">${h(p.name)}</a><br>${h(p.artist_name)} ${link(p.budget_link, "Budget")}</td>
 <td data-label="Requested">$${p.min_funding}–$${p.max_funding}</td><td data-label="Votes">${p.total_votes}</td><td data-label="Community">$${p.total_funding - p.committee_funding}</td>
 <td data-label="Committee ($)">${edit ? `<input aria-label="Committee funding for ${h(p.name)}" name="committee_${p.id}" type="number" min="0" required value="${p.committee_funding}">` : p.committee_funding}</td>
 <td data-label="Funding">$${p.total_funding}<br>${funding(p)}</td><td data-label="Status">${edit ? statusSelect("status_" + p.id, p.project_status) : statuses[p.project_status]}</td></tr>`,
    )
    .join("");
  return `<div class="actions">${edit ? `<a href="${base}/create">Create Art Project</a><a href="${base}/import">Import</a>` : ""}<a href="${base}${trash ? "" : "?trash=1"}">${trash ? "Active projects" : "Deleted projects"}</a></div>
 ${
   rows
     ? `<form method="post" action="${base}/bulk-adjustments"><div class="table-wrap"><table><thead><tr><th>Project</th><th>Requested</th><th>Votes</th><th>Community</th><th>Committee ($)</th><th>Funding</th><th>Status</th></tr></thead><tbody>${rows}</tbody></table></div>
 <p class="my-4">Total funding $${projects.reduce((sum, p) => sum + p.total_funding, 0)}</p>${edit ? '<button class="primary" name="action" value="adjust">Save Adjustments</button> <button name="action" value="delete" formnovalidate data-confirm="Delete the selected projects?">Delete selected</button>' : ""}</form>`
     : "<p>No art projects.</p>"
 }`;
}

async function admin(ctx: Context, e: Event) {
  const post = ctx.req.method === "POST";
  const page = (title: string, body: string) =>
    ctx.render(
      title,
      `<div class="management">${ctx.path === base ? "" : `<a href="${base}">Art Projects</a>`}${body}</div>`,
    );
  const route = ctx.path.slice(base.length);
  const missing = () => error(ctx, "Project not found.", 404);
  if (
    e.locked &&
    (post ||
      ["/create", "/import", "/bulk-adjustments"].includes(route) ||
      route.endsWith("/edit"))
  )
    return error(ctx, "Art grants are locked.", 403);
  if (route === "/create")
    return post ? save(ctx, e) : page("Create Art Project", editor());
  if (route === "/import")
    return post
      ? save(ctx, e)
      : page(
          "Import Art Projects",
          `<form method="post"><p>Paste spreadsheet rows without a header. Matching names update existing projects and preserve status and committee funding.</p><label>Tab-separated columns in order — ${columns.join(", ")}<textarea name="rows" required></textarea></label><button>Import</button></form>`,
        );
  if (route === "" || route === "/bulk-adjustments") {
    if (post) return route ? adjust(ctx, e) : missing();
    const trash = new URL(ctx.req.url).searchParams.get("trash") === "1";
    const projects = await ctx.q<Project>(
      `SELECT * FROM art_funding WHERE event_id=? AND deleted_at IS ${trash ? "NOT" : ""} NULL ORDER BY name COLLATE NOCASE`,
      e.id,
    );
    return page("Art Projects", listing(projects, !!e.locked, trash));
  }
  const match = /^\/(\d+)(?:\/(edit|delete|restore))?$/.exec(route);
  if (!match) return missing();
  const [p] = await ctx.q<Project>(
    `SELECT f.*,u.email FROM art_funding f LEFT JOIN users u ON u.id=f.user_id WHERE f.id=? AND f.event_id=?`,
    match[1],
    e.id,
  );
  if (!p) return missing();
  const action = match[2];
  if (action === "edit" && !p.deleted_at)
    return post ? save(ctx, e, p.id) : page("Edit Art Project", editor(p));
  const toggle = p.deleted_at ? "restore" : "delete";
  if (post && action === toggle) {
    const result = await ctx.q(
      `UPDATE OR IGNORE art_projects SET deleted_at=${p.deleted_at ? "NULL" : "?"},updated_at=? WHERE id=? AND event_id=? RETURNING id`,
      ...(p.deleted_at ? [] : [ctx.now]),
      ctx.now,
      p.id,
      e.id,
    );
    return result.length
      ? ctx.redirect(base)
      : error(ctx, "A project with this name already exists.", 409);
  }
  if (action || post) return missing();
  return page(
    p.name,
    `<p>${h(p.artist_name)} · ${h(p.email)} · ${statuses[p.project_status]}</p><p>${h(p.description)}</p>
 <p>${p.total_votes} votes · $${p.total_funding} funded · ${funding(p)}</p>
 ${link(p.budget_link, "Budget")} ${link(p.image_link, "View artwork")}
 ${e.locked ? "" : `${p.deleted_at ? "" : `<a href="${base}/${p.id}/edit">Edit</a>`}<form method="post" action="${base}/${p.id}/${toggle}"><button>${p.deleted_at ? "Restore" : "Delete"} Project</button></form>`}`,
  );
}

export async function art(ctx: Context): Promise<Response> {
  const attendee = ctx.path === "/art-grants";
  if (!attendee && !ctx.path.startsWith(base))
    return error(ctx, "Page not found.", 404);
  if (
    !attendee &&
    !allowed(ctx.user, "art-projects", ctx.req.method === "POST")
  )
    return error(ctx, "Administrator access required.", 403);
  const [e] = await ctx.q<Event>(
    `SELECT e.*,p.content,(e.lockdown OR s.lockdown) locked,
 EXISTS(SELECT 1 FROM art_ballots WHERE event_id=e.id AND user_id=?) voted
 FROM events e JOIN settings s ON s.id=1 LEFT JOIN page_contents p ON p.event_id=e.id AND p.page='art-grant-voting'
 WHERE e.id=? AND e.deleted_at IS NULL`,
    ctx.user.id,
    ctx.user.event_id,
  );
  if (!e) return error(ctx, "Event not found.", 404);
  return attendee ? grants(ctx, e) : admin(ctx, e);
}
