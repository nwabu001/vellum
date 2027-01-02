// A tiny OpenAI-style front for Cloudflare Workers AI, for running the agent on this computer only.
//   wrangler dev -c agent/model/wrangler.toml        (never deployed: it has no access control)
export default {
  async fetch(req: Request, env: { AI: { run(model: string, input: unknown): Promise<any> } }): Promise<Response> {
    if (req.method !== "POST" || !new URL(req.url).pathname.endsWith("/chat/completions")) return new Response("Not found", { status: 404 });
    const { model, ...input } = (await req.json()) as any;
    if (!String(model).startsWith("@cf/")) return Response.json({ error: "Workers AI models only" }, { status: 400 });
    if (input.response_format?.json_schema?.schema) input.response_format = { type: "json_schema", json_schema: input.response_format.json_schema.schema };
    try {
      const out = await env.AI.run(model, input);
      const content = out.choices?.[0]?.message?.content ?? (typeof out.response === "string" ? out.response : JSON.stringify(out.response));
      console.log("neurons", out.usage?.neurons);
      return Response.json({ choices: [{ message: { role: "assistant", content } }], usage: out.usage });
    } catch (e: any) { return Response.json({ error: String(e.message || e) }, { status: 502 }); }
  },
};
