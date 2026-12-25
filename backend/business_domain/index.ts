import { handle } from "./edge.mjs";
Deno.serve((req) => handle(req, (key: string) => Deno.env.get(key)));
