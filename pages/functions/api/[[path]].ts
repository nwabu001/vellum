// Forwards every /api/* request to the Vellum worker (which owns the Durable Object ledger).
interface Env { API: { fetch: (req: Request) => Promise<Response> } }
export const onRequest = async ({ request, env }: { request: Request; env: Env }) => env.API.fetch(request);
