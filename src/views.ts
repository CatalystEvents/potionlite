import theme from "../dist/theme.css";
import { Parser } from "htmlparser2";
import privacy from "../views/privacy-policy.blade.php";
import terms from "../views/terms-of-service.blade.php";
export type Config = {
  ORG_NAME: string;
  MAIL_FROM: string;
  APP_URL: string;
  DEFAULT_EVENT_ID: string;
};
export function escape(value: unknown) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
export function legal(path: string, config: Config) {
  const values: Record<string, string> = {
    "app.copyrightOrg": config.ORG_NAME,
    "app.url": config.APP_URL,
    "mail.from.address": config.MAIL_FROM,
  };
  const source = path === "/privacy-policy" ? privacy : terms;
  return source.replace(/\{\{ config\('([^']+)'\) \}\}/g, (_, key) =>
    escape(values[key]),
  );
}

// Reconstruct a small formatting subset without carrying over arbitrary HTML attributes.
export function richText(source: string | null) {
  const allowed = new Set([
    "p",
    "h2",
    "h3",
    "strong",
    "em",
    "b",
    "i",
    "ol",
    "ul",
    "li",
    "blockquote",
    "a",
    "br",
  ]);
  let out = "";
  const parser = new Parser({
    onopentag(tag, attrs) {
      if (!allowed.has(tag)) return;
      const href = attrs.href ?? "";
      const link =
        tag === "a" && /^(https?:\/\/|mailto:|\/(?![\/\\])|#)/i.test(href);
      out += link ? `<a href="${escape(href)}">` : `<${tag}>`;
    },
    ontext(text) {
      out += escape(text);
    },
    onclosetag(tag) {
      if (allowed.has(tag) && tag !== "br") out += `</${tag}>`;
    },
  });
  parser.end(source ?? "");
  return out;
}
export function layout(title: string, body: string, signedIn = false) {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
 <title>${escape(title)} · Potion</title><style>
 ${theme}
 </style><header><a href="/">Potion</a>${signedIn ? '<form method="post" action="/logout"><button>Sign out</button></form>' : ""}</header>
 <main>${body}</main><footer><a href="/privacy-policy">Privacy policy</a><a href="/terms-of-service">Terms of service</a></footer></html>`;
}
