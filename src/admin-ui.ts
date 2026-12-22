import type { Context } from "./context";
import { show, zoneName } from "./time";
import { escape as e } from "./views";

export type Row = Record<string, any>;
export const money = (value: unknown) => "$" + Number(value ?? 0).toFixed(2);
export const yes = (value: unknown) =>
  value ? '<span class="yes">Yes</span>' : '<span class="no">No</span>';
export const link = (url: string, label: unknown) =>
  `<a href="${e(url)}">${e(label)}</a>`;
export const when = (c: Context, value: unknown) =>
  value ? `<time>${e(show(value as string, c.tz ?? "UTC"))}</time>` : "";
export const person = (id: unknown, name: unknown, tab = "") =>
  id
    ? link(`/admin/users/${id}${tab && "/" + tab}`, name || "User #" + id)
    : "";

export function table(
  heading: string,
  columns: string[],
  rows: string[][],
  empty = "No records found",
) {
  return `<div class="table-wrap"><table aria-label="${e(heading)}"><thead><tr>${columns
    .map((c) => `<th scope="col">${c}</th>`)
    .join("")}</tr></thead><tbody>${
    rows
      .map(
        (row) =>
          `<tr>${row
            .map(
              (cell, i) =>
                `<td data-label="${e(columns[i].replace(/<[^>]*>/g, ""))}">${cell}</td>`,
            )
            .join("")}</tr>`,
      )
      .join("") || `<tr><td colspan="${columns.length}">${empty}</td></tr>`
  }</tbody></table></div>`;
}
export function details(items: [string, string][]) {
  return `<dl class="card details">${items
    .map(([k, v]) => `<div><dt>${k}</dt><dd>${v || "—"}</dd></div>`)
    .join("")}</dl>`;
}
export type Field = {
  name: string;
  label: string;
  type?: string;
  value?: unknown;
  help?: string;
  attrs?: string;
  options?: [string | number, string][];
};
export function field(f: Field) {
  const { name, label, type = "text", value, help, attrs = "" } = f;
  const hint = help ? `<small>${e(help)}</small>` : "";
  if (type === "checkbox")
    return `<label class="check"><input type="checkbox" name="${name}" ${value ? "checked" : ""} ${attrs}><span>${label}${hint}</span></label>`;
  let input;
  if (f.options)
    input = `<select name="${name}" ${attrs}>${f.options
      .map(
        ([v, text]) =>
          `<option value="${e(v)}" ${String(value ?? "") === String(v) ? "selected" : ""}>${e(text)}</option>`,
      )
      .join("")}</select>`;
  else if (type === "textarea" || type === "rich")
    input = `<textarea name="${name}" rows="6" ${type === "rich" ? "data-rich" : ""} ${attrs}>${e(value)}</textarea>`;
  else
    input = `<input type="${type}" name="${name}" value="${e(value)}" ${attrs}>`;
  return `<label>${label}${/\brequired\b/.test(attrs) ? "<sup>*</sup>" : ""}${input}${hint}</label>`;
}
export const fields = (list: Field[]) =>
  `<div class="fields">${list.map(field).join("")}</div>`;
export const section = (title: string, body: string) =>
  `<section class="card"><h3>${title}</h3>${body}</section>`;
export const form = (url: string, body: string, label = "Save") =>
  `<form class="editor" method="post" action="${e(url)}">${body}<button class="primary">${label}</button></form>`;
export const button = (
  url: string,
  action: string,
  label: string,
  confirm = "",
  style = "danger",
) =>
  `<form class="inline" method="post" action="${e(url)}"><button class="${style}" name="action" value="${action}" ${confirm ? `data-confirm="${e(confirm)}"` : ""}>${label}</button></form>`;
export const actions = (...items: string[]) =>
  `<div class="actions">${items.filter(Boolean).join("")}</div>`;
export const tabs = (items: [string, string][], current: string) =>
  `<nav class="tabs" aria-label="Record">${items
    .map(
      ([url, label]) =>
        `<a href="${url}" ${url === current ? 'aria-current="page"' : ""}>${label}</a>`,
    )
    .join("")}</nav>`;
export const zoneLabel = (c: Context) => zoneName(c.now, c.tz ?? "UTC");

