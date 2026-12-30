import type { Item } from "./views";
export const roles: Record<string, string[]> = {
  "event-manager": ["events", "ticket-types"],
  "box-office": [
    "users",
    "purchased-tickets",
    "reserved-tickets",
    "ticket-transfers",
    "orders",
  ],
  "art-grant-reviewer": ["art-projects"],
  accountant: ["orders"],
  "volunteer-coordinator": ["teams", "shift-types", "shifts", "calendar"],
  "team-lead": ["teams", "shifts", "calendar"],
};
type Staff = { admin: number; gate: number; role?: string };
// Users may hold several comma-separated roles. Any one of them can grant access.
export function allowed(user: Staff, section = "", write = false) {
  if (user.admin) return true;
  return (user.role ?? "").split(",").some((role) => {
    if (!Object.hasOwn(roles, role)) return false;
    if (!section || section === "select") return true;
    if (!roles[role].includes(section)) return false;
    if (!write) return true;
    if (role === "team-lead" || role === "accountant") return false;
    return (
      role !== "box-office" ||
      ["reserved-tickets", "ticket-transfers"].includes(section)
    );
  });
}
export const sections: [string, Item[]][] = [
  ["", [["/admin", "Dashboard", "home"]]],
  [
    "Event Specific",
    [
      ["/admin/art-projects", "Art Projects", "document"],
      ["/admin/carts", "Carts", "bag"],
      ["/admin/orders", "Orders", "document"],
      ["/admin/purchased-tickets", "Purchased Tickets", "ticket"],
      ["/admin/reserved-tickets", "Reserved Tickets", "ticket"],
      ["/admin/ticket-transfers", "Ticket Transfers", "transfer"],
      ["/admin/ticket-types", "Ticket Types", "ticket"],
    ],
  ],
  [
    "Volunteering",
    [
      ["/admin/teams", "Teams", "profile"],
      ["/admin/shift-types", "Shift Types", "calendar"],
      ["/admin/shifts", "Shifts", "calendar"],
      ["/admin/calendar", "Calendar", "calendar"],
    ],
  ],
  [
    "Admin",
    [
      ["/admin/events", "Events", "calendar"],
      ["/admin/ticketing", "Ticketing", "ticket"],
      ["/admin/users", "Users", "account"],
      ["/admin/bans", "Bans", "ban"],
      ["/admin/lockdown", "Lockdown", "lock"],
      ["/admin/audits", "Audit Log", "document"],
    ],
  ],
];
export const gateMenu: Item[] = [
  ["/gate", "Scan", "ticket"],
  ["/gate/search", "Search", "search"],
  ["/gate/history", "History", "document"],
  ["/gate/stats", "Stats", "chart"],
  ["/gate/gate-admin", "Gate Admin", "account"],
];
