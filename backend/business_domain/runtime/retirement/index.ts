// Retired legacy routes. Do not read the request, secrets or database.
Deno.serve(() => new Response(null, {
  status: 410,
  headers: { "Cache-Control": "no-store" },
}));
