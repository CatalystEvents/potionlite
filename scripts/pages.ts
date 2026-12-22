// Mirror GitHub Pages project URLs and expose only static files in docs.
const base = "/potionlite/";
const assets = new Map<string, string>();
for await (const name of new Bun.Glob("**/*").scan("docs")) {
  assets.set(base + name, "docs/" + name);
}
Bun.serve({
  hostname: "localhost",
  port: 4173,
  fetch(req) {
    const { pathname } = new URL(req.url);
    if (pathname === "/") return Response.redirect(new URL(base, req.url));
    const file = assets.get(pathname === base ? base + "index.html" : pathname);
    return file
      ? new Response(Bun.file(file))
      : new Response("Not found", { status: 404 });
  },
});
console.log("http://localhost:4173" + base);
export {};
