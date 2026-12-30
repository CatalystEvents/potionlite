import type { Context } from "../context";
import { buy, cartPages, waiverPage } from "./shop";
import { sale } from "./core";
import { handOff } from "./ticketbrew";

/** Every /tickets/ page. The address to buy is the same whichever backend sells. */
export async function ticketPages(c: Context): Promise<Response> {
  const { path, req, q, user, now, render } = c;
  const mode = user.ticketing;
  if (path !== "/tickets/buy" && path !== "/tickets/transfer")
    return cartPages(c);
  if (path === "/tickets/buy") {
    if (mode === "simple" || mode === "native") return buy(c);
    if (mode !== "ticketbrew" || !["GET", "HEAD"].includes(req.method))
      return render("Not found", "", 404);
    const state = await sale(q, user.event_id, user.id, now);
    if (!state?.open)
      return render("Purchase Tickets", "<p>Ticket sales are closed.</p>");
    if (!state.signed) return waiverPage(c, state.name, state.waiver ?? "");
    const reserved = Number(new URL(req.url).searchParams.get("reserved"));
    return handOff(
      c,
      "purchase",
      Number.isSafeInteger(reserved) && reserved > 0 ? reserved : null,
      "/profile",
      "/profile",
    );
  }
  if (mode !== "ticketbrew" || !["GET", "HEAD"].includes(req.method))
    return render("Not found", "", 404);
  const params = new URL(req.url).searchParams;
  const query = ["purchased", "reserved"]
    .map((k) =>
      /^\d+$/.test(params.get(k) ?? "") ? k + "=" + params.get(k) : "",
    )
    .find(Boolean);
  const chosen = query ? Number(query.split("=")[1]) : null;
  // A reserved ticket is marked with a negative number.
  return handOff(
    c,
    "transfer",
    chosen && query!.startsWith("reserved") ? -chosen : chosen,
    "/profile/transfers?saved=1",
    "/profile/transfers",
  );
}