export type Column = [
  label: string,
  cell: (r: Row, c: Context) => string,
  sort?: string,
];
export type Listing = {
  path: string;
  /** Expression for the row's ID. */
  id: string;
  select: string;
  from: string;
  /** Restrict to the selected event. */
  event?: string;
  /** Restrict to one user, for the tabs on a user's page. */
  user?: string;
  deleted?: string;
  search: string[];
  order: string;
  columns: Column[];
  bulk?: [action: string, label: string, confirm?: string][];
  /** Extra controls submitted with a bulk action. */
  bulkFields?: string;
  /** Rows which bulk actions may change. */
  selectable?: (r: Row) => boolean;
};
export type Filter = { html: string; sql: string[]; args: (string | number)[] };

export async function listing(
  c: Context,
  l: Listing,
  scope: { event?: number; user?: number },
  filter: Filter = { html: "", sql: [], args: [] },
  bulk = true,
) {
  const params = new URL(c.req.url).searchParams;
  const where = [...filter.sql],
    args = [...filter.args];
  if (scope.event !== undefined && l.event) {
    where.push(l.event + "=?");
    args.push(scope.event);
  }
  if (scope.user !== undefined) {
    where.push(l.user!);
    for (const _ of l.user!.matchAll(/\?/g)) args.push(scope.user);
  }
  const trash = params.get("trash") === "1" && !!l.deleted;
  if (l.deleted) where.push(`${l.deleted} IS ${trash ? "NOT " : ""}NULL`);
  const term = (params.get("q") ?? "").trim().slice(0, 200);
  if (term && l.search.length) {
    where.push(
      "(" +
        l.search
          .map((s) => `instr(lower(coalesce(${s},'')),lower(?))`)
          .join(" OR ") +
        ")",
    );
    for (const _ of l.search) args.push(term);
  }
  const sort = Number(params.get("sort") ?? -1),
    chosen = l.columns[sort]?.[2];
  const descending = params.get("dir") === "desc";
  const page = Math.min(
    100000,
    Math.max(1, Number.parseInt(params.get("page") ?? "") || 1),
  );
  const rows = await c.q<Row>(
    `SELECT ${l.id} AS id,${l.select} FROM ${l.from} ${where.length ? "WHERE " + where.join(" AND ") : ""}
 ORDER BY ${chosen ? `${chosen} ${descending ? "DESC" : "ASC"},` : ""}${l.order} LIMIT 51 OFFSET ?`,
    ...args,
    50 * (page - 1),
  );
  const url = (change: Record<string, string>) => {
    const next = new URLSearchParams(params);
    next.delete("saved");
    for (const [k, v] of Object.entries(change))
      v ? next.set(k, v) : next.delete(k);
    return "?" + next;
  };
  const can = bulk && !!l.bulk?.length;
  const pick = (r: Row) => !l.selectable || l.selectable(r);
  const headings = l.columns.map(([label, , key], i) =>
    key
      ? `<a href="${e(url({ sort: String(i), dir: sort === i && !descending ? "desc" : "", page: "" }))}">${label}${sort === i ? (descending ? " ↓" : " ↑") : ""}</a>`
      : label,
  );
  const body = table(
    "Results",
    [
      ...(can
        ? ['<input type="checkbox" data-all aria-label="Select all">']
        : []),
      ...headings,
    ],
    rows
      .slice(0, 50)
      .map((r) => [
        ...(can
          ? [
              pick(r)
                ? `<input type="checkbox" name="id" value="${r.id}" aria-label="Select #${r.id}">`
                : "",
            ]
          : []),
        ...l.columns.map(([, cell]) => cell(r, c)),
      ]),
  );
  const wrapped = can
    ? `<form method="post" action="${l.path}/bulk">${body}<div class="actions"><span class="muted">With selected</span>${l.bulkFields ?? ""}${l
        .bulk!.map(
          ([action, label, confirm]) =>
            `<button name="action" value="${action}" ${confirm ? `data-confirm="${e(confirm)}"` : ""}>${label}</button>`,
        )
        .join("")}</div></form>`
    : body;
  const search =
    l.search.length || filter.html
      ? `<form class="filters">${l.search.length ? `<label>Search<input type="search" name="q" value="${e(term)}"></label>` : ""}${filter.html}${trash ? '<input type="hidden" name="trash" value="1">' : ""}<button>Apply</button></form>`
      : "";
  const pages = `<div class="actions">${page > 1 ? link(url({ page: String(page - 1) }), "Previous") : ""}${rows.length > 50 ? link(url({ page: String(page + 1) }), "Next") : ""}${l.deleted ? link(trash ? l.path : l.path + "?trash=1", trash ? "Hide deleted" : "Show deleted") : ""}</div>`;
  return search + wrapped + pages;
}
