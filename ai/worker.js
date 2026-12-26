import { model, modelInput, selectedTool } from "../src/model.ts";

export default {
  async fetch(request, env) {
    if (
      request.method !== "POST" ||
      !env.AI_ROUTER_TOKEN ||
      request.headers.get("Authorization") !== "Bearer " + env.AI_ROUTER_TOKEN
    )
      return new Response("Forbidden", { status: 403 });
    const data = await request.json().catch(() => null);
    const question = data?.question;
    if (
      typeof question !== "string" ||
      !question.trim() ||
      question.length > 500
    )
      return new Response("Invalid question", { status: 400 });
    const answer = await env.AI.run(model, modelInput(question));
    return Response.json({ tool: selectedTool(answer) });
  },
};
