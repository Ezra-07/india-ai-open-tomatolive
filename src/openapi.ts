import { OpenAPIObject } from "@nestjs/swagger";
const id = "a3c3b1e5-fbe4-4532-bc57-4d1b776f7e21";
const near = { lat: 12.9716, lng: 77.5946 };
const order = { id, status: "PLACED", total: 34900, payment: "PENDING" };
const examples: Record<string, any> = {
  "/api/eval/actors": {
    riders: 2,
    restaurants: 1,
    customers: 1,
    near,
    rider_capacity: 2,
  },
  "/api/orders": { restaurant_id: id, total: 34900, delivery_location: near },
  "/api/orders/{id}/status": { status: "ACCEPTED" },
  "/api/riders/{id}/location": near,
  "/api/payments/webhook": {
    id: "evt_001",
    type: "payment.succeeded",
    data: { order_id: id, amount: 34900 },
  },
  "/api/support/ask": { order_id: id, question: "Where is my order?" },
};
const responses: Record<string, any> = {
  evalActors: {
    riders: [{ id, token: "JWT", capacity: 2 }],
    customers: [{ id, token: "JWT" }],
    restaurants: [{ id, token: "JWT" }],
  },
  get: order,
  place: order,
  status: order,
  list: { orders: [order] },
  offers: { offers: [{ offer_id: id, order_id: id }] },
  accept: { ...order, status: "READY", rider_id: id },
  location: { rider_id: id, ...near, online: true },
  webhook: { order_id: id, payment: "PAID" },
  ask: {
    answer: "The restaurant is preparing your order.",
    order_status: "ACCEPTED",
    eta_minutes: 15,
    delay_reason: null,
  },
};
function schema(value: any): any {
  if (Array.isArray(value)) return { type: "array", items: schema(value[0]) };
  if (value === null) return { type: "string", nullable: true };
  if (typeof value === "object")
    return {
      type: "object",
      properties: Object.fromEntries(
        Object.entries(value).map(([k, v]) => [k, schema(v)]),
      ),
    };
  return { type: typeof value, example: value };
}
export function contracts(doc: OpenAPIObject) {
  for (const [path, entry] of Object.entries(doc.paths))
    for (const verb of ["post", "get"] as const) {
      const op = entry?.[verb];
      if (!op) continue;
      const key = op.operationId!.split("_").pop()!;
      const sample = examples[path];
      if (sample && verb === "post") {
        const s = schema(sample);
        s.required = Object.keys(sample);
        if (key === "location") {
          s.properties.online = { type: "boolean", default: true };
          s.properties.timestamp = {
            oneOf: [
              { type: "string", format: "date-time" },
              { type: "number" },
            ],
          };
        }
        if (key === "evalActors")
          s.required = s.required.filter((v: string) => v !== "rider_capacity");
        if (key === "status")
          s.properties.reason = { type: "string", maxLength: 240 };
        if (key === "webhook")
          s.properties.data.required = ["order_id", "amount"];
        if (key === "place") {
          s.required = ["restaurant_id"];
          s.anyOf = [{ required: ["total"] }, { required: ["items"] }];
          s.properties.address = { type: "string", maxLength: 250 };
          s.properties.items = schema([
            { id: "0-0", name: "Margherita", quantity: 1, unit_price: 34900 },
          ]);
          op.description =
            "Use a total for evaluation or priced line items. Demo sessions require menu IDs and use server prices. Reuse an Idempotency-Key only with identical input.";
        }
        if (key === "status")
          s.properties.status.enum = [
            "ACCEPTED",
            "READY",
            "PICKED_UP",
            "DELIVERED",
            "CANCELLED",
          ];
        if (key === "webhook")
          op.description =
            "X-Signature format t=<seconds>,v1=<hex>. Sign timestamp, a dot and the exact request bytes. Replays return 409.";
        op.requestBody = {
          required: true,
          content: { "application/json": { schema: s, example: sample } },
        };
      }
      if (responses[key])
        Object.values(op.responses).forEach((r: any) => {
          r.content = {
            "application/json": { schema: schema(responses[key]) },
          };
        });
      if (key === "track")
        op.responses["200"] = {
          description: "SSE snapshot and updates",
          content: {
            "text/event-stream": {
              schema: {
                type: "string",
                example: "data: " + JSON.stringify(order) + "\n\n",
              },
            },
          },
        };
      op.responses.default = {
        description: "Request rejected",
        content: {
          "application/json": {
            schema: schema({
              error: {
                code: "INVALID_INPUT",
                message: "Please check the request fields.",
              },
            }),
          },
        },
      };
    }
}
