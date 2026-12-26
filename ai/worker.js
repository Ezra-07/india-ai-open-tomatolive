// Workers AI selects only an operation. NestJS resolves the order from the authenticated request.
export default {
  async fetch(request, env) {
    if (
      request.method !== "POST" ||
      !env.AI_ROUTER_TOKEN ||
      request.headers.get("Authorization") !== "Bearer " + env.AI_ROUTER_TOKEN
    )
      return new Response("Forbidden", { status: 403 });
    const { question } = await request.json();
    if (typeof question !== "string" || question.length > 500)
      return new Response("Invalid question", { status: 400 });
    const tools = [
      ["get_order", "Look up current status, location and ETA."],
      [
        "explain_delay",
        "Check why a delivery is late, delayed or taking so long.",
      ],
    ].map(([name, description]) => ({
      type: "function",
      function: {
        name,
        description,
        parameters: { type: "object", properties: {}, required: [] },
      },
    }));
    const answer = await env.AI.run("@cf/ibm-granite/granite-4.0-h-micro", {
      messages: [
        {
          role: "system",
          content:
            "Select exactly one delivery function for this question. Do not answer it.",
        },
        { role: "user", content: question },
      ],
      tools,
    });
    const call = answer.tool_calls?.[0];
    return Response.json({ tool: call?.function?.name || call?.name || null });
  },
};
