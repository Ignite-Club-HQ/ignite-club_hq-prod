import {contact} from "./contact.mjs";
Deno.serve(async req => {
  if (req.method !== "POST") return new Response(null,{status:405});
  try {
    return new Response(null,{status:await contact(req, (name:string)=>Deno.env.get(name))});
  } catch {return new Response(null,{status:502})}
});

